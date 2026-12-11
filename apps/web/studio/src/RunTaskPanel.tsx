import { Check, ChevronDown, ChevronUp, Clock3, LoaderCircle, X } from "lucide-react";
import { taskSummary } from "./run-model.mjs";

export default function RunTaskPanel({ job, expanded, connectionError, openingError, onToggle, onDismiss, onReconnect, onResults, onAdjust, onProblems }: {
  job: any; expanded: boolean; connectionError: string; openingError: string;
  onToggle: () => void; onDismiss: () => void; onReconnect: () => void;
  onResults: (mode: string) => void; onAdjust: () => void;
  onProblems: () => void;
}) {
  const summary = taskSummary(job), done = job.status === "succeeded", failed = job.status === "failed", active = !done && !failed;
  return <section className={"run-task-panel " + (expanded ? "expanded" : "compact")} aria-label="计算任务">
    <div className="run-task-heading"><button className="run-task-toggle" onClick={onToggle}>{active ? <LoaderCircle size={15} className={connectionError ? "" : "spin"} /> : done ? <Check size={15} /> : <Clock3 size={15} />}<strong>{connectionError ? "任务连接中断" : summary.stage}</strong>{expanded ? <ChevronDown size={14} /> : <ChevronUp size={14} />}</button>{!active && <button className="icon-button" aria-label="收起本次任务通知" onClick={onDismiss}><X size={14} /></button>}</div>
    {expanded && <div className="run-task-content"><p className="run-task-source">{job.confirmed_scene_revision ? `输入布局 V${job.confirmed_scene_revision}` : "保存的任务输入"}<span>{job.run_id}</span></p>
      {connectionError ? <div className="parameter-error" role="alert"><p>暂时无法读取状态，后台可能仍在计算。重新连接只查询状态，不会重复提交。</p><small>{connectionError}</small><button className="outlined full" onClick={onReconnect}>重新连接任务</button></div> : job.baseline_only ? <p className="run-task-counts">单次运行 · 当前方案</p> : <p className="run-task-counts">{summary.attempts == null ? "此记录没有逐候选进度。" : `候选已开始 ${summary.attempts} 次${summary.limit == null ? "" : `，上限 ${summary.limit} 次`}；已完成 ${summary.completed} 个。`}<small>{job.baseline_run_id ? "原方案沿用已保存的结果。" : "当前布局单独计算，不占候选次数。"}</small></p>}
      {summary.rows.length > 0 && <div className="run-candidate-list" aria-label="候选计算状态">{summary.rows.map((row) => <div key={row.candidate_id} data-candidate={row.candidate_id}><b>{row.candidate_id}</b><span>{row.label}</span>{row.reasons?.length > 0 && <p>{row.reasons.join("；")}</p>}</div>)}</div>}
      {failed && <div className="parameter-error" role="alert">{job.error?.message || "这次计算失败，输入版本和原结果仍保留。"}</div>}
      {openingError && <div className="parameter-error" role="alert">计算已完成，但结果暂未打开：{openingError}</div>}
      {done && <p className="property-note">计算完成表示本次观察和结果整理已完成。若仍有人在场，剩余人数与轨迹会保留；不表示全部离场。</p>}
      {done && <div className="run-result-actions"><button className="outlined" onClick={() => onResults("playback")}>查看回放</button><button className="outlined" onClick={() => onResults("analysis")}>查看分析</button>{job.comparison && <button className="outlined" onClick={() => onResults("compare")}>比较方案</button>}</div>}
      {failed && <button className="outlined full" onClick={onAdjust}>返回检查输入</button>}
      <button className="text-action" onClick={onProblems}>查看问题清单与候选原因</button>
      {active && !connectionError && <p className="property-note">可收起面板查看场馆；收起或关闭页面不会取消后台计算。</p>}
    </div>}
  </section>;
}
