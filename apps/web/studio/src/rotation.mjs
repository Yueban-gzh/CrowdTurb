export function angleDegrees(value) {
  const number = typeof value === "number" || typeof value === "string" && value.trim() ? Number(value) : NaN;
  if (!Number.isFinite(number)) throw new Error("请填写有效角度，例如 37.5°。");
  const result = ((number % 360) + 360) % 360;
  return Math.round(result * 1000) / 1000 % 360;
}
export function rotationDelta(center, start, end, step) {
  const angle = (point) => Math.atan2(point[1] - center[1], point[0] - center[0]) * 180 / Math.PI;
  const delta = ((angle(end) - angle(start) + 540) % 360) - 180;
  return step > 0 ? Math.round(delta / step) * step : delta;
}
