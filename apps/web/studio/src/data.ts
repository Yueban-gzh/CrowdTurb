import { loadBaseline, readRunView } from "./run-views.mjs";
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
export function loadRun(runId: string, signal?: AbortSignal, onStage?: (stage: string) => void): Promise<Bundle> {
  return loadBaseline(runId, api, signal, onStage);
}
export function loadRunView(bundle: Bundle, key: string, signal: AbortSignal) {
  return readRunView(bundle, key, api, signal);
}
