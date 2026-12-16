import { trajectoryTiming } from "./trajectory-timing.js";

export async function loadWorkbenchView(runId, view = "baseline", {includeField = false, signal = undefined} = {}) {
  if (!runId) throw new Error("缺少运行编号。");
  async function read(url) {
    const response = await fetch(url, {signal});
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message || `HTTP ${response.status}`);
    return data;
  }

  const path = `/api/workbench/runs/${encodeURIComponent(runId)}/views/${encodeURIComponent(view)}`;
  const manifest = await read(path);
  if (manifest.schema_version !== "1.0.0" || manifest.run_id !== runId || manifest.view !== view) {
    throw new Error("回放清单与所选运行不一致。");
  }
  const names = ["scene", "trajectory", "analysis"];
  if (includeField && manifest.artifacts.field) names.push("field");
  if (manifest.artifacts.route) names.push("route");
  const values = await Promise.all(names.map((name) => read(manifest.artifacts[name])));
  const loaded = Object.fromEntries(names.map((name, index) => [name, values[index]]));
  const trajectory = loaded.trajectory;
  if (loaded.scene.provenance.input_hash !== trajectory.input_hash ||
      loaded.analysis.input_hash !== trajectory.input_hash ||
      loaded.analysis.derived_from !== trajectory.result_id ||
      (manifest.input_hash && manifest.input_hash !== trajectory.input_hash) ||
      (loaded.field && (loaded.field.input_hash !== trajectory.input_hash || loaded.field.derived_from !== trajectory.result_id))) {
    throw new Error("该方案的几何、轨迹、分析或聚合场关联不一致。");
  }
  return {manifest, ...loaded, timing: trajectoryTiming(trajectory)};
}

export function readWorkbenchPose(params) {
  try {
    const pose = JSON.parse(params.get("pose"));
    const vector = (value) => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
    return pose && vector(pose.position) && vector(pose.target) ? pose : {};
  } catch {
    return {};
  }
}

export async function requestLiveWorkbench(id, action, payload) {
  const path = ["/api/workbench/live", id && encodeURIComponent(id), action].filter(Boolean).join("/");
  const response = await fetch(path, {
    signal: AbortSignal.timeout(!id || action === "layout" ? 40000 : 12000),
    ...(payload && {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(payload)}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message || `HTTP ${response.status}`);
  if (result.schema_version !== "1.0.0" || result.source !== "stddn" || (id && result.live_id !== id)) {
    throw new Error("实时帧与当前仿真会话不一致。");
  }
  return result;
}
