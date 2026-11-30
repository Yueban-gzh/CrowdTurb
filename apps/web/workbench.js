"use strict";

import { requestLiveWorkbench } from "./workbench-api.js";
import { createCity } from "./workbench-city.js";
import { bindSoundToggle, installTactileFeedback, workbenchSound } from "./workbench-sound.js";

const byId = (id) => document.getElementById(id);
const base = "/api/workbench";
const editor = byId("editor");
const upperEditor = byId("editor-upper");
const editingFloor = byId("editing-floor");
const stairKeys = ["x_m", "lower_y_m", "upper_y_m", "width_m"];
const draftRequests = new Map();
const readyEditors = new Set();
const viewer = byId("viewer");
const cityHome = byId("city-home");
const cityCanvas = byId("city-canvas");
const cityMarkers = byId("city-markers");
const cityHomeButton = byId("city-home-button");
const cityTransition = byId("city-transition");
const cityTransitionTitle = byId("city-transition-title");
const cityTransitionNote = byId("city-transition-note");
const stageHud = byId("stage-hud");
const stageExit = byId("stage-exit");
const stageClock = byId("stage-clock");
const stageModeLabel = byId("stage-mode-label");
const viewExpand = byId("view-expand");
const runButton = byId("run");
const liveButton = byId("live-start");
const applyButton = byId("live-apply");
const liveToggle = byId("live-toggle");
const rateInputs = [byId("live-rate-0"), byId("live-rate-1")];
const viewTab = document.querySelector('[data-tab="view"]');
const choice = byId("view-choice");
const filter = byId("candidate-filter");
const tabs = [...document.querySelectorAll("[data-tab]")];
const workspace = document.querySelector(".workspace");
const paired = byId("paired-comparison");
const pairedTimeline = byId("paired-timeline");
const pairedPlay = byId("paired-play");
const compareHosts = [byId("paired-baseline"), byId("paired-candidate")];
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
installTactileFeedback();
bindSoundToggle(byId("sound-toggle"));
let currentScene;
let currentRun;
let activeRunId;
let buildingTemplate;
let busy = false;
let liveSession;
let liveRunning;
let replayPose;
let comparisonPlayback;
let stageMode = false;
let stageKind = "REPLAY";
let city;
let cityBusy = false;
const runLabels = {queued: "排队中", running: "评估中", succeeded: "已完成", failed: "失败"};

function setStageMode(value, kind = stageKind) {
  stageMode = value;
  stageKind = kind;
  if (value) showTab("view");
  document.body.classList.toggle("viewer-stage", value);
  document.body.classList.toggle("live-stage", value && kind === "LIVE");
  stageHud.hidden = !value;
  stageModeLabel.textContent = kind === "LIVE" ? "STAGE / LIVE" : "STAGE / REPLAY";
  if (value) {
    stageClock.textContent = kind === "LIVE" ? "T+00:00.00" : "60.00 s / REPLAY";
  }
}

viewExpand.addEventListener("click", () => setStageMode(true, liveSession ? "LIVE" : "REPLAY"));
stageExit.addEventListener("click", () => setStageMode(false));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && stageMode) {
    setStageMode(false);
    stageExit.focus();
  }
});

async function api(path, payload) {
  const response = await fetch(base + path, payload ? {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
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
  const people = scene.floors.map(floor => floor.crowd.zones.reduce((sum, zone) => sum + zone.count, 0));
  byId("scene-facts").textContent = `${scene.meta.name} · 一楼 ${people[0]} 人 · 二楼 ${people[1]} 人 · 楼梯 ${scene.stair.width_m} m`;
}

function showSource() {
  const label = byId("run-source");
  label.textContent = "STDDN / ONNX";
  label.dataset.source = "stddn";
  byId("replay-source").textContent = "ONNX 仿真轨迹 · 密度热力";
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
  if (stageMode && tab !== "view") setStageMode(false);
  if (tab !== "compare" && comparisonPlayback) closePairedComparison();
  if (workspace.dataset.activeTab !== tab) {
    workspace.dataset.activeTab = tab;
    byId("history").open = tab !== "edit";
  }
  for (const button of tabs) {
    const active = button.dataset.tab === tab;
    button.setAttribute("aria-pressed", String(active));
    byId(button.dataset.tab).hidden = !active;
  }
}

function stopPairedPlayback() {
  cancelAnimationFrame(comparisonPlayback.animation);
  comparisonPlayback.animation = undefined;
  pairedPlay.textContent = "播放";
}

function closePairedComparison(restoreFocus = false) {
  stopPairedPlayback();
  clearTimeout(comparisonPlayback.timeout);
  const trigger = comparisonPlayback.trigger;
  compareHosts.forEach((host) => host.replaceChildren());
  comparisonPlayback = undefined;
  paired.hidden = true;
  byId("candidates").hidden = false;
  delete workspace.dataset.paired;
  if (restoreFocus) trigger.focus();
}

function drawPairedTime(time) {
  const {plans, densityMax} = comparisonPlayback;
  pairedTimeline.value = time;
  byId("paired-time").textContent = `${time.toFixed(2)} s`;
  plans.forEach((plan) => plan.drawAt(time, densityMax));
}

function openPairedComparison(candidate, trigger) {
  comparisonPlayback = {trigger, frames: [], plans: []};
  paired.hidden = false;
  byId("candidates").hidden = true;
  workspace.dataset.paired = "true";
  byId("paired-candidate-name").textContent = `候选 ${candidate}`;
  const message = byId("paired-status");
  message.hidden = false;
  message.textContent = "正在加载两套轨迹…";
  byId("paired-scale").hidden = true;
  byId("paired-time").textContent = "0.00 s";
  pairedTimeline.value = 0;
  pairedTimeline.disabled = pairedPlay.disabled = true;
  comparisonPlayback.frames = compareHosts.map((host, i) => {
    const view = i === 0 ? "baseline" : candidate;
    const frame = document.createElement("iframe");
    frame.title = i === 0 ? "基准俯视图" : `候选 ${candidate} 俯视图`;
    frame.addEventListener("load", () => applyFrameTheme(frame, "ct-viewer"));
    frame.src = `/viewer/index.html?${new URLSearchParams({run: currentRun.run_id, view, paired: "1"})}`;
    host.replaceChildren(frame);
    return frame;
  });
  comparisonPlayback.timeout = setTimeout(() => {
    message.textContent = "同屏对比加载超时。可以返回候选方案后重试。";
  }, 12000);
  byId("paired-title").focus();
}

window.addEventListener("message", (event) => {
  if (event.origin !== location.origin || !comparisonPlayback) return;
  const {frames, plans, timeout} = comparisonPlayback;
  const index = frames.findIndex((frame) => frame.contentWindow === event.source);
  if (index < 0) return;
  const message = byId("paired-status");
  if (event.data?.type === "crowdturb:pair-error") {
    clearTimeout(timeout);
    message.textContent = "有一张俯视图加载失败。可以返回候选方案后重试。";
    return;
  }
  if (event.data?.type !== "crowdturb:pair-ready") return;
  plans[index] = frames[index].contentWindow.crowdTurbPairedPlan;
  if (!plans[0] || !plans[1]) return;
  clearTimeout(timeout);
  const start = Math.max(...plans.map((plan) => plan.start));
  const end = Math.min(...plans.map((plan) => plan.end));
  if (end < start) {
    message.textContent = "基准和候选没有共同的播放时段。";
    return;
  }
  const densityMax = Math.max(...plans.map((plan) => plan.densityMax));
  comparisonPlayback.densityMax = densityMax;
  byId("paired-density").textContent = `0–${formatNumber(densityMax)} 人/m²`;
  byId("paired-scale").hidden = false;
  pairedTimeline.min = start;
  pairedTimeline.max = end;
  pairedTimeline.disabled = pairedPlay.disabled = end === start;
  message.hidden = true;
  drawPairedTime(start);
});

byId("paired-close").addEventListener("click", () => closePairedComparison(true));
pairedTimeline.addEventListener("input", () => {
  stopPairedPlayback();
  drawPairedTime(Number(pairedTimeline.value));
});
pairedPlay.addEventListener("click", () => {
  if (comparisonPlayback.animation !== undefined) {
    stopPairedPlayback();
    return;
  }
  const end = Number(pairedTimeline.max);
  const from = Number(pairedTimeline.value) >= end ? Number(pairedTimeline.min) : Number(pairedTimeline.value);
  const start = performance.now();
  pairedPlay.textContent = "暂停";
  function tick(now) {
    const time = Math.min(end, from + (now - start) / 1000);
    drawPairedTime(time);
    if (time === end) stopPairedPlayback();
    else comparisonPlayback.animation = requestAnimationFrame(tick);
  }
  comparisonPlayback.animation = requestAnimationFrame(tick);
});

function selectView(view, preservePose = true) {
  if (preservePose) replayPose = viewer.contentWindow?.crowdTurbViewState?.() ?? replayPose;
  choice.value = view;
  showTab("view");
  const params = new URLSearchParams({run: currentRun.run_id, view});
  if (replayPose) params.set("pose", JSON.stringify(replayPose));
  viewer.src = `/viewer/index.html?${params}`;
}

const formatNumber = (value) => typeof value === "number" ? Number(value.toPrecision(6)) : value ?? "—";
const locationLabel = (point) => `(${point.map(formatNumber).join(", ")})`;

function metricTile(key, metric, delta) {
  const item = document.createElement("div");
  item.className = "metric";
  const label = document.createElement("span");
  label.className = "metric-label";
  label.textContent = metricNames[key] || key;
  const value = document.createElement("strong");
  value.className = "metric-value";
  value.textContent = formatNumber(metric.value);
  const unit = document.createElement("span");
  unit.className = "metric-unit";
  unit.textContent = units[metric.unit] || metric.unit;
  value.append(" ", unit);
  item.append(label, value);
  if (typeof delta === "number") {
    const change = document.createElement("span");
    change.className = "metric-delta";
    change.textContent = `${delta > 0 ? "+" : ""}${formatNumber(delta)}`;
    if (delta !== 0) {
      const improved = key === "exited_people" ? delta > 0 : delta < 0;
      change.dataset.trend = improved ? "better" : "worse";
    }
    item.append(change);
  }
  return item;
}

function changeLabel(change) {
  if (change.stair_width_m) return `楼梯宽 ${change.stair_width_m} m`;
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
      highlight.textContent = run.source === "stddn" ? "指标推荐" : "示例推荐";
      title.append(highlight);
    }
    const changes = document.createElement("p");
    changes.className = "candidate-change";
    changes.textContent = candidate.changes.map(changeLabel).join(" / ");
    content.append(title, changes);
    item.append(content);
    if (candidate.metrics) {
      const values = document.createElement("div");
      values.className = "metrics candidate-metrics";
      values.append(...Object.entries(candidate.metrics).map(([key, metric]) => {
        const baseline = report.baseline_metrics[key]?.value;
        const delta = candidate.deltas?.[key] ?? (
          typeof baseline === "number" && typeof metric.value === "number" ? metric.value - baseline : null
        );
        return metricTile(key, metric, delta);
      }));
      content.append(values);
    }
    if (candidate.reasons.length) {
      const reasons = document.createElement("p");
      reasons.textContent = candidate.reasons.join(" · ");
      content.append(reasons);
    }
    if (run.views.includes(candidate.candidate_id)) {
      const actions = document.createElement("div");
      actions.className = "candidate-actions";
      const button = document.createElement("button");
      button.textContent = "回放此方案";
      button.addEventListener("click", () => selectView(candidate.candidate_id));
      const compare = document.createElement("button");
      compare.textContent = "同屏对比";
      compare.addEventListener("click", () => openPairedComparison(candidate.candidate_id, compare));
      actions.append(compare, button);
      item.append(actions);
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
  setStageMode(false);
  viewTab.textContent = "人流与热点";
  viewer.title = "B 三维回放与热力";
  byId("replay-choice").hidden = false;
  currentRun = run;
  replayPose = undefined;
  showSource();
  showScene(currentScene);
  for (const button of tabs) button.disabled = false;
  const report = run.comparison;
  const recommended = report.candidates.find((candidate) => candidate.candidate_id === report.recommendation);
  status("ONNX 评估完成", recommended
    ? `指标推荐 ${recommended.candidate_id} · 共 ${report.candidates.length} 个候选`
    : `保留基准 · 共 ${report.candidates.length} 个候选`);
  workbenchSound.success();
  const revision = byId("revision");
  revision.hidden = false;
  revision.textContent = `场景版本 ${run.scene_revision} · 输入指纹 ${run.input_hash.slice(0, 12)}`;
  byId("comparison-note").textContent = `共 ${report.candidates.length} 个候选 · 指标差值相对基准`;

  byId("metric-panel").hidden = false;
  byId("metrics").replaceChildren(...Object.entries(report.baseline_metrics).map(([key, metric]) => metricTile(key, metric)));
  filter.value = "all";
  showCandidates(run);
  choice.replaceChildren(...run.views.map((view) => new Option(view === "baseline" ? "基准" : view, view)));
  selectView("baseline", false);
}

async function refreshHistory() {
  const {runs} = await api("/runs");
  byId("history-empty").hidden = runs.length > 0;
  byId("runs").replaceChildren(...runs.slice(0, 8).map((run) => {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = `${location.pathname}?run=${encodeURIComponent(run.run_id)}`;
    const summary = document.createElement("span");
    summary.className = "history-summary";
    const name = document.createElement("strong");
    name.textContent = run.scene_name;
    const label = document.createElement("span");
    label.className = "history-state";
    label.dataset.state = run.status;
    label.textContent = runLabels[run.status];
    summary.append(name, label);
    if (run.run_id === activeRunId) link.setAttribute("aria-current", "page");
    const time = document.createElement("time");
    time.dateTime = run.created_at;
    time.textContent = new Date(run.created_at).toLocaleTimeString("zh-CN", {hour: "2-digit", minute: "2-digit"});
    link.append(summary, time);
    item.append(link);
    return item;
  }));
}

function setBusy(value) {
  busy = value;
  const activeEditors = [editor, upperEditor];
  runButton.disabled = busy || activeEditors.some(frame => !readyEditors.has(frame));
  liveButton.disabled = runButton.disabled;
  applyButton.disabled = liveButton.disabled || !liveSession;
  for (const frame of activeEditors) frame.inert = busy;
  byId("building-controls").inert = busy;
}

function updateEditingFloor() {
  const upper = editingFloor.value === "1";
  byId("building-controls").hidden = false;
  editor.hidden = upper;
  upperEditor.hidden = !upper;
  setBusy(busy);
}

function loadEditors() {
  const stair = currentScene.stair ?? buildingTemplate?.stair;
  if (stair) {
    for (const key of stairKeys) byId(`stair-${key}`).value = stair[key];
  }
  for (const frame of readyEditors) {
    const scene = frame === editor ? currentScene.floors[0] : currentScene.floors[1];
    frame.contentWindow.postMessage({type: "crowdturb:load-scene", scene}, location.origin);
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
  setStageMode(false);
  showSource();
  byId("metric-panel").hidden = true;
  byId("revision").hidden = false;
  byId("revision").textContent = run.run_id;
  for (const button of tabs) button.disabled = button.dataset.tab !== "edit";
  showTab("edit");
  viewer.removeAttribute("src");
  if (run.status === "failed") {
    status("评估失败", run.error?.message || "没有可用结果，请检查场景后重试。", "error");
    workbenchSound.error();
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
  stageClock.textContent = `T+${frame.time_s.toFixed(2)} s`;
}

function openLive(session) {
  liveSession = session;
  liveRunning = true;
  activeRunId = null;
  currentRun = null;
  currentScene = session.scene;
  showScene(currentScene);
  loadEditors();
  showSource();
  byId("replay-choice").hidden = true;
  byId("replay-source").textContent = "STDDN 实时帧 · 密度热力";
  byId("live-controls").hidden = false;
  byId("live-metrics").hidden = false;
  byId("live-rate-upper").hidden = false;
  byId("live-stair-metric").hidden = false;
  byId("live-crossings-metric").hidden = false;
  byId("rate-name-0").textContent = "一楼入场";
  byId("live-reset").disabled = true;
  liveToggle.disabled = false;
  liveToggle.textContent = "暂停";
  workbenchSound.live();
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
  setStageMode(true, "LIVE");
  history.replaceState({}, "", `${location.pathname}?live=${encodeURIComponent(session.live_id)}`);
}

function closeLiveView() {
  liveSession = null;
  applyButton.hidden = true;
  byId("live-controls").hidden = true;
  byId("live-metrics").hidden = true;
  liveToggle.disabled = true;
  liveButton.textContent = "开始实时仿真";
  setStageMode(false);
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
  if (event.data?.type === "crowdturb:sound") {
    workbenchSound.play(event.data.kind);
    return;
  }
  if (liveSession && event.source === viewer.contentWindow && event.data?.live_id === liveSession.live_id) {
    const data = event.data;
    if (data.type === "crowdturb:live-frame") {
      liveSession.version = data.version;
      liveSession.rates = data.rates;
      drawLiveMetrics(data.frame);
      for (const input of rateInputs) input.disabled = false;
      byId("live-reset").disabled = false;
      liveToggle.disabled = false;
      liveToggle.textContent = data.running ? "暂停" : "继续";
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
    const scene = frame === editor ? currentScene.floors[0] : currentScene.floors[1];
    frame.contentWindow.postMessage({type: "crowdturb:load-scene", scene}, location.origin);
    setBusy(busy);
    if (!activeRunId && !liveSession && byId("status-title").textContent === "可编辑场景") {
      status("可编辑布局", "修改出口或展台后，可评估布局并比较拥堵指标。");
    }
    return;
  }
  if (event.data?.type === "crowdturb:scene") draftRequests.get(frame)?.(event.data.scene);
});

async function editedScene() {
  if (!buildingTemplate) throw new Error("双层场景需要配置 STDDN 权重。");
  const [lower, upper] = await Promise.all([editor, upperEditor].map(requestDraft));
  const stair = Object.fromEntries(stairKeys.map(key => [key, byId(`stair-${key}`).valueAsNumber]));
  if (Object.values(stair).some(value => !Number.isFinite(value))) throw new Error("请填写四项楼梯参数。");
  return {version: buildingTemplate.version, meta: buildingTemplate.meta, floors: [lower, upper], stair};
}

const cityPhases = {
  street: ["街头视角", "第一视角 / 城市街道"],
  rise: ["镜头脱离", "第三人称 / 正在拉升"],
  city: ["城市总览", "四个功能区已就位"],
};

function showCityPhase(phase) {
  const [title, note] = cityPhases[phase] || cityPhases.city;
  cityTransition.dataset.phase = phase;
  cityTransitionTitle.textContent = title;
  cityTransitionNote.textContent = note;
}

async function openCityHome(animateEnter = false) {
  if (cityBusy) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) animateEnter = false;
  if (liveSession) closeLiveView();
  cityHome.hidden = false;
  document.body.classList.add("city-home");
  document.body.classList.remove("city-ready");
  cityHomeButton.hidden = true;
  cityTransition.classList.remove("is-done");
  try {
    if (!city) {
      city = createCity(cityCanvas, { onSelect: enterDistrict, markerLayer: cityMarkers });
    }
    city.setActive(true);
    if (animateEnter) {
      document.body.classList.add("city-transitioning");
      cityTransition.hidden = false;
      document.documentElement.classList.remove("entry-pending");
      showCityPhase("street");
      await city.startEnterTransition(showCityPhase);
      cityTransition.classList.add("is-done");
      await new Promise((resolve) => window.setTimeout(resolve, 560));
      cityTransition.hidden = true;
      document.body.classList.remove("city-transitioning");
    } else {
      city.reset();
      cityTransition.hidden = true;
      document.body.classList.remove("city-transitioning");
      document.documentElement.classList.remove("entry-pending");
    }
    cityHome.classList.remove("is-fallback");
    document.body.classList.add("city-ready");
  } catch (error) {
    document.documentElement.classList.remove("entry-pending");
    cityHome.classList.add("is-fallback");
    status("城市视图不可用", error.message || "WebGL 初始化失败，请直接进入布局。", "error");
    workbenchSound.error();
  }
  await refreshHistory().catch(() => {});
}

async function enterDistrict(id) {
  if (!city || cityBusy) return;
  cityBusy = true;
  try {
    await city.focusDistrict(id);
  } catch {
    // Keep the district usable even if the camera animation is interrupted.
  }
  if (id === "live") {
    showTab("view");
  } else if (id === "compare") {
    showTab("compare");
    byId("history").open = true;
    status("方案比较", currentRun ? "选择候选或同屏对比。" : "先评估一个布局，或从运行记录打开一次结果。");
  } else if (id === "archive") {
    showTab("edit");
    byId("history").open = true;
    status("运行记录", "最近的双层运行保存在右侧记录中。");
  } else {
    showTab("edit");
    status("布局编辑", "修改楼梯或楼层后，评估当前布局。");
  }
  cityHomeButton.hidden = false;
  document.body.classList.remove("city-home");
  cityHome.classList.add("is-leaving");
  await new Promise((resolve) => window.setTimeout(resolve, 430));
  cityHome.hidden = true;
  cityHome.classList.remove("is-leaving");
  document.body.classList.remove("city-ready");
  city.setActive(false);
  cityBusy = false;
  if (id === "live") await startOrApplyLive(false);
}

cityHome.addEventListener("click", (event) => {
  const target = event.target.closest("[data-district]");
  if (target) enterDistrict(target.dataset.district);
});
cityHomeButton.addEventListener("click", () => openCityHome(false));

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
    workbenchSound.error();
    showTab("edit");
  } finally {
    setBusy(false);
  }
}

async function evaluateLayout() {
  setBusy(true);
  showSource();
  status("正在评估", "正在校验双层场景、生成楼梯宽度候选并聚合 STDDN 轨迹。", "running");
  try {
    const scene = await editedScene();
    const {run} = await api("/runs", {scene});
    closeLiveView();
    currentScene = scene;
    history.replaceState({}, "", `${location.pathname}?run=${encodeURIComponent(run.run_id)}`);
    await followRun(run);
  } catch (error) {
    status("无法读取评估状态", error.message, "error");
    workbenchSound.error();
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
liveToggle.addEventListener("click", () => {
  if (liveSession) sendLiveControls({running: !liveRunning});
});
for (const [index, input] of rateInputs.entries()) {
  input.addEventListener("input", () => showRate(index, input.valueAsNumber));
  input.addEventListener("change", () => {
    if (liveSession) sendLiveControls({rates: rateInputs.map(item => item.valueAsNumber)});
  });
}
editingFloor.addEventListener("change", updateEditingFloor);

async function start() {
  const params = new URLSearchParams(location.search);
  const saved = params.get("run");
  const configuration = await api("/scene");
  buildingTemplate = configuration.building;
  if (!buildingTemplate?.floors) throw new Error("服务没有返回双层场景。");
  const data = saved ? await api(`/runs/${encodeURIComponent(saved)}`) : configuration;
  currentScene = saved ? data.scene : buildingTemplate;
  if (!currentScene?.meta || !currentScene.floors) currentScene = buildingTemplate;
  showSource();
  showScene(currentScene);
  activeRunId = data.run?.run_id;
  loadEditors();
  editor.src = "/editor/index.html";
  upperEditor.src = "/editor/index.html";
  if (!params.get("run") && !params.get("live")) {
    await openCityHome(params.get("enter") === "1");
    return;
  }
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

start().catch((error) => {
  status("工作台加载失败", error.message, "error");
  workbenchSound.error();
});
