// The empty key identifies the original plan. Each group holds the same metrics
// for its measured plans, without scores or weights across different units.
const EPS = 1e-9;
export const ORIGINAL_PLAN = "";
export const COMPLETION_MARGIN_S = 1;

function improves(groups, left, right, timeMargin, allowTimeTie) {
  let better = false;
  for (const group of groups) {
    if (!Object.hasOwn(group, left) || !Object.hasOwn(group, right)) return false;
    const a = group[left], b = group[right];
    const time = a.complete != null && b.complete != null ? a.complete - b.complete : 0;
    if (a.remaining > b.remaining || a.congestion - b.congestion > EPS || time > (allowTimeTie ? timeMargin : 0) + EPS) return false;
    better ||= a.remaining < b.remaining || b.congestion - a.congestion > EPS || time < -timeMargin - EPS;
  }
  return better;
}

function leaders(groups, keys, metric, margin) {
  const values = groups.map(group => Object.values(group).map(plan => plan[metric] ?? Infinity));
  const best = values.map(group => Math.min(...group));
  const distinguishes = values.some((group, index) => group.some(value => value > best[index] + margin + EPS));
  if (!distinguishes) return [];
  return keys.filter(key => groups.every((group, index) => {
    const value = group[key]?.[metric];
    return Number.isFinite(value) && value <= best[index] + margin + EPS;
  }));
}

/**
 * @param {Record<string, {remaining: number, congestion: number, complete?: number | null}>[]} groups
 * @param {{eligible?: string[], timeMargin?: number, timingReady?: boolean}} options
 */
export function compareObjectives(groups, { eligible, timeMargin = COMPLETION_MARGIN_S, timingReady = true } = {}) {
  const keys = Object.keys(groups[0] ?? {});
  const qualified = eligible ?? (timingReady
    ? keys.filter(key => key !== ORIGINAL_PLAN && improves(groups, key, ORIGINAL_PLAN, timeMargin, true)) : []);
  return {
    preferred: qualified.filter(key => !qualified.some(other => other !== key && improves(groups, other, key, timeMargin, false))),
    fewestRemaining: leaders(groups, keys, "remaining", 0),
    fastest: timingReady ? leaders(groups, keys, "complete", timeMargin) : [],
    lowestCongestion: leaders(groups, keys, "congestion", 0),
  };
}
