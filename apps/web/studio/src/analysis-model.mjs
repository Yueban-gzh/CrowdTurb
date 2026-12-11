import { frameAt } from "./model.mjs";

export const zoneLabels = { lower: "一层", upper: "二层", stair: "连接楼梯" };
export function cellLocation(scene, ix, iy) {
  const { grid, building } = scene;
  if (!Number.isInteger(ix) || !Number.isInteger(iy) || ix < 0 || iy < 0 || ix >= grid.nx || iy >= grid.ny || !scene.walkable[iy]?.[ix]) return null;
  const x = grid.origin[0] + (ix + 0.5) * grid.dx, y = grid.origin[1] + (iy + 0.5) * grid.dy;
  const stair = building.stair;
  if (iy >= stair.row && iy < stair.row + stair.rows) {
    const fraction = (iy + 0.5 - stair.row) / stair.rows;
    return { zone: "stair", floor: -1, label: "连接楼梯", x, y, localY: stair.lower_y_m + fraction * (stair.upper_y_m - stair.lower_y_m) };
  }
  const floor = building.floors.findIndex((f) => iy >= f.row && iy < f.row + f.rows);
  if (floor < 0) return null; // padding rows are not physical floor space
  const zone = floor ? "upper" : "lower";
  return { zone, floor, label: zoneLabels[zone], x, y, localY: y - building.floors[floor].row * grid.dy };
}
export function mapHotspots(view) {
  const analysis = view.analysis, scene = view.scene;
  if (analysis.input_hash !== view.trajectory.input_hash || analysis.derived_from !== view.trajectory.result_id || analysis.source !== view.trajectory.source)
    throw new Error("热点与当前轨迹的来源不一致，无法定位。");
  if (["nx", "ny", "dx", "dy"].some((k) => analysis.grid[k] !== scene.grid[k]) || JSON.stringify(analysis.grid.origin) !== JSON.stringify(scene.grid.origin))
    throw new Error("热点网格与当前建筑不一致，无法定位。");
  return analysis.hotspots.map((hotspot, index) => {
    const location = cellLocation(scene, hotspot.ix, hotspot.iy);
    if (!location || hotspot.source !== analysis.source || hotspot.status !== "normal" ||
        ![hotspot.start_time_s, hotspot.end_time_s, hotspot.observed_duration_s, hotspot.peak_density].every(Number.isFinite) ||
        hotspot.start_time_s < analysis.time_range_s[0] || hotspot.end_time_s > analysis.time_range_s[1] || hotspot.end_time_s < hotspot.start_time_s || hotspot.observed_duration_s < 0 || hotspot.peak_density < 0)
      throw new Error("存在无法对应真实位置或时间的热点，已停止定位。");
    return { ...hotspot, ...location, id: `${analysis.analysis_id}:${index}`, inputHash: analysis.input_hash, analysisId: analysis.analysis_id };
  });
}
export function filterHotspots(items, zone, order) {
  return items.filter((h) => zone === "all" || h.zone === zone).sort((a, b) =>
    (order === "peak" ? b.peak_density - a.peak_density : b.observed_duration_s - a.observed_duration_s) ||
    b.observed_duration_s - a.observed_duration_s || b.peak_density - a.peak_density ||
    a.start_time_s - b.start_time_s || a.iy - b.iy || a.ix - b.ix);
}
export function cellDensitySeries(view, ix, iy) {
  const grid = view.scene.grid;
  if (!cellLocation(view.scene, ix, iy)) return [];
  return view.trajectory.frames.map((frame) => ({ time: frame.time_s, value: frame.agents.reduce((count, a) =>
    count + (Math.floor((a.position_m[0] - grid.origin[0]) / grid.dx) === ix && Math.floor((a.position_m[1] - grid.origin[1]) / grid.dy) === iy ? 1 : 0), 0) / (grid.dx * grid.dy) }));
}
export function savedSeries(analysis, metric) {
  const series = analysis.series.find((s) => s.metric_id === metric);
  return series ? series.time_s.map((time, i) => ({ time, value: series.values[i] })) : [];
}
export function valueAt(series, time) {
  let index = series.length - 1;
  while (index >= 0 && series[index].time > time) index--;
  return index >= 0 ? series[index].value : null;
}
export function analysisOverview(view) {
  const hotspots = mapHotspots(view);
  return { hotspots, cells: new Set(hotspots.map((h) => `${h.ix}:${h.iy}`)).size,
    longest: hotspots.reduce((n, h) => Math.max(n, h.observed_duration_s), 0),
    areaTime: view.analysis.metrics.congestion_area_time.value,
    threshold: view.analysis.threshold.value,
    cellArea: view.scene.grid.dx * view.scene.grid.dy };
}
export function stationaryLocations(view, seconds = 20) {
  const { frames, input_hash: inputHash } = view.trajectory;
  const end = frames.at(-1), cutoff = end.time_s - seconds;
  const lastPositions = new Map(end.agents.map((person) => [person.agent_id, person.position_m]));
  let unchanged = new Set(lastPositions.keys()), index = frames.length - 1;
  while (index > 0 && unchanged.size && frames[index].time_s > cutoff) {
    const same = new Set();
    for (const person of frames[--index].agents) {
      if (!unchanged.has(person.agent_id)) continue;
      const [x, y] = lastPositions.get(person.agent_id);
      if (x === person.position_m[0] && y === person.position_m[1]) same.add(person.agent_id);
    }
    unchanged = same;
  }
  if (frames[index].time_s > cutoff) return [];
  const { origin, dx, dy } = view.scene.grid;
  const cells = new Map();
  for (const id of unchanged) {
    const [x, y] = lastPositions.get(id);
    const ix = Math.floor((x - origin[0]) / dx), iy = Math.floor((y - origin[1]) / dy);
    const key = `${ix}:${iy}`;
    if (!cells.has(key)) {
      const location = cellLocation(view.scene, ix, iy);
      if (!location) continue;
      cells.set(key, { ...location, id: `stationary:${key}`, ix, iy, inputHash,
        analysisId: view.analysis.analysis_id, start_time_s: end.time_s, stationary: true, people: 0 });
    }
    cells.get(key).people++;
  }
  const zones = new Map();
  for (const item of cells.values()) {
    const entry = zones.get(item.zone) || { people: 0, location: item };
    entry.people += item.people;
    if (item.people > entry.location.people) entry.location = item;
    zones.set(item.zone, entry);
  }
  return [...zones.values()].sort((a, b) => b.people - a.people);
}
export function frameDescription(view, time) {
  const sample = frameAt(view.trajectory, time);
  return { sampleTime: sample.time_s, requestedTime: time, method: "cell", currentFrameOnly: true };
}
