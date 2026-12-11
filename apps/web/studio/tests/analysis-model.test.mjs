import test from "node:test";
import assert from "node:assert/strict";
import { cellLocation, mapHotspots, filterHotspots, cellDensitySeries, savedSeries, valueAt, analysisOverview, frameDescription } from "../src/analysis-model.mjs";

function view() {
  const grid = { nx: 2, ny: 8, dx: 1, dy: 1, origin: [0, 0] };
  const walkable = Array.from({ length: 8 }, (_, iy) => [![2, 5].includes(iy), ![2, 5].includes(iy)]);
  const hotspot = (ix, iy, start, end, peak) => ({ ix, iy, start_time_s: start, end_time_s: end, observed_duration_s: end - start, peak_density: peak, source: "mock", status: "normal" });
  return { scene: { grid, walkable, building: { floors: [{ row: 0, rows: 2, height_m: 0 }, { row: 6, rows: 2, height_m: 3.5 }], stair: { row: 3, rows: 2, lower_y_m: 1, upper_y_m: 5 } } }, trajectory: { source: "mock", result_id: "r", input_hash: "h", frames: [{ time_s: 0, agents: [{ position_m: [0.5, 6.5] }] }, { time_s: 1, agents: [{ position_m: [0.5, 6.5] }, { position_m: [0.6, 6.6] }] }, { time_s: 2, agents: [] }] }, analysis: { analysis_id: "a", input_hash: "h", derived_from: "r", source: "mock", grid, time_range_s: [0, 2], threshold: { value: 1 }, metrics: { congestion_area_time: { value: 2 } }, hotspots: [hotspot(0, 0, 0, 1, 2), hotspot(0, 3, 0, 2, 3), hotspot(0, 6, 2, 2, 2)], series: [{ metric_id: "congested_area", time_s: [0, 1, 2], values: [1, 2, 0] }] } };
}
test("全局栅格按楼层/楼梯映射，隔离用的空行不冒充建筑空间", () => {
  const s = view().scene;
  assert.equal(cellLocation(s, 0, 1).floor, 0);
  assert.equal(cellLocation(s, 0, 6).floor, 1);
  assert.equal(cellLocation(s, 0, 6).localY, 0.5);
  assert.equal(cellLocation(s, 0, 3).zone, "stair");
  assert.equal(cellLocation(s, 0, 3).localY, 2);
  assert.equal(cellLocation(s, 0, 2), null);
  assert.equal(cellLocation(s, 0, 5), null);
  assert.equal(cellLocation(s, 2, 0), null);
});
test("保留每一段原热点、零持续片段及原数组；不聚合成新区域", () => {
  const v = view(), before = structuredClone(v.analysis);
  const hotspots = mapHotspots(v);
  assert.equal(hotspots.length, 3); assert.equal(new Set(hotspots.map((h) => h.id)).size, 3);
  assert.equal(hotspots[2].observed_duration_s, 0);
  assert.equal(filterHotspots(hotspots, "all", "duration")[0].zone, "stair");
  assert.deepEqual(filterHotspots(hotspots, "upper", "peak"), [hotspots[2]]);
  assert.deepEqual(v.analysis, before);
  assert.equal(analysisOverview(v).areaTime, 2);
});
test("错误来源、网格或非物理位置拒绝定位，不生成替代热点", () => {
  let v = view(); v.analysis.input_hash = "other"; assert.throws(() => mapHotspots(v), /来源不一致/);
  v = view(); v.analysis.source = "stddn"; assert.throws(() => mapHotspots(v), /来源不一致/);
  v = view(); v.analysis.grid = { ...v.analysis.grid, dx: 0.5 }; assert.throws(() => mapHotspots(v), /网格/);
  v = view(); v.analysis.hotspots[0].iy = 2; assert.throws(() => mapHotspots(v), /位置或时间/);
});
test("选中网格密度按保存帧逐格计数，不插值、不累积、不按退出事件另算", () => {
  const v = view(), series = cellDensitySeries(v, 0, 6);
  assert.deepEqual(series.map((p) => p.value), [1, 2, 0]);
  assert.equal(valueAt(series, 0.8), 1); assert.equal(valueAt(series, 1.9), 2);
  assert.equal(valueAt(series, -1), null);
  assert.deepEqual(cellDensitySeries(v, 0, 2), []);
  assert.equal(frameDescription(v, 1.9).sampleTime, 1);
});
test("密度计数尊重网格原点和整格面积；正式面积曲线直接读保存分析", () => {
  const v = view(); v.scene.grid.origin = [10, 20]; v.scene.grid.dx = 0.5;
  v.trajectory.frames[0].agents[0].position_m = [10.25, 26.5];
  assert.equal(cellDensitySeries(v, 0, 6)[0].value, 2);
  assert.deepEqual(savedSeries(v.analysis, "congested_area").map((p) => p.value), [1, 2, 0]);
  assert.deepEqual(savedSeries(v.analysis, "missing"), []);
});
