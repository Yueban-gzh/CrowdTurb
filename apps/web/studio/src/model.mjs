// Frontend presentation helpers. Shared producer contracts remain unchanged.
import { trajectoryTiming } from "../../trajectory-timing.js";
import { refreshFloorParameters } from "./editing.mjs";
export function timing(trace) {
  if (trajectoryTiming(trace).status === "unavailable")
    throw new Error("轨迹人数或退出事件不完整，不能生成离场指标。");
  const initial = trace.frames[0].agents.length;
  const events = [...trace.exit_events].sort((a, b) => a.time_s - b.time_s);
  const horizon = trace.frames.at(-1).time_s;
  const percentile = (p) =>
    initial && events.length >= Math.ceil(initial * p)
      ? events[Math.ceil(initial * p) - 1].time_s
      : null;
  return {
    initial,
    horizon,
    remaining: trace.frames.at(-1).agents.length,
    complete:
      initial > 0 && events.length === initial ? events.at(-1).time_s : null,
    t90: percentile(0.9),
    t95: percentile(0.95),
    events,
  };
}
export function frameAt(trace, time) {
  let lo = 0,
    hi = trace.frames.length - 1;
  while (lo < hi) {
    const m = Math.ceil((lo + hi) / 2);
    if (trace.frames[m].time_s <= time) lo = m;
    else hi = m - 1;
  }
  return trace.frames[lo];
}
export function floorOf(y, scene) {
  const { floors, stair } = scene.building,
    dy = scene.grid.dy;
  if (y >= stair.row * dy && y <= (stair.row + stair.rows) * dy) return 2;
  return y >= floors[1].row * dy ? 1 : 0;
}
export function countsAt(trace, scene, time) {
  const frame = frameAt(trace, time),
    split = [0, 0, 0];
  // Positions use saved sample-and-hold; exits use their precise event times.
  const exited = new Set(
    trace.exit_events.filter((e) => e.time_s <= time).map((e) => e.agent_id),
  );
  for (const a of frame.agents)
    if (!exited.has(a.agent_id)) split[floorOf(a.position_m[1], scene)]++;
  return {
    split,
    present: trace.frames[0].agents.length - exited.size,
    exited: exited.size,
    sampleTime: frame.time_s,
  };
}
export function candidateScene(native, candidate) {
  const next = structuredClone(native);
  for (const c of candidate?.changes || []) {
    if (Number.isFinite(c.stair_width_m)) next.stair.width_m = c.stair_width_m;
    const floor = next.floors[c.floor_index ?? 0];
    if (c.exit_id) {
      const obj = floor.exits.find((o) => o.id === c.exit_id);
      if (obj) obj.width = c.width;
    }
    if (c.passage_id) {
      const obj = floor.geometry.passages?.find((o) => o.id === c.passage_id);
      if (obj) obj.width = c.width;
    }
    if (c.facility_id) {
      const obj = floor.geometry.facilities?.find(
        (o) => o.id === c.facility_id,
      );
      if (obj) {
        if (c.center) obj.center = c.center;
        if (c.rotation_deg !== undefined) obj.rotation_deg = c.rotation_deg;
      }
    }
  }
  next.floors.forEach(refreshFloorParameters);
  return next;
}
export function populationZones(templates, count) {
  // A's existing scene contract requires strictly positive zone counts. Keep
  // inactive templates in the frontend editor, not as invalid count=0 objects.
  return populationAllocationPreview(templates, count).filter((zone) => zone.count > 0);
}
export function populationAllocationPreview(templates, count) {
  if (!Number.isInteger(count) || count < 0)
    throw new Error("人数须为非负整数。");
  if (count === 0) return templates.map((zone) => ({ ...structuredClone(zone), count: 0 }));
  if (!templates.length)
    throw new Error("该楼层尚未配置人群区域，请先导入包含区域的场景。");
  const total = templates.reduce((sum, zone) => sum + zone.count, 0);
  const rows = templates.map((zone, index) => {
    const exact = count * (total ? zone.count / total : 1 / templates.length);
    return { zone: structuredClone(zone), index, count: Math.floor(exact), remainder: exact - Math.floor(exact) };
  });
  const left = count - rows.reduce((sum, row) => sum + row.count, 0);
  [...rows].sort((a, b) => b.remainder - a.remainder || a.index - b.index)
    .slice(0, left).forEach((row) => row.count++);
  return rows.map(({ zone, count: allocated }) => ({ ...zone, count: allocated }));
}
export function setPopulationZoneCount(templates, activeZones, zoneId, count) {
  if (!Number.isInteger(count) || count < 1 || count > 500)
    throw new Error("单个人群区域人数须为 1～500 的整数。");
  if (!templates.some((zone) => zone.id === zoneId))
    throw new Error("找不到这个人群区域，请刷新后重试。");
  const active = new Map(activeZones.map((zone) => [zone.id, zone.count]));
  return templates.flatMap((template) => {
    const nextCount = template.id === zoneId ? count : active.get(template.id) || 0;
    return nextCount > 0 ? [{ ...structuredClone(template), count: nextCount }] : [];
  });
}
export function objectsFor(native) {
  const objects = [
    {
      id: "stair",
      kind: "stair",
      name: "连接楼梯",
      floor: 2,
      source: native.stair,
    },
  ];
  native.floors.forEach((floor, fi) => {
    objects.push({
      id: `floor:${fi}`,
      kind: "floor",
      name: fi ? "二层平面" : "一层平面",
      floor: fi,
      source: floor.geometry,
    });
    for (const [key, kind] of [
      ["walls", "wall"],
      ["facilities", "facility"],
      ["obstacles", "obstacle"],
      ["passages", "passage"],
    ])
      for (const obj of floor.geometry[key] || [])
        objects.push({
          id: `${kind}:${fi}:${obj.id}`,
          kind,
          name: obj.name || obj.id,
          floor: fi,
          source: obj,
        });
    for (const obj of floor.exits || [])
      if (fi === 0)
        objects.push({
          id: `exit:${fi}:${obj.id}`,
          kind: "exit",
          name: obj.name || obj.id,
          floor: fi,
          source: obj,
        });
    for (const obj of floor.crowd?.zones || [])
      objects.push({
        id: `crowd:${fi}:${obj.id}`,
        kind: "crowd",
        name: obj.name || obj.id,
        floor: fi,
        source: obj,
      });
  });
  return objects;
}
export function isComparable(a, b) {
  const fields = [
    "initial_state_hash",
    "behavior_hash",
    "model_sha256",
    "population_mode",
  ];
  return (
    fields.every((k) => a[k] != null && a[k] === b[k]) &&
    JSON.stringify(Object.entries(a.simulation_settings).sort()) ===
      JSON.stringify(Object.entries(b.simulation_settings).sort()) &&
    a.frames.at(-1).time_s === b.frames.at(-1).time_s
  );
}
export const kindLabels = {
  stair: "楼梯",
  floor: "楼层",
  wall: "墙体",
  facility: "设施",
  obstacle: "障碍",
  passage: "通道",
  exit: "出口",
  crowd: "初始人员区域",
};
export const statusLabels = {
  queued: "等待计算",
  running: "计算中",
  succeeded: "已完成",
  failed: "计算失败",
  pending: "未运行",
  over_budget: "超出预算",
  duplicate: "相同布局",
  invalid: "几何无效",
  improved: "已有结果",
  unchanged: "已有结果",
  tradeoff: "已有结果",
  worsened: "已有结果",
  incomparable: "不可直接比较",
};
