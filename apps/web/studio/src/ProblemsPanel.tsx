import { useEffect, useRef } from "react";
import { AlertCircle, Check, RefreshCw, X } from "lucide-react";
import { objectsFor } from "./model.mjs";
import "./problems.css";
import RepairActions from "./RepairActions";

export default function ProblemsPanel({ scene, check, issues, checking, onCheck, onClose, onLocate, onAction, reference, onRepair }: any) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const previous = document.activeElement as HTMLElement; ref.current?.focus(); return () => { if (previous?.isConnected) previous.focus(); }; }, []);
  const objects = objectsFor(scene);
  const groups = [["error", "需要修正"], ["warning", "可以继续，但需了解"], ["candidate", "本次比较的候选状态"], ["service", "任务与服务状态"]];
  function keys(e: any) {
    if (e.key === "Escape") { e.stopPropagation(); onClose(); }
    if (e.key !== "Tab") return;
    const nodes = [...ref.current!.querySelectorAll<HTMLElement>('button:not(:disabled),summary,[tabindex="0"]')];
    const first = nodes[0], last = nodes.at(-1);
    if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
  }
  return <div className="problems-backdrop" onClick={onClose}><div className="problems-panel" ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label="检查与问题" onClick={(e) => e.stopPropagation()} onKeyDown={keys}>
    <header><div><h2>检查与问题</h2><p>{scene.meta.name} · 当前布局{check.time && ` · ${new Date(check.time).toLocaleTimeString("zh-CN")}`}</p></div><button aria-label="关闭问题清单" onClick={onClose}><X size={18} /></button></header>
    <div className={`problem-check-state ${check.state}`} role="status">{check.state === "valid" ? <Check size={17} /> : <AlertCircle size={17} />}<div><b>{check.state === "valid" ? "当前布局检查通过" : check.state === "invalid" ? "当前布局需要修正" : check.state === "unavailable" ? "检查暂未完成" : "当前布局正在等待检查"}</b><p>{check.state === "valid" ? "还需满足计算范围；比较候选和任务状态在下方单独说明。" : check.state === "invalid" ? "以下是本次已返回的问题；修正后重新检查，其他阶段仍可能发现问题。" : "尚未取得当前布局的完整检查结果，不使用旧的通过状态。"}</p></div></div>
    <button className="outlined full problem-recheck" disabled={checking} onClick={onCheck}><RefreshCw size={14} />{checking ? "正在检查…" : "重新检查当前布局"}</button>
    <div className="problems-scroll">{groups.map(([level, title]) => { const items = issues.filter((i) => i.level === level); return items.length ? <section className={`problem-group ${level}`} key={level}><h3>{title}<span>{items.length}</span></h3>{items.map((issue) => <article className="problem-item" key={issue.id} data-problem-id={issue.id}>
      <small>{issue.source}{issue.floor != null ? ` · L${issue.floor + 1}` : ""}</small><h4>{issue.title}</h4>{issue.detail && <p>{issue.detail}</p>}<p>{issue.reason}</p><p className="problem-advice">{issue.advice}</p><div className="problem-actions">{issue.targets.map((id) => { const object = objects.find((o) => o.id === id); return object ? <button key={id} onClick={() => onLocate(id, issue.action)}>定位：{object.floor < 2 ? `L${object.floor + 1} · ` : ""}{object.name}</button> : null; })}{issue.targets.length === 0 && issue.floor != null && <button onClick={() => onLocate(`floor:${issue.floor}`, issue.action)}>前往 L{issue.floor + 1} 检查</button>}{issue.targets.length === 0 && issue.action !== "building" && <button onClick={() => onAction(issue.action)}>{({ scenario: "前往人群页调整", compare: "查看本次比较", task: "查看任务状态", check: "重新检查" })[issue.action] || "查看详情"}</button>}</div>{issue.source === "当前布局" && <RepairActions key={JSON.stringify(scene)} scene={scene} reference={reference} ids={issue.targets} onRepair={onRepair} disabled={checking} />}<details><summary>原始说明</summary><p>{issue.raw}</p></details>
    </article>)}</section> : null; })}
    {issues.length === 0 && <p className="problem-empty">本次检查没有返回需要处理的问题。</p>}
    <p className="problem-scope">仅汇总现有检查与记录已返回的信息，不假定未检查的阶段已通过。修改不会覆盖历史计算；草稿仍可继续编辑和撤销。</p></div>
  </div></div>;
}
