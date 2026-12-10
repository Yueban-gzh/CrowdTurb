import { useRef, useState } from "react";
import { PlanShape } from "./layout-controls";
import { duplicateAt, layoutCommand, objectCenter, planObjects, snapToObjects } from "./layout-editor.mjs";
import { facilityPlacement, facilityPreset } from "./facility-catalog.mjs";
import { angleDegrees, rotationDelta } from "./rotation.mjs";

export default function PlanEditor({ scene, floor, selected, onSelect, tool, snap, copy, onCopyDone, onChange, onError, disabled, issues, facilityKind = "info", placementAngle = "0", rotationSnap = 15, onPlaced, population }: any) {
  const svg = useRef<SVGSVGElement>(null), active = useRef<any>(null);
  const [gesture, setGesture] = useState<any>(null), [zoom, setZoom] = useState(1), [pan, setPan] = useState([0, 0]), [cursor, setCursor] = useState<any>(null);
  const [w, h] = scene.floors[floor].geometry.size, objects = planObjects(scene, floor);
  function rawPoint(e: any) {
    const p = svg.current!.createSVGPoint(); p.x = e.clientX; p.y = e.clientY;
    const v = p.matrixTransform(svg.current!.getScreenCTM()!.inverse());
    return [v.x, h - v.y];
  }
  function point(e: any) {
    return snapToObjects(scene, floor, rawPoint(e), snap, 7 / svg.current!.getScreenCTM()!.a, active.current?.id || selected);
  }
  function down(e: any, id = "", handle = "") {
    if (e.type === "keydown") { onSelect(id); return; }
    if (disabled || e.button !== 0) return;
    e.stopPropagation(); const p = point(e).point;
    if (copy) { try { onChange(duplicateAt(scene, copy, p)); onCopyDone(); } catch (e: any) { onError(e.message); } return; }
    if (tool === "select") onSelect(id);
    const g = { id, handle, a: handle === "rotation" ? rawPoint(e) : p, b: p, tool, rotation: 0, startPan: pan, client: [e.clientX, e.clientY], scale: svg.current!.getScreenCTM()!.a };
    active.current = g; setGesture(g); svg.current!.setPointerCapture(e.pointerId);
  }
  function move(e: any) {
    const p = point(e); setCursor(p);
    if (!active.current) return;
    const g = { ...active.current, b: p.point };
    if (g.handle === "rotation") { g.b = rawPoint(e); g.rotation = rotationDelta(objectCenter(scene, g.id), g.a, g.b, e.shiftKey ? 15 : rotationSnap); }
    if (g.tool === "pan") setPan([g.startPan[0] - (e.clientX - g.client[0]) / g.scale, g.startPan[1] - (e.clientY - g.client[1]) / g.scale]);
    active.current = g; setGesture(g);
  }
  function up(e: any) {
    const g = active.current; active.current = null; setGesture(null); if (!g) return;
    if (svg.current!.hasPointerCapture(e.pointerId)) svg.current!.releasePointerCapture(e.pointerId);
    const b = point(e).point;
    try {
      if (g.handle === "rotation") { const source = objects.find((o) => o.id === g.id).source; onChange(layoutCommand(scene, { type: "edit", id: g.id, values: { rotation_deg: source.rotation_deg + rotationDelta(source.center, g.a, rawPoint(e), e.shiftKey ? 15 : rotationSnap) } })); }
      else if (g.handle) onChange(layoutCommand(scene, { type: "edit", id: g.id, values: { [g.handle]: b } }));
      else if (g.tool === "select" && g.id && Math.hypot(b[0] - g.a[0], b[1] - g.a[1]) > .001) onChange(layoutCommand(scene, { type: "move", id: g.id, delta: [b[0] - g.a[0], b[1] - g.a[1]] }));
      else if (g.tool === "facility") {
        const dragged = Math.abs(b[0] - g.a[0]) >= .5 && Math.abs(b[1] - g.a[1]) >= .5;
        const bounds = dragged ? { a: g.a, b } : facilityPlacement(facilityKind, b);
        onChange(layoutCommand(scene, { type: "add", floor, kind: "facility", facilityKind, rotation_deg: angleDegrees(placementAngle), ...bounds })); onPlaced?.();
      } else if (!["select", "pan"].includes(g.tool)) onChange(layoutCommand(scene, { type: "add", floor, kind: g.tool, a: g.a, b }));
    } catch (e: any) { onError(e.message); }
  }
  const delta = gesture?.tool === "select" && !gesture.handle ? [gesture.b[0] - gesture.a[0], gesture.b[1] - gesture.a[1]] : [0, 0];
  const selectedWall = objects.find((o) => o.id === selected && o.kind === "wall"), selectedFacility = objects.find((o) => o.id === selected && o.kind === "facility"), vw = (w + 4) / zoom, vh = (h + 4) / zoom;
  const rotationAngle = selectedFacility ? angleDegrees(selectedFacility.source.rotation_deg + (gesture?.handle === "rotation" ? gesture.rotation : 0)) : 0;
  const rotationRadius = selectedFacility ? Math.max(selectedFacility.source.width / 2 + 1.2, 1.8) : 0;
  const copyObject = objects.find((o) => o.id === copy), copyCenter = copyObject && objectCenter(scene, copy);
  const preset = facilityPreset(facilityKind), placement = cursor && tool === "facility" ? facilityPlacement(facilityKind, cursor.point) : null;
  return <div className="plan-editor" data-testid="plan-editor"><div className="plan-heading"><span>{copy ? "点击平面放置副本 · Esc 取消" : tool === "pan" ? "拖动平移画面" : tool === "select" ? "拖动构件或墙端点 · 蓝点表示吸附" : tool === "facility" ? `点击放置${preset.label} · 拖动自定尺寸 · Esc 取消` : tool === "exit" ? "在一层外边界点击放置出口" : "在当前楼层拖动绘制 · Esc 结束工具"}</span><select aria-label="平面缩放" value={zoom} onChange={(e) => { setZoom(Number(e.target.value)); setPan([0, 0]); }}><option value={.75}>75%</option><option value={1}>全场</option><option value={1.5}>150%</option><option value={2}>200%</option></select></div>
    <svg ref={svg} className="floor-plan" role="img" aria-label="可编辑楼层平面" viewBox={`${w / 2 + pan[0] - vw / 2} ${h / 2 + pan[1] - vh / 2} ${vw} ${vh}`} onPointerDown={(e) => down(e)} onPointerMove={move} onPointerUp={up} onPointerLeave={() => { if (!active.current) setCursor(null); }} onPointerCancel={() => { active.current = null; setGesture(null); }}>
      <defs><pattern id="editor-grid" width={1} height={1} patternUnits="userSpaceOnUse"><path d="M1 0H0V1" fill="none" stroke="#d7e0ea" strokeWidth=".025" /></pattern></defs>
      <g transform={`translate(0 ${h}) scale(1 -1)`}><rect width={w} height={h} fill="#fafbfd" stroke="#7f91a5" strokeWidth=".1" /><rect width={w} height={h} fill="url(#editor-grid)" pointerEvents="none" />
        {selectedFacility?.source.allowed_region && <polygon data-testid="plan-allowed-region" points={selectedFacility.source.allowed_region.map((p) => p.join(",")).join(" ")} className="plan-allowed-region" pointerEvents="none" />}
        {[...objects.filter((o) => o.kind === "crowd"), ...objects.filter((o) => o.kind !== "crowd")].map((o) => {
          const object = gesture?.handle && gesture.id === o.id ? { ...o, source: { ...o.source, ...(gesture.handle === "rotation" ? { rotation_deg: rotationAngle } : { [gesture.handle]: gesture.b }) } } : o;
          return <g key={o.id} className={issues.includes(o.id) ? "plan-issue" : ""} transform={gesture?.id === o.id && !gesture.handle ? `translate(${delta.join(" ")})` : undefined}><PlanShape object={object} size={[w, h]} selected={selected === o.id} onDown={(e) => down(e, o.id)} /></g>;
        })}
        {objects.filter((o) => o.kind === "crowd").map((o) => { const c = objectCenter(scene, o.id); return <text key={o.id} x={c[0]} y={-c[1]} transform="scale(1 -1)" className="plan-crowd-label" pointerEvents="none">开始时 {o.source.count} 人</text>; })}
        {(population?.floors.find((f) => f.floor_index === floor)?.agents || []).map((agent) => <circle key={agent.agent_id} data-initial-agent={agent.agent_id} cx={agent.position_m[0]} cy={agent.position_m[1]} r={population.model_spacing_m / 2} className="initial-agent-point" pointerEvents="none"><title>{agent.agent_id} · 初始起点</title></circle>)}
        <rect className={`plan-stair ${selected === "stair" ? "selected" : ""} ${issues.includes("stair") ? "has-issue" : ""}`} role="button" tabIndex={0} aria-label="连接楼梯" x={scene.stair.x_m - scene.stair.width_m / 2} y={Math.min(scene.stair.lower_y_m, scene.stair.upper_y_m)} width={scene.stair.width_m} height={Math.abs(scene.stair.upper_y_m - scene.stair.lower_y_m)} onPointerDown={(e) => { e.stopPropagation(); if (tool === "select" && !copy) onSelect("stair"); else down(e); }} onKeyDown={(e) => { if (e.key === "Enter") onSelect("stair"); }} />
        {selectedWall && !copy && ["a", "b"].map((end) => <circle key={end} className="wall-endpoint" data-wall-handle={end} cx={gesture?.handle === end ? gesture.b[0] : selectedWall.source[end][0]} cy={gesture?.handle === end ? gesture.b[1] : selectedWall.source[end][1]} r={.22} onPointerDown={(e) => down(e, selectedWall.id, end)} />)}
        {selectedFacility && !copy && tool === "select" && <g transform={`translate(${selectedFacility.source.center.join(" ")}) rotate(${rotationAngle})`}><line x1={0} y1={0} x2={0} y2={rotationRadius} className="plan-rotation-line" pointerEvents="none" /><circle role="button" aria-label="拖动旋转设施" className="plan-rotation-handle" cx={0} cy={rotationRadius} r={.4} onPointerDown={(e) => down(e, selectedFacility.id, "rotation")} /></g>}
        {cursor?.aligned && <circle cx={cursor.point[0]} cy={cursor.point[1]} r={.15} fill="#315cdd" pointerEvents="none" />}
        {placement && !gesture && <g transform={`translate(${cursor.point.join(" ")}) rotate(${Number(placementAngle) || 0})`}><rect className="plan-gesture facility-preview" x={-preset.length / 2} y={-preset.width / 2} width={preset.length} height={preset.width} pointerEvents="none" /></g>}
        {copyObject && cursor && <g opacity=".45" transform={`translate(${cursor.point[0] - copyCenter[0]} ${cursor.point[1] - copyCenter[1]})`} pointerEvents="none" aria-hidden="true"><PlanShape object={copyObject} size={[w, h]} selected onDown={() => {}} preview /></g>}
        {gesture && !["select", "pan", "exit"].includes(gesture.tool) && (gesture.tool === "wall" ? <line className="plan-gesture" x1={gesture.a[0]} y1={gesture.a[1]} x2={gesture.b[0]} y2={gesture.b[1]} /> : <rect transform={gesture.tool === "facility" ? `rotate(${Number(placementAngle) || 0} ${(gesture.a[0] + gesture.b[0]) / 2} ${(gesture.a[1] + gesture.b[1]) / 2})` : undefined} className="plan-gesture" x={Math.min(gesture.a[0], gesture.b[0])} y={Math.min(gesture.a[1], gesture.b[1])} width={Math.abs(gesture.b[0] - gesture.a[0])} height={Math.abs(gesture.b[1] - gesture.a[1])} />)}
      </g><text x={0} y={h + 1.2} className="plan-axis">X → · Y ↑ · {w} × {h} m · 参考网格 1 m</text>
    </svg><div className="plan-measurement">{gesture?.handle === "rotation" ? `方向 ${rotationAngle}° · ${rotationSnap ? `按 ${rotationSnap}° 吸附` : "自由旋转"}` : gesture && gesture.tool !== "pan" ? `ΔX ${Math.abs(gesture.b[0] - gesture.a[0]).toFixed(2)} m · ΔY ${Math.abs(gesture.b[1] - gesture.a[1]).toFixed(2)} m` : selectedFacility ? "拖动圆形手柄旋转；方向可输入小数，关闭角度吸附可自由调整。" : "选中墙后拖动端点可改长度；尺寸与方向也可在右侧输入。"}</div>
  </div>;
}
