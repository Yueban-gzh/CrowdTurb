import { adaptTrajectory, crossFloorStats, exitSegmentStats } from "../../prototype/adapters.js";
import { mapHotspots } from "./analysis-model.mjs";

// Reuse B's display statistics, adapting just the current frame at a time.
// The archive can contain hundreds of frames with the same identities.
export function inspectObject(view, object) {
  const { scene, trajectory } = view;
  if (object.kind === "exit") {
    const last = trajectory.frames.at(-1);
    return exitSegmentStats(adaptTrajectory({ ...trajectory, frames: [last] }), object.source.id);
  }
  if (object.kind !== "stair") return null;
  function* frames() {
    for (const frame of trajectory.frames) {
      yield { agents: frame.agents.map(a => ({ id: a.agent_id, y: a.position_m[1] })) };
    }
  }
  return crossFloorStats(scene, { kind: "trajectory", frames: frames() });
}

export function hotspotAt(view, ix, iy, time) {
  return mapHotspots(view).find(item => item.ix === ix && item.iy === iy
    && item.start_time_s <= time && time <= item.end_time_s);
}
