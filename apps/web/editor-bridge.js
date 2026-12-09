"use strict";

// Reposition A's existing controls inside the embedded workbench.
const editorMain = document.querySelector("main");
const editorPanel = document.getElementById("panel");
const editorToolbar = editorPanel.querySelector(".toolbar");
const toolSeg = editorToolbar.querySelector(".seg");
const checkButton = document.getElementById("btnCheck");
[...toolSeg.querySelectorAll("button")].forEach((button, index) => {
  button.textContent = ["选择", "人群区", "障碍", "展台"][index] || button.textContent;
});
toolSeg.classList.add("rail-seg");
checkButton.classList.add("rail-check");
const toolRail = document.createElement("aside");
toolRail.className = "editor-tool-rail";
toolRail.setAttribute("aria-label", "地图工具");
toolRail.append(toolSeg, checkButton);
// Keep A's file controls reachable; these operate on the selected floor only.
for (const id of ["btnSave", "btnLoad", "btnReset"]) toolRail.append(document.getElementById(id));
editorMain.insertBefore(toolRail, editorMain.firstElementChild);
if (!document.getElementById("imageIn")) editorToolbar.remove();
const selectionBox = document.getElementById("selBox");
const geometryHeading = document.getElementById("geoBox").previousElementSibling;
geometryHeading.before(selectionBox.previousElementSibling, selectionBox);

// Venue geometry is advanced; collapse it so exits and objects stay above the fold.
const geometryGroup = document.createElement("details");
geometryGroup.className = "param-group";
const geometrySummary = document.createElement("summary");
geometrySummary.textContent = "场馆参数";
geometryHeading.replaceWith(geometryGroup);
geometryGroup.append(geometrySummary, document.getElementById("geoBox"));

function collapseParameterGroup(boxId, title) {
  const box = document.getElementById(boxId);
  if (!box) return;
  const heading = box.previousElementSibling;
  const group = document.createElement("details");
  group.className = "param-group";
  const summary = document.createElement("summary");
  summary.textContent = title;
  heading.replaceWith(group);
  group.append(summary, box);
}
collapseParameterGroup("passageBox", "通道 · 可调参数");
collapseParameterGroup("facilityBox", "可移动设施");
collapseParameterGroup("zoneBox", "人群区列表");

const layers = document.querySelector(".layers");
const legend = document.querySelector(".legend");
if (layers && legend) {
  layers.classList.add("legend-layers");
  legend.append(layers);
}
if (legend) {
  const legendGroup = document.createElement("details");
  legendGroup.className = "map-legend-menu";
  const legendSummary = document.createElement("summary");
  legendSummary.textContent = "图例与图层";
  legend.before(legendGroup);
  legendGroup.append(legendSummary, legend);
}
const panButton = document.getElementById("panView");
if (panButton) {
  panButton.textContent = "平移";
  panButton.title = "切换平移模式，按住鼠标左键拖动画面";
  panButton.setAttribute("aria-label", "平移地图");
}

const rangeNotice = document.createElement("p");
rangeNotice.className = "action-notice";
rangeNotice.setAttribute("role", "status");
selectionBox.after(rangeNotice);
const rangeAdjustments = new Map();
const refreshDeclaredParameters = refreshVariableParameters;

function facilityCenterRange(facility, axis) {
  const footprint = facilityPolygon(facility);
  const [length, depth] = scene.geometry.size;
  const region = facility.allowed_region;
  if (!polygonInsideRect(footprint, 0, 0, length, depth)) return null;
  if (region && !polygonInsidePolygon(footprint, region)) return null;

  const footprintAxis = footprint.map((point) => point[axis]);
  const regionAxis = region?.map((point) => point[axis]) || [0, scene.geometry.size[axis]];
  const current = facility.center[axis];
  const low = current + Math.max(0, Math.min(...regionAxis)) - Math.min(...footprintAxis);
  const high = current + Math.min(scene.geometry.size[axis], Math.max(...regionAxis)) - Math.max(...footprintAxis);
  return [Math.min(low, current), Math.max(high, current)];
}

refreshVariableParameters = function () {
  refreshDeclaredParameters();
  const declarations = Array.isArray(scene.variable_parameters) ? scene.variable_parameters : [];
  for (const declaration of declarations) {
    const axis = ["facility_center_x", "facility_center_y"].indexOf(declaration?.type);
    const limits = declaration?.allowed_range;
    if (axis < 0 || !Array.isArray(limits) || limits.length !== 2 ||
        !limits.every(Number.isFinite) || limits[0] > limits[1]) continue;
    const current = declaration.current_value;
    if (!Number.isFinite(current) || (current >= limits[0] - EPS && current <= limits[1] + EPS)) continue;
    const facility = variableParameterTarget(declaration);
    if (!facility?.movable) continue;
    const range = facilityCenterRange(facility, axis);
    if (!range) continue;
    declaration.allowed_range = range;
    dirty = true;
    const label = axis === 0 ? "横坐标" : "纵坐标";
    rangeAdjustments.set(`${facility.id}:${axis}`, `${facility.id} ${label}评估范围已按当前移动区更新为 ${range[0].toFixed(2)}–${range[1].toFixed(2)} 米。`);
  }
  rangeNotice.textContent = [...rangeAdjustments.values()].join(" ");
};

const canvasWrap = document.getElementById("canvasWrap");
new ResizeObserver(([entry]) => {
  const {width, height} = entry.contentRect;
  if (width > 0 && height > 0) {
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(width * dpr) || cv.height !== Math.round(height * dpr)) resizeCanvas();
  }
}).observe(canvasWrap);

let loadedFloorplan;
let loadedFloorplanHash;
let lastImageSource;
let lastImageHash;

async function originalFloorplanHash() {
  const plan = typeof floorplanMeta === "function" ? floorplanMeta() : null;
  if (!plan) return null;
  if (plan === loadedFloorplan && loadedFloorplanHash) return loadedFloorplanHash;
  const src = typeof floorplanImage === "undefined" ? null : floorplanImage?.src;
  if (!src?.startsWith("data:") || !crypto.subtle) return null;
  if (src !== lastImageSource) {
    const data = atob(src.slice(src.indexOf(",") + 1));
    if (data.length !== plan.size_bytes) return null;
    const bytes = Uint8Array.from(data, char => char.charCodeAt(0));
    lastImageSource = src;
    lastImageHash = crypto.subtle.digest("SHA-256", bytes).then(hash =>
      Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join(""));
  }
  return lastImageHash;
}

window.addEventListener("message", async (event) => {
  if (event.origin !== location.origin || event.source !== window.parent) return;
  if (event.data?.type === "crowdturb:load-scene") {
    rangeAdjustments.clear();
    scene = event.data.scene;
    sel = null;
    problems = null;
    badCells = [];
    dirty = false;
    fitView();
    refreshAll();
    runCheck();
    loadedFloorplan = typeof floorplanMeta === "function" ? floorplanMeta() : null;
    loadedFloorplanHash = event.data.floorplanHash;
    if (event.data.requestId) {
      window.parent.postMessage({
        type: "crowdturb:scene-loaded", requestId: event.data.requestId,
      }, location.origin);
    }
  } else if (event.data?.type === "crowdturb:request-scene") {
    refreshVariableParameters();
    const snapshot = structuredClone(scene);
    if (dirty) {
      snapshot.meta.parent_revision = snapshot.meta.revision;
      snapshot.meta.revision += 1;
    }
    const floorplanHash = await originalFloorplanHash().catch(() => null);
    window.parent.postMessage({type: "crowdturb:scene", scene: snapshot, floorplanHash}, location.origin);
  }
});

document.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button || button.disabled) return;
  button.classList.add("is-tapped");
  window.setTimeout(() => button.classList.remove("is-tapped"), 500);
  window.parent.postMessage({
    type: "crowdturb:sound",
    kind: button.classList.contains("primary") ? "press" : "tick",
  }, location.origin);
});

window.parent.postMessage({type: "crowdturb:editor-ready"}, location.origin);
