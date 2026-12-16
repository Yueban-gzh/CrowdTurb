import { Check, ChevronDown, ChevronUp, Clock3, LoaderCircle, X } from "lucide-react";
import { useState } from "react";
import { taskInputSource, taskSummary, runStatus } from "./run-model.mjs";

export default function RunTaskPanel({ job, expanded, connectionError, openingError, onToggle, onDismiss, onReconnect, onResults, onAdjust, onProblems, onControl, onStopTracking }: {
  job: any; expanded: boolean; connectionError: string; openingError: string;
  onToggle: () => void; onDismiss: () => void; onReconnect: () => void;
  onResults: (mode: string) => void; onAdjust: () => Promise<void>;
  onProblems: () => void;
  onControl: (action: "cancel" | "retry") => Promise<void>;
  onStopTracking: () => void;
}) {
  const summary = taskSummary(job), done = job.status === "succeeded", failed = job.status === "failed", active = !done && !failed;
  const input = taskInputSource(job);
  const [confirming, setConfirming] = useState(false), [actionPending, setActionPending] = useState("");
  const pending = !!actionPending;
  const [error, setError] = useState("");
  async function control(action: "cancel" | "retry" | "inspect") {
    if (pending) return;
    setActionPending(action); setError("");
    try { if (action === "inspect") await onAdjust(); else await onControl(action); }
    catch (e: any) { setError(action === "inspect" ? `无法恢复${input.label}：${e.message}` : e.message); }
    finally { setActionPending(""); setConfirming(false); }
  }
  return <section className={"run-task-panel " + (expanded ? "expanded" : "compact")} aria-label="计算任务">
    <div className="run-task-heading"><button className="run-task-toggle" onClick={onToggle}>{active ? <LoaderCircle size={15} className={connectionError ? "" : "spin"} /> : done ? <Check size={15} /> : <Clock3 size={15} />}<strong>{connectionError ? "任务连接中断" : summary.stage}</strong>{expanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}</button>{!active && <button className="icon-button" aria-label="收起本次任务通知" onClick={onDismiss}><X size={14} /></button>}</div>
    {expanded && <div className="run-task-content"><p className="run-task-source">{input.source}<span>{job.run_id}</span></p>
      {input.parameter && <p className="run-task-counts">原对比参数 · {input.parameter}</p>}
      {connectionError ? <div className="parameter-error" role="alert"><p>暂时无法读取状态，后台可能仍在计算。重新连接只查询状态，不会重复提交。</p><small>{connectionError}</small><button className="outlined full" onClick={onReconnect}>重新连接任务</button></div> : job.baseline_only ? <p className="run-task-counts">单次运行 · 当前方案</p> : <p className="run-task-counts">{summary.attempts == null ? "此记录没有逐候选进度。" : `候选已开始 ${summary.attempts} 次${summary.limit == null ? "" : `，上限 ${summary.limit} 次`}；已完成 ${summary.completed} 个。`}<small>{job.baseline_run_id ? "原方案沿用已保存的结果。" : "当前布局单独计算，不占候选次数。"}</small></p>}
      {connectionError && <button className="text-action" onClick={onStopTracking}>停止跟踪，保留后台任务</button>}
      {summary.rows.length > 0 && <div className="run-candidate-list" aria-label="候选计算状态">{summary.rows.map((row) => <div key={row.candidate_id} data-candidate={row.candidate_id}><b>{row.candidate_id}</b><span>{row.label}</span>{row.reasons?.length > 0 && <p>{row.reasons.join("；")}</p>}</div>)}</div>}
      {Number.isFinite(job.elapsed_s) && <p className="run-task-counts">{job.status === "queued" ? "已等待" : "用时"} {job.elapsed_s.toFixed(1)} 秒</p>}
      {job.retry_of && <p className="run-task-source">重试自 <span>{job.retry_of}</span></p>}
      {failed && (runStatus(job) === "cancelled"
        ? <p className="property-note" role="status">{job.error.message}</p>
        : <div className="parameter-error" role="alert">{job.error?.message || "这次计算失败，输入版本和原结果仍保留。"}</div>)}
      {error && <p className="parameter-error" role="alert">{error}</p>}
      {["queued", "running"].includes(job.status) && !connectionError &&
        (confirming ? <><p className="property-note">将停止本次计算。保留原始输入和已有结果，之后可重新提交。</p>
          <div className="run-result-actions">
            <button className="outlined" disabled={pending} onClick={() => setConfirming(false)}>继续计算</button>
            <button className="outlined" disabled={pending} onClick={() => void control("cancel")}>{pending ? "正在取消…" : "确认取消计算"}</button>
          </div></> : <button className="text-action" onClick={() => setConfirming(true)}>取消计算</button>)}
      {openingError && <div className="parameter-error" role="alert">计算已完成，但结果暂未打开：{openingError}</div>}
      {done && <p className="property-note">计算完成表示本次观察和结果整理已完成。若仍有人在场，剩余人数与轨迹会保留；不表示全部离场。</p>}
      {done && <div className="run-result-actions"><button className="outlined" onClick={() => onResults("playback")}>查看回放</button><button className="outlined" onClick={() => onResults("analysis")}>查看分析</button>{job.comparison && <button className="outlined" onClick={() => onResults("compare")}>比较方案</button>}</div>}
      {failed && <div className="run-result-actions">
        <button className="outlined" disabled={pending || input.invalid} onClick={() => void control("inspect")}>{actionPending === "inspect" ? "正在读取…" : input.action}</button>
        <button className="outlined" disabled={pending} onClick={() => void control("retry")}>{actionPending === "retry" ? "正在提交…" : "按原输入重试"}</button>
      </div>}
      <button className="text-action" onClick={onProblems}>查看问题清单与候选原因</button>
      {active && !connectionError && <p className="property-note">可收起面板查看场馆；收起或关闭页面不会取消后台计算。</p>}
    </div>}
  </section>;
}
