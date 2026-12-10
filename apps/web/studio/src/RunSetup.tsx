import { useState } from "react";
import { Check, ChevronRight, LoaderCircle, Play, X } from "lucide-react";
import { executionLimits, executionProblems, optimizationRequest, runParameters, runSummary } from "./run-model.mjs";
import { sceneChanges } from "./versions.mjs";

export default function RunSetup({ setup, phase, error, uncertain, onHistory, onClose, onStart, onPeople, settings, onSettings, onProblems }: {
  setup: any; phase: string; error: string; uncertain: boolean; onHistory: () => void; onClose: () => void; onStart: (options: any) => void; onPeople: () => void; settings: any; onSettings: (settings: any) => void; onProblems: () => void;
}) {
  const parameters = runParameters(setup.scene);
  const { selected, maxRuns, limits } = settings;
  const setSelected = (selected: string) => onSettings({ ...settings, selected });
  const setMaxRuns = (maxRuns: string) => onSettings({ ...settings, maxRuns });
  const [inputError, setInputError] = useState("");
  const selectionValid = parameters.some((p) => p.id === selected);
  const parameter = parameters.find((p) => p.id === selected) || parameters[0];
  const [budgetKey, budgetLabel, budgetUnit, budgetNote] = parameter.budget;
  const summary = runSummary(setup.scene), changes = sceneChanges(setup.before, setup.scene), locked = !!phase;
  const limitsProblems = executionProblems(setup.scene);
  function submit(e: any) {
    e.preventDefault(); setInputError("");
    try { onStart(optimizationRequest(setup.scene, selected, maxRuns, limits)); }
    catch (e: any) { setInputError(e.message); }
  }
  return <div className="modal-backdrop" onClick={() => !locked && onClose()}><section className="modal run-setup" role="dialog" aria-modal="true" aria-label="本次计算设置" onClick={(e) => e.stopPropagation()}>
    <div className="modal-title"><h2>本次计算</h2><button className="icon-button" aria-label="关闭计算设置" disabled={locked} onClick={onClose}><X size={18} /></button></div>
    <p className="modal-description">确认当前输入，再比较一个允许调整的建筑参数。人员、模型和观察时长在本次比较中保持一致。</p>
    <div className="run-input-summary" aria-label="本次输入摘要"><strong>{setup.savedRevision ? `输入布局 V${setup.savedRevision}` : "当前布局 · 开始后保存为新版本"}</strong><div><span>L1 · {summary.counts[0]} 人</span><span>L2 · {summary.counts[1]} 人</span><span>共 {summary.total} 人</span><span>观察 {summary.duration} s</span></div><small>保存输入不代表已通过本次计算的全部检查。</small></div>
    <p className="property-note">当前计算范围：两层合计最多 {executionLimits.people} 人、观察时长最多 {executionLimits.seconds} 秒。几何检查通过仍须满足计算范围。</p>
    <button className="text-action" type="button" onClick={onProblems}>查看当前输入的问题</button>
    {limitsProblems.length > 0 && <div className="parameter-error" role="alert" data-testid="execution-limit-issues"><b>开始前需要调整人群设置</b>{limitsProblems.map((p) => <p key={p}>{p}</p>)}<button type="button" className="outlined full" onClick={onPeople}>前往人群页调整</button></div>}
    {changes.length > 0 && <details className="run-changes"><summary>相对打开的方案，主要修改 {changes.length} 项</summary>{changes.map((c, i) => <p key={i}>{c.label}<span>{c.before} → {c.after} {c.unit}</span></p>)}</details>}
    <form noValidate onSubmit={submit}>
      <label className="run-field">比较哪一项<select aria-label="本次比较参数" value={selected} disabled={locked} onChange={(e) => { setSelected(e.target.value); setInputError(""); }}>{!selectionValid && <option value={selected} disabled>原选参数已不可用，请重新选择</option>}{parameters.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
      <p className="run-parameter-range">当前 {parameter.value} {parameter.unit}，允许范围 {parameter.min}～{parameter.max} {parameter.unit}</p>
      <div className="run-settings-grid"><label className="run-field">候选最多执行数量<div><input aria-label="候选最多执行数量" type="number" min={1} max={6} step={1} value={maxRuns} disabled={locked} onChange={(e) => setMaxRuns(e.target.value)} /><span>个</span></div></label><label className="run-field">{budgetLabel}<div><input aria-label="本次修改额度" type="number" min={0} step="any" value={limits[budgetKey]} disabled={locked} onChange={(e) => onSettings({ ...settings, limits: { ...limits, [budgetKey]: e.target.value } })} /><span>{budgetUnit}</span></div></label></div>
      <p className="property-note">{budgetNote}</p>
      <div className="run-explanation"><Check size={15} /><p>当前布局计算 1 组，另外最多执行 {maxRuns || "—"} 个修改候选。无效、重复或超过额度的候选会说明原因，实际执行数量可能更少。</p></div>
      {(inputError || error) && <div className="parameter-error" role="alert">{inputError || error}<button type="button" className="outlined full" onClick={onProblems}>查看问题清单与修改位置</button></div>}
      {uncertain && <button type="button" className="outlined full" onClick={onHistory}>先查看计算记录</button>}
      {phase && <p className="run-starting" role="status"><LoaderCircle size={14} className="spin" />{phase}</p>}
      <div className="run-setup-actions"><button className="outlined" type="button" disabled={locked} onClick={onClose}>返回调整<ChevronRight size={13} /></button><button className="run-button" type="submit" disabled={locked || !selectionValid || limitsProblems.length > 0}><Play size={14} />检查并开始计算</button></div>
      <p className="property-note">开始后检查几何、人群和楼层通路。校验失败时保留当前布局，不创建计算任务；后台计算开始后可刷新重新连接。</p>
    </form>
  </section></div>;
}
