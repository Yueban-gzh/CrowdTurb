import { useMemo } from "react";
import { X } from "lucide-react";
import { inspectObject } from "./inspection.mjs";

export default function PlaybackInspection({ view, object, onClose }: {
  view: any; object: any; onClose: () => void;
}) {
  const stats: any = useMemo(() => inspectObject(view, object), [view, object]);
  if (!stats) return null;
  const exit = object.kind === "exit";
  return <section className="property-section playback-inspection" data-testid="playback-inspection">
    <h3>{exit ? `出口 ${object.source.id} · 分段离场` : "连接楼梯 · 跨层人数"}
      <button className="icon-button" aria-label="收起构件统计" onClick={onClose}><X size={14} /></button>
    </h3>
    <p>全程共 <b>{stats.total}</b> 人</p>
    {exit ? <>
      <div className="exit-bins">{stats.segments.map((s: any) =>
        <span key={s.t0}><small>{s.t0}–{s.t1} s</small><b>{s.count} 人</b></span>)}</div>
      <p className="property-note">按该出口的离场事件分段。边界时刻计入下一段，观察终点计入最后一段。</p>
    </> : <>
      <dl><dt>上行</dt><dd>{stats.up} 人</dd><dt>下行</dt><dd>{stats.down} 人</dd><dt>往返</dt><dd>{stats.round} 人</dd></dl>
      <p className="property-note">统计在两层均出现过的人员，按首次和最后一次所在楼层划分方向。仅进入楼梯不计跨层。</p>
    </>}
  </section>;
}
