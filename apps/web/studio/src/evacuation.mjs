// Presentation only. A queue can also meet this low-motion criterion.
export const windowSeconds = 20;
export const radiusMeters = 0.5;

export function lowMotion(frames) {
  const last = frames.at(-1);
  if (!last?.agents.length) return [];
  const cutoff = last.time_s - windowSeconds;
  let start = frames.length - 1;
  while (start > 0 && frames[start].time_s > cutoff + 1e-6) start--;
  if (frames[start].time_s > cutoff + 1e-6 || frames.length - start < 3) return null;
  const candidates = new Map(last.agents.map(a => [a.agent_id, a.position_m]));
  for (let i = start; i < frames.length - 1 && candidates.size; i++) {
    const present = new Set();
    for (const { agent_id: id, position_m: [x, y] } of frames[i].agents) {
      const position = candidates.get(id);
      if (!position) continue;
      present.add(id);
      if (Math.hypot(x - position[0], y - position[1]) > radiusMeters) candidates.delete(id);
    }
    for (const id of candidates.keys()) if (!present.has(id)) candidates.delete(id);
  }
  return [...candidates.keys()];
}

// Keep one live snapshot per simulated second, plus the start of the interval.
export function sampleLive(samples, frame) {
  if (samples.length && frame.time_s < samples.at(-1).time_s) samples.length = 0;
  if (samples.length && frame.time_s - samples.at(-1).time_s < 1) return undefined;
  samples.push(frame);
  while (samples.length > 1 && samples[1].time_s <= frame.time_s - windowSeconds) samples.shift();
  return lowMotion(samples);
}

export function extendedScene(input, horizon) {
  const next = structuredClone(input);
  const duration = Math.max(120, Math.ceil(Math.max(horizon, input.floors[0].params.T) + 60));
  for (const floor of next.floors) floor.params.T = duration;
  return next;
}
