import { useState } from "react";
import { ArrowDownToLine, Check, LoaderCircle } from "lucide-react";

export default function DecisionPanel({ bundle, candidate, decision, error, disabled, onRecord, onExport }: {
  bundle: any; candidate: string; decision: any; error: string; disabled: boolean;
  onRecord: (choice: string, note: string) => Promise<void>; onExport: (value: any) => void;
}) {
  const related = decision?.candidate_id === candidate;
  const [choice, setChoice] = useState(related ? decision.selected_view : "");
  const [note, setNote] = useState(related ? decision.note : "");
  const [working, setWorking] = useState(false), [failure, setFailure] = useState("");
  const canRetainCandidate = bundle.run.applicable_candidates?.includes(candidate);
  const current = related && decision.storage === "current_browser" && decision.selected_view === choice && decision.note === note.trim();
  async function record() {
    setWorking(true); setFailure("");
    try { await onRecord(choice, note); }
    catch (e: any) { setFailure(e.message); }
    finally { setWorking(false); }
  }
  return <div className="property-section decision-panel">
    <h3>选用哪个方案</h3>
    <p className="property-note">先选择，再保留所选布局的新版本并记录判断。修改不会覆盖本次计算。</p>
    <button className={"outlined full " + (choice === "baseline" ? "chosen" : "")} aria-pressed={choice === "baseline"} disabled={disabled || working} onClick={() => setChoice("baseline")}>保留原方案 A{choice === "baseline" && <Check size={14} />}</button>
    <button className={"outlined full " + (choice === candidate ? "chosen" : "")} aria-pressed={choice === candidate} disabled={disabled || working || !canRetainCandidate} onClick={() => setChoice(candidate)}>选择修改方案 B{choice === candidate && <Check size={14} />}</button>
    {!canRetainCandidate && <p className="property-note">此记录的修改方案可回放。要保留它，请用可编辑布局重新计算一条对比。</p>}
    <label className="decision-note">选择理由（可选）<textarea aria-label="方案选择理由" rows={3} maxLength={2000} disabled={disabled || working} placeholder="例如：更重视全部人员离场时间，因此保留原方案。" value={note} onChange={(e) => setNote(e.target.value)} /></label>
    <button className="outlined full decision-record" disabled={disabled || working || !choice || current} onClick={record}>{working ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}{working ? "正在保留布局…" : current ? `已记录 · 布局 V${decision.saved_revision}` : "保留布局并记录选择"}</button>
    {(failure || error) && <p className="parameter-error" role="alert">{failure || error}</p>}
    {decision && <div className="decision-receipt" data-testid="decision-receipt"><b>{decision.storage === "current_page" ? "仅本页记录" : "本浏览器已记录"}：{decision.selected_view === "baseline" ? "原方案 A" : `方案 ${decision.selected_view}`}</b><span>比较对象 {decision.candidate_id} · 布局 V{decision.saved_revision}</span><span>{new Date(decision.recorded_at).toLocaleString("zh-CN")}</span>{decision.note && <p>{decision.note}</p>}</div>}
    <p className="property-note">布局版本保存在本地服务。选择理由与选用标记保存在当前浏览器，可导出备份；换浏览器不会自动同步。</p>
    <button className="text-action" onClick={() => onExport({
      format: "archflow-studio-comparison-1", run_id: bundle.run.run_id,
      baseline: { view_id: "baseline", input_hash: bundle.views.baseline.trajectory.input_hash, stats: bundle.views.baseline.stats },
      candidate: { view_id: candidate, input_hash: bundle.views[candidate].trajectory.input_hash, stats: bundle.views[candidate].stats },
      draft_choice: choice || null, draft_note: note, saved_decision: related ? decision : null,
      comparison_conditions: "same saved run", note: "包含指标取舍，不是安全认证",
    })}><ArrowDownToLine size={14} />导出真实比较记录</button>
  </div>;
}
