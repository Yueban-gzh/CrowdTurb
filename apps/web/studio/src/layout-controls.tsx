import { kindLabels } from "./model.mjs";
export function fieldsFor(o: any) {
  const s = o?.source;
  if (!s || ["floor", "stair"].includes(o.kind)) return [];
  const fields: any[] = [["name", "名称", s.name, "text"]];
  const add = (key: string, label: string, value: any, type = "number") => fields.push([key, label, value, type]);
  if (s.center) { add("cx", "中心 X（m）", s.center[0]); add("cy", "中心 Y（m）", s.center[1]); }
  if (o.kind === "wall") for (const [p, label] of [["a", "起点"], ["b", "终点"]]) { add(p + "x", label + " X（m）", s[p][0]); add(p + "y", label + " Y（m）", s[p][1]); }
  if (o.kind === "obstacle") for (const [key, label] of [["x", "左下 X（m）"], ["y", "左下 Y（m）"], ["w", "横向尺寸（m）"], ["h", "纵向尺寸（m）"]]) add(key, label, s[key]);
  if (["facility", "passage"].includes(o.kind)) { add("length", "长度（m）", s.length); add("width", "宽度（m）", s.width); }
  if (o.kind === "facility") add("rotation_deg", "方向（°）", s.rotation_deg);
  if (o.kind === "passage") { add("direction", "方向", s.direction, "direction"); add("envelope_width", "预留总宽（m）", s.envelope_width); add("minWidth", "比较最小净宽（m）", s.width_limits[0]); add("maxWidth", "比较最大净宽（m）", s.width_limits[1]); }
  if (o.kind === "exit") { add("side", "所在边界", s.side, "side"); add("offset", "沿边界起点（m）", s.offset); add("width", "开口宽度（m）", s.width); }
  if (o.kind === "crowd") { add("count", "初始人数", s.count); add("polygon", "区域顶点（每行 X,Y）", s.polygon.map((p) => p.join(",")).join("\n"), "polygon"); }
  return fields;
}
export function valuesFor(o: any, form: any) {
  const values: any = {};
  for (const [key, , , type] of fieldsFor(o)) {
    if (type === "polygon") values.polygon = form[key].trim().split(/\n/).map((line) => { const p = line.trim().split(/[,，\s]+/); if (p.length !== 2 || p.some((n) => !n.trim() || !Number.isFinite(Number(n)))) throw new Error("每行顶点须填写两个有效坐标，以逗号或空格分隔。"); return p.map(Number); });
    else if (type === "number") { if (!String(form[key]).trim() || !Number.isFinite(Number(form[key]))) throw new Error("请完整填写有效数值。"); values[key] = Number(form[key]); }
    else values[key] = form[key];
  }
  if (o.source.center) { values.center = [values.cx, values.cy]; delete values.cx; delete values.cy; }
  if (o.kind === "wall") { values.a = [values.ax, values.ay]; values.b = [values.bx, values.by]; for (const key of ["ax", "ay", "bx", "by"]) delete values[key]; }
  if (o.kind === "passage") { values.width_limits = [values.minWidth, values.maxWidth]; delete values.minWidth; delete values.maxWidth; }
  return values;
}
export function PlanShape({ object, size, selected, onDown, preview = false }: any) {
  const o = object.source, [w, h] = size, props = { "data-plan-id": preview ? undefined : object.id, className: `plan-shape ${object.kind}${selected ? " selected" : ""}`, onPointerDown: onDown, tabIndex: preview ? -1 : 0, role: "button", "aria-label": `${kindLabels[object.kind]} ${object.name}`, onKeyDown: (e) => { if (["Enter", " "].includes(e.key)) { e.preventDefault(); onDown(e); } } };
  if (object.kind === "wall") return <line {...props} x1={o.a[0]} y1={o.a[1]} x2={o.b[0]} y2={o.b[1]} />;
  if (object.kind === "crowd") return <polygon {...props} points={o.polygon.map((p) => p.join(",")).join(" ")} />;
  if (object.kind === "obstacle") return <rect {...props} x={o.x} y={o.y} width={o.w} height={o.h} />;
  if (object.kind === "exit") { const horizontal = ["N", "S"].includes(o.side); return <line {...props} x1={horizontal ? o.offset : o.side === "W" ? 0 : w} x2={horizontal ? o.offset + o.width : o.side === "W" ? 0 : w} y1={horizontal ? o.side === "S" ? 0 : h : o.offset} y2={horizontal ? o.side === "S" ? 0 : h : o.offset + o.width} />; }
  const length = o.kind === "passage" && o.direction === "y" ? o.envelope_width : o.length, width = o.kind === "passage" ? o.direction === "y" ? o.length : o.envelope_width : o.width;
  return <g {...props} transform={`translate(${o.center.join(" ")}) rotate(${o.rotation_deg || 0})`}><rect x={-length / 2} y={-width / 2} width={length} height={width} />{object.kind === "passage" && <line x1={o.direction === "x" ? -length / 2 : 0} x2={o.direction === "x" ? length / 2 : 0} y1={o.direction === "y" ? -width / 2 : 0} y2={o.direction === "y" ? width / 2 : 0} />}{object.kind === "facility" && <g className="plan-facility-detail" pointerEvents="none" transform={`scale(${length} ${width})`}>{o.kind === "bench" ? <><path d="M-.5 -.23H.5M-.5 .23H.5" /><path d="M-.3 -.5V.5M.3 -.5V.5" /></> : o.kind === "kiosk" ? <path d="M-.38 -.38H.38V.38H-.38ZM-.5 -.25H.5" /> : o.kind === "info" ? <path d="M-.4 -.3H.4V.3H-.4ZM-.12 -.3V.05H.12V-.3" /> : o.kind === "equipment" ? <path d="M0 -.5V.5M-.1 -.1V.1M.1 -.1V.1" /> : o.kind === "exhibit" ? <path d="M-.25 -.25H.25V.25H-.25Z" /> : <path d="M-.2 0H.2M0 -.2V.2" />}</g>}</g>;
}

