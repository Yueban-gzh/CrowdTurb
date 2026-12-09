// D display supplement from explicit exit events. Does not change serialized
// analysis/comparison contracts, candidate eligibility, ranking or thresholds.
export function trajectoryTiming(trace) {
  const unavailable = {status: "unavailable", completion_s: null, label: "完成时间不可用"};
  if (!trace || trace.population_mode !== "fixed_closed" || !Array.isArray(trace.frames)
      || !trace.frames.length || !Array.isArray(trace.exit_events)) return unavailable;
  const first = trace.frames[0];
  const last = trace.frames.at(-1);
  if (first.time_s !== 0 || !Array.isArray(first.agents) || !Number.isFinite(last.time_s)) return unavailable;
  const initial = new Set(first.agents.map(a => a.agent_id));
  if (initial.size !== first.agents.length || [...initial].some(id => typeof id !== "string" || !id)) return unavailable;
  const exits = new Map();
  for (const event of trace.exit_events) {
    if (!initial.has(event.agent_id) || exits.has(event.agent_id) || !Number.isFinite(event.time_s)
        || event.time_s <= 0 || event.time_s > last.time_s || !trace.exit_ids?.includes(event.exit_id)) return unavailable;
    exits.set(event.agent_id, event.time_s);
  }
  let previous = -1;
  for (const frame of trace.frames) {
    if (!Number.isFinite(frame.time_s) || frame.time_s <= previous || !Array.isArray(frame.agents)) return unavailable;
    previous = frame.time_s;
    const active = new Set(frame.agents.map(a => a.agent_id));
    const expected = [...initial].filter(id => !exits.has(id) || exits.get(id) > frame.time_s);
    if (active.size !== frame.agents.length || active.size !== expected.length || expected.some(id => !active.has(id))) return unavailable;
  }
  if (!initial.size) return {status: "empty", completion_s: null, label: "无初始人员"};
  if (exits.size !== initial.size) {
    return {status: "incomplete", completion_s: null, label: "观测期内未完成"};
  }
  const completion = Math.max(...exits.values());
  return {status: "complete", completion_s: completion, label: `${completion.toFixed(2)} s`};
}

export function timingComparison(baseline, candidate, baselineMetrics, candidateMetrics) {
  if (baseline?.status !== "complete" || candidate?.status !== "complete") {
    return {delta_s: null, note: "完成时间仅在双方全部离场时比较；未完成样本不以观测时长代替。"};
  }
  const delta = candidate.completion_s - baseline.completion_s;
  const congestion = candidateMetrics?.congestion_area_time?.value - baselineMetrics?.congestion_area_time?.value;
  const opposing = (delta > 0 && congestion < 0) || (delta < 0 && congestion > 0);
  const note = opposing
    ? `存在指标取舍：${congestion < 0 ? "拥堵面积时间下降，全部离场时间增加" : "全部离场时间下降，拥堵面积时间增加"}。当前排名未纳入完成时间。`
    : "全部离场时间为补充展示，尚未纳入当前排名。";
  return {delta_s: delta, note};
}
