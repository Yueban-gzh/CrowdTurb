import { loadWorkbenchView } from "../../workbench-api.js";
import { timing, candidateScene, objectsFor } from "./model.mjs";
export type Bundle = {
  run: any;
  native: any;
  views: Record<string, any>;
  objects: any[];
};
export async function api(path: string, body?: unknown, signal?: AbortSignal) {
  const res = await fetch(path, {
    signal,
    ...(body !== undefined
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const data = await res.json();
  if (!res.ok) {
    const error: any = new Error(data.error?.message || `请求失败 (${res.status})`);
    error.status = res.status; error.code = data.error?.code;
    throw error;
  }
  return data;
}
export async function loadSavedVersions(before?: number) {
  const latest = before == null ? (await api("/api/workbench/scene/confirmed")).building : null;
  const top = before ?? latest?.meta.revision ?? 0;
  if (!Number.isSafeInteger(top) || top < 0) throw new Error("保存版本编号无效。");
  const bottom = Math.max(1, top - 7);
  const revisions = Array.from({ length: top ? top - bottom + 1 : 0 }, (_, i) => top - i);
  const versions = await Promise.all(revisions.map(async (revision) =>
    revision === latest?.meta.revision ? latest : (await api(`/api/workbench/scene/confirmed/${revision}`)).building));
  return { versions, older: bottom > 1 ? bottom - 1 : null };
}
export async function loadRun(runId: string): Promise<Bundle> {
  const result = await api(`/api/workbench/runs/${encodeURIComponent(runId)}`);
  if (result.run.status !== "succeeded")
    throw new Error("这次计算还没有完成，请在运行记录中查看状态。");
  const names = result.run.views;
  const loaded = await Promise.all(
    names.map(async (key) => {
      const view: any = await loadWorkbenchView(runId, key);
      if (view.trajectory.source !== "stddn")
        throw new Error("该入口只加载已保存的 STDDN 结果。");
      const proposal = result.run.comparison?.candidates?.find(
        (c) => c.candidate_id === key,
      );
      const native = proposal?.candidate_revision
        ? await api(`/api/workbench/runs/${encodeURIComponent(runId)}/views/${encodeURIComponent(key)}/layout`)
        : candidateScene(result.scene, proposal);
      if (proposal?.candidate_revision && native.meta.revision !== view.trajectory.scene_revision) {
        throw new Error("保存布局版本与该方案轨迹不一致。");
      }
      return [
        key,
        {
          ...view,
          key,
          stats: timing(view.trajectory),
          native,
        },
      ];
    }),
  );
  return {
    run: result.run,
    native: result.scene,
    views: Object.fromEntries(loaded),
    objects: objectsFor(result.scene),
  };
}
