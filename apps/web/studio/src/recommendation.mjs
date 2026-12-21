// Display selection for multi-start reports. Eligibility already comes from
// the report's cross-start and density checks.
const EPS = 1e-9;
export const ORIGINAL_PLAN = "";
export const COMPLETION_MARGIN_S = 1;

function improves(groups, left, right, timeMargin) {
  let better = false;
  for (const group of groups) {
    if (!Object.hasOwn(group, left) || !Object.hasOwn(group, right)) return false;
    const a = group[left], b = group[right];
    const time = a.complete != null && b.complete != null ? a.complete - b.complete : 0;
    if (a.remaining > b.remaining || a.congestion - b.congestion > EPS || time > EPS) return false;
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
 * @param {{eligible: string[], timeMargin?: number}} options
 */
export function compareObjectives(groups, { eligible, timeMargin = COMPLETION_MARGIN_S }) {
  const keys = Object.keys(groups[0] ?? {});
  return {
    preferred: eligible.filter(key => !eligible.some(other => other !== key && improves(groups, other, key, timeMargin))),
    fewestRemaining: leaders(groups, keys, "remaining", 0),
    fastest: leaders(groups, keys, "complete", timeMargin),
    lowestCongestion: leaders(groups, keys, "congestion", 0),
  };
}
