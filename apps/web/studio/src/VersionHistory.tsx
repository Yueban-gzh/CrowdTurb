import { useEffect, useState } from "react";
import { ChevronRight, Clock3, Layers, LoaderCircle } from "lucide-react";
import { loadSavedVersions } from "./data";
import { statusLabels } from "./model.mjs";
import { filterRuns, runStatus } from "./run-model.mjs";

export default function VersionHistory({ runs, currentRevision, currentRun, disabled, onOpenVersion, onOpenRun, onTask }: {
  runs: any[]; currentRevision: number | null; currentRun: string;
  disabled: boolean; onOpenVersion: (scene: any) => void;
  onOpenRun: (id: string, view?: string) => void;
  onTask: (id: string) => void;
}) {
  const [versions, setVersions] = useState<any[]>([]), [older, setOlder] = useState<number | null>(null);
  const [loading, setLoading] = useState(true), [error, setError] = useState("");
  const [tab, setTab] = useState("layouts");
  const [query, setQuery] = useState(""), [status, setStatus] = useState("");
  const visible = filterRuns(runs, query, status);
  useEffect(() => {
    let canceled = false;
    loadSavedVersions().then((d) => { if (!canceled) { setVersions(d.versions); setOlder(d.older); } })
      .catch((e) => { if (!canceled) setError(e.message); })
      .finally(() => { if (!canceled) setLoading(false); });
    return () => { canceled = true; };
  }, []);
  async function loadOlder() {
    setLoading(true); setError("");
    try { const d = await loadSavedVersions(older); setVersions((v) => [...v, ...d.versions]); setOlder(d.older); }
    catch (e: any) { setError(e.message); }
    finally { setLoading(false); }
  }
  return <div className="version-history">
    <div className="history-tabs" role="tablist" aria-label="记录类型">
      <button role="tab" aria-selected={tab === "layouts"} onClick={() => setTab("layouts")}><Layers size={14} />布局版本</button>
      <button role="tab" aria-selected={tab === "runs"} onClick={() => setTab("runs")}><Clock3 size={14} />计算记录 <small>{runs.length}</small></button>
    </div>
    {tab === "layouts" ? <div role="tabpanel" aria-label="已保存布局版本">
      <p className="history-explanation">每次保存都会保留新版本。打开布局用于继续编辑；查看结果会打开明确关联的那次计算。</p>
      {error && <p className="parameter-error" role="alert">读取版本失败：{error}</p>}
      {!loading && !versions.length && !error && <p className="history-empty">还没有已保存布局。可先修改并保存，已有计算仍在“计算记录”中。</p>}
      {versions.map((v) => {
        const revision = v.meta.revision, source = v.applied_from;
        const linked = runs.filter((r) => r.confirmed_scene_revision === revision && r.status === "succeeded");
        const origin = source && runs.find((r) => r.run_id === source.run_id && r.status === "succeeded" && r.views?.includes(source.candidate_id));
        const population = v.floors.reduce((n, f) => n + f.crowd.zones.reduce((n, z) => n + z.count, 0), 0);
        return <article className="version-card" key={revision} data-revision={revision}>
          <div className="version-card-title"><b>V{revision} · {v.meta.name}</b>{currentRevision === revision && <span>当前布局</span>}</div>
          <p>{population} 人 · {v.floors[0].params.T} s · 楼梯 {v.stair.width_m} m</p>
          <small>{source ? `来自计算 ${source.run_id} · 方案 ${source.candidate_id}` : "保存的双层布局"}</small>
          <div className="version-card-actions">
            <button className="outlined" disabled={disabled} onClick={() => onOpenVersion(v)}>打开 V{revision} 继续编辑</button>
            {linked.slice(0, 3).map((r, i) => <button key={r.run_id} className="quiet" disabled={disabled} onClick={() => onOpenRun(r.run_id)}>查看{linked.length > 1 ? `结果 ${i + 1}` : "计算结果"}<ChevronRight size={13} /></button>)}
            {!linked.length && origin && <button className="quiet" disabled={disabled} onClick={() => onOpenRun(source.run_id, source.candidate_id)}>查看来源方案结果<ChevronRight size={13} /></button>}
          </div>
          {!linked.length && !origin && <p className="version-uncomputed">尚无明确关联的计算记录</p>}
        </article>;
      })}
      {loading && <p className="history-empty"><LoaderCircle size={14} className="spin" />正在读取布局版本</p>}
      {!loading && older && <button className="outlined full" onClick={loadOlder}>加载更早版本</button>}
    </div> : <div role="tabpanel" aria-label="已保存计算记录" className="run-list">
      <p className="history-explanation">每条计算保留自己的输入和结果。旧记录中的场景修订号不自动等同于已保存布局版本号。</p>
      <div className="history-filters">
        <input type="search" aria-label="搜索计算记录" placeholder="搜索场景名、版本或运行编号" value={query} onChange={e => setQuery(e.target.value)} />
        <select aria-label="筛选计算状态" value={status} onChange={e => setStatus(e.target.value)}>
          <option value="">全部状态</option><option value="succeeded">已完成</option>
          <option value="queued">等待计算</option><option value="running">计算中</option>
          <option value="failed">计算失败</option><option value="cancelled">已取消</option>
        </select>
      </div>
      {!visible.length && <p className="history-empty">{runs.length ? "没有匹配的记录，请修改搜索词或状态。" : "还没有计算记录。"}</p>}
      {visible.map((r) => <button key={r.run_id} onClick={() => r.status === "succeeded" ? onOpenRun(r.run_id) : onTask(r.run_id)} disabled={disabled}>
        <div className="run-thumbnail"><Clock3 size={25} /></div>
        <div><b>{r.scene_name || "双层场景"}{r.run_id === currentRun ? " · 当前计算" : ""}</b>
          <span>{new Date(r.created_at).toLocaleString("zh-CN")} · {runStatus(r) === "cancelled" ? "已取消" : statusLabels[r.status] || r.status}</span>
          <span>{r.confirmed_scene_revision ? `输入布局 V${r.confirmed_scene_revision}` : "独立输入快照"} · {r.views?.length || 0} 组结果</span><small>{r.run_id}</small>
          {r.retry_of && <small>重试自 {r.retry_of}</small>}
          {r.status !== "succeeded" && <span>{r.error?.message || "查看任务进度"}</span>}
        </div><ChevronRight size={18} />
      </button>)}
    </div>}
  </div>;
}
