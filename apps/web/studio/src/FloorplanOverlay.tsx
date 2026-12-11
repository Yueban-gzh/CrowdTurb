import { useId } from "react";
import { planMatrix, validPlan } from "./floorplan.mjs";
export default function FloorplanOverlay({ plan, size, opacity = .6 }: any) {
  const id = useId().replace(/:/g, "");
  if (!validPlan(plan)) return null;
  const crop = plan.crop_px || [0, 0, plan.width_px, plan.height_px];
  return <g pointerEvents="none" opacity={opacity} data-testid="floorplan-overlay"><defs><clipPath id={`${id}-floor`}><rect width={size[0]} height={size[1]} /></clipPath><clipPath id={`${id}-crop`}><rect x={crop[0]} y={crop[1]} width={crop[2] - crop[0]} height={crop[3] - crop[1]} /></clipPath></defs><g clipPath={`url(#${id}-floor)`}><g transform={`matrix(${planMatrix(plan.calibration).join(" ")})`}><image href={plan.data_url} width={plan.width_px} height={plan.height_px} preserveAspectRatio="none" clipPath={`url(#${id}-crop)`} /></g></g></g>;
}
