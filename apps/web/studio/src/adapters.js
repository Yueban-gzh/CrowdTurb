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
