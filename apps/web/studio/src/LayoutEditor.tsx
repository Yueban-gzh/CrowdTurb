import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, Focus, RotateCcw, Trash2 } from "lucide-react";
import SceneView from "./SceneView";
import PlanEditor from "./PlanEditor";
import { fieldsFor, valuesFor } from "./layout-controls";
import { api } from "./data";
import { kindLabels, objectsFor } from "./model.mjs";
import { sameLayout } from "./versions.mjs";
import { editorBackupKey, layoutCommand, readEditorBackup, transformLayout, validationTargets } from "./layout-editor.mjs";
import "./layout-editor.css";

type Props = { scene: any; selected: string; floor: number; intent: "building" | "scenario"; onSelect: (id: string) => void; onFloor: (floor: number) => void; onChange: (scene: any) => void; properties: HTMLElement | null; disabled: boolean; scope: string; onFieldIssues: (issues: boolean) => void; onNew: () => void; onOpenProperties: () => void };
export default function LayoutEditor({ scene, selected, floor, intent, onSelect, onFloor, onChange, properties, disabled, scope, onFieldIssues, onNew, onOpenProperties }: Props) {
  const [dimension, setDimension] = useState("3d"), [tool, setTool] = useState("select"), [transform, setTransform] = useState<"translate" | "rotate">("translate"), [snap, setSnap] = useState(.5);
  useEffect(() => { setTool("select"); setCopy(""); }, [intent]);
  const [copy, setCopy] = useState(""), [error, setError] = useState(""), [pose, setPose] = useState<any>(), [focus, setFocus] = useState(0), [reset, setReset] = useState(0), [interacting, setInteracting] = useState(false);
  const fieldsKey = `archflow.studio.fields.v1:${scope}`;
  const [inputs, setInputs] = useState<any>(() => { try { return JSON.parse(localStorage.getItem(fieldsKey) || "{}"); } catch { return {}; } });
  const previousFieldsKey = useRef(fieldsKey);
  const [legacy, setLegacy] = useState<any>(() => { try { return readEditorBackup(localStorage); } catch { return null; } });
  const [check, setCheck] = useState<any>({ state: "pending", message: "等待检查布局" });
  const requestSeq = useRef(0), nativeRef = useRef(scene);
  nativeRef.current = scene;
  const objects = useMemo(() => objectsFor(scene), [scene]), object = objects.find((o) => o.id === selected), fields = fieldsFor(object);
  const stairFields = [["x_m", "楼梯横坐标（m）"], ["lower_y_m", "一层端点 Y（m）"], ["upper_y_m", "二层端点 Y（m）"], ["width_m", "楼梯设计宽度"]];
  const defaults = selected === "stair" ? Object.fromEntries(Object.entries(scene.stair).map(([k, v]) => [k, String(v)])) : Object.fromEntries(fields.map(([k, , v]) => [k, String(v)]));
  const form = inputs[selected]?.form || defaults;
  const targets = validationTargets(scene, check.state === "invalid" ? check.message : "");
  const pendingInputs = Object.keys(inputs).filter((id) => objects.some((o) => o.id === id));
  useEffect(() => {
    if (previousFieldsKey.current !== fieldsKey) {
      previousFieldsKey.current = fieldsKey;
      try { setInputs(JSON.parse(localStorage.getItem(fieldsKey) || "{}")); } catch { setInputs({}); }
      return;
    }
    onFieldIssues(pendingInputs.length > 0 || interacting);
    try { if (pendingInputs.length) localStorage.setItem(fieldsKey, JSON.stringify(inputs)); else localStorage.removeItem(fieldsKey); }
    catch { setError("浏览器不能保留属性输入，请及时保存布局。"); }
  }, [inputs, interacting, fieldsKey, scene]);
  useEffect(() => {
    const seq = ++requestSeq.current, controller = new AbortController();
    if (disabled || interacting) return;
    setCheck({ state: "pending", message: "正在检查当前布局…" });
    const timer = setTimeout(async () => {
      try { await api("/api/workbench/scene/validate", { scene }, controller.signal); if (seq === requestSeq.current) setCheck({ state: "valid", message: "当前布局检查通过" }); }
      catch (e: any) { if (!controller.signal.aborted && seq === requestSeq.current) setCheck({ state: "invalid", message: e.message }); }
    }, 700);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [scene, disabled, interacting]);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (["INPUT", "TEXTAREA", "SELECT"].includes((e.target as HTMLElement).tagName)) return;
      if (e.key === "Escape") { setCopy(""); setTool("select"); }
      if (e.key === "Delete" && !disabled && selected && !["stair", "floor"].includes(object?.kind)) { e.preventDefault(); execute({ type: "delete", id: selected }); }
    };
    window.addEventListener("keydown", handler); return () => window.removeEventListener("keydown", handler);
  }, [selected, scene, disabled]);
  function commit(result: any) {
    if (disabled) return;
    onChange(result.scene); if (result.selected) onSelect(result.selected); else if (result.selected === "") onSelect(`floor:${floor}`);
    setError("");
  }
  function execute(action: any) { try { commit(layoutCommand(scene, action)); if (action.type === "delete") setInputs((prev) => { const next = { ...prev }; delete next[action.id]; return next; }); } catch (e: any) { setError(e.message); } }
  function updateForm(key: string, value: string) { setInputs((prev) => ({ ...prev, [selected]: { form: { ...form, [key]: value }, error: "" } })); }
  function commitForm() {
    if (!inputs[selected]) return;
    try {
      const action = selected === "stair" ? { type: "stair", values: Object.fromEntries(stairFields.map(([key]) => { if (!String(form[key] ?? "").trim()) throw new Error("请完整填写楼梯坐标与宽度。"); return [key, Number(form[key])]; })) } : { type: "edit", id: selected, values: valuesFor(object, form) };
      commit(layoutCommand(nativeRef.current, action));
      setInputs((prev) => { const next = { ...prev }; delete next[selected]; return next; });
    } catch (e: any) { setInputs((prev) => ({ ...prev, [selected]: { ...prev[selected], error: e.message } })); }
  }
  function choose(id: string) {
    if (intent === "scenario" && objects.find((o) => o.id === id)?.kind !== "crowd") id = `floor:${floor}`;
    onSelect(id); setCopy("");
    const item = objects.find((o) => o.id === id); if (item && [0, 1].includes(item.floor)) onFloor(item.floor);
  }
  const editable = object && !["floor", "stair"].includes(object.kind) && (intent === "building" || object.kind === "crowd");
  const rotatable = editable && ["facility", "wall", "crowd"].includes(object?.kind);
  const panel = <div className="unified-properties" data-testid="editor-properties"><div className="property-object"><div><h2>{object?.name || "选择一个构件"}</h2><span>{kindLabels[object?.kind] || "建筑"} · {object?.source.id || (selected === "stair" ? "L1 ↔ L2" : `L${floor + 1}`)}</span></div></div>
    <p className="editor-property-help">拖动画面上的方向箭头移动，旋转圈调整方向。数值按回车或离开输入框后进入草稿。</p>
    {editable && <div className="editor-object-actions"><button disabled={disabled} onClick={() => { setCopy(selected); setDimension("2d"); setTool("select"); }}><Copy size={14} />复制并放置</button><button disabled={disabled} onClick={() => { try { commit(transformLayout(scene, selected, { rotation: 90 })); } catch (e: any) { setError(e.message); } }}><RotateCcw size={14} />转向 90°</button><button disabled={disabled} onClick={() => execute({ type: "delete", id: selected })}><Trash2 size={14} />删除</button></div>}
    {selected === "stair" && <p className="editor-property-help">一座楼梯连接两层；修改端点后重新检查平台及通路。当前层高固定为 3.5 m。</p>}
    {(selected === "stair" ? stairFields.map(([key, label]) => [key, label, null, "number"]) : fields).map(([key, label, , type]) => <label className="editor-field" key={key}>{label}{type === "polygon" ? <textarea disabled={disabled} aria-label={label} rows={5} value={form[key] ?? ""} onChange={(e) => updateForm(key, e.target.value)} onBlur={commitForm} /> : ["side", "direction"].includes(type) ? <select disabled={disabled} aria-label={label} value={form[key] ?? ""} onChange={(e) => updateForm(key, e.target.value)} onBlur={commitForm}>{(type === "side" ? [["S", "南边界"], ["N", "北边界"], ["W", "西边界"], ["E", "东边界"]] : [["x", "沿 X"], ["y", "沿 Y"]]).map(([v, text]) => <option value={v} key={v}>{text}</option>)}</select> : <input aria-label={label} type={type} step="any" disabled={disabled} value={form[key] ?? ""} onChange={(e) => updateForm(key, e.target.value)} onBlur={commitForm} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} />}</label>)}
    {inputs[selected]?.error && <p role="alert" className="parameter-error">{inputs[selected].error}</p>}
    {pendingInputs.length > 0 && <div className="editor-input-issues"><p>{pendingInputs.length} 个对象有待处理的属性输入；可以先选择其他对象继续编辑。</p>{pendingInputs.map((id) => <button key={id} onClick={() => choose(id)}>{objects.find((o) => o.id === id)?.name}</button>)}<button onClick={() => setInputs({})}>放弃这些未完成输入</button></div>}
    {object?.source.allowed_region && <p className="editor-property-help">原有允许区域保留；移动后的整个设施仍须位于该范围内。</p>}
    <div className={`layout-check ${check.state}`} role="status" data-testid="layout-check"><b>{check.state === "valid" ? "布局检查通过" : check.state === "invalid" ? "需要修正布局" : "检查布局"}</b><p>{check.message}</p>{targets.map((id) => <button key={id} onClick={() => { choose(id); setFocus((v) => v + 1); }}>定位：{objects.find((o) => o.id === id)?.name || "连接楼梯"}</button>)}</div><p className="editor-property-help">草稿自动保留在本浏览器。保存和运行仍会执行完整检查；修改后旧回放与指标属于原版本。</p>
  </div>;
  return <div className="unified-editor" data-testid="unified-editor">
    <div className="unified-toolbar"><div className="editor-view-switch" aria-label="编辑视图">{[["3d", "三维"], ["2d", "二维"], ["split", "分屏"]].map(([key, name]) => <button key={key} aria-pressed={dimension === key} disabled={interacting} onClick={() => setDimension(key)}>{name}</button>)}</div><select aria-label="编辑楼层" value={floor} disabled={interacting} onChange={(e) => { onFloor(Number(e.target.value)); onSelect(`floor:${e.target.value}`); setCopy(""); }}><option value={0}>L1 · 一层</option><option value={1}>L2 · 二层</option></select>{intent === "building" ? <button disabled={interacting} onClick={onNew}>新建场馆</button> : <button onClick={() => onSelect(`floor:${floor}`)}>全场人群</button>}<button aria-label="编辑视图复位" onClick={() => setReset((n) => n + 1)}><Focus size={14} /></button><button className="editor-mobile-properties" onClick={onOpenProperties}>属性</button></div>
    <div className="unified-tools"><select aria-label="建筑工具" value={tool} disabled={disabled || interacting} onChange={(e) => { setTool(e.target.value); setCopy(""); if (!["select", "pan"].includes(e.target.value) && dimension === "3d") setDimension("split"); }}><optgroup label="选择"><option value="select">选择构件</option><option value="pan">平移平面</option></optgroup>{intent === "scenario" ? <option value="crowd">绘制人群区</option> : <optgroup label="结构与设施"><option value="wall">绘制墙体</option><option value="obstacle">绘制固定障碍</option><option value="facility">放置设施</option><option value="passage">设置可调通道</option><option value="exit" disabled={floor !== 0}>设置外部出口</option></optgroup>}</select><button aria-pressed={transform === "translate"} disabled={!editable || interacting} onClick={() => setTransform("translate")}>移动</button><button aria-pressed={transform === "rotate"} disabled={!rotatable || interacting} onClick={() => setTransform("rotate")}>旋转</button><label>吸附<select aria-label="绘图吸附" value={snap} onChange={(e) => setSnap(Number(e.target.value))}><option value={.5}>0.5 m</option><option value={.1}>0.1 m</option><option value={0}>关闭</option></select></label><span>L{floor + 1} 本层编辑 · 旋转吸附 15°</span></div>
    {legacy && !sameLayout(legacy.scene, scene) && <div className="editor-recovery"><span>发现上次未应用的编辑草稿。</span><button onClick={() => { onChange(legacy.scene); choose(legacy.selected || `floor:${legacy.floor || 0}`); onFloor(legacy.floor === 1 ? 1 : 0); setLegacy(null); localStorage.removeItem(editorBackupKey); }}>恢复旧编辑草稿</button><button onClick={() => { setLegacy(null); localStorage.removeItem(editorBackupKey); }}>保留当前布局</button></div>}
    {error && <div className="editor-feedback error" role="alert">{error}<button aria-label="关闭编辑提示" onClick={() => setError("")}>×</button></div>}
    <div className={`unified-canvases ${dimension}`}>
      {dimension !== "3d" && <PlanEditor scene={scene} floor={floor} selected={selected} onSelect={choose} tool={tool} snap={snap} copy={copy} onCopyDone={() => setCopy("")} onChange={commit} onError={setError} disabled={disabled} issues={targets} />}
      {dimension !== "2d" && <div className="editor-three viewports"><div className="editor-three-caption">三维编辑 · L{floor + 1}{selected === "stair" ? " · 楼梯端点在右侧调整" : " · 方向箭头在本层移动"}</div><SceneView view={null} native={scene} geometryOnly time={0} floor={floor} selected={selected} onSelect={choose} dimension="3d" exploded={false} cutaway labels legend={false} heat={false} people={false} grid={false} reset={reset} focus={focus} hotspotFocus={0} editing pose={pose} onPose={setPose} transformMode={transform} transformSnap={snap} onInteraction={setInteracting} onTransform={disabled || !editable ? undefined : (id, change) => { try { commit(transformLayout(nativeRef.current, id, change)); } catch (e: any) { setError(e.message); } }} label="建筑编辑" /></div>}
    </div><div className="editor-footnote">{copy ? "正在放置副本，点击二维平面确定位置。" : check.state === "invalid" ? "布局有待修正项，可继续编辑或撤销；保存和运行前须通过检查。" : "修改直接进入同一份草稿 · 可撤销 · 不会套用旧计算结果"}</div>
    {properties && createPortal(panel, properties)}
  </div>;
}
