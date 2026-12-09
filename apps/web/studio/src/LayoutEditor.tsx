import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, LoaderCircle, Redo2, RotateCcw, Trash2, Undo2, X } from "lucide-react";
import SceneView from "./SceneView";
import { kindLabels } from "./model.mjs";
import { editorBackupKey, layoutCommand, normalizeLayout, planObjects, readEditorBackup, snapPoint, toolNames } from "./layout-editor.mjs";
import "./layout-editor.css";

function fieldsFor(o: any) {
  const s = o?.source;
  if (!s) return [];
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
function valuesFor(o: any, form: any) {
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
function PlanShape({ object, size, selected, onDown }: any) {
  const o = object.source, [w, h] = size, props = { "data-plan-id": object.id, className: `plan-shape ${object.kind}${selected ? " selected" : ""}`, onPointerDown: onDown, tabIndex: 0, role: "button", "aria-label": `${kindLabels[object.kind]} ${object.name}`, onKeyDown: (e) => { if (["Enter", " "].includes(e.key)) { e.preventDefault(); onDown(e); } } };
  if (object.kind === "wall") return <line {...props} x1={o.a[0]} y1={o.a[1]} x2={o.b[0]} y2={o.b[1]} />;
  if (object.kind === "crowd") return <polygon {...props} points={o.polygon.map((p) => p.join(",")).join(" ")} />;
  if (object.kind === "obstacle") return <rect {...props} x={o.x} y={o.y} width={o.w} height={o.h} />;
  if (object.kind === "exit") { const horizontal = ["N", "S"].includes(o.side); return <line {...props} x1={horizontal ? o.offset : o.side === "W" ? 0 : w} x2={horizontal ? o.offset + o.width : o.side === "W" ? 0 : w} y1={horizontal ? o.side === "S" ? 0 : h : o.offset} y2={horizontal ? o.side === "S" ? 0 : h : o.offset + o.width} />; }
  const length = o.kind === "passage" && o.direction === "y" ? o.envelope_width : o.length, width = o.kind === "passage" ? o.direction === "y" ? o.length : o.envelope_width : o.width;
  return <g {...props} transform={`translate(${o.center.join(" ")}) rotate(${o.rotation_deg || 0})`}><rect x={-length / 2} y={-width / 2} width={length} height={width} />{object.kind === "passage" && <line x1={o.direction === "x" ? -length / 2 : 0} x2={o.direction === "x" ? length / 2 : 0} y1={o.direction === "y" ? -width / 2 : 0} y2={o.direction === "y" ? width / 2 : 0} />}</g>;
}

export default function LayoutEditor({ initial, onApply, onClose }: { initial: any; onApply: (scene: any) => Promise<void>; onClose: () => void }) {
  const [scene, setScene] = useState(() => normalizeLayout(initial)), [floor, setFloor] = useState(0), [selected, setSelected] = useState("");
  const [tool, setTool] = useState("select"), [snap, setSnap] = useState("0.5"), [undo, setUndo] = useState<any[]>([]), [redo, setRedo] = useState<any[]>([]);
  const [error, setError] = useState(""), [notice, setNotice] = useState(""), [storageError, setStorageError] = useState(""), [busy, setBusy] = useState(false);
  const [backup, setBackup] = useState<any>(() => { try { return readEditorBackup(localStorage); } catch { return { invalid: true }; } });
  const [form, setForm] = useState<any>({}), [pending, setPending] = useState(false), [preview, setPreview] = useState(false), [pose, setPose] = useState<any>();
  const [gesture, setGesture] = useState<any>(null), [zoom, setZoom] = useState(1), [pan, setPan] = useState([0, 0]);
  const svg = useRef<SVGSVGElement>(null), dialog = useRef<HTMLDivElement>(null), gestureRef = useRef<any>(null), recoveredForm = useRef<any>(null);
  const objects = useMemo(() => planObjects(scene, floor), [scene, floor]), object = objects.find((o) => o.id === selected), [w, h] = scene.floors[floor].geometry.size;
  const objectFields = fieldsFor(object);
  const storeBackup = () => {
    try { localStorage.setItem(editorBackupKey, JSON.stringify({ format: "studio-layout-draft-1", scene, floor, selected, form, pending, undo: undo.slice(-30), redo: redo.slice(-30), saved_at: new Date().toISOString() })); return true; }
    catch { setStorageError("浏览器未能保存草稿。返回前请先应用到工作台，并保存场景或导出 JSON。"); return false; }
  };
  useEffect(() => { if (!backup) storeBackup(); }, [scene, floor, selected, form, pending, backup]);
  useEffect(() => {
    const before = document.activeElement as HTMLElement; dialog.current?.focus();
    return () => before?.isConnected && before.focus();
  }, []);
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", handler); return () => window.removeEventListener("beforeunload", handler);
  }, []);
  useEffect(() => {
    if (recoveredForm.current) { setForm(recoveredForm.current.form); setPending(recoveredForm.current.pending); recoveredForm.current = null; return; }
    const source = selected === "stair" ? scene.stair : object?.source;
    setForm(selected === "stair" ? Object.fromEntries(Object.entries(source || {}).map(([k, v]) => [k, String(v)])) : Object.fromEntries(fieldsFor(object).map(([key, , value]) => [key, String(value)])));
    setPending(false);
  }, [selected, scene]);
  function change(next: any, message = "") {
    setUndo((u) => [...u.slice(-49), { scene, selected }]); setRedo([]);
    setScene(next.scene); setSelected(next.selected); setError(""); setNotice(message); setTool("select");
  }
  function command(action: any) { try { change(layoutCommand(scene, action), action.type === "copy" ? "已复制并选中副本，请移动到新位置；重叠会在应用时被检查。" : ""); } catch (e: any) { setError(e.message); } }
  function ready() { if (busy || backup) return false; if (pending) { setError("请先应用右侧数值，或放弃本次输入。"); return false; } return true; }
  function choose(id: string) { if (ready()) { setSelected(id); setError(""); } }
  function history(back: boolean) {
    if (!ready()) return; const list = back ? undo : redo, item = list.at(-1); if (!item) return;
    (back ? setRedo : setUndo)((u) => [...u, { scene, selected }]);
    (back ? setUndo : setRedo)(list.slice(0, -1)); setScene(item.scene); setSelected(item.selected); setError(""); setTool("select");
  }
  function point(e: any) {
    const p = svg.current!.createSVGPoint(); p.x = e.clientX; p.y = e.clientY;
    const v = p.matrixTransform(svg.current!.getScreenCTM()!.inverse()); return snapPoint([v.x, h - v.y], Number(snap));
  }
  function down(e: any, id = "") {
    if (e.type === "keydown") { choose(id); return; }
    if (e.button !== 0 || !ready()) return; e.stopPropagation();
    const p = point(e); setSelected(tool === "select" ? id : selected);
    const g = { a: p, b: p, id, tool, pointerId: e.pointerId, client: [e.clientX, e.clientY], pan, scale: svg.current!.getScreenCTM()!.a }; gestureRef.current = g; setGesture(g);
    svg.current?.setPointerCapture(e.pointerId);
  }
  function move(e: any) { if (!gestureRef.current) return; const g = { ...gestureRef.current, b: point(e) }; if (g.tool === "pan") setPan([g.pan[0] - (e.clientX - g.client[0]) / g.scale, g.pan[1] - (e.clientY - g.client[1]) / g.scale]); gestureRef.current = g; setGesture(g); }
  function up(e: any) {
    const g = gestureRef.current; gestureRef.current = null; setGesture(null); if (!g) return;
    const b = point(e); if (svg.current?.hasPointerCapture(e.pointerId)) svg.current.releasePointerCapture(e.pointerId);
    if (g.tool === "pan") return;
    if (g.tool !== "select") command({ type: "add", kind: g.tool, floor, a: g.a, b });
    else if (g.id && Math.hypot(b[0] - g.a[0], b[1] - g.a[1]) > .01) command({ type: "move", id: g.id, delta: [b[0] - g.a[0], b[1] - g.a[1]] });
  }
  function applyFields() {
    try {
      const next = layoutCommand(scene, selected === "stair" ? { type: "stair", values: Object.fromEntries(["x_m", "lower_y_m", "upper_y_m", "width_m"].map((k) => { if (!form[k]?.trim()) throw new Error("请填写完整楼梯参数。"); return [k, Number(form[k])]; })) } : { type: "edit", id: selected, values: valuesFor(object, form) });
      change(next); setPending(false);
    } catch (e: any) { setError(e.message); }
  }
  function rotate() {
    if (!ready() || !object) return; const s = object.source;
    if (object.kind === "facility") command({ type: "edit", id: selected, values: { rotation_deg: s.rotation_deg + 90 } });
    if (object.kind === "passage") command({ type: "edit", id: selected, values: { direction: s.direction === "x" ? "y" : "x" } });
    if (object.kind === "obstacle") command({ type: "edit", id: selected, values: { x: s.x + (s.w - s.h) / 2, y: s.y + (s.h - s.w) / 2, w: s.h, h: s.w } });
    if (["wall", "crowd"].includes(object.kind)) {
      const pts = s.polygon || [s.a, s.b], cx = pts.reduce((n, p) => n + p[0], 0) / pts.length, cy = pts.reduce((n, p) => n + p[1], 0) / pts.length;
      const moved = pts.map(([x, y]) => [cx - y + cy, cy + x - cx]);
      command({ type: "edit", id: selected, values: s.polygon ? { polygon: moved } : { a: moved[0], b: moved[1] } });
    }
  }
  async function apply() {
    if (!ready()) return; setBusy(true); setError("");
    try { await onApply(scene); try { localStorage.removeItem(editorBackupKey); } catch { /* Parent retains the applied draft. */ } }
    catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  const delta = gesture?.tool === "select" ? [gesture.b[0] - gesture.a[0], gesture.b[1] - gesture.a[1]] : [0, 0];
  const viewWidth = (w + 4) / zoom, viewHeight = (h + 4) / zoom;
  return <div className="layout-editor-backdrop"><div className="layout-editor" role="dialog" aria-modal="true" aria-label="编辑建筑布局" ref={dialog} tabIndex={-1} onKeyDown={(e) => {
    e.stopPropagation();
    if (e.key === "Tab") { const nodes = [...dialog.current!.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]')].filter((el) => el.getClientRects().length); const first = nodes[0], last = nodes.at(-1); if (e.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { e.preventDefault(); last?.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); } }
    if (["INPUT", "TEXTAREA", "SELECT"].includes((e.target as HTMLElement).tagName)) return;
    if (e.key === "Escape") { gestureRef.current = null; setGesture(null); setTool("select"); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); history(!e.shiftKey); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") { e.preventDefault(); history(false); }
    if (e.key === "Delete" && selected && selected !== "stair" && ready()) { e.preventDefault(); command({ type: "delete", id: selected }); }
  }}>
    <header className="layout-editor-header"><div><h2>编辑建筑布局</h2><p>建模工作区 · 两层固定层高 3.5 m · 单位：米</p></div><button className="outlined" disabled={busy} onClick={() => { if (backup || storeBackup()) onClose(); }}>暂存并返回<X size={14} /></button><button className="run-button" disabled={busy || !!backup || pending} onClick={apply}>{busy ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}检查并应用布局</button></header>
    {backup && <div className="editor-recovery" role="status"><b>{backup.invalid ? "发现无法读取的本地草稿" : "发现上次未完成的编辑草稿"}</b><span>{backup.scene?.meta?.name} · {backup.saved_at && new Date(backup.saved_at).toLocaleString()}</span>{!backup.invalid && <button onClick={() => { setScene(normalizeLayout(backup.scene)); setFloor(backup.floor === 1 ? 1 : 0); setSelected(backup.selected || ""); recoveredForm.current = backup.pending && backup.form ? { form: backup.form, pending: true } : null; setUndo(backup.undo || []); setRedo(backup.redo || []); setBackup(null); setNotice("已恢复上次布局和属性输入，请核对后继续。"); }}>恢复上次编辑</button>}<button onClick={() => setBackup(null)}>使用本次布局</button></div>}
    <div className="editor-guidance">这里修改建筑本身，不受方案比较的可调项限制；原有允许区域、比较范围仍保留并接受校验。新增构件不会自动成为比较变量。<strong>旧回放与指标不用于新布局。</strong></div>
    <div className="editor-toolbar" aria-label="布局工具"><select aria-label="编辑楼层" disabled={busy || pending || !!backup} value={floor} onChange={(e) => { setFloor(Number(e.target.value)); setPan([0, 0]); setSelected(""); setTool("select"); }}><option value={0}>L1 · 一层</option><option value={1}>L2 · 二层</option></select><button aria-pressed={tool === "pan"} disabled={busy || pending || !!backup} onClick={() => setTool("pan")}>平移视图</button>{Object.entries(toolNames).map(([key, title]) => <button key={key} aria-pressed={tool === key} disabled={busy || pending || !!backup || key === "exit" && floor !== 0} onClick={() => { setTool(key); setError(""); }}>{title as string}</button>)}<label>吸附<select aria-label="绘图吸附" value={snap} onChange={(e) => setSnap(e.target.value)}><option value="0.5">0.5 m</option><option value="0.1">0.1 m</option><option value="0">关闭</option></select></label><button aria-label="编辑器撤销" disabled={!undo.length || busy || pending || !!backup} onClick={() => history(true)}><Undo2 size={15} /></button><button aria-label="编辑器重做" disabled={!redo.length || busy || pending || !!backup} onClick={() => history(false)}><Redo2 size={15} /></button><button aria-pressed={preview} onClick={() => setPreview((v) => !v)}>三维预览</button></div>
    {(error || notice || storageError) && <div className={error ? "editor-feedback error" : "editor-feedback"} role={error ? "alert" : "status"}>{error || storageError || notice}</div>}
    <div className="editor-body"><div className="editor-canvas-column"><div className="plan-heading"><span>{tool === "pan" ? "拖动画面平移；选择全场缩放可复位" : tool === "select" ? "点击选择，拖动移动；右侧可精确填写坐标" : tool === "exit" ? "点击一层边界附近放置出口，再调整起点与宽度" : tool === "passage" ? "拖出通道预留范围，虚线内包含净通道及两侧隔挡" : "在平面拖动绘制；Escape 取消当前工具"}</span><label>缩放<select aria-label="平面缩放" value={zoom} onChange={(e) => { setZoom(Number(e.target.value)); setPan([0, 0]); }}><option value={0.75}>75%</option><option value={1}>全场</option><option value={1.5}>150%</option><option value={2}>200%</option></select></label></div>
      <div className="plan-scroll"><svg ref={svg} className="floor-plan" role="img" aria-label="可编辑楼层平面" viewBox={`${w / 2 + pan[0] - viewWidth / 2} ${h / 2 + pan[1] - viewHeight / 2} ${viewWidth} ${viewHeight}`} onPointerDown={(e) => down(e)} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { gestureRef.current = null; setGesture(null); }}>
        <defs><pattern id="editor-grid" width={1} height={1} patternUnits="userSpaceOnUse"><path d="M1 0H0V1" fill="none" stroke="#dde4ed" strokeWidth="0.025" /></pattern></defs>
        <g transform={`translate(0 ${h}) scale(1 -1)`}><rect x={0} y={0} width={w} height={h} fill="#fafbfd" stroke="#8897a7" strokeWidth={.1} /><rect x={0} y={0} width={w} height={h} fill="url(#editor-grid)" pointerEvents="none" />
          {[...objects.filter((o) => o.kind === "crowd"), ...objects.filter((o) => o.kind !== "crowd")].map((o) => <g key={o.id} transform={gesture?.id === o.id && gesture.tool === "select" ? `translate(${delta.join(" ")})` : undefined}><PlanShape object={o} size={[w, h]} selected={selected === o.id} onDown={(e) => down(e, o.id)} /></g>)}
          <rect className={selected === "stair" ? "plan-stair selected" : "plan-stair"} role="button" tabIndex={0} aria-label="连接楼梯" x={scene.stair.x_m - scene.stair.width_m / 2} y={Math.min(scene.stair.lower_y_m, scene.stair.upper_y_m)} width={scene.stair.width_m} height={Math.abs(scene.stair.upper_y_m - scene.stair.lower_y_m)} onPointerDown={(e) => { e.stopPropagation(); if (tool === "select") choose("stair"); else down(e); }} onKeyDown={(e) => { if (e.key === "Enter") choose("stair"); }} />
          {gesture && gesture.tool !== "select" && gesture.tool !== "exit" && gesture.tool !== "pan" && (gesture.tool === "wall" ? <line className="plan-gesture" x1={gesture.a[0]} y1={gesture.a[1]} x2={gesture.b[0]} y2={gesture.b[1]} /> : <rect className="plan-gesture" x={Math.min(gesture.a[0], gesture.b[0])} y={Math.min(gesture.a[1], gesture.b[1])} width={Math.abs(gesture.b[0] - gesture.a[0])} height={Math.abs(gesture.b[1] - gesture.a[1])} />)}
        </g>
        <text x={0} y={h + 1.2} className="plan-axis">0,0 · X → · Y ↑ · {w} × {h} m · 参考网格 1 m</text>
      </svg></div>
      <div className="plan-legend"><span>深灰：墙 / 障碍</span><span>浅木：设施</span><span>虚线：通道预留</span><span>淡紫：人群区域</span><span>绿色：出口</span><span>蓝灰：连接楼梯</span></div>
      {preview && <div className="editor-preview viewports"><span>未校验的建筑预览 · 不含仿真人员或指标</span><SceneView view={null} native={scene} geometryOnly time={0} floor={floor} selected={selected} onSelect={choose} dimension="3d" exploded={false} cutaway labels={false} legend={false} heat={false} people={false} grid={false} reset={0} focus={0} hotspotFocus={0} editing pose={pose} onPose={setPose} label="布局预览" /></div>}
    </div><aside className="editor-properties"><h3>本层构件 <span>{objects.length}</span></h3><select aria-label="编辑对象" value={selected === "stair" ? "stair" : object ? selected : ""} disabled={busy || pending || !!backup} onChange={(e) => choose(e.target.value)}><option value="">选择构件</option><option value="stair">连接楼梯 · 两层共享</option>{objects.map((o) => <option key={o.id} value={o.id}>{kindLabels[o.kind]} · {o.name}</option>)}</select>
      {selected === "stair" ? <><h3>连接楼梯</h3><p>固定两层之间的一座楼梯；两端和宽度一起通过连接及可达性检查。</p>{[["x_m", "横坐标 X（m）"], ["lower_y_m", "一层端点 Y（m）"], ["upper_y_m", "二层端点 Y（m）"], ["width_m", "设计宽度（m）"]].map(([key, label]) => <label className="editor-field" key={key}>{label}<input aria-label={label} type="number" value={form[key] ?? ""} onChange={(e) => { setForm({ ...form, [key]: e.target.value }); setPending(true); }} /></label>)}</> : object ? <><h3>{kindLabels[object.kind]} · {object.source.id}</h3><div className="editor-object-actions"><button disabled={busy || pending || !!backup} onClick={() => command({ type: "copy", id: selected })}><Copy size={14} />复制</button>{object.kind !== "exit" && <button disabled={busy || pending || !!backup} onClick={rotate}><RotateCcw size={14} />旋转 90°</button>}<button disabled={busy || pending || !!backup} onClick={() => command({ type: "delete", id: selected })}><Trash2 size={14} />删除</button></div>{objectFields.map(([key, label, , type]) => <label className="editor-field" key={key}>{label}{type === "polygon" ? <textarea aria-label={label} rows={5} value={form[key] ?? ""} onChange={(e) => { setForm({ ...form, [key]: e.target.value }); setPending(true); }} /> : ["side", "direction"].includes(type) ? <select aria-label={label} value={form[key] ?? ""} onChange={(e) => { setForm({ ...form, [key]: e.target.value }); setPending(true); }}>{(type === "side" ? [["S", "南边界"], ["N", "北边界"], ["W", "西边界"], ["E", "东边界"]] : [["x", "沿 X"], ["y", "沿 Y"]]).map(([v, text]) => <option value={v} key={v}>{text}</option>)}</select> : <input aria-label={label} type={type} step="any" value={form[key] ?? ""} onChange={(e) => { setForm({ ...form, [key]: e.target.value }); setPending(true); }} />}</label>)}{object.source.allowed_region && <p>原有允许区域保留，移动或旋转后的整个设施仍须位于区域内。</p>}</> : <p>选择工具后在平面绘制，或从列表选择已有构件。新增人群区默认 4 人，请按实际场景修改。</p>}
      {selected && (object || selected === "stair") && <><button className="outlined full" disabled={!pending || busy || !!backup} onClick={applyFields}>应用属性到平面</button>{pending && <button className="text-action" onClick={() => { setForm(selected === "stair" ? Object.fromEntries(Object.entries(scene.stair).map(([k, v]) => [k, String(v)])) : Object.fromEntries(objectFields.map(([key, , value]) => [key, String(value)]))); setPending(false); }}>放弃本次输入</button>}</>}
      <p className="editor-boundary-note">蓝色选中框不代表已通过校验。布局检查会沿用已有规则，拒绝非法几何、重叠设施、封路和不合法楼梯；失败时保留编辑内容，可继续修正或撤销。</p>
    </aside></div>
  </div></div>;
}
