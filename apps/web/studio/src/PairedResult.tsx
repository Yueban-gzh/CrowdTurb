import { useEffect, useRef, useState } from "react";
import ArchiveReview from "./ArchiveReview";
import { compareObjectives, ORIGINAL_PLAN } from "./recommendation.mjs";
import type { EvidenceOrigin, PairedReport, ReviewOrigin } from "./paired-review";

type Metrics = PairedReport["groups"][number]["baseline_metrics"];
type Pair = PairedReport["groups"][number]["candidates"][string];
const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 3 });
const signed = (n: number, decimals = 2) => `${n > 0 ? "+" : ""}${n.toFixed(decimals)}`;
const widthLabel = (value: number) => `${number.format(value)} 米`;
const range = (a: number, b: number) => a === b ? number.format(a) : `${number.format(a)}–${number.format(b)}`;
const findPair = (group: PairedReport["groups"][number], id: string) =>
  Object.hasOwn(group.candidates, id) ? group.candidates[id] : undefined;

function difference(values: number[], less: string, more: string, unit: string) {
  const min = Math.min(...values), max = Math.max(...values);
  if (min < 0 && max > 0) return `最多${less} ${number.format(-min)} ${unit}，也有组${more} ${number.format(max)} ${unit}`;
  if (min < 0) return max === 0 ? `最多${less} ${number.format(-min)} ${unit}` : `${less} ${range(-max, -min)} ${unit}`;
  if (max > 0) return min === 0 ? `最多${more} ${number.format(max)} ${unit}` : `${more} ${range(min, max)} ${unit}`;
  return "和原方案一样";
}

function Evidence({ origin, onArchive }: { origin: EvidenceOrigin; onArchive: (source: ReviewOrigin) => void }) {
  const reference = `${origin.run_id} / ${origin.view}`;
  if ("zip" in origin) return <button type="button" className="text-action evidence-source" aria-label={`归档回放 · ${reference}`} onClick={() => onArchive(origin)}>归档回放</button>;
  const baseline = origin.view === "baseline";
  const action = baseline ? "原方案回放" : "对比回放";
  const target = new URLSearchParams({ run: origin.run_id, view: origin.view });
  return <a className="evidence-source" aria-label={`${action} · ${reference}`} href={`?${target}#${baseline ? "playback" : "compare"}`} target="_blank" rel="noopener">{action}</a>;
}

function densityLabel(key: string) {
  if (key === "official") return "当前设置";
  const [method, threshold] = key.split("/");
  if (method === "cell") return `按格统计（${threshold} 人/m²）`;
  if (method.startsWith("gaussian_")) return `平滑统计（${threshold} 人/m²）`;
  return key;
}

function Bounds({ metrics, pairs = [], population }: { metrics: Metrics[]; pairs?: Pair[]; population: number }) {
  const remaining = metrics.map(row => row.remaining);
  const completions = metrics.map(row => row.completion_s).filter((time): time is number => time != null);
  const completedPairs = pairs.filter(row => row.time_metric === "completion_s");
  const congestion = metrics.map(row => row.congestion_m2s.official);
  return <>
    <td role="cell" data-label="观察结束时剩余">{range(Math.min(...remaining), Math.max(...remaining))} 人
      {Math.max(...remaining) > 0 && <small>已离场 {range(population - Math.max(...remaining), population - Math.min(...remaining))} / {population} 人</small>}
      {pairs.some(row => row.remaining_delta !== 0) && <small>比原方案{difference(pairs.map(row => row.remaining_delta), "少剩", "多剩", "人")}</small>}
    </td>
    <td role="cell" data-label="全员离场时间">
      {completions.length ? `${range(Math.min(...completions), Math.max(...completions))} 秒` : "未全部离场"}
      {completions.length < metrics.length && <small>{metrics.length - completions.length} / {metrics.length} 组在观察结束时仍有人</small>}
      {completedPairs.length > 0 && <small>比原方案{difference(completedPairs.map(row => row.time_delta_s), "早", "晚", "秒")}
        {completedPairs.length < pairs.length && `（${completedPairs.length} 组均清空）`}</small>}
    </td>
    <td role="cell" data-label="累计拥堵量">{range(Math.min(...congestion), Math.max(...congestion))} m²·s
      {pairs.length > 0 && <small>比原方案{difference(pairs.map(row => row.congestion_delta_m2s.official), "少", "多", "m²·s")}</small>}
    </td>
  </>;
}

export default function PairedResult({ report, groupTitles }: { report: PairedReport; groupTitles?: Map<string, string> }) {
  const [source, setSource] = useState<ReviewOrigin | null>(null);
  const playback = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  useEffect(() => { if (source) playback.current?.focus(); }, [source]);
  const { parameter, groups, candidates } = report;
  const labels = new Map(candidates.map(candidate => [candidate.candidate, candidate.candidate_width_m == null
    ? candidate.candidate : widthLabel(candidate.candidate_width_m)]));
  const originalWidths = new Set(candidates.map(candidate => candidate.baseline_width_m));
  const originalWidth = originalWidths.size === 1 && candidates[0].baseline_width_m != null ? widthLabel(candidates[0].baseline_width_m) : undefined;
  const measured = (data: Metrics) => ({ remaining: data.remaining, complete: data.completion_s, congestion: data.congestion_m2s.official });
  const olderAssessment = (id: string) => !report.assessment_time_basis && groups.some(group => findPair(group, id)?.time_metric === "mean_presence_s");
  const choices = compareObjectives(groups.map(group => Object.fromEntries([
    [ORIGINAL_PLAN, measured(group.baseline_metrics)],
    ...Object.entries(group.candidates).map(([key, row]) => [key, measured(row.metrics)]),
  ])), {
    eligible: candidates.filter(row => row.overall === "已测条件一致支持改善" && row.matched_starts === groups.length
      && row.matched_starts >= report.minimum_starts && !olderAssessment(row.candidate)).map(row => row.candidate),
    timeMargin: report.time_margin_s,
  });
  const preferred = candidates.filter(row => choices.preferred.includes(row.candidate));
  const groupLabel = groups.length === 1 ? "这组" : "各组";
  const component = parameter.type === "stair_width" ? "楼梯" :
    `${parameter.floor_index === 0 ? "一层" : "二层"} ${parameter.target_id} ${parameter.type === "passage_width" ? "通道" : "出口"}`;
  const titleFor = (group: PairedReport["groups"][number]) => groupTitles?.get(group.baseline.run_id) ?? group.group;

  return <section className="paired-result" aria-label="复核结果">
    <h3 ref={heading} tabIndex={-1}>{parameter.type === "layout" ? "整套布局对比" : component + "宽度对比"}</h3>
    <p className="paired-conditions">{groups.length} 组站位 · 每组 {report.population} 人 · 观察 {report.horizon_s} 秒</p>
    <div className="comparison-table-scroll paired-summary-scroll" tabIndex={0} role="region" aria-label="原方案与候选结果">
      <table className="comparison-table paired-summary-table" role="table" aria-label="跨起点候选结论">
        <thead><tr><th scope="col">{parameter.type === "layout" ? "布局方案" : "方案宽度"}</th><th scope="col">观察结束时剩余</th><th scope="col">全员离场时间</th><th scope="col">累计拥堵量</th></tr></thead>
        <tbody role="rowgroup">
          <tr role="row" className="paired-baseline"><th scope="row" role="rowheader">原方案{originalWidth && <span>{originalWidth}</span>}</th>
            <Bounds metrics={groups.map(group => group.baseline_metrics)} population={report.population} /></tr>
          {candidates.map(candidate => {
            const pairs = groups.map(group => findPair(group, candidate.candidate)).filter(row => row !== undefined);
            return <tr key={candidate.candidate} role="row">
              <th scope="row" role="rowheader">{labels.get(candidate.candidate)}
                {pairs.length < groups.length && <span>已比较 {pairs.length} / {groups.length} 组</span>}</th>
              <Bounds metrics={pairs.map(row => row.metrics)} pairs={pairs} population={report.population} />
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    <section className="paired-conclusion" aria-label="方案建议">
      <h4>{preferred.length ? `建议优先考虑 ${preferred.map(row => labels.get(row.candidate)).join("、")}` : "方案取舍"}</h4>
      {groups.length < report.minimum_starts && <p>已比较 {groups.length} 组站位。综合建议至少需要 {report.minimum_starts} 组。</p>}
      {candidates.some(row => olderAssessment(row.candidate)) && <p>这份旧报告把人均在场时间算进了判断。重新生成报告即可查看当前规则下的建议。</p>}
      <ul>{candidates.map(candidate => {
          const id = candidate.candidate;
          const rows = groups.map(group => findPair(group, id)).filter(row => row !== undefined);
          const slower = rows.filter(row => row.time_metric === "completion_s" && row.time_delta_s > report.time_margin_s + 1e-9).length;
          const congestion = rows.flatMap(row => Object.values(row.congestion_delta_m2s));
          const changesDirection = congestion.some(value => value < -1e-9) && congestion.some(value => value > 1e-9);
          const official = rows.map(row => row.congestion_delta_m2s.official);
          const facts = [
            choices.fastest.includes(id) && `${groupLabel}${choices.fastest.length > 1 ? "并列最快" : "清空最快"}`,
            choices.fewestRemaining.includes(id) && `${groupLabel}剩余人数最少`,
            choices.lowestCongestion.includes(id) && `${groupLabel}拥堵最低`,
            official.some(value => value !== 0) && `按本次统计，拥堵量比原方案${difference(official, "少", "多", "m²·s")}`,
            rows.some(row => row.remaining_delta > 0) && "部分站位结束时剩余人数增加",
            slower > 0 && `${slower} 组的全员离场时间比原方案多 ${report.time_margin_s} 秒以上`,
            changesDirection && "采用不同的拥堵统计方法，增减方向不同",
          ].filter(Boolean);
          return <li key={id}><strong>{labels.get(id)}</strong> · {facts.length ? facts.join("；") : "已比较的指标与原方案接近"}。
            {candidate.matched_starts < groups.length && <small> · 只完成 {candidate.matched_starts} / {groups.length} 组</small>}</li>;
      })}</ul>
    </section>
    <details className="paired-review-group"><summary>建议是怎么选的</summary>
      <p>每种站位都要比原方案至少一项更好，其余指标也不能变差。清空时间相差 {report.time_margin_s} 秒以内算接近。几个方案各有好处时，可以按你更关心的指标选。</p>
    </details>
    <details className="paired-review-group paired-group-list"><summary>查看各组结果</summary>
    {groups.map(group => <details className="paired-review-group" key={group.group}>
      <summary>{titleFor(group)}{groupTitles && <small> · {group.baseline.run_id}</small>}</summary>
      <div className="comparison-table-scroll" tabIndex={0} role="region" aria-label={`${titleFor(group)}结果，可滚动`}>
        <table className="comparison-table" aria-label={`${titleFor(group)}方案证据`}>
          <thead><tr><th scope="col">方案</th><th scope="col">观察结束时剩余</th><th scope="col">全员离场时间</th><th scope="col">累计拥堵量</th><th scope="col">回放</th></tr></thead>
          <tbody><tr><th scope="row">原方案</th><td>{group.baseline_metrics.remaining} 人
            {group.baseline_metrics.remaining > 0 && <small>已离场 {report.population - group.baseline_metrics.remaining} 人</small>}</td>
            <td>{group.baseline_metrics.completion_s == null ? "未全部离场" : `${group.baseline_metrics.completion_s.toFixed(2)} 秒`}</td>
            <td>{number.format(group.baseline_metrics.congestion_m2s.official)} m²·s</td>
            <td><Evidence origin={group.baseline} onArchive={setSource} /></td>
          </tr>{Object.entries(group.candidates).map(([id, row]) => <tr key={id}>
            <th scope="row">{labels.get(id)}</th>
            <td>{row.metrics.remaining} 人 {row.remaining_delta !== 0 && <small>比原方案 {signed(row.remaining_delta, 0)} 人</small>}
              {row.metrics.remaining > 0 && <small>已离场 {report.population - row.metrics.remaining} 人</small>}</td>
            <td>{row.metrics.completion_s == null ? "未全部离场" : `${row.metrics.completion_s.toFixed(2)} 秒`}
              {row.time_metric === "completion_s" && <small>比原方案 {signed(row.time_delta_s)} 秒</small>}</td>
            <td>{number.format(row.metrics.congestion_m2s.official)} m²·s <small>比原方案 {signed(row.congestion_delta_m2s.official, 3)} m²·s</small>
              <details><summary>换一种统计方法看</summary>{Object.entries(row.congestion_delta_m2s).map(([key, value]) =>
                <p key={key}>{densityLabel(key)} · {signed(value, 3)} m²·s</p>)}</details></td>
            <td><Evidence origin={row.origin} onArchive={setSource} /></td>
          </tr>)}</tbody>
        </table>
      </div>
      <details><summary>人均在场时间</summary>
        <p>从开始到离场。到结束还在场的人，按整个模拟时段计算。这项用于看离场过程。</p>
        <p>原方案 {group.baseline_metrics.mean_presence_s.toFixed(2)} 秒</p>
        {candidates.map(candidate => {
          const item = findPair(group, candidate.candidate);
          return item && <p key={candidate.candidate}>{labels.get(candidate.candidate)} · {item.metrics.mean_presence_s.toFixed(2)} 秒</p>;
        })}
      </details>
    </details>)}
    </details>
    {source && <div ref={playback} tabIndex={-1}>
      <ArchiveReview key={`${source.zip_sha256}/${source.view}`} source={source} />
    </div>}
  </section>;
}
