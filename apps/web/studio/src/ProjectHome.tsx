import { ArrowRight, Box, FileImage, Layers, Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import samplePlan from "./assets/floorplans/archive-first.jpg?url";
import "./navigation-preview.css";

type Archive = {
  run_id: string; status: string; scene_name?: string; created_at: string; confirmed_scene_revision?: number;
  comparison?: { baseline_metrics?: { exited_people?: { value: number }; remaining_at_end?: { value: number } }; time_range_s?: [number, number] };
};

function archiveDetails(run: Archive) {
  const metrics = run.comparison?.baseline_metrics;
  const exits = metrics?.exited_people?.value, remaining = metrics?.remaining_at_end?.value;
  const duration = run.comparison?.time_range_s?.[1];
  return [typeof exits === "number" && typeof remaining === "number" ? `${exits + remaining} 人` : "",
    typeof duration === "number" ? `${duration} 秒` : "",
    new Date(run.created_at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }),
    run.confirmed_scene_revision ? `布局 V${run.confirmed_scene_revision}` : "归档布局"].filter(Boolean).join(" · ");
}

export function resultFragment(hash: string) {
  return hash === "#analysis" ? "analysis" : hash === "#compare" ? "compare" : "playback";
}

export function archiveHref(id: string) {
  return `?run=${encodeURIComponent(id)}#analysis`;
}

export default function ProjectHome({ current, version, planUrl, runs, loading, busy, error, keepEditing, onResume, onEdit, onImport, onIfc, onEmpty, onExample, onArchive, onHistory, onRename }: {
  current?: string; version: string; planUrl?: string; runs: Archive[]; loading: boolean; busy: boolean; error: string; keepEditing: boolean;
  onResume: () => void; onEdit: () => void; onImport: () => void; onIfc: () => void; onEmpty: () => void; onExample: (id: string) => void;
  onArchive: (id: string) => void; onHistory: () => void; onRename: (name: string) => void;
}) {
  const [renaming, setRenaming] = useState(false), [name, setName] = useState(current || "");
  const completed = runs.filter((run) => run.status === "succeeded");
  const example = completed.find((run) => run.run_id === "preview-1fa5d9789bf049f392a38fa4549a74e4") || completed[0];
  function confirmName(event: FormEvent) {
    event.preventDefault();
    if (!name.trim()) return;
    onRename(name.trim());
    setRenaming(false);
  }
  return <main className="navigation-home" aria-labelledby="projects-title">
    <header className="navigation-home-header">
      <div><span className="navigation-brand"><Layers size={21} aria-hidden="true" /> 流构 <span>ArchFlow Studio</span></span><span className="navigation-environment">本地试用</span></div>
    </header>
    <div className="navigation-home-content">
      <div className="navigation-home-title">
        <h1 id="projects-title">你的场馆</h1>
        <div className="navigation-import-actions">
          <button className="outlined" onClick={onImport} disabled={busy || loading}><FileImage size={17} />从图纸新建</button>
          <button className="outlined" onClick={onIfc} disabled={busy || loading}><Box size={17} />导入 IFC</button>
        </div>
      </div>
      {error && <p className="parameter-error" role="alert">{error}</p>}
      <div className="navigation-start">
        <section className={'navigation-resume' + (planUrl ? ' has-plan' : '')} aria-label="当前场馆">
          <div className="navigation-resume-content">
            <p>当前场馆</p>
            {renaming ? <form className="navigation-rename" onSubmit={confirmName}>
              <label htmlFor="venue-name">场馆名称</label>
              <input autoFocus id="venue-name" value={name} onChange={(event) => setName(event.target.value)} />
              <div><button className="navigation-primary" type="submit" disabled={!name.trim() || busy}>确认名称</button><button className="outlined" type="button" onClick={() => setRenaming(false)}>取消</button></div>
            </form> : <h2 id="resume-title">{loading ? "正在读取…" : current || "准备第一个场馆"}</h2>}
            {current ? <span className="navigation-resume-status">{version}</span> : <p>导入一张楼层图，或打开双层场馆示例。</p>}
            {current && !renaming && <button className="navigation-rename-trigger" disabled={busy || loading} onClick={() => { setName(current); setRenaming(true); }}>改场馆名</button>}
            {current && <div className="navigation-resume-actions">
              <button className="navigation-primary" disabled={loading || busy} onClick={onResume}>进入实时观察 <ArrowRight size={15} /></button>
              <button className="navigation-edit" disabled={loading || busy} onClick={onEdit}>修改布局</button>
            </div>}
          </div>
          {planUrl && <figure className="navigation-plan"><img src={planUrl} alt="当前场馆平面底图" /><figcaption>当前底图</figcaption></figure>}
        </section>
        <div className="navigation-start-actions">
          <button className="navigation-action" onClick={onEmpty} disabled={busy || loading}><Plus size={19} /><span><b>建立空场馆</b><small>从空白布局开始绘制</small></span><ArrowRight size={15} /></button>
          <button className="navigation-action" disabled={!example || loading || busy} onClick={() => example && onExample(example.run_id)}><Box size={19} /><span><b>使用示例</b><small>查看双层场馆与已有仿真</small></span><ArrowRight size={15} /></button>
          <figure className="navigation-example"><img src={samplePlan} alt="" /><figcaption>测绘图示例 · McCabe College</figcaption></figure>
        </div>
      </div>
      <section className="navigation-archives" aria-labelledby="archive-title">
        <div className="navigation-list-heading"><h2 id="archive-title">近期计算</h2><button className="outlined" onClick={onHistory}>查看全部记录</button></div>
        {completed.slice(0, 3).map((run) => <article key={run.run_id} className="navigation-archive">
          <div><strong>{run.scene_name || "双层场馆"}</strong><small>{archiveDetails(run)}</small></div>
          <a href={archiveHref(run.run_id)} target={keepEditing ? "_blank" : undefined} rel={keepEditing ? "noopener" : undefined} onClick={(event) => {
            if (keepEditing || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault(); onArchive(run.run_id);
          }}>查看分析 <ArrowRight size={14} /></a>
        </article>)}
        {!loading && !completed.length && <p>完成首次计算后，可以在这里回看结果。</p>}
      </section>
    </div>
  </main>;
}
