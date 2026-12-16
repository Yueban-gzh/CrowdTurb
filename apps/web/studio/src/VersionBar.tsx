import { ChevronRight, Layers } from "lucide-react";
import { sceneChanges, versionState } from "./versions.mjs";

export default function VersionBar({ native, draft, saved, run, viewKey, before, draftFrom, unavailable, loading, failed, onHistory }: {
  native: any; draft: any; saved: any; run: any; viewKey: string; before: any; draftFrom: string; unavailable: boolean; loading?: boolean; failed?: boolean; onHistory: () => void;
}) {
  const state = unavailable ? { title: `方案 ${viewKey} · ${loading ? failed ? "读取失败" : "读取中" : "尚无结果"}`, detail: "当前只显示原方案，未套用其他方案的回放。", savedRevision: null } : versionState(native, draft, saved, run, viewKey);
  const changes = unavailable ? [] : sceneChanges(before, native);
  return <div className={"version-bar " + (draft ? "is-draft" : "")} data-testid="version-context">
    <div><strong><Layers size={13} />{state.title}</strong><span title={run?.run_id}>{state.detail}{draft && draftFrom ? ` 修改起点：${draftFrom}。` : ""}{!draft && state.savedRevision && state.savedRevision !== run?.confirmed_scene_revision ? ` 另存布局 V${state.savedRevision}。` : ""}{!draft && !unavailable && run ? ` 计算 ${run.run_id.slice(-8)}` : ""}</span></div>
    {changes.length > 0 && <details className="change-summary"><summary>主要修改 · {changes.length} 项</summary><div>{changes.map((c, i) => <p key={i}><b>{c.label}</b><span>{c.before} → {c.after} {c.unit}</span></p>)}</div></details>}
    <button onClick={onHistory} title="查看布局版本与计算记录">查看版本<ChevronRight size={13} /></button>
  </div>;
}
