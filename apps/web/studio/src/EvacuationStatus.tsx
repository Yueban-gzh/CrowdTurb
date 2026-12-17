import { useMemo } from "react";
import { lowMotion, radiusMeters, windowSeconds } from "./evacuation.mjs";

export function MotionNote({ ids }: { ids: string[] | null }) {
  if (!ids) return <span>不足 {windowSeconds} 秒有效采样，暂不判断停滞</span>;
  return <span className={ids.length ? "motion-warning" : ""}>
    疑似停滞 {ids.length} 人{ids.length > 0 && <span>（{ids.slice(0, 3).join("、")}{ids.length > 3 ? "等" : ""}）</span>}
    <small>近 {windowSeconds} 秒采样点距末位置均不超过 {radiusMeters} 米，可能在排队。</small>
  </span>;
}

export default function EvacuationStatus({ view, present, disabled, onExtend }: {
  view: any; present: number; disabled: boolean; onExtend: () => void;
}) {
  const ids = useMemo(() => lowMotion(view.trajectory.frames), [view.trajectory]);
  const { remaining, horizon, initial } = view.stats;
  return <section className="evacuation-status" aria-label="固定疏散诊断">
    <div>
      <strong>固定疏散 · 当前在场 {present} / {initial} 人</strong>
      <span>观察结束（{horizon} 秒）剩余 {remaining} 人</span>
      {remaining > 0 && <MotionNote ids={ids} />}
    </div>
    {remaining > 0 && <button className="outlined" disabled={disabled} onClick={onExtend}>延长观察并重算</button>}
  </section>;
}
