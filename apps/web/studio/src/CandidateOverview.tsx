import { ChevronRight } from "lucide-react";
import { comparisonTarget } from "./run-model.mjs";

const outcomes: Record<string, string> = {
  improved: "指标改善", worsened: "指标变差", unchanged: "指标持平", tradeoff: "有取舍",
  invalid: "布局检查未通过", over_budget: "超出修改额度", duplicate: "相同计算输入",
  failed: "计算失败", incomparable: "条件不一致", pending: "未计算",
};
const countDelta = (delta: number) => delta > 0 ? `多离场 ${delta} 人` : delta < 0 ? `少离场 ${-delta} 人` : "离场人数相同";
const congestionDelta = (delta: number) => Math.abs(delta) < 1e-9 ? "拥堵量持平"
  : `拥堵量${delta > 0 ? "增加" : "减少"} ${Math.abs(delta).toLocaleString("zh-CN", { maximumSignificantDigits: 4 })} m²·s`;

export default function CandidateOverview({ comparison, parameter, selected, disabled, onSelect, onRetry }: {
  comparison: any; parameter: any; selected: string; disabled: boolean;
  onSelect: (id: string) => void; onRetry: (row: any) => void;
}) {
  const baseline = comparison.baseline_metrics;
  return <section className="candidate-overview" aria-label="候选总览">
    <h3>方案结果</h3>
    {baseline?.exited_people && baseline?.remaining_at_end && <p className="candidate-baseline">原方案 · 已离场 {baseline.exited_people.value} 人 · 剩余 {baseline.remaining_at_end.value} 人</p>}
    <ul className="candidate-cards">
      {comparison.candidates.map((row: any) => {
        const target = comparisonTarget(row, parameter);
        const name = row.candidate_revision ? `布局 V${row.candidate_revision}`
          : target != null ? `${parameter.label} → ${target} ${parameter.unit}` : `方案 ${row.candidate_id}`;
        const deltas = row.deltas;
        const canRetry = parameter && target != null && !row.metrics && row.status !== "incomparable";
        return <li key={row.candidate_id} className={selected === row.candidate_id ? "selected" : ""} data-candidate-result={row.candidate_id}>
          <button className="candidate-card-details" type="button" aria-pressed={selected === row.candidate_id} onClick={() => onSelect(row.candidate_id)}>
            <span className="candidate-card-heading"><strong>{name}</strong><ChevronRight size={14} /></span>
            <span className="candidate-card-outcome">{outcomes[row.status] || row.status}</span>
            {Number.isFinite(deltas?.exited_people) && Number.isFinite(deltas?.congestion_area_time) &&
              <span>{countDelta(deltas.exited_people)} · {congestionDelta(deltas.congestion_area_time)}</span>}
          </button>
          {!!row.reasons?.length && <div className="candidate-card-reasons">{row.reasons.map((reason: string, index: number) => <p key={index}>{reason}</p>)}</div>}
          {canRetry && <button type="button" className="text-action candidate-retry" disabled={disabled} onClick={() => onRetry(row)}>修改后重试</button>}
        </li>;
      })}
    </ul>
  </section>;
}
