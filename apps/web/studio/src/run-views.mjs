import { loadWorkbenchView } from "../../workbench-api.js";
import { timing, candidateScene, objectsFor } from "./model.mjs";

// run.views describes the archive. views holds only the currently resident results.
export async function loadBaseline(id, api, signal, onStage) {
  const result = await api(`/api/workbench/runs/${encodeURIComponent(id)}`, undefined, signal);
  if (result.run.status !== "succeeded")
    throw new Error("这次计算还没有完成，请在运行记录中查看状态。");
  if (result.run.run_id !== id || !result.run.views?.includes("baseline"))
    throw new Error("运行记录与请求不一致或缺少原方案。");
  const bundle = { run: result.run, native: result.scene, views: {}, objects: objectsFor(result.scene) };
  onStage?.("正在读取原方案的人员轨迹与离场记录");
  bundle.views.baseline = await readRunView(bundle, "baseline", api, signal);
  return bundle;
}

export async function readRunView(bundle, key, api, signal) {
  const { run, native: base } = bundle;
  if (!run.views.includes(key)) throw new Error("这个方案没有可读取的计算结果。");
  const proposal = run.comparison?.candidates?.find((row) => row.candidate_id === key);
  if (key !== "baseline" && !proposal) throw new Error("这条记录缺少相应的候选说明。");
  const view = await loadWorkbenchView(run.run_id, key, { signal });
  if (view.trajectory.source !== "stddn")
    throw new Error("该入口只加载已保存的 STDDN 结果。");
  if (view.trajectory.result_id !== key || !Number.isFinite(view.analysis.metrics?.congestion_area_time?.value))
    throw new Error("方案的轨迹标识不一致或分析结果不完整。");
  const native = proposal?.candidate_revision
    ? await api(`/api/workbench/runs/${encodeURIComponent(run.run_id)}/views/${encodeURIComponent(key)}/layout`, undefined, signal)
    : candidateScene(base, proposal);
  if (proposal?.candidate_revision && (native.meta?.revision !== view.trajectory.scene_revision ||
      native.meta.revision !== proposal.candidate_revision))
    throw new Error("保存布局版本与该方案轨迹不一致。");
  return { ...view, key, stats: timing(view.trajectory), native };
}

// Keep the visible single result while comparing, plus at most one other candidate.
// A large search should not permanently retain the trajectory of every visited view.
export function withLoadedView(bundle, view, visibleKey) {
  const prior = Object.keys(bundle.views).reverse().find(key => key !== "baseline" && key !== view.key);
  const keep = visibleKey !== "baseline" && visibleKey !== view.key ? visibleKey : prior;
  const views = { baseline: bundle.views.baseline };
  if (keep && bundle.views[keep]) views[keep] = bundle.views[keep];
  views[view.key] = view;
  return { ...bundle, views };
}
