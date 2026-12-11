"use strict";

import { requestLiveWorkbench, loadWorkbenchView } from "./workbench-api.js";
import { timingComparison } from "./trajectory-timing.js";
import { installFloorplans } from "./workbench-floorplans.js";
import { installSceneFiles } from "./workbench-files.js";
import { showOptimization, readOptimization } from "./workbench-optimization.js";
import { createCity } from "./workbench-city.js";
import { bindSoundToggle, installTactileFeedback, workbenchSound } from "./workbench-sound.js";

const byId = (id) => document.getElementById(id);
const base = "/api/workbench";
const editor = byId("editor");
const upperEditor = byId("editor-upper");
const editingFloor = byId("editing-floor");
const stairKeys = ["x_m", "lower_y_m", "upper_y_m", "width_m"];
const draftRequests = new Map();
const sceneLoads = new Map();
let comparisonTiming = {run: null, values: new Map()};

function timingFor(view) {
  return comparisonTiming.run === currentRun ? comparisonTiming.values.get(view) : undefined;
}

async function loadComparisonTiming(run) {
  comparisonTiming = {run, values: new Map()};
  const state = comparisonTiming;
  const ids = ["baseline", ...run.comparison.candidates.filter(c => c.metrics && run.views.includes(c.candidate_id)).map(c => c.candidate_id)];
  await Promise.all(ids.map(async id => {
    try {
      state.values.set(id, (await loadWorkbenchView(run.run_id, id)).timing);
    } catch {
      state.values.set(id, {status: "unavailable", completion_s: null, label: "完成时间不可用"});
    }
  }));
  if (currentRun === run && comparisonTiming === state) showCandidates(run);
}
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
const viewLiveButton = byId("view-live-start");
const stageEmpty = byId("stage-empty");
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
let baselineStair;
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
  stageModeLabel.textContent = kind === "LIVE" ? "实时" : "回放";
  if (value) {
    stageClock.textContent = kind === "LIVE" ? "T+00:00.00" : `时长 ${evaluationSeconds().toFixed(2)} s`;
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
  const headingStatus = byId("heading-status");
  headingStatus.textContent = title;
  headingStatus.dataset.state = state;
}

function evaluationSeconds() {
  const range = currentRun?.comparison?.time_range_s;
  return range ? range[1] - range[0] : (currentScene?.floors?.[0]?.params?.T ?? 60);
}

function showScene(scene) {
  const people = scene.floors.map(floor => floor.crowd.zones.reduce((sum, zone) => sum + zone.count, 0));
  byId("scene-facts").textContent = `初始 一楼 ${people[0]} 人 · 二楼 ${people[1]} 人 · 楼梯 ${scene.stair.width_m} m · ${scene.floors[0].params.T}s`;
  updateCityStatus(people);
}

function updateCityStatus(people) {
  if (people) {
    const total = people.reduce((sum, count) => sum + count, 0);
    const facts = byId("city-scene-facts");
    if (facts) facts.textContent = `初始 ${total} 人 / ${evaluationSeconds()} s`;
    const layout = byId("city-layout-state");
    if (layout) layout.textContent = "可编辑";
  }
  const latest = archiveRuns.find((run) => run.status === "succeeded");
  const stage = byId("city-stage-state");
  if (stage) stage.textContent = latest ? "回放就绪" : "待评估";
  const compare = byId("city-compare-state");
  if (compare) compare.textContent = latest ? archiveStatus(latest).label : "无候选";
  const archive = byId("city-archive-state");
  if (archive) archive.textContent = archiveRuns.length ? `${archiveRuns.length} 条记录` : "暂无记录";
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

const sceneModes = {
  edit: "布局",
  view: "舞台",
  compare: "比较",
  archive: "记录",
};
const pageTitles = {
  edit: "布局编辑",
  view: "人流舞台",
  compare: "方案比较",
  archive: "运行记录",
};

function showTab(tab) {
  if (stageMode && tab !== "view") setStageMode(false);
  if (tab !== "compare" && comparisonPlayback) closePairedComparison();
  workspace.dataset.activeTab = tab;
  document.body.dataset.tab = tab;
  byId("scene-mode").textContent = sceneModes[tab] || sceneModes.edit;
  byId("page-title").textContent = pageTitles[tab] || pageTitles.edit;
  for (const panel of ["edit", "view", "compare", "archive"]) {
    byId(panel).hidden = panel !== tab;
  }
  if (tab === "archive") {
    status("运行记录", "选择一条运行查看来源、版本与回放入口。");
    refreshHistory().catch(() => {});
  } else if (tab === "compare" && currentRun) {
    status("方案比较", "候选与基准共享初始人员、时长和模型；差值只在同条件下有意义。");
  } else if (tab === "view" && liveSession) {
    status("实时仿真运行中", "已连接实时帧流；可暂停、调整入场率或应用当前布局。");
  } else if (tab === "view" && currentRun) {
    status(currentRun.status === "succeeded" ? "ONNX 评估完成" : (runLabels[currentRun.status] || "回放就绪"), "拖动时间轴检查轨迹、密度与热点。");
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
  byId("page-title").textContent = "方案比较";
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
  byId("page-title").textContent = "同屏对比";
  paired.hidden = false;
  byId("candidates").hidden = true;
  workspace.dataset.paired = "true";
  byId("paired-candidate-name").textContent = "候选 B";
  const report = currentRun?.comparison;
  const item = report?.candidates.find((entry) => entry.candidate_id === candidate);
  byId("paired-candidate-change").textContent = item?.changes?.map(changeLabel).join(" / ") || "";
  const baseWidth = Number(currentScene?.stair?.width_m) || 2;
  const candidateWidth = Number(item?.changes?.find((change) => change.stair_width_m)?.stair_width_m) || baseWidth;
  const isStair = item?.changes?.some(change => change.stair_width_m);
  const changeHost = byId("paired-change");
  const planA = document.createElement("span");
  planA.className = "paired-change-plan";
  planA.innerHTML = `A 基准 · 楼梯 <strong>${baseWidth.toFixed(1)} m</strong>`;
  const arrow = document.createElement("i");
  arrow.textContent = "→";
  const planB = document.createElement("span");
  planB.className = "paired-change-plan";
  planB.innerHTML = `B 候选 · 楼梯 <strong>${candidateWidth.toFixed(1)} m</strong>`;
  const delta = document.createElement("em");
  delta.textContent = `宽度 ${candidateWidth >= baseWidth ? "+" : ""}${(candidateWidth - baseWidth).toFixed(1)} m`;
  changeHost.replaceChildren(planA, arrow, planB, delta);
  const zoomHost = byId("paired-zoom");
  zoomHost.replaceChildren(...[["A 基准", baseWidth, "base"], ["B 候选", candidateWidth, "candidate"]].map(([label, width, tone]) => {
    const figure = document.createElement("figure");
    figure.className = `paired-zoom-plan paired-zoom-plan--${tone}`;
    figure.innerHTML = stairSectionSvg(width);
    const caption = document.createElement("figcaption");
    caption.textContent = `${label} · 楼梯 ${width.toFixed(1)} m`;
    figure.append(caption);
    return figure;
  }));
  const zoomNote = document.createElement("p");
  zoomNote.className = "paired-zoom-note";
  zoomNote.textContent = "同一位置、同一初始人群，只把楼梯宽度加宽。";
  const zoomDelta = document.createElement("em");
  zoomDelta.className = "paired-zoom-delta";
  zoomDelta.textContent = `宽度 ${candidateWidth >= baseWidth ? "+" : ""}${(candidateWidth - baseWidth).toFixed(1)} m`;
  zoomHost.append(zoomNote, zoomDelta);
  if (!isStair) {
    planA.textContent = "A 基准布局";
    planB.textContent = "B " + (item?.changes?.map(changeLabel).join(" / ") || "候选布局");
    delta.textContent = "其余条件保持一致";
    zoomHost.hidden = true;
  } else zoomHost.hidden = false;
  const deltaHost = byId("paired-delta");
  const deltaItems = [["结论", item?.status === "unchanged" ? "未检出差异" : (candidateStatus[item?.status] || item?.status || "持平")]];
  if (item?.changes?.length) deltaItems.push(["几何", item.changes.map(changeLabel).join(" / ")]);
  const initial = (report?.baseline_metrics?.exited_people?.value || 0) + (report?.baseline_metrics?.remaining_at_end?.value || 0);
  deltaItems.push(["样本", `${formatNumber(initial)} 人 · ${evaluationSeconds()} s`]);
  deltaHost.replaceChildren(...deltaItems.map(([label, value]) => {
    const span = document.createElement("span");
    const strong = document.createElement("strong");
    strong.textContent = value;
    span.append(`${label} `, strong);
    return span;
  }));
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
    frame.src = `/viewer/index.html?${new URLSearchParams({run: currentRun.run_id, view, paired: "1", overview: isStair ? "0" : "1"})}`;
    host.replaceChildren(frame);
    return frame;
  });
  comparisonPlayback.timeout = setTimeout(() => {
    message.textContent = "同屏对比加载超时。可以返回候选方案后重试。";
  }, 12000);
  byId("paired-title").focus();
  const fullPage = document.createElement("a");
  fullPage.textContent = "打开整页对比";
  fullPage.href = `/viewer/index.html?${new URLSearchParams({run: currentRun.run_id, cmp: `baseline,${candidate}`})}`;
  fullPage.target = "_blank";
  fullPage.rel = "noopener";
  byId("paired-delta").append(fullPage);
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
  const focusTimes = plans.map((plan) => Number.isFinite(plan.focusTime) ? plan.focusTime : start);
  const probe = Math.min(end, Math.max(start, Math.max(...focusTimes)));
  drawPairedTime(probe);
});

byId("paired-close").addEventListener("click", () => closePairedComparison(true));
byId("paired-city").addEventListener("click", () => openCityHome(false));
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

function metricTile(key, metric, delta, baseline) {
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
  if (typeof baseline === "number") {
    const base = document.createElement("span");
    base.className = "metric-base";
    base.textContent = `基准 ${formatNumber(baseline)}`;
    item.append(base);
  }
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
  if (change.stair_width_m) return `楼梯宽 ${Number(change.stair_width_m).toFixed(1)} m`;
  const prefix = Number.isInteger(change.floor_index) ? `${change.floor_index + 1}F · ` : "";
  if (change.exit_id) return `${prefix}出口 ${change.exit_id} 宽 ${change.width} m`;
  if (change.passage_id) return `${prefix}通道 ${change.passage_id} 宽 ${change.width} m`;
  if (change.facility_id) return `${prefix}设施 ${change.facility_id} ${change.center ? `中心 (${change.center.join(", ")}) m` : `${change.rotation_deg}°`}`;
  return "布局变化";
}

function stairPlanSvg(width) {
  const w = 28 + width * 18;
  const left = (120 - w) / 2;
  const right = left + w;
  const lines = [];
  for (let y = 28; y < 74; y += 10) {
    lines.push(`<line x1="${left + 3}" y1="${y}" x2="${right - 3}" y2="${y}"/>`);
  }
  return `<svg viewBox="0 0 120 96" role="img" aria-label="楼梯宽度 ${width.toFixed(1)} 米">
    <rect x="${left}" y="20" width="${w}" height="58" rx="1"/>
    <g>${lines.join("")}</g>
    <line x1="${left}" y1="86" x2="${right}" y2="86"/>
    <line x1="${left}" y1="82" x2="${left}" y2="90"/>
    <line x1="${right}" y1="82" x2="${right}" y2="90"/>
    <text x="60" y="12" text-anchor="middle">${width.toFixed(1)} m</text>
  </svg>`;
}

function stairSectionSvg(width) {
  const w = 46 + width * 34;
  const left = (180 - w) / 2;
  const right = left + w;
  const lines = [];
  for (let y = 40; y < 112; y += 11) {
    lines.push(`<line x1="${left + 4}" y1="${y}" x2="${right - 4}" y2="${y}"/>`);
  }
  return `<svg viewBox="0 0 180 154" role="img" aria-label="楼梯宽度 ${width.toFixed(1)} 米">
    <rect x="${left}" y="26" width="${w}" height="90" rx="1"/>
    <g>${lines.join("")}</g>
    <line x1="${left}" y1="136" x2="${right}" y2="136"/>
    <line x1="${left}" y1="131" x2="${left}" y2="141"/>
    <line x1="${right}" y1="131" x2="${right}" y2="141"/>
    <text x="90" y="16" text-anchor="middle">${width.toFixed(1)} m</text>
  </svg>`;
}

function showComparisonVerdict(report) {
  const host = byId("comparison-verdict");
  const candidate = report.candidates.find((entry) => entry.candidate_id === report.recommendation) || report.candidates.find(entry => entry.metrics) || report.candidates[0];
  if (!candidate) {
    host.replaceChildren();
    return;
  }
  const status = candidateStatus[candidate.status] || candidate.status || "持平";
  const verdict = document.createElement("div");
  verdict.className = "verdict-word";
  verdict.dataset.state = candidate.status;
  verdict.textContent = candidate.status === "unchanged" ? "未检出差异" : status;
  const copy = document.createElement("div");
  copy.className = "verdict-copy";
  const kicker = document.createElement("p");
  kicker.className = "eyebrow";
  kicker.textContent = "结论";
  const headline = document.createElement("strong");
  headline.textContent = candidate.status === "unchanged" ? "与基准结果相同" : `相对基准：${status}`;
  const note = document.createElement("p");
  const initial = (report.baseline_metrics.exited_people?.value || 0) + (report.baseline_metrics.remaining_at_end?.value || 0);
  note.textContent = candidate.status === "unchanged"
    ? `${formatNumber(initial)} 人同条件对照，当前指标未检出差异；不代表全部人员已离场。`
    : `${formatNumber(initial)} 人同条件对照；未评价、失败和不可比较方案不进入推荐。`;
  if (candidate.metrics) {
    const timing = timingComparison(timingFor("baseline"), timingFor(candidate.candidate_id), report.baseline_metrics, candidate.metrics);
    note.textContent += ` ${timingFor(candidate.candidate_id) ? timing.note : "全部离场时间正在读取；当前排名依据残留人数和拥堵量。"}`;
  }
  copy.append(kicker, headline, note);
  const sample = document.createElement("div");
  sample.className = "verdict-sample";
  sample.innerHTML = `<span>样本</span><strong>${formatNumber(initial)} 人</strong><span>时长</span><strong>${evaluationSeconds()} s</strong>`;
  host.replaceChildren(verdict, copy, sample);
}

function showComparisonDeltas(report) {
  const host = byId("comparison-deltas");
  const candidate = report.candidates.find((entry) => entry.candidate_id === report.recommendation) || report.candidates.find(entry => entry.metrics) || report.candidates[0];
  if (!candidate) {
    host.replaceChildren();
    return;
  }
  const heading = document.createElement("div");
  heading.className = "delta-heading";
  const title = document.createElement("p");
  title.className = "eyebrow";
  title.textContent = "指标证据";
  const note = document.createElement("span");
  note.textContent = `同初始人员、同时长、同模型 · ${(candidate.changes || []).map(changeLabel).join(" / ")}`;
  heading.append(title, note);
  const table = document.createElement("div");
  table.className = "delta-table";
  table.setAttribute("role", "table");
  table.setAttribute("aria-label", "基准与候选指标对照");
  const head = document.createElement("div");
  head.className = "delta-row delta-row--head";
  head.setAttribute("role", "row");
  for (const label of ["指标", "基准 A", "候选 B", "差值"]) {
    const cell = document.createElement("span");
    cell.setAttribute("role", "columnheader");
    cell.textContent = label;
    head.append(cell);
  }
  table.append(head);
  for (const [key, metric] of Object.entries(candidate.metrics || {})) {
    const base = report.baseline_metrics[key]?.value;
    if (typeof base !== "number" || typeof metric.value !== "number") continue;
    const delta = metric.value - base;
    const row = document.createElement("div");
    row.className = "delta-row";
    row.setAttribute("role", "row");
    const label = document.createElement("span");
    label.className = "delta-label";
    const unit = units[metric.unit] || metric.unit;
    label.textContent = `${metricNames[key] || key}（${unit}）`;
    const baseValue = document.createElement("span");
    baseValue.className = "delta-number";
    baseValue.textContent = formatNumber(base);
    const candidateValue = document.createElement("span");
    candidateValue.className = "delta-number";
    candidateValue.textContent = formatNumber(metric.value);
    const diff = document.createElement("span");
    diff.className = "delta-number delta-diff";
    diff.dataset.trend = delta === 0 ? "same" : (key === "exited_people" ? (delta > 0 ? "better" : "worse") : (delta < 0 ? "better" : "worse"));
    diff.textContent = delta === 0 ? "0" : `${delta > 0 ? "+" : ""}${formatNumber(delta)}`;
    for (const cell of [label, baseValue, candidateValue, diff]) {
      cell.setAttribute("role", "cell");
      row.append(cell);
    }
    row.title = unit;
    table.append(row);
  }
  const footnote = document.createElement("p");
  footnote.className = "delta-footnote";
  if (candidate.metrics) {
    const baselineTiming = timingFor("baseline");
    const candidateTiming = timingFor(candidate.candidate_id);
    const timing = timingComparison(baselineTiming, candidateTiming, report.baseline_metrics, candidate.metrics);
    const row = document.createElement("div");
    row.className = "delta-row completion-row";
    row.setAttribute("role", "row");
    for (const [index, value] of ["全部离场时间（s）", baselineTiming?.label || "读取中…", candidateTiming?.label || "读取中…",
      timing.delta_s === null ? "—" : `${timing.delta_s > 0 ? "+" : ""}${timing.delta_s.toFixed(2)}`].entries()) {
      const cell = document.createElement("span");
      cell.setAttribute("role", "cell");
      cell.className = index ? "delta-number" : "delta-label";
      if (index === 3 && timing.delta_s !== null) {
        cell.classList.add("delta-diff");
        cell.dataset.trend = timing.delta_s > 0 ? "worse" : timing.delta_s < 0 ? "better" : "same";
      }
      cell.textContent = value;
      row.append(cell);
    }
    table.append(row);
  }
  footnote.textContent = "指标由 STDDN 轨迹聚合；全部离场时间取最后一条显式退出事件，仅补充展示，不参与当前排名。";
  host.replaceChildren(heading, table, footnote);
}

function showCandidates(run) {
  const report = run.comparison;
  showOptimization(currentScene, report.policy);
  showComparisonVerdict(report);
  showComparisonDeltas(report);
  const filterLabel = filter.closest("label");
  if (filterLabel) filterLabel.hidden = report.candidates.length <= 1;
  const match = filter.value === "attention"
    ? (candidate) => attentionStatuses.has(candidate.status)
    : (candidate) => filter.value === "all" || candidate.status === filter.value;
  const nodes = report.candidates.filter(match).map((candidate) => {
    const item = document.createElement("li");
    item.className = "candidate";
    const recommended = candidate.candidate_id === report.recommendation;
    item.classList.toggle("is-recommended", recommended);
    const content = document.createElement("div");
    content.className = "candidate-copy";
    const title = document.createElement("div");
    title.className = "candidate-title";
    const name = document.createElement("strong");
    name.textContent = candidate.changes.map(changeLabel).join(" / ") || candidate.candidate_id;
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
    const stairChange = candidate.changes.find((change) => change.stair_width_m);
    const baseWidth = Number(currentScene?.stair?.width_m) || 2;
    const candidateWidth = Number(stairChange?.stair_width_m) || baseWidth;
    const changes = document.createElement("p");
    changes.className = "candidate-change";
    changes.textContent = stairChange
      ? `唯一变化：楼梯 ${baseWidth.toFixed(1)} → ${candidateWidth.toFixed(1)} m；其余条件不变。`
      : "候选与基准共享初始人员、时长和模型。";
    const facts = document.createElement("p");
    facts.className = "candidate-facts";
    const initialPeople = (report.baseline_metrics.exited_people?.value || 0) + (report.baseline_metrics.remaining_at_end?.value || 0);
    facts.textContent = `初始 ${formatNumber(initialPeople)} 人 · ${evaluationSeconds()} s · STDDN / ONNX`;
    if (candidate.costs) {
      const cost = document.createElement("p");
      cost.className = "candidate-facts";
      const labels = {exit_expansion_m: "出口拓宽 m", passage_added_area_m2: "通道新增面积 m²",
        facility_move_m: "设施移动 m", facility_rotation_deg: "设施旋转 °", stair_expansion_m: "楼梯拓宽 m"};
      cost.textContent = "修改量：" + Object.entries(candidate.costs).filter(([, value]) => value > 0)
        .map(([key, value]) => `${labels[key]} ${formatNumber(value)}`).join(" · ");
      if (!Object.values(candidate.costs).some(value => value > 0)) cost.textContent = "修改量：无增加项";
      content.append(cost);
    }
    content.append(title, changes, facts);
    item.append(content);
    if (stairChange) {
      const pair = document.createElement("div");
      pair.className = "candidate-stair-pair";
      for (const [label, width, tone] of [["A 基准", baseWidth, "base"], ["B 候选", candidateWidth, "candidate"]]) {
        const figure = document.createElement("figure");
        figure.className = `candidate-stair candidate-stair--${tone}`;
        figure.innerHTML = stairSectionSvg(width);
        const caption = document.createElement("figcaption");
        caption.textContent = `${label} · 楼梯 ${width.toFixed(1)} m`;
        figure.append(caption);
        pair.append(figure);
      }
      item.append(pair);
    }
    if (candidate.metrics && report.candidates.length > 1) {
      const values = document.createElement("div");
      values.className = "metrics candidate-metrics";
      values.append(...Object.entries(candidate.metrics).map(([key, metric]) => {
        const baseline = report.baseline_metrics[key]?.value;
        const delta = candidate.deltas?.[key] ?? (
          typeof baseline === "number" && typeof metric.value === "number" ? metric.value - baseline : null
        );
        return metricTile(key, metric, delta, baseline);
      }));
      content.append(values);
    }
    if (candidate.metrics) {
      const timing = document.createElement("p");
      timing.className = "candidate-timing";
      timing.textContent = `全部离场时间：基准 ${timingFor("baseline")?.label || "读取中…"} · 候选 ${timingFor(candidate.candidate_id)?.label || "读取中…"}`;
      if (timingFor(candidate.candidate_id)) {
        timing.textContent += `。${timingComparison(timingFor("baseline"), timingFor(candidate.candidate_id), report.baseline_metrics, candidate.metrics).note}`;
      }
      content.append(timing);
    }
    if (candidate.reasons.length) {
      const reasons = document.createElement("p");
      reasons.textContent = candidate.reasons.join(" · ");
      content.append(reasons);
    }
    if (run.views.includes(candidate.candidate_id)) {
      const actions = document.createElement("div");
      actions.className = "candidate-actions";
      const compare = document.createElement("button");
      compare.textContent = "同屏对比";
      compare.addEventListener("click", () => openPairedComparison(candidate.candidate_id, compare));
      actions.append(compare);
      if (run.applicable_candidates?.includes(candidate.candidate_id)) {
        const apply = document.createElement("button");
        apply.textContent = "应用为新版本";
        apply.addEventListener("click", () => applyEvaluatedCandidate(run.run_id, candidate.candidate_id));
        actions.append(apply);
      }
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
  const footer = byId("comparison-footer");
  if (footer) {
    const time = new Date(currentRun.created_at).toLocaleString("zh-CN", {
      month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    footer.textContent = `运行 ${time} · 场景 rev ${currentRun.scene_revision ?? 1} · ${evaluationSeconds()} s · STDDN / ONNX`;
  }
  if (report.candidates.length === 1) {
    const next = document.createElement("div");
    next.className = "compare-next";
    const copy = document.createElement("p");
    copy.textContent = "只有一个候选。回到城市总览进入布局，改一个楼梯宽度并再评估一次，才能得到第二个比较点。";
    const home = document.createElement("button");
    home.type = "button";
    home.textContent = "返回城市总览";
    home.addEventListener("click", () => openCityHome(false));
    next.append(copy, home);
    byId("comparison-deltas").append(next);
  }
}

function showRun(run, {loadView = true, quiet = false} = {}) {
  if (loadView) setStageMode(false);
  if (loadView) byId("scene-mode").textContent = "回放";
  viewer.title = "B 三维回放与热力";
  byId("replay-choice").hidden = !loadView;
  currentRun = run;
  assessmentNotice("succeeded", "评估成功", "结果已保存，可以查看方案比较或回放。");
  replayPose = undefined;
  showSource();
  showScene(currentScene);
  for (const button of tabs) button.disabled = false;
  const report = run.comparison;
  const recommended = report.candidates.find((candidate) => candidate.candidate_id === report.recommendation);
  if (!quiet) {
    status("ONNX 评估完成", recommended
      ? `指标推荐 ${recommended.candidate_id} · 共 ${report.candidates.length} 个候选`
      : `保留基准 · 共 ${report.candidates.length} 个候选`);
    workbenchSound.success();
  }
  const revision = byId("revision");
  revision.hidden = false;
  revision.textContent = `场景版本 ${run.scene_revision} · 输入指纹 ${run.input_hash.slice(0, 12)}`;
  byId("comparison-note").textContent = `共 ${report.candidates.length} 个候选 · 指标差值相对基准`;

  byId("metric-panel").hidden = false;
  byId("metrics").replaceChildren(...Object.entries(report.baseline_metrics).map(([key, metric]) => metricTile(key, metric)));
  filter.value = "all";
  showCandidates(run);
  void loadComparisonTiming(run);
  choice.replaceChildren(...run.views.map((view) => new Option(view === "baseline" ? "基准" : view, view)));
  stageEmpty.hidden = true;
  viewer.hidden = false;
  viewExpand.hidden = false;
  viewLiveButton.hidden = !loadView;
  viewLiveButton.disabled = busy || [editor, upperEditor].some((frame) => !readyEditors.has(frame));
  if (loadView) selectView("baseline", false);
}

function showStageEmpty() {
  showTab("view");
  byId("scene-mode").textContent = "舞台";
  byId("replay-choice").hidden = true;
  byId("replay-source").textContent = "等待运行";
  byId("view-choice").replaceChildren();
  stageEmpty.hidden = false;
  viewer.hidden = true;
  viewLiveButton.hidden = true;
  viewExpand.hidden = true;
  byId("metric-panel").hidden = true;
  status("舞台", "还没有可回放的运行。回到城市总览进入布局评估，或从当前布局开始实时仿真。", "ready");
}

let archiveSelection = null;
let archiveRuns = [];
let archiveQuery = "";
let archiveFilterValue = "all";

function archiveDate(run) {
  return new Date(run.created_at).toLocaleString("zh-CN", {
    month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  });
}

function drawArchivePreview(canvas, floor, stair) {
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#f7f0e2";
  ctx.fillRect(0, 0, W, H);
  if (!floor?.geometry?.size) {
    ctx.fillStyle = "#716b5c";
    ctx.font = '12px "Cascadia Mono", monospace';
    ctx.fillText("no scene snapshot", 16, 24);
    return;
  }
  const [L, D] = floor.geometry.size;
  const pad = 22;
  const scale = Math.min((W - pad * 2) / L, (H - pad * 2) / D);
  const ox = (W - L * scale) / 2;
  const oy = (H - D * scale) / 2;
  const x = (mx) => ox + mx * scale;
  const y = (my) => oy + (D - my) * scale;
  ctx.strokeStyle = "rgba(90, 74, 48, .12)";
  ctx.lineWidth = 1;
  for (let gx = 0; gx <= L; gx += 5) {
    ctx.beginPath(); ctx.moveTo(x(gx), oy); ctx.lineTo(x(gx), oy + D * scale); ctx.stroke();
  }
  for (let gy = 0; gy <= D; gy += 5) {
    ctx.beginPath(); ctx.moveTo(ox, y(gy)); ctx.lineTo(ox + L * scale, y(gy)); ctx.stroke();
  }
  ctx.fillStyle = "rgba(224, 162, 58, .18)";
  for (const zone of floor.crowd?.zones || []) {
    if (!zone.polygon?.length) continue;
    ctx.beginPath();
    zone.polygon.forEach(([px, py], i) => i ? ctx.lineTo(x(px), y(py)) : ctx.moveTo(x(px), y(py)));
    ctx.closePath(); ctx.fill();
  }
  for (const passage of floor.geometry.passages || []) {
    const [cx, cy] = passage.center;
    const w = passage.direction === "y" ? passage.width : passage.length;
    const d = passage.direction === "y" ? passage.length : passage.width;
    ctx.fillStyle = "#e8dcc7";
    ctx.strokeStyle = "#a18d6f";
    ctx.fillRect(x(cx - w / 2), y(cy + d / 2), w * scale, d * scale);
    ctx.strokeRect(x(cx - w / 2), y(cy + d / 2), w * scale, d * scale);
  }
  for (const facility of floor.geometry.facilities || []) {
    const [cx, cy] = facility.center;
    ctx.fillStyle = "#bd5b30";
    ctx.fillRect(x(cx - facility.length / 2), y(cy + facility.width / 2), facility.length * scale, facility.width * scale);
  }
  if (stair && Number.isFinite(stair.x_m) && Number.isFinite(stair.lower_y_m)) {
    const width = Number(stair.width_m) || 2;
    const depth = 3;
    const sx = x(stair.x_m - width / 2);
    const sy = y(stair.lower_y_m + depth / 2);
    ctx.fillStyle = "rgba(224, 162, 58, .26)";
    ctx.strokeStyle = "#b4562e";
    ctx.lineWidth = 1.5;
    ctx.fillRect(sx, sy, width * scale, depth * scale);
    ctx.strokeRect(sx, sy, width * scale, depth * scale);
    ctx.fillStyle = "#7b3a22";
    ctx.font = '600 10px "Cascadia Mono", monospace';
    ctx.fillText(`楼梯 ${width.toFixed(1)} m`, sx + width * scale + 5, sy + depth * scale / 2 + 3);
  }
  ctx.strokeStyle = "#a18d6f";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x(0), y(D), L * scale, D * scale);
  const zone = floor.crowd?.zones?.[0];
  const exit = floor.exits?.[0];
  if (zone?.polygon?.length && exit) {
    const zx = zone.polygon.reduce((sum, point) => sum + point[0], 0) / zone.polygon.length;
    const zy = zone.polygon.reduce((sum, point) => sum + point[1], 0) / zone.polygon.length;
    let ex = L / 2, ey = 0;
    if (exit.side === "S") { ex = exit.offset + exit.width / 2; ey = 0; }
    if (exit.side === "N") { ex = exit.offset + exit.width / 2; ey = D; }
    if (exit.side === "W") { ex = 0; ey = exit.offset + exit.width / 2; }
    if (exit.side === "E") { ex = L; ey = exit.offset + exit.width / 2; }
    ctx.strokeStyle = "rgba(29, 107, 88, .7)";
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(x(zx), y(zy));
    ctx.lineTo(x(ex), y(ey));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = "#1d6b58";
    ctx.lineWidth = 4;
    ctx.beginPath();
    if (exit.side === "S" || exit.side === "N") {
      ctx.moveTo(x(exit.offset), y(ey));
      ctx.lineTo(x(exit.offset + exit.width), y(ey));
    } else {
      ctx.moveTo(x(ex), y(exit.offset));
      ctx.lineTo(x(ex), y(exit.offset + exit.width));
    }
    ctx.stroke();
    ctx.fillStyle = "#1d6b58";
    ctx.font = '600 9px "Cascadia Mono", monospace';
    ctx.fillText(exit.id || "EXIT", x(ex) + 4, y(ey) - 4);
  }
  ctx.fillStyle = "#191c15";
  ctx.font = '600 10px "Cascadia Mono", monospace';
  ctx.fillText(`${L} × ${D} m`, ox, H - 7);
}


function selectArchiveRun(run) {
  archiveSelection = run.run_id;
  for (const button of byId("archive-runs").querySelectorAll(".archive-run-button")) {
    button.classList.toggle("is-selected", button.dataset.runId === run.run_id);
  }
  const detail = byId("archive-detail");
  const eyebrow = document.createElement("p");
  eyebrow.className = "eyebrow";
  eyebrow.textContent = "运行详情";
  const title = document.createElement("h3");
  title.textContent = archiveTitle(run);
  const facts = document.createElement("p");
  const status = archiveStatus(run);
  facts.textContent = `${archiveDate(run)} · ${status.label} · ${archiveResultLine(run)}`;
  const preview = document.createElement("canvas");
  preview.className = "archive-preview";
  preview.width = 520;
  preview.height = 300;
  const metrics = document.createElement("div");
  metrics.className = "archive-metrics";
  const views = Array.isArray(run.views) ? run.views : String(run.views || "").split(" ").filter(Boolean);
  const summary = document.createElement("p");
  summary.className = "archive-summary";
  summary.textContent = run.status === "succeeded"
    ? (status.key === "unchanged"
      ? "本次已评价方案的指定指标未检出差异，具体人数、时长和残留请查看运行结果。"
      : `本次运行的结论为「${status.label}」。差值只在同一初始人员、时长和模型下比较。`)
    : "这次运行没有生成完整结果；可在技术信息中查看模型与输入版本。";
  const actions = document.createElement("div");
  actions.className = "archive-actions";
  const home = document.createElement("button");
  home.type = "button";
  home.className = "archive-primary";
  home.textContent = "返回城市总览";
  home.addEventListener("click", () => openCityHome(false));
  const actionNote = document.createElement("p");
  actionNote.className = "archive-action-note";
  actionNote.textContent = "从城市总览进入舞台或比较，查看这次运行的回放。";
  actions.append(home, actionNote);
  if (run.confirmed_scene_revision) {
    const reopen = document.createElement("a");
    reopen.href = `${location.pathname}?building=${run.confirmed_scene_revision}`;
    reopen.textContent = `打开确认场景版本 ${run.confirmed_scene_revision}`;
    actions.append(reopen);
  }
  const tech = document.createElement("details");
  tech.className = "archive-tech";
  const techSummary = document.createElement("summary");
  techSummary.textContent = "技术信息";
  const techList = document.createElement("dl");
  for (const [label, value] of [
    ["场景版本", `rev ${run.scene_revision ?? 1}`],
    ["数据来源", String(run.source || "").toUpperCase()],
    ["回放视图", views.length ? `${views.length} 个` : "尚未生成"],
    ["模型", String(run.model_sha256 || "").slice(0, 10) || "—"],
    ["输入哈希", String(run.input_hash || "").slice(0, 10) || "—"],
    ["运行", run.run_id],
  ]) {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    techList.append(dt, dd);
  }
  if (run.confirmed_scene_revision) {
    const row = document.createElement("p");
    const link = document.createElement("a");
    link.href = `${base}/scene/confirmed/${run.confirmed_scene_revision}`;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = `确认场景版本 ${run.confirmed_scene_revision}（含草稿快照）`;
    row.append(link);
    tech.append(row);
  }
  for (const image of run.floorplan_images || []) {
    const row = document.createElement("p");
    const link = document.createElement("a");
    link.href = image.original_url;
    link.target = "_blank";
    link.rel = "noopener";
    link.textContent = `${image.floor_index === 0 ? "一楼" : "二楼"}原图 · ${image.file_name}`;
    row.append(link);
    tech.append(row);
  }
  tech.prepend(techSummary, techList);
  detail.replaceChildren(eyebrow, title, facts, summary, preview, metrics, actions, tech);
  api(`/runs/${encodeURIComponent(run.run_id)}`).then((data) => {
    if (archiveSelection !== run.run_id) return;
    drawArchivePreview(preview, data.scene?.floors?.[0], archivePreviewStair(run, data.scene));
    const baseline = data.run?.comparison?.baseline_metrics;
    metrics.replaceChildren(...Object.entries(baseline || {}).slice(0, 3).map(([key, metric]) => {
      const item = document.createElement("div");
      item.className = "archive-metric";
      const label = document.createElement("span");
      label.textContent = metricNames[key] || key;
      const value = document.createElement("strong");
      value.textContent = `${formatNumber(metric.value)} ${units[metric.unit] || metric.unit}`;
      item.append(label, value);
      return item;
    }));
  }).catch(() => {
    drawArchivePreview(preview, null);
  });
}

function archiveCandidate(run) {
  const report = run.comparison;
  return report?.candidates?.find((entry) => entry.candidate_id === report.recommendation)
    || report?.candidates?.[0] || null;
}

function archiveStatus(run) {
  if (run.status !== "succeeded") {
    return {key: run.status, label: runLabels[run.status] || run.status};
  }
  const candidate = archiveCandidate(run);
  const key = candidate?.status || "succeeded";
  return {key, label: candidate ? (candidateStatus[key] || key) : "已完成"};
}

function archiveTitle(run) {
  const candidate = archiveCandidate(run);
  const width = Number(candidate?.changes?.find((change) => change.stair_width_m)?.stair_width_m);
  if (Number.isFinite(width)) {
    const base = run.baseline_stair_width_m;
    const label = Number.isFinite(base) ? `${base.toFixed(1)} → ${width.toFixed(1)}` : width.toFixed(1);
    return `${run.scene_name} · 楼梯 ${label} m`;
  }
  return `${run.scene_name} · ${candidate?.changes?.map(changeLabel).join(" / ") || "基准评估"}`;
}

function archiveResultLine(run) {
  if (run.status !== "succeeded") return run.error?.message || "没有可用结果";
  const metrics = run.comparison?.baseline_metrics || {};
  const exited = metrics.exited_people?.value;
  const congestion = metrics.congestion_area_time?.value;
  if (typeof exited !== "number") return "评估已完成";
  return `离场 ${formatNumber(exited)} 人 · 拥堵 ${formatNumber(congestion || 0)} m²·s`;
}

function archiveViewCount(run) {
  return Array.isArray(run.views) ? run.views.length : String(run.views || "").split(" ").filter(Boolean).length;
}

function archivePreviewStair(run, scene) {
  if (!scene?.stair) return undefined;
  const width = Number(archiveCandidate(run)?.changes?.find((change) => change.stair_width_m)?.stair_width_m);
  return Number.isFinite(width) ? {...scene.stair, width_m: width} : scene.stair;
}

function localDayKey(value) {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function archiveDayLabel(key) {
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  const today = new Date();
  const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const diff = Math.round((midnight - date) / 86400000);
  const label = `${month}月${day}日`;
  if (diff === 0) return `今天 · ${label}`;
  if (diff === 1) return `昨天 · ${label}`;
  return `${year}年${label}`;
}

function filteredArchiveRuns() {
  const query = archiveQuery.trim().toLowerCase();
  return archiveRuns.filter((run) => {
    const status = archiveStatus(run);
    if (archiveFilterValue === "failed") {
      if (run.status === "succeeded") return false;
    } else if (archiveFilterValue !== "all" && status.key !== archiveFilterValue) {
      return false;
    }
    if (!query) return true;
    const hay = [archiveTitle(run), run.run_id, archiveResultLine(run),
      new Date(run.created_at).toLocaleString("zh-CN")].join(" ").toLowerCase();
    return hay.includes(query);
  });
}

const archiveThumbCache = new Map();

function drawArchiveThumb(canvas, floor, stair) {
  const ctx = canvas.getContext("2d");
  const W = canvas.width;
  const H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = "#f7f0e2";
  ctx.fillRect(0, 0, W, H);
  if (!floor?.geometry?.size) return;
  const [L, D] = floor.geometry.size;
  const pad = 5;
  const scale = Math.min((W - pad * 2) / L, (H - pad * 2) / D);
  const ox = (W - L * scale) / 2;
  const oy = (H - D * scale) / 2;
  const x = (mx) => ox + mx * scale;
  const y = (my) => oy + (D - my) * scale;
  ctx.fillStyle = "rgba(224, 162, 58, .22)";
  for (const zone of floor.crowd?.zones || []) {
    if (!zone.polygon?.length) continue;
    ctx.beginPath();
    zone.polygon.forEach(([px, py], index) => index ? ctx.lineTo(x(px), y(py)) : ctx.moveTo(x(px), y(py)));
    ctx.closePath();
    ctx.fill();
  }
  for (const passage of floor.geometry.passages || []) {
    const [cx, cy] = passage.center;
    const w = passage.direction === "y" ? passage.width : passage.length;
    const d = passage.direction === "y" ? passage.length : passage.width;
    ctx.fillStyle = "#e8dcc7";
    ctx.fillRect(x(cx - w / 2), y(cy + d / 2), w * scale, d * scale);
  }
  for (const facility of floor.geometry.facilities || []) {
    const [cx, cy] = facility.center;
    ctx.fillStyle = "#bd5b30";
    ctx.fillRect(x(cx - facility.length / 2), y(cy + facility.width / 2), facility.length * scale, facility.width * scale);
  }
  if (stair && Number.isFinite(stair.x_m) && Number.isFinite(stair.lower_y_m)) {
    const width = Number(stair.width_m) || 2;
    ctx.fillStyle = "rgba(224, 162, 58, .42)";
    ctx.strokeStyle = "#b4562e";
    ctx.lineWidth = 1;
    ctx.fillRect(x(stair.x_m - width / 2), y(stair.lower_y_m + 1.5), width * scale, 3 * scale);
    ctx.strokeRect(x(stair.x_m - width / 2), y(stair.lower_y_m + 1.5), width * scale, 3 * scale);
  }
  ctx.strokeStyle = "#a18d6f";
  ctx.lineWidth = 1;
  ctx.strokeRect(x(0), y(D), L * scale, D * scale);
}

function loadArchiveThumb(run, canvas) {
  const cached = archiveThumbCache.get(run.run_id);
  if (cached) {
    drawArchiveThumb(canvas, cached.scene?.floors?.[0], archivePreviewStair(run, cached.scene));
    return;
  }
  api(`/runs/${encodeURIComponent(run.run_id)}`).then((data) => {
    archiveThumbCache.set(run.run_id, data);
    if (canvas.isConnected) drawArchiveThumb(canvas, data.scene?.floors?.[0], archivePreviewStair(run, data.scene));
  }).catch(() => {});
}

function renderArchive() {
  const list = byId("archive-runs");
  const runs = filteredArchiveRuns();
  byId("archive-count").textContent = `${runs.length} / ${archiveRuns.length} 条`;
  if (!runs.length) {
    const empty = document.createElement("li");
    empty.className = "archive-empty";
    empty.textContent = archiveRuns.length
      ? "没有符合当前筛选的运行。清空搜索或切换结果筛选。"
      : "还没有运行记录。先在布局页评估一次当前场景。";
    list.replaceChildren(empty);
    byId("archive-detail").replaceChildren(Object.assign(document.createElement("p"), {
      className: "archive-empty",
      textContent: "运行一次评估后，这里会出现版本、来源和回放入口。",
    }));
    return;
  }
  const groups = new Map();
  for (const run of runs) {
    const key = localDayKey(run.created_at);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(run);
  }
  const nodes = [];
  for (const [key, group] of groups) {
    const heading = document.createElement("li");
    heading.className = "archive-day-row";
    const label = document.createElement("p");
    label.className = "archive-day";
    label.textContent = archiveDayLabel(key);
    heading.append(label);
    nodes.push(heading);
    for (const run of group) {
      const item = document.createElement("li");
      item.className = "archive-run";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "archive-run-button";
      button.dataset.runId = run.run_id;
      const time = document.createElement("span");
      time.className = "archive-time";
      time.textContent = new Date(run.created_at).toLocaleTimeString("zh-CN", {hour: "2-digit", minute: "2-digit"});
      const thumb = document.createElement("canvas");
      thumb.className = "archive-row-preview";
      thumb.width = 96;
      thumb.height = 60;
      loadArchiveThumb(run, thumb);
      const main = document.createElement("span");
      main.className = "archive-main";
      const title = document.createElement("strong");
      title.className = "archive-title";
      title.textContent = archiveTitle(run);
      const meta = document.createElement("span");
      meta.className = "archive-meta";
      meta.textContent = `${run.run_id.slice(-8)} · ${archiveViewCount(run)} 个回放`;
      main.append(title, meta);
      const result = document.createElement("span");
      result.className = "archive-result";
      result.textContent = archiveResultLine(run);
      const status = archiveStatus(run);
      const state = document.createElement("span");
      state.className = "archive-status";
      state.dataset.state = status.key;
      state.textContent = status.label;
      button.append(time, thumb, main, result, state);
      button.addEventListener("click", () => selectArchiveRun(run));
      item.append(button);
      nodes.push(item);
    }
  }
  list.replaceChildren(...nodes);
  const selected = runs.find((run) => run.run_id === archiveSelection) || runs[0];
  selectArchiveRun(selected);
}

async function refreshHistory() {
  const {runs} = await api("/runs");
  archiveRuns = runs;
  byId("history-empty").hidden = runs.length > 0;
  updateCityStatus();
  renderArchive();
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
  byId("confirm-building").disabled = runButton.disabled;
  byId("floorplan-upload").inert = busy;
  liveButton.disabled = runButton.disabled;
  viewLiveButton.disabled = runButton.disabled;
  byId("stage-empty-live").disabled = runButton.disabled;
  applyButton.disabled = liveButton.disabled || !liveSession;
  for (const frame of activeEditors) frame.inert = busy;
  byId("building-controls").inert = busy;
  byId("scene-files").inert = busy;
  byId("optimization-controls").inert = busy;
}

function updateEditingFloor() {
  const upper = editingFloor.value === "1";
  byId("building-controls").hidden = false;
  editor.hidden = upper;
  upperEditor.hidden = !upper;
  byId("upper-stair-note").hidden = !upper;
  byId("open-scene-preview").href = `/scene-preview.html?floor=${upper ? 1 : 0}`;
  for (const button of document.querySelectorAll(".floor-tabs button")) {
    button.classList.toggle("is-active", (button.dataset.floor === "1") === upper);
  }
  setBusy(busy);
}

function updateLayoutChange() {
  const label = byId("layout-change");
  if (!label) return;
  const stair = currentScene?.stair ?? buildingTemplate?.stair;
  if (!stair || !baselineStair) {
    label.textContent = "未修改";
    label.dataset.state = "clean";
    return;
  }
  const widthChanged = Number(byId("stair-width_m").value) !== Number(baselineStair.width_m);
  const moved = stairKeys.some((key) => key !== "width_m" && Number(byId(`stair-${key}`).value) !== Number(baselineStair[key]));
  if (!widthChanged && !moved) {
    label.textContent = "未修改";
    label.dataset.state = "clean";
    return;
  }
  label.dataset.state = "changed";
  if (widthChanged) {
    label.textContent = `楼梯宽 ${Number(baselineStair.width_m).toFixed(1)} → ${Number(byId("stair-width_m").value).toFixed(1)} m`;
  } else {
    label.textContent = "楼梯位置已修改";
  }
}

function sendEditorScene(frame, requestId) {
  const floor = frame === editor ? 0 : 1;
  const scene = currentScene.floors[floor];
  const source = currentScene.floorplan_sources?.find(item => item.image.floor_index === floor);
  frame.contentWindow.postMessage({
    type: "crowdturb:load-scene", scene, floorplanHash: source?.image.image_sha256, requestId,
  }, location.origin);
}

function loadEditorScene(frame) {
  return new Promise((resolve) => {
    const requestId = `scene-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const finish = () => {
      sceneLoads.delete(requestId);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, 1500);
    sceneLoads.set(requestId, finish);
    sendEditorScene(frame, requestId);
  });
}

function loadEditors() {
  showOptimization(currentScene);
  const stair = currentScene.stair ?? buildingTemplate?.stair;
  if (stair) {
    baselineStair = {...stair};
    for (const key of stairKeys) byId(`stair-${key}`).value = stair[key];
  }
  updateLayoutChange();
  for (const frame of readyEditors) sendEditorScene(frame);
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
    const reason = run.error?.message || "没有可用结果，请检查场景后重试。";
    assessmentNotice("failed", "评估失败", reason);
    status("评估失败", reason, "error");
    workbenchSound.error();
  } else {
    const progress = run.progress;
    const messages = {
      preparing: "正在校验双层场景和评估设置。",
      baseline: "正在运行基准方案。",
      planning: "基准已完成，正在生成候选。",
      candidates: progress?.active_candidate ? `正在评估候选 ${progress.active_candidate}。` : "正在检查或整理候选。",
      comparing: "候选求解结束，正在核对可比性并汇总结果。",
      complete: "评估已汇总，正在保存结果。",
    };
    let message = messages[progress?.stage] || "运行记录已保存，可以刷新后继续查看。";
    if (progress?.stage === "candidates") {
      message += ` 已开始 ${progress.attempts} 次候选评估，预算上限 ${progress.max_runs} 次。`;
    }
    assessmentNotice(run.status, runLabels[run.status] || "正在评估", message);
    status(runLabels[run.status], "运行已保存，刷新页面后仍可查看。", "running");
  }
  showAssessmentProgress(run);
}

function showAssessmentProgress(run) {
  const panel = byId("assessment-progress");
  const candidates = run.progress?.candidates ?? [];
  panel.hidden = !candidates.length;
  const key = JSON.stringify([run.status === "failed", candidates]);
  if (panel.dataset.items === key) return;
  panel.dataset.items = key;
  const names = {running: "正在评估", evaluated: "求解完成", not_evaluated: "尚未评价", pending: "等待评估"};
  panel.querySelector("ul").replaceChildren(...candidates.map(candidate => {
    const item = document.createElement("li");
    const label = run.status === "failed" && candidate.status === "running" ? "评估中断"
      : (names[candidate.status] || candidateStatus[candidate.status] || candidate.status);
    item.textContent = `${candidate.candidate_id} · ${label}${candidate.reasons.length ? " · " + candidate.reasons.join(" · ") : ""}`;
    return item;
  }));
}

function assessmentNotice(state, title, message) {
  const notice = byId("assessment-notice");
  notice.hidden = false;
  notice.dataset.state = state;
  const heading = byId("assessment-title");
  const body = byId("assessment-message");
  if (heading.textContent !== title) heading.textContent = title;
  if (body.textContent !== message) body.textContent = message;
  byId("assessment-actions").hidden = state !== "succeeded";
  byId("assessment-progress").hidden = true;
}

byId("assessment-compare").addEventListener("click", () => {
  if (currentRun?.status === "succeeded") showTab("compare");
});
byId("assessment-replay").addEventListener("click", () => {
  if (currentRun?.status !== "succeeded") return;
  showTab("view");
  showRun(currentRun, {quiet: true});
});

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
  byId("live-controls").hidden = true;
  byId("live-metrics").hidden = true;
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
  stageEmpty.hidden = true;
  viewer.hidden = false;
  viewLiveButton.hidden = true;
  viewExpand.hidden = false;
  viewer.title = "B 实时三维与热力";
  for (const button of tabs) button.disabled = button.dataset.tab === "compare";
  document.body.classList.add("live-session");
  status("实时仿真运行中", "已连接实时帧流；可暂停、调整入场率或应用当前布局。", "running");
  showTab("view");
  byId("scene-mode").textContent = "LIVE / 实时";
  viewer.src = `/viewer/index.html?live=${encodeURIComponent(session.live_id)}`;
  setStageMode(true, "LIVE");
  history.replaceState({}, "", `${location.pathname}?live=${encodeURIComponent(session.live_id)}`);
}

function closeLiveView() {
  liveSession = null;
  document.body.classList.remove("live-session");
  applyButton.hidden = true;
  byId("live-controls").hidden = true;
  byId("live-metrics").hidden = true;
  liveToggle.disabled = true;
  liveButton.textContent = "开始实时仿真";
  setStageMode(false);
}

async function followRun(initial, {loadView = true} = {}) {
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
    showRun(run, {loadView});
  } else {
    showRunProgress(run);
  }
  await refreshHistory().catch(() => {});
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
        if (workspace.dataset.activeTab === "view") {
          status(data.running ? "STDDN 实时运行" : "STDDN 已暂停",
            data.running ? "轨迹与热力随新帧更新。" : "点击继续恢复计算。", data.running ? "running" : "ready");
        }
      }
    } else if (data.type === "crowdturb:live-error") {
      liveRunning = undefined;
      status("实时连接中断", data.message, "error");
    }
    return;
  }
  const frame = [editor, upperEditor].find(item => item.contentWindow === event.source);
  if (!frame) return;
  if (event.data?.type === "crowdturb:scene-loaded") {
    sceneLoads.get(event.data.requestId)?.();
    return;
  }
  if (event.data?.type === "crowdturb:editor-ready") {
    readyEditors.add(frame);
    applyFrameTheme(frame, "ct-editor");
    sendEditorScene(frame);
    setBusy(busy);
    if (!activeRunId && !liveSession && byId("status-title").textContent === "可编辑场景") {
      status("可编辑布局", "修改出口或展台后，可评估布局并比较拥堵指标。");
    }
    return;
  }
  if (event.data?.type === "crowdturb:scene") draftRequests.get(frame)?.(event.data);
});

async function editedScene() {
  if (!buildingTemplate) throw new Error("双层场景需要配置 STDDN 权重。");
  await waitForEditors();
  await Promise.all([editor, upperEditor].map(loadEditorScene));
  const [lower, upper] = await Promise.all([editor, upperEditor].map(requestDraft));
  const stair = Object.fromEntries(stairKeys.map(key => [key, byId(`stair-${key}`).valueAsNumber]));
  if (Object.values(stair).some(value => !Number.isFinite(value))) throw new Error("请填写四项楼梯参数。");
  return {
    version: buildingTemplate.version, meta: currentScene.meta,
    floors: [lower.scene, upper.scene], stair,
    floorplan_hashes: [lower.floorplanHash, upper.floorplanHash],
  };
}

installFloorplans(byId("floorplan-upload"), floor => {
  editingFloor.value = floor;
  updateEditingFloor();
  return floor === "1" ? upperEditor : editor;
});

byId("confirm-building").addEventListener("click", async () => {
  setBusy(true);
  try {
    const {building} = await api("/scene/confirmed", {scene: await editedScene()});
    if (liveSession) closeLiveView();
    currentScene = building;
    currentRun = null;
    byId("assessment-notice").hidden = true;
    activeRunId = null;
    viewer.removeAttribute("src");
    byId("metric-panel").hidden = true;
    byId("revision").hidden = true;
    history.replaceState({}, "", location.pathname);
    loadEditors();
    showScene(building);
    showComparisonEmpty();
    status("双层场景已保存", `已保存修订 ${building.meta.revision}，刷新后可继续编辑。`);
  } catch (error) {
    status("场景保存失败", error.message, "error");
  } finally {
    setBusy(false);
  }
});

function applyImportedScene(scene) {
  closeLiveView();
  if (comparisonPlayback) closePairedComparison();
  currentScene = scene;
  currentRun = null;
  byId("assessment-notice").hidden = true;
  activeRunId = null;
  viewer.removeAttribute("src");
  byId("metric-panel").hidden = true;
  byId("revision").hidden = true;
  history.replaceState({}, "", location.pathname);
  loadEditors();
  showScene(scene);
  showComparisonEmpty();
  showTab("edit");
}

async function applyEvaluatedCandidate(runId, candidateId) {
  if (busy) return;
  setBusy(true);
  assessmentNotice("running", "正在应用方案", `正在保存候选 ${candidateId} 的可编辑布局。`);
  try {
    const path = `/runs/${encodeURIComponent(runId)}/views/${encodeURIComponent(candidateId)}/apply`;
    const {building} = await api(path, {});
    applyImportedScene(building);
    const message = `候选 ${candidateId} 已保存为场景版本 ${building.meta.revision}。`;
    assessmentNotice("ready", "方案已应用", message);
    status("方案已应用", message);
  } catch (error) {
    assessmentNotice("failed", "无法应用方案", error.message);
  } finally {
    setBusy(false);
  }
}
installSceneFiles({readScene: editedScene, applyScene: applyImportedScene,
  validate: scene => api("/scene/validate", {scene}),
  resetScene: async () => (await api("/scene")).building,
  confirmReplace: () => !liveSession || confirm("导入将离开当前实时会话并载入新场景，历史运行不会删除。继续？"),
  setBusy, status, ready: waitForEditors});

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

function sameSceneShape(left, right) {
  const a = left?.floors?.[0]?.geometry;
  const b = right?.floors?.[0]?.geometry;
  return Boolean(a && b && left.floors.length === right.floors.length
    && a.size?.[0] === b.size?.[0] && a.size?.[1] === b.size?.[1]
    && a.resolution === b.resolution);
}

async function loadLatestRun() {
  // Old databases may still contain 30×20 m two-person demo runs. Loading one
  // of those into the live stage would silently replace the current mall and
  // make the workbench look like the old empty box again. Keep history in the
  // archive, but only auto-load a run whose floor geometry matches today's
  // editable scene.
  const candidates = archiveRuns.filter((run) => run.status === "succeeded").slice(0, 12);
  for (const latest of candidates) {
    const data = await api(`/runs/${encodeURIComponent(latest.run_id)}`);
    if (currentScene && data.scene && !sameSceneShape(data.scene, currentScene)) continue;
    currentRun = data.run;
    currentScene = data.scene;
    activeRunId = data.run.run_id;
    loadEditors();
    showRun(data.run, {loadView: false, quiet: true});
    return currentRun;
  }
  return null;
}

async function enterDistrict(id) {
  if (!city || cityBusy) return;
  cityBusy = true;
  try {
    await city.focusDistrict(id);
  } catch {
    // Keep the district usable even if the camera animation is interrupted.
  }
  if ((id === "live" || id === "compare") && !currentRun) {
    await loadLatestRun().catch(() => {});
  }
  if (id === "live") {
    showTab("view");
    if (currentRun) {
      showRun(currentRun);
      status("回放舞台", "拖动时间轴检查轨迹、密度与热点；也可以从当前布局开始实时。", "ready");
    } else {
      showStageEmpty();
    }
  } else if (id === "compare") {
    showTab("compare");
    if (currentRun) {
      status("方案比较", "选择候选或同屏对比。");
    } else {
      showComparisonEmpty();
      status("方案比较", "还没有运行；回到城市总览，进入布局评估一次。");
    }
  } else if (id === "archive") {
    showTab("archive");
    status("运行记录", "选择一条运行查看来源、版本与回放入口。");
  } else {
    showTab("edit");
    status("可编辑", "修改楼梯或楼层后，评估当前布局。");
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
}

async function waitForEditors(timeout = 8000) {
  if ([editor, upperEditor].every((frame) => readyEditors.has(frame))) return;
  const started = performance.now();
  while (![editor, upperEditor].every((frame) => readyEditors.has(frame))) {
    if (performance.now() - started > timeout) throw new Error("楼层编辑器尚未就绪，请稍后重试。");
    await new Promise((resolve) => window.setTimeout(resolve, 80));
  }
}

function showComparisonEmpty() {
  byId("comparison-verdict").replaceChildren();
  byId("comparison-deltas").replaceChildren();
  byId("comparison-footer").textContent = "";
  const empty = document.createElement("li");
  empty.className = "empty compare-empty";
  empty.textContent = "还没有可比较的运行。回到城市总览，进入布局，评估一次布局后再来比较。";
  byId("candidates").replaceChildren(empty);
  byId("paired-comparison").hidden = true;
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
    await waitForEditors();
    const scene = await editedScene();
    const session = update
      ? await requestLiveWorkbench(liveSession.live_id, "layout", {scene, version: liveSession.version})
      : await requestLiveWorkbench(null, null, {scene});
    openLive(session);
  } catch (failure) {
    status(update ? "布局未应用" : "无法启动实时仿真", failure.message, "error");
    workbenchSound.error();
    if (workspace.dataset.activeTab === "view") {
      stageEmpty.hidden = false;
      viewer.hidden = true;
      viewLiveButton.hidden = true;
      viewExpand.hidden = true;
    } else {
      showTab("edit");
    }
  } finally {
    setBusy(false);
  }
}

async function evaluateLayout() {
  setBusy(true);
  showSource();
  assessmentNotice("running", "正在提交评估", "正在读取当前两层布局。");
  status("正在评估", "正在校验场景、按参数与预算生成候选并运行 STDDN。", "running");
  try {
    const scene = await editedScene();
    const {run} = await api("/runs", {scene, optimization: readOptimization()});
    closeLiveView();
    currentScene = scene;
    history.replaceState({}, "", `${location.pathname}?run=${encodeURIComponent(run.run_id)}`);
    await followRun(run, {loadView: false});
  } catch (error) {
    assessmentNotice("failed", "无法确认评估结果", error.message);
    status("无法读取评估状态", error.message, "error");
    workbenchSound.error();
    showTab("edit");
  } finally {
    setBusy(false);
  }
}

byId("archive-refresh").addEventListener("click", () => refreshHistory().catch((error) => status("无法读取记录", error.message, "error")));
byId("archive-search").addEventListener("input", (event) => {
  archiveQuery = event.target.value;
  renderArchive();
});
byId("archive-filter").addEventListener("change", (event) => {
  archiveFilterValue = event.target.value;
  renderArchive();
});
viewer.addEventListener("load", () => applyFrameTheme(viewer, "ct-viewer"));
choice.addEventListener("change", () => selectView(choice.value));
filter.addEventListener("change", () => showCandidates(currentRun));
runButton.addEventListener("click", evaluateLayout);
liveButton.addEventListener("click", () => startOrApplyLive(false));
viewLiveButton.addEventListener("click", () => startOrApplyLive(false));
byId("stage-empty-live").addEventListener("click", () => startOrApplyLive(false));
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
for (const key of stairKeys) byId(`stair-${key}`).addEventListener("input", updateLayoutChange);
editingFloor.addEventListener("change", updateEditingFloor);
for (const button of document.querySelectorAll(".floor-tabs button")) {
  button.addEventListener("click", () => {
    editingFloor.value = button.dataset.floor;
    editingFloor.dispatchEvent(new Event("change", {bubbles: true}));
  });
}

async function start() {
  const params = new URLSearchParams(location.search);
  const saved = params.get("run");
  const revision = params.get("building");
  const configuration = await api("/scene");
  buildingTemplate = configuration.building;
  if (!buildingTemplate?.floors) throw new Error("服务没有返回双层场景。");
  const data = saved ? await api(`/runs/${encodeURIComponent(saved)}`)
    : await api(revision ? `/scene/confirmed/${encodeURIComponent(revision)}` : "/scene/confirmed");
  currentScene = saved ? data.scene : data.building ?? buildingTemplate;
  if (!currentScene?.meta || !currentScene.floors) currentScene = buildingTemplate;
  showSource();
  showScene(currentScene);
  activeRunId = data.run?.run_id;
  loadEditors();
  editor.src = "/editor/index.html";
  upperEditor.src = "/editor/index.html";
  if (data.run) {
    cityHomeButton.hidden = false;
    setBusy(true);
    try {
      await followRun(data.run, {loadView: false});
    } finally {
      setBusy(false);
    }
    return;
  }
  await openCityHome(params.get("enter") === "1");
}

start().catch((error) => {
  status("工作台加载失败", error.message, "error");
  workbenchSound.error();
});
