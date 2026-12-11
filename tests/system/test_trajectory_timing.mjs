import test from 'node:test';
import assert from 'node:assert/strict';
import { trajectoryTiming, timingComparison } from '../../apps/web/trajectory-timing.js';

// Explicit mock event fixture; these tests are not simulation evidence.
function fixture({complete = true} = {}) {
  const person = id => ({agent_id: id});
  return {population_mode: 'fixed_closed', exit_ids: ['E1'], frames: [
    {time_s: 0, agents: [person('a'), person('b')]},
    {time_s: 2, agents: [person('b')]},
    {time_s: 10, agents: complete ? [] : [person('b')]},
  ], exit_events: [{agent_id: 'a', exit_id: 'E1', time_s: 1.76},
    ...(complete ? [{agent_id: 'b', exit_id: 'E1', time_s: 7.12}] : [])]};
}

test('completion uses the last explicit exit rather than the empty sample or horizon', () => {
  assert.deepEqual(trajectoryTiming(fixture()), {status: 'complete', completion_s: 7.12, label: '7.12 s'});
});
test('censored population has no numeric completion time', () => {
  assert.equal(trajectoryTiming(fixture({complete: false})).status, 'incomplete');
  assert.equal(trajectoryTiming(fixture({complete: false})).completion_s, null);
});
test('disappearance, duplicate exits, unknown exits and late events cannot create completion', () => {
  for (const corrupt of [
    t => t.exit_events.pop(),
    t => t.exit_events.push({...t.exit_events[0]}),
    t => {t.exit_events[0].exit_id = 'unknown';},
    t => {t.exit_events[1].time_s = 11;},
    t => {t.frames[1].agents = [];},
  ]) {
    const trace = fixture(); corrupt(trace);
    assert.equal(trajectoryTiming(trace).status, 'unavailable');
  }
});
test('empty population is distinguished from a zero-second completed evacuation', () => {
  const trace = fixture(); trace.frames.forEach(f => {f.agents = [];}); trace.exit_events = [];
  assert.equal(trajectoryTiming(trace).status, 'empty');
  assert.equal(trajectoryTiming(trace).completion_s, null);
  assert.equal(trajectoryTiming(null).status, 'unavailable');
});
test('opposing timing and congestion changes show a tradeoff without mutating ranking metrics', () => {
  const baseline = {status: 'complete', completion_s: 55.2};
  const candidate = {status: 'complete', completion_s: 56.96};
  const a = {congestion_area_time: {value: 648}};
  const b = {congestion_area_time: {value: 646.272}};
  const before = JSON.stringify([a, b]);
  const comparison = timingComparison(baseline, candidate, a, b);
  assert.ok(Math.abs(comparison.delta_s - 1.76) < 1e-12);
  assert.match(comparison.note, /存在指标取舍/);
  assert.match(timingComparison(candidate, baseline, b, a).note, /存在指标取舍/);
  assert.equal(JSON.stringify([a, b]), before);
  assert.equal(timingComparison(baseline, {status: 'incomplete'}, a, b).delta_s, null);
});
