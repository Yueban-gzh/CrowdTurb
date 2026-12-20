import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { api } from "./data";
import { compareObjectives, ORIGINAL_PLAN } from "./recommendation.mjs";
import { candidateLabels, comparisonTarget } from "./run-model.mjs";

type ExitTimes = Record<string, number | null>;
const units = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3 });
function combinationLabel(change: any) {
  if ("stair_width_m" in change) return `楼梯 ${change.stair_width_m} 米`;
  const floor = change.floor_index === 0 ? "一层" : "二层";
  if (change.exit_id || change.passage_id) return `${floor} ${change.exit_id || change.passage_id} ${change.width} 米`;
  return `${floor}设施 ${change.facility_id}${change.center ? ` · 位置 ${change.center.join(" / ")} 米` : ""}${change.rotation_deg != null ? ` · 方向 ${change.rotation_deg}°` : ""}`;
}

export default function CandidateOverview({ runId, comparison, parameter, selected, baselineTime, horizon, selectedChanges, disabled, onSelect, onRetry, children }: {
  runId: string; comparison: any; parameter: any; selected: string; baselineTime: number | null; horizon: number; selectedChanges?: number; disabled: boolean;
  onSelect: (id: string) => void; onRetry: (row: any) => void; children?: ReactNode;
}) {
  const [exitTimes, setExitTimes] = useState<ExitTimes | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const measured = comparison.candidates.filter((row: any) => row.metrics);
  useEffect(() => {
    if (!measured.length) return;
    const controller = new AbortController();
    setError(false);
    api(`/api/workbench/runs/${encodeURIComponent(runId)}/exit-times`, undefined, controller.signal)
      .then(data => { if (!controller.signal.aborted) setExitTimes(data.completion_s); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [runId, measured.length, attempt]);

  const baseline = comparison.baseline_metrics;
  const scored = (metrics: any, complete?: number | null) => ({
    remaining: metrics.remaining_at_end.value,
    congestion: metrics.congestion_area_time.value,
    complete: metrics.remaining_at_end.value || !metrics.exited_people.value ? null : complete ?? undefined,
  });
  const plans = Object.fromEntries([[ORIGINAL_PLAN, scored(baseline, baselineTime)], ...measured.map((row: any) =>
    [row.candidate_id, scored(row.metrics, exitTimes?.[row.candidate_id])])]) as Record<string, ReturnType<typeof scored>>;
  const choices = compareObjectives([plans], { timingReady: Object.values(plans).every(plan => plan.complete !== undefined) });

  function cells(metrics: any, key: string) {
    if (!metrics) return <><td>—</td><td>—</td><td>—</td></>;
    const { remaining, congestion, complete } = plans[key];
    const original = plans[ORIGINAL_PLAN];
    const remainingDiff = remaining - original.remaining;
    const timeDiff = complete != null && original.complete != null ? complete - original.complete : 0;
    const difference = congestion - original.congestion;
    return <><td>{remaining} 人{remaining > 0 && <small>已离场 {metrics.exited_people.value} 人</small>}
      {remainingDiff !== 0 && <small>比原方案{remainingDiff < 0 ? "少剩" : "多剩"} {Math.abs(remainingDiff)} 人</small>}
      {choices.fewestRemaining.includes(key) && <small>剩余最少</small>}</td><td>
      {complete == null
        ? remaining > 0 ? "未全部离场" : !metrics.exited_people.value ? "无初始人员" : error || exitTimes ? "暂无时间" : "正在读取…"
        : <>{complete.toFixed(2)} s
          {Math.abs(timeDiff) >= 0.005 && <small>比原方案{timeDiff < 0 ? "早" : "晚"} {Math.abs(timeDiff).toFixed(2)} 秒</small>}
          {choices.fastest.includes(key) && <small>{choices.fastest.length > 1 ? "并列最快（1 秒内）" : "清空最快"}</small>}</>}
    </td><td>{units.format(congestion)} m²·s {choices.lowestCongestion.includes(key) && <small>拥堵最低</small>}
      {Math.abs(difference) >= 0.001 && <small>比原方案{difference < 0 ? "少" : "多"} {units.format(Math.abs(difference))} m²·s</small>}</td></>;
  }

  return <section className="candidate-overview" aria-label="候选总览">
    <header><div><h2>方案总览</h2><p>基准 {baseline.exited_people.value + baseline.remaining_at_end.value} 人 · 观察 {units.format(horizon)} 秒</p></div>{children}</header>
    <div className="comparison-table-scroll" tabIndex={0} role="region" aria-label="方案指标表，可滚动">
      <table className="comparison-table" aria-label="原方案与候选方案">
        <thead><tr><th scope="col">方案与改动</th><th scope="col">观察结束时剩余</th><th scope="col">全员离场时间</th><th scope="col">累计拥堵量</th><th scope="col">本次结果</th></tr></thead>
        <tbody>
          <tr><th scope="row">原方案{parameter && <span>{parameter.label} · {parameter.value} {parameter.unit}</span>}</th>
            {cells(baseline, ORIGINAL_PLAN)}<td>对照方案</td></tr>
          {comparison.candidates.map((row: any) => {
            const target = comparisonTarget(row, parameter);
            const combined = Array.isArray(comparison.policy?.combination);
            const name = row.candidate_revision ? `布局 V${row.candidate_revision}`
              : `${combined ? "组合" : "方案"} ${row.candidate_id}`;
            const change = target != null ? `${parameter.label} ${parameter.value} → ${target} ${parameter.unit}`
              : combined ? row.changes.map(combinationLabel).join(" · ")
                : row.layout_changes?.length ? row.layout_changes.join("、")
                  : row.candidate_revision && selected === row.candidate_id && selectedChanges ? `改动 ${selectedChanges} 项` : undefined;
            const canRetry = parameter && target != null && !row.metrics && row.status !== "incomparable";
            return <tr key={row.candidate_id} className={selected === row.candidate_id ? "selected" : ""} data-candidate-result={row.candidate_id}>
              <th scope="row"><button className="candidate-card-details" type="button" aria-pressed={selected === row.candidate_id} onClick={() => onSelect(row.candidate_id)}>
                <span>{name}{change && <span>{change}</span>}</span><ChevronRight size={14} aria-hidden="true" />
              </button></th>
              {cells(row.metrics, row.candidate_id)}
              <td>{choices.preferred.includes(row.candidate_id)
                ? <strong title="比原方案至少一项更好，其余指标持平或改善。清空时间相差 1 秒以内按接近处理。">本次建议</strong>
                : row.metrics ? "已计算" : row.status === "pending" ? "未执行" : candidateLabels[row.status as keyof typeof candidateLabels] || row.status}
                {row.reasons?.map((reason: string, index: number) => <p key={index}>{reason}</p>)}
                {canRetry && <button type="button" className="text-action" disabled={disabled} onClick={() => onRetry(row)}>修改后重试</button>}
              </td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    {error && <p className="property-note" role="status">离场时间读取失败。 <button type="button" className="text-action" onClick={() => setAttempt(n => n + 1)}>重试读取离场时间</button></p>}
  </section>;
}
