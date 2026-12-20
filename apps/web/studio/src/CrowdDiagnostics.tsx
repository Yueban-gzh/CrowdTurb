import { useEffect, useRef, useState } from "react";
import { Focus } from "lucide-react";
import { api } from "./data";
import { cellLocation } from "./analysis-model.mjs";

type Episode = { start_s: number; end_s: number; duration_s: number; cell: [number, number]; area: string };
type Person = { agent_id: string; slow_s: number; waiting_s: number; longest_slow: Episode | null; longest_wait: Episode | null; wait_at_end: boolean };
type Region = { area: string; kind: string; area_m2: number; visitors: number; peak_people: number; mean_density: number | null;
  waiting_s: number; waiting_people: number; peak_queue: number };
type Diagnostics = { input_hash: string; horizon_s: number; population: number; slow_speed_mps: number;
  min_episode_s: number; neighbor_m: number; gate_approach_m: number; regions: Region[]; people: Person[] };
const format = (value: number) => value.toLocaleString("zh-CN", { maximumFractionDigits: 2 });

export default function CrowdDiagnostics({ runId, viewKey, view, onLocate }: {
  runId: string; viewKey: string; view: any; onLocate: (location: any) => void;
}) {
  const [data, setData] = useState<Diagnostics | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [mode, setMode] = useState("affected");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(12);
  const pending = useRef<AbortController>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function load() {
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError("");
    try {
      const result: Diagnostics = await api(
        `/api/workbench/runs/${encodeURIComponent(runId)}/views/${encodeURIComponent(viewKey)}/diagnostics`,
        undefined, controller.signal);
      if (controller.signal.aborted) return;
      if (result.input_hash !== view.trajectory.input_hash) throw new Error("诊断与当前轨迹不一致。");
      setData(result);
    } catch (reason) {
      if (!controller.signal.aborted) setError((reason as Error).message);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function locate(episode: Episode, id: string) {
    const [ix, iy] = episode.cell;
    const location = cellLocation(view.scene, ix, iy);
    if (location) onLocate({ ...location, ix, iy, id: `diagnostic-${id}-${episode.start_s}`, diagnostic: true,
      inputHash: view.trajectory.input_hash, analysisId: view.analysis.analysis_id,
      start_time_s: episode.start_s, end_time_s: episode.end_s, observed_duration_s: episode.duration_s });
  }

  const affected = data?.people.filter(person => person.slow_s > 0 || person.waiting_s > 0) ?? [];
  const visible = (mode === "all" ? data?.people ?? [] : affected).filter(person => person.agent_id.toLowerCase().includes(query.trim().toLowerCase()));
  return <div className="property-section crowd-diagnostics">
    <h3>区域与人员诊断</h3>
    {!data && <button type="button" className="outlined full" disabled={busy} onClick={() => void load()}>{busy ? "正在分析保存轨迹…" : "查看受阻与排队"}</button>}
    {error && <p className="parameter-error" role="alert">{error}</p>}
    {data && <>
      <p>观察 {format(data.horizon_s)} 秒 · {data.population} 人中，{affected.length} 人出现持续低速聚集，{data.people.filter(person => person.waiting_s > 0).length} 人有估算排队等待。</p>
      <details className="analysis-method"><summary>这些数字怎么计算</summary>
        <p>连续至少 {data.min_episode_s} 秒速度不超过 {data.slow_speed_mps} 米/秒，且 {data.neighbor_m} 米内有人，计为受阻估计。</p>
        <p>出口或楼梯口沿可走网格 {data.gate_approach_m} 米内，两人同时低速且接近，计为排队估计。仍在等待的记录计至观察结束。该估计可用于回放核查。</p>
        <p>区域按保存网格统计。平均密度用在区域的人数乘停留时间，再除以区域可走面积和观察时长。区域有重叠，人次与等待时间应按各区域解读。</p>
      </details>
      <details open><summary>区域人数与等待</summary>
        <div className="comparison-table-scroll" role="region" aria-label="区域统计，可横向滚动" tabIndex={0}>
          <table className="comparison-table" aria-label="区域统计">
            <thead><tr><th scope="col">区域</th><th scope="col">经过人数 / 峰值在场</th><th scope="col">平均密度 人/m²</th><th scope="col">排队人数 / 峰值</th><th scope="col">累计等待 人·秒</th></tr></thead>
            <tbody>{data.regions.map(region => <tr key={region.area}><th scope="row">{region.area}<small>{format(region.area_m2)} m²</small></th>
              <td>{region.visitors} / {region.peak_people}</td><td>{region.mean_density == null ? "—" : format(region.mean_density)}</td>
              <td>{region.kind === "gate" ? `${region.waiting_people} / ${region.peak_queue}` : "—"}</td>
              <td>{region.kind === "gate" ? format(region.waiting_s) : "—"}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
      <details><summary>逐人受阻与等待</summary>
        <div className="hotspot-filters"><select aria-label="人员诊断筛选" value={mode} onChange={event => { setMode(event.target.value); setLimit(12); }}>
          <option value="affected">有受阻或等待记录</option><option value="all">全部人员</option>
        </select><input aria-label="查找人员编号" placeholder="人员编号" value={query} onChange={event => { setQuery(event.target.value); setLimit(12); }} /></div>
        <div className="comparison-table-scroll" role="region" aria-label="人员记录，可横向滚动" tabIndex={0}>
          <table className="comparison-table" aria-label="人员诊断">
            <thead><tr><th scope="col">人员</th><th scope="col">累计受阻</th><th scope="col">累计等待</th><th scope="col">最长片段</th></tr></thead>
            <tbody>{visible.slice(0, limit).map(person => <tr key={person.agent_id}><th scope="row">{person.agent_id}</th>
              <td>{format(person.slow_s)} 秒</td><td>{format(person.waiting_s)} 秒{person.wait_at_end && <small>结束时仍在等待</small>}</td>
              <td>{[["等待", person.longest_wait], ["受阻", person.longest_slow]].map(([label, episode]) => episode && typeof episode !== "string" &&
                <button type="button" className="text-action" key={String(label)} onClick={() => locate(episode, person.agent_id)}><Focus size={13} />{String(label)} {format(episode.duration_s)} 秒 · {episode.area}</button>)}</td></tr>)}</tbody>
          </table>
        </div>
        {!visible.length && <p>没有符合筛选条件的人员记录。</p>}
        {visible.length > limit && <button type="button" className="text-action" onClick={() => setLimit(limit + 12)}>再显示 12 人（共 {visible.length} 人）</button>}
      </details>
    </>}
  </div>;
}
