"use strict";

import { requestLiveWorkbench } from "./workbench-api.js";

const byId = (id) => document.getElementById(id);
const base = "/api/workbench";
const editor = byId("editor");
const upperEditor = byId("editor-upper");
const mode = byId("layout-mode");
const editingFloor = byId("editing-floor");
const stairKeys = ["x_m", "lower_y_m", "upper_y_m", "width_m"];
const draftRequests = new Map();
const readyEditors = new Set();
const viewer = byId("viewer");
const runButton = byId("run");
const liveButton = byId("live-start");
const applyButton = byId("live-apply");
const rateInputs = [byId("live-rate-0"), byId("live-rate-1")];
const viewTab = document.querySelector('[data-tab="view"]');
const choice = byId("view-choice");
const filter = byId("candidate-filter");
const tabs = [...document.querySelectorAll("[data-tab]")];
const metricNames = {
  remaining_at_end: "结束时在场人数",
  congestion_area_time: "累计拥堵面积时间",
  exited_people: "已离开人数",
};
const candidateStatus = {
  improved: "改善", worsened: "变差", unchanged: "持平", tradeoff: "各有优劣",
  pending: "待结果", failed: "失败", incomparable: "不可比较",
  duplicate: "等效输入", over_budget: "超出预算", invalid: "几何无效",
};
const attentionStatuses = new Set(["pending", "failed", "incomparable", "invalid", "over_budget", "infeasible"]);
const units = {person: "人", "m2*s": "m²·s"};
let currentScene;
let currentRun;
let activeRunId;
let solverSource = "mock";
let buildingTemplate;
let busy = false;
let liveSession;
let liveRunning;
const runLabels = {queued: "排队中", running: "评估中", succeeded: "已完成", failed: "失败"};

async function api(path, scene) {
  const response = await fetch(base + path, scene ? {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({scene}),
  } : {});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || `HTTP ${response.status}`);
  return data;
}

function status(title, message, state = "ready") {
  byId("status-title").textContent = title;
  byId("status").textContent = message;
  byId("status").classList.toggle("error", state === "error");
  byId("run-indicator").dataset.state = state;
}

function showScene(scene) {
  if (scene.floors) {
    const people = scene.floors.map(floor => floor.crowd.zones.reduce((sum, zone) => sum + zone.count, 0));
    byId("scene-facts").textContent = `${scene.meta.name} · 一楼 ${people[0]} 人 · 二楼 ${people[1]} 人 · 楼梯 ${scene.stair.width_m} m`;
    return;
  }
  const [width, depth] = scene.geometry.size;
  const name = document.createElement("strong");
  name.textContent = scene.meta.name;
  const details = document.createElement("span");
  details.textContent = `${width} × ${depth} m · ${scene.exits.length} 个出口 · ${scene.geometry.facilities?.length || 0} 处设施`;
  byId("scene-facts").replaceChildren(name, details);
}

function applyFrameTheme(frame, themeName) {
  const page = frame.contentDocument;
  if (!page?.head || page.getElementById("workbench-theme")) return;
  page.documentElement.classList.add(themeName);
  const theme = page.createElement("link");
  theme.id = "workbench-theme";
  theme.rel = "stylesheet";
  theme.href = "/workbench.css";
  page.head.append(theme);
}

function showTab(tab) {
  for (const button of tabs) {
    const active = button.dataset.tab === tab;
    button.setAttribute("aria-pressed", String(active));
    byId(button.dataset.tab).hidden = !active;
  }
}

function selectView(view) {
  choice.value = view;
  showTab("view");
  viewer.src = `/viewer/index.html?run=${encodeURIComponent(currentRun.run_id)}&view=${encodeURIComponent(view)}`;
}

function changeLabel(change) {
  if (change.stair_width_m) return `楼梯宽 ${change.stair_width_m} m`;
  if (change.exit_id) return `${change.exit_id} 出口宽 ${change.width} m`;
  if (change.facility_id && change.center) return `${change.facility_id} 展台位置 (${change.center.join(", ")}) m`;
  if (change.passage_id) return `${change.passage_id} 通道宽 ${change.width} m`;
  return change.facility_id || "布局变化";
}

function showCandidates(run) {
  const report = run.comparison;
  const match = filter.value === "attention"
    ? (candidate) => attentionStatuses.has(candidate.status)
    : (candidate) => filter.value === "all" || candidate.status === filter.value;
  const nodes = report.candidates.filter(match).map((candidate) => {
    const item = document.createElement("li");
    item.className = "candidate";
    const recommended = candidate.candidate_id === report.recommendation;
    item.classList.toggle("is-recommended", recommended);
    const content = document.createElement("div");
    const title = document.createElement("div");
    title.className = "candidate-title";
    const name = document.createElement("strong");
    name.textContent = candidate.candidate_id;
    const badge = document.createElement("span");
    badge.className = "candidate-badge";
    badge.dataset.status = candidate.status;
    badge.textContent = candidateStatus[candidate.status] || candidate.status;
    title.append(name, badge);
    if (recommended) {
      const highlight = document.createElement("span");
      highlight.className = "candidate-badge";
      highlight.textContent = "示例推荐";
      title.append(highlight);
    }
    const changes = document.createElement("p");
    changes.textContent = candidate.changes.map(changeLabel).join(" / ");
    content.append(title, changes);
    item.append(content);
    if (candidate.metrics) {
      const values = document.createElement("p");
      values.textContent = Object.entries(candidate.metrics).map(([key, metric]) => {
        const delta = candidate.deltas?.[key];
        const diff = typeof delta === "number" && delta !== 0 ? `（${delta > 0 ? "+" : ""}${Number(delta.toPrecision(4))}）` : "";
        return `${metricNames[key] || key} ${metric.value} ${units[metric.unit] || metric.unit}${diff}`;
      }).join(" · ");
      content.append(values);
    }
    if (candidate.reasons.length) {
      const reasons = document.createElement("p");
      reasons.textContent = candidate.reasons.join(" · ");
      content.append(reasons);
    }
    if (run.views.includes(candidate.candidate_id)) {
      const button = document.createElement("button");
      button.textContent = "回放此方案";
      button.addEventListener("click", () => selectView(candidate.candidate_id));
      item.append(button);
    }
    return item;
  });
  if (!nodes.length) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "当前条件下没有候选。";
    nodes.push(empty);
  }
  byId("candidates").replaceChildren(...nodes);
}

function showRun(run) {
  viewTab.textContent = "人流与热点";
  viewer.title = "B 三维回放与热力";
  byId("replay-choice").hidden = false;
  currentRun = run;
  showScene(currentScene);
  for (const button of tabs) button.disabled = false;
  const report = run.comparison;
  const recommended = report.candidates.find((candidate) => candidate.candidate_id === report.recommendation);
  const label = run.source === "stddn" ? "STDDN" : "Mock";
  status(`${label} 评估完成`, recommended ? `推荐 ${recommended.candidate_id} · 共 ${report.candidates.length} 个候选`
    : `保留基准 · 共 ${report.candidates.length} 个候选`);
  const revision = byId("revision");
  revision.hidden = false;
  revision.textContent = `场景版本 ${run.scene_revision} · 输入指纹 ${run.input_hash.slice(0, 12)}`;
  byId("comparison-note").textContent = `共 ${report.candidates.length} 个候选 · ${label} · 括号内为相对基准的变化`;
  byId("replay-source").textContent = `${label} 轨迹 · 密度热力`;

  byId("metric-panel").hidden = false;
  byId("metrics").replaceChildren(...Object.entries(report.baseline_metrics).map(([key, metric]) => {
    const item = document.createElement("div");
    item.className = "metric";
    item.textContent = metricNames[key] || key;
    const value = document.createElement("strong");
    value.textContent = `${metric.value} ${units[metric.unit] || metric.unit}`;
    item.append(value);
    return item;
  }));
  filter.value = "all";
  showCandidates(run);
  choice.replaceChildren(...run.views.map((view) => new Option(view === "baseline" ? "基准" : view, view)));
  selectView("baseline");
}

async function refreshHistory() {
  const {runs} = await api("/runs");
  byId("history-empty").hidden = runs.length > 0;
  byId("runs").replaceChildren(...runs.slice(0, 8).map((run) => {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = `${location.pathname}?run=${encodeURIComponent(run.run_id)}`;
    link.textContent = `${run.scene_name} · ${runLabels[run.status]}`;
    if (run.run_id === activeRunId) link.setAttribute("aria-current", "page");
    const time = document.createElement("time");
    time.dateTime = run.created_at;
    time.textContent = new Date(run.created_at).toLocaleTimeString("zh-CN", {hour: "2-digit", minute: "2-digit"});
    link.append(time);
    item.append(link);
    return item;
  }));
}

function setBusy(value) {
  busy = value;
  const activeEditors = mode.value === "double" ? [editor, upperEditor] : [editor];
  runButton.disabled = busy || activeEditors.some(frame => !readyEditors.has(frame));
  liveButton.disabled = runButton.disabled || solverSource !== "stddn";
  applyButton.disabled = liveButton.disabled || !liveSession || (mode.value === "double") !== (liveSession.rates.length === 2);
  for (const frame of activeEditors) frame.inert = busy;
  mode.disabled = busy;
  byId("building-controls").inert = busy;
}

function updateEditingFloor() {
  const twoFloors = mode.value === "double";
  const upper = twoFloors && editingFloor.value === "1";
  byId("building-controls").hidden = !twoFloors;
  editor.hidden = upper;
  upperEditor.hidden = !upper;
  setBusy(busy);
}

function loadEditors() {
  mode.value = currentScene.floors ? "double" : "single";
  const stair = currentScene.stair ?? buildingTemplate?.stair;
  if (stair) {
    for (const key of stairKeys) byId(`stair-${key}`).value = stair[key];
  }
  for (const frame of readyEditors) {
    const scene = frame === editor ? currentScene.floors?.[0] ?? currentScene
      : currentScene.floors?.[1] ?? buildingTemplate?.floors[1];
    if (scene) frame.contentWindow.postMessage({type: "crowdturb:load-scene", scene}, location.origin);
  }
  updateEditingFloor();
}

function requestDraft(frame) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      draftRequests.delete(frame);
      reject(new Error("楼层编辑器未响应，请刷新后重试。"));
    }, 4000);
    draftRequests.set(frame, (scene) => {
      clearTimeout(timer);
      draftRequests.delete(frame);
      resolve(scene);
    });
    frame.contentWindow.postMessage({type: "crowdturb:request-scene"}, location.origin);
  });
}

function showRunProgress(run) {
  currentRun = null;
  byId("metric-panel").hidden = true;
  byId("revision").hidden = false;
  byId("revision").textContent = run.run_id;
  for (const button of tabs) button.disabled = button.dataset.tab !== "edit";
  showTab("edit");
  viewer.removeAttribute("src");
  if (run.status === "failed") {
    status("评估失败", run.error?.message || "没有可用结果，请检查场景后重试。", "error");
  } else {
    status(runLabels[run.status], "运行已保存，刷新页面后仍可查看。", "running");
  }
}

function showRate(index, value) {
  byId(`live-rate-value-${index}`).value = `${Number(value).toFixed(1)} 人/秒`;
}

function sendLiveControls(controls) {
  if (liveSession) viewer.contentWindow.postMessage({type: "crowdturb:live-control", live_id: liveSession.live_id, controls}, location.origin);
}

function drawLiveMetrics(frame) {
  byId("live-time").textContent = `${frame.time_s.toFixed(2)} s`;
  const place = frame.counts.length === 3 ? `一楼 ${frame.counts[0]} · 二楼 ${frame.counts[1]}` : `${frame.counts[0]} 人`;
  byId("live-present").textContent = place;
  byId("live-stair").textContent = `${frame.counts[2] ?? 0} 人`;
  byId("live-exited").textContent = `${frame.exited} 人`;
  byId("live-crossings").textContent = `上行 ${frame.crossed[1] ?? 0} · 下行 ${frame.crossed[0]}`;
}

function openLive(session) {
  liveSession = session;
  liveRunning = undefined;
  activeRunId = null;
  currentRun = null;
  currentScene = session.scene;
  showScene(currentScene);
  loadEditors();
  const twoFloors = session.rates.length === 2;
  byId("replay-choice").hidden = true;
  byId("replay-source").textContent = "STDDN 实时帧 · 密度热力";
  byId("live-controls").hidden = false;
  byId("live-metrics").hidden = false;
  byId("live-rate-upper").hidden = !twoFloors;
  byId("live-stair-metric").hidden = !twoFloors;
  byId("live-crossings-metric").hidden = !twoFloors;
  byId("rate-name-0").textContent = twoFloors ? "一楼入场" : "入场";
  byId("live-reset").disabled = true;
  byId("metric-panel").hidden = true;
  byId("revision").hidden = true;
  for (const [index, value] of session.rates.entries()) {
    rateInputs[index].value = value;
    rateInputs[index].disabled = true;
    showRate(index, value);
  }
  drawLiveMetrics(session.frame);
  applyButton.hidden = false;
  liveButton.textContent = "新建实时仿真";
  viewTab.textContent = "实时人流与热点";
  viewer.title = "B 实时三维与热力";
  for (const button of tabs) button.disabled = button.dataset.tab === "compare";
  status("正在连接实时视图", "正在载入该会话的布局和最新帧。", "running");
  showTab("view");
  viewer.src = `/viewer/index.html?live=${encodeURIComponent(session.live_id)}`;
  history.replaceState({}, "", `${location.pathname}?live=${encodeURIComponent(session.live_id)}`);
}

function closeLiveView() {
  liveSession = null;
  applyButton.hidden = true;
  byId("live-controls").hidden = true;
  byId("live-metrics").hidden = true;
  liveButton.textContent = "开始实时仿真";
}

async function followRun(initial) {
  let run = initial;
  activeRunId = run.run_id;
  const path = `/runs/${encodeURIComponent(run.run_id)}`;
  while (run.status === "queued" || run.status === "running") {
    showRunProgress(run);
    await new Promise((resolve) => window.setTimeout(resolve, 650));
    const data = await api(path);
    run = data.run;
    currentScene = data.scene;
  }
  if (run.status === "succeeded") {
    loadEditors();
    showRun(run);
  } else {
    showRunProgress(run);
  }
  await refreshHistory();
}

window.addEventListener("message", (event) => {
  if (event.origin !== location.origin) return;
  if (liveSession && event.source === viewer.contentWindow && event.data?.live_id === liveSession.live_id) {
    const data = event.data;
    if (data.type === "crowdturb:live-frame") {
      liveSession.version = data.version;
      liveSession.rates = data.rates;
      drawLiveMetrics(data.frame);
      for (const input of rateInputs) input.disabled = false;
      byId("live-reset").disabled = false;
      if (!busy && liveRunning !== data.running) {
        liveRunning = data.running;
        status(data.running ? "STDDN 实时运行" : "STDDN 已暂停",
          data.running ? "轨迹与热力随新帧更新。" : "点击继续恢复计算。", data.running ? "running" : "ready");
      }
    } else if (data.type === "crowdturb:live-error") {
      liveRunning = undefined;
      status("实时连接中断", data.message, "error");
    }
    return;
  }
  const frame = [editor, upperEditor].find(item => item.contentWindow === event.source);
  if (!frame) return;
  if (event.data?.type === "crowdturb:editor-ready") {
    readyEditors.add(frame);
    applyFrameTheme(frame, "ct-editor");
    const scene = frame === editor ? currentScene.floors?.[0] ?? currentScene
      : currentScene.floors?.[1] ?? buildingTemplate?.floors[1];
    if (scene) frame.contentWindow.postMessage({type: "crowdturb:load-scene", scene}, location.origin);
    setBusy(busy);
    if (!activeRunId && !liveSession && byId("status-title").textContent === "可编辑场景") {
      status("可编辑布局", "修改出口或展台后，可评估布局并比较拥堵指标。");
    }
    return;
  }
  if (event.data?.type === "crowdturb:scene") draftRequests.get(frame)?.(event.data.scene);
});

async function editedScene() {
  const double = mode.value === "double";
  if (double && !buildingTemplate) throw new Error("双层场景需要配置 STDDN 权重。");
  const [lower, upper] = await Promise.all((double ? [editor, upperEditor] : [editor]).map(requestDraft));
  if (!double) return lower;
  const stair = Object.fromEntries(stairKeys.map(key => [key, byId(`stair-${key}`).valueAsNumber]));
  if (Object.values(stair).some(value => !Number.isFinite(value))) throw new Error("请填写四项楼梯参数。");
  return {version: buildingTemplate.version, meta: buildingTemplate.meta, floors: [lower, upper], stair};
}

async function startOrApplyLive(update) {
  setBusy(true);
  status(update ? "正在校验新布局" : "正在启动实时仿真", "从当前编辑器读取布局。", "running");
  try {
    const scene = await editedScene();
    const session = update
      ? await requestLiveWorkbench(liveSession.live_id, "layout", {scene, version: liveSession.version})
      : await requestLiveWorkbench(null, null, {scene});
    openLive(session);
  } catch (failure) {
    status(update ? "布局未应用" : "无法启动实时仿真", failure.message, "error");
    showTab("edit");
  } finally {
    setBusy(false);
  }
}

async function evaluateLayout() {
  setBusy(true);
  status("正在评估", `正在校验场景、生成候选和聚合 ${solverSource === "stddn" ? "STDDN" : "Mock"} 轨迹。`, "running");
  try {
    const scene = await editedScene();
    const {run} = await api("/runs", scene);
    closeLiveView();
    currentScene = scene;
    history.replaceState({}, "", `${location.pathname}?run=${encodeURIComponent(run.run_id)}`);
    await followRun(run);
  } catch (error) {
    status("无法读取评估状态", error.message, "error");
    showTab("edit");
  } finally {
    setBusy(false);
  }
}

for (const button of tabs) button.addEventListener("click", () => showTab(button.dataset.tab));
viewer.addEventListener("load", () => applyFrameTheme(viewer, "ct-viewer"));
choice.addEventListener("change", () => selectView(choice.value));
filter.addEventListener("change", () => showCandidates(currentRun));
runButton.addEventListener("click", evaluateLayout);
liveButton.addEventListener("click", () => startOrApplyLive(false));
applyButton.addEventListener("click", () => startOrApplyLive(true));
byId("live-reset").addEventListener("click", () => sendLiveControls({reset: true}));
for (const [index, input] of rateInputs.entries()) {
  input.addEventListener("input", () => showRate(index, input.valueAsNumber));
  input.addEventListener("change", () => {
    if (liveSession) sendLiveControls({rates: rateInputs.slice(0, liveSession.rates.length).map(item => item.valueAsNumber)});
  });
}
mode.addEventListener("change", updateEditingFloor);
editingFloor.addEventListener("change", updateEditingFloor);

async function start() {
  const params = new URLSearchParams(location.search);
  const saved = params.get("run");
  const configuration = await api("/scene");
  solverSource = configuration.source;
  buildingTemplate = configuration.building;
  liveButton.hidden = solverSource !== "stddn";
  runButton.classList.toggle("primary", solverSource !== "stddn");
  const data = saved ? await api(`/runs/${encodeURIComponent(saved)}`) : configuration;
  currentScene = saved ? data.scene : buildingTemplate ?? configuration.scene;
  if (!currentScene?.meta || (!currentScene.geometry && !currentScene.floors)) currentScene = configuration.scene;
  byId("layout-mode-control").hidden = !buildingTemplate && !currentScene.floors;
  byId("workbench-source").textContent = solverSource === "stddn" ? "STDDN" : "Mock 演示";
  byId("workbench-source").hidden = false;
  showScene(currentScene);
  activeRunId = data.run?.run_id;
  loadEditors();
  editor.src = "/editor/index.html";
  if (buildingTemplate || currentScene.floors) upperEditor.src = "/editor/index.html";
  if (params.get("live")) {
    try {
      openLive(await requestLiveWorkbench(params.get("live")));
    } catch (failure) {
      status("无法重开实时仿真", failure.message, "error");
      history.replaceState({}, "", location.pathname);
    }
  }
  if (!data.run || liveSession) {
    await refreshHistory();
    return;
  }
  setBusy(true);
  try {
    await followRun(data.run);
  } finally {
    setBusy(false);
  }
}

start().catch((error) => status("工作台加载失败", error.message, "error"));
