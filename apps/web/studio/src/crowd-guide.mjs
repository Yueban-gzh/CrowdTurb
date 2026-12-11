export function crowdSummary(zone) {
  const points = zone.polygon || [];
  const area = Math.abs(points.reduce((sum, p, i) => { const q = points[(i + 1) % points.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
  return { area, nominalDensity: area > 0 ? zone.count / area : null, count: zone.count };
}
