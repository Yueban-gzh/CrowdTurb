// Minimal data adapters for Studio's SceneView. They normalize C's trajectory
// artifact and classify agent positions into grid-cell density/velocity for the
// display heat overlay; formal metrics stay with D's saved analysis.

export function adaptTrajectory(traj) {
  return {
    kind: "trajectory",
    source: traj.source,
    sceneId: traj.scene_id,
    sceneRevision: traj.scene_revision,
    exitEvents: (traj.exit_events || []).map((e) => ({
      agentId: e.agent_id,
      exitId: e.exit_id,
      timeS: e.time_s,
    })),
    frames: traj.frames.map((f) => ({
      timeS: f.time_s,
      agents: (f.agents || []).map((a) => ({
        id: a.agent_id,
        x: a.position_m[0],
        y: a.position_m[1],
        vx: (a.velocity_mps || [0, 0])[0],
        vy: (a.velocity_mps || [0, 0])[1],
      })),
    })),
  };
}

function emptyMatrix(ny, nx, fill) {
  return Array.from({ length: ny }, () => new Array(nx).fill(fill));
}

export function trajectoryToField(playback, scene) {
  const { nx, ny, dx, dy, origin } = scene.grid;
  const cellArea = dx * dy;
  return {
    kind: "field",
    source: playback.source,
    sceneId: playback.sceneId,
    sceneRevision: playback.sceneRevision,
    frames: playback.frames.map((f) => {
      const count = emptyMatrix(ny, nx, 0);
      const sumVx = emptyMatrix(ny, nx, 0);
      const sumVy = emptyMatrix(ny, nx, 0);
      for (const a of f.agents) {
        const ix = Math.floor((a.x - origin[0]) / dx);
        const iy = Math.floor((a.y - origin[1]) / dy);
        if (ix < 0 || ix >= nx || iy < 0 || iy >= ny) continue;
        if (!scene.walkable[iy][ix]) continue;
        count[iy][ix] += 1;
        sumVx[iy][ix] += a.vx;
        sumVy[iy][ix] += a.vy;
      }
      const density = count.map((row) => row.map((c) => c / cellArea));
      const velocity = count.map((row, iy) =>
        row.map((c, ix) => (c > 0 ? [sumVx[iy][ix] / c, sumVy[iy][ix] / c] : [0, 0])),
      );
      return { timeS: f.timeS, density, velocity };
    }),
  };
}

const OBJECT_SEG_SECONDS = 10; // 出口统计的分段宽度（秒）

// 出口分段通过人数：把该出口的 exit_events 按固定秒数分桶
export function exitSegmentStats(playback, exitId, segS = OBJECT_SEG_SECONDS) {
  if (playback.kind !== 'trajectory' || !Array.isArray(playback.exitEvents)) return null;
  const tMax = playback.frames.at(-1)?.timeS;
  if (!Number.isFinite(tMax) || !Number.isFinite(segS) || segS <= 0) return null;
  const events = playback.exitEvents.filter((e) => e.exitId === exitId);
  const segments = [];
  // 桶对齐到 segS 的整数倍，最后一桶收尾到数据上界
  for (let t0 = 0; t0 <= tMax; t0 += segS) {
    const t1 = Math.min(t0 + segS, tMax);
    let count = 0;
    for (const e of events) {
      if (e.timeS >= t0 && (e.timeS < t1 || t1 >= tMax)) count++;
    }
    segments.push({ t0, t1, count });
    if (t1 >= tMax) break;
  }
  return { total: events.length, segments };
}

// 跨层人数：由 C 轨迹逐帧位置统计。每人记录出现过的楼层集合与首末楼层，
// 出现过 ≥2 个楼层即视为跨层；方向按首末楼层比较（一致则为往返）。
export function crossFloorStats(scene, playback) {
  const floors = scene.building?.floors || [];
  if (playback.kind !== 'trajectory' || floors.length < 2) return null;
  const { dy, origin } = scene.grid;
  const floorOf = (y) => {
    const iy = Math.floor((y - origin[1]) / dy);
    for (let fi = 0; fi < floors.length; fi++) {
      const f = floors[fi];
      if (iy >= f.row && iy < f.row + f.rows) return fi;
    }
    return -1;
  };
  const seen = new Map(); // id -> { first, last, floors:Set }
  for (const frame of playback.frames) {
    for (const a of frame.agents || []) {
      const fi = floorOf(a.y);
      if (fi < 0) continue;
      const rec = seen.get(a.id);
      if (!rec) seen.set(a.id, { first: fi, last: fi, floors: new Set([fi]) });
      else { rec.last = fi; rec.floors.add(fi); }
    }
  }
  let up = 0, down = 0, round = 0, total = 0;
  for (const rec of seen.values()) {
    if (rec.floors.size < 2) continue;
    total += 1;
    if (rec.last > rec.first) up += 1;
    else if (rec.last < rec.first) down += 1;
    else round += 1;
  }
  return { total, up, down, round };
}
