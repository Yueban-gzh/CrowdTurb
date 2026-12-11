import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, Focus, Hand, Maximize2, Minimize2, RotateCcw, Trash2 } from "lucide-react";
import { addSuggestedWalls, removeFloorplan, validPlan } from "./floorplan.mjs";
import SceneView from "./SceneView";
import PlanEditor from "./PlanEditor";
import { fieldsFor, valuesFor } from "./layout-controls";
import { kindLabels, objectsFor } from "./model.mjs";
import { sameLayout } from "./versions.mjs";
import { editorBackupKey, layoutCommand, readEditorBackup, transformLayout, validationTargets } from "./layout-editor.mjs";
import "./layout-editor.css";
import { facilityCatalog, facilityLabel, facilityPreset } from "./facility-catalog.mjs";
import FacilityGlyph from "./FacilityGlyph";
import { angleDegrees } from "./rotation.mjs";
import ConstraintGuide, { LimitHint } from "./ConstraintGuide";
import RepairActions from "./RepairActions";
import { knownLimits, boundDrag } from "./constraints.mjs";
import { crowdSummary } from "./crowd-guide.mjs";
import ImportGuide from "./ImportGuide";
import RecognizeFloorplan from "./RecognizeFloorplan";

type Props = { scene: any; selected: string; floor: number; intent: "building" | "scenario"; onSelect: (id: string) => void; onFloor: (floor: number) => void; onChange: (scene: any) => void; properties: HTMLElement | null; disabled: boolean; scope: string; onFieldIssues: (issues: boolean, fields: any[]) => void; check: any; onCheck: () => void; onProblems: () => void; onUndo: () => void; onRedo: () => void; canUndo: boolean; canRedo: boolean; focusRequest: number; onImport: () => void; onNew: () => void; onOpenProperties: () => void; lastPassedScene: any; onRepair: (proposal: any) => Promise<string> };
type GuideProps = { navigationPreview?: boolean; onStair: () => void; onPeople: () => void };
export default function LayoutEditor({ scene, selected, floor, intent, onSelect, onFloor, onChange, properties, disabled, scope, onFieldIssues, onImport, onNew, onOpenProperties, check, onCheck, onProblems, onUndo, onRedo, canUndo, canRedo, focusRequest, lastPassedScene, onRepair, onStair, onPeople, navigationPreview }: Props & GuideProps) {
  const [dimension, setDimension] = useState(navigationPreview && validPlan(scene.floors[floor].meta.floorplan) ? "2d" : "3d"), [tool, setTool] = useState("select"), [transform, setTransform] = useState<"translate" | "rotate">("translate"), [snap, setSnap] = useState(.5);
  const [wallTraceSnap, setWallTraceSnap] = useState(.1);
  const [facilityKind, setFacilityKind] = useState("info"), [placementAngle, setPlacementAngle] = useState("0"), [rotationSnap, setRotationSnap] = useState(15);
  useEffect(() => { setTool("select"); setCopy(""); }, [intent]);
  const [copy, setCopy] = useState(""), [error, setError] = useState(""), [pose, setPose] = useState<any>(), [focus, setFocus] = useState(0), [reset, setReset] = useState(0), [interacting, setInteracting] = useState(false);
  const [canvasFocus, setCanvasFocus] = useState(false), [reviewWalls, setReviewWalls] = useState(false);
  const [constrainDrag, setConstrainDrag] = useState(true), [dragNotice, setDragNotice] = useState("");
  const [showPlan, setShowPlan] = useState(true), [planOpacity, setPlanOpacity] = useState(.65), [ghostPlan, setGhostPlan] = useState(false);
  const plan = scene.floors[floor].meta.floorplan;
  const tracingPlan = tool === "wall" && validPlan(plan);
  const planSnap = tracingPlan ? wallTraceSnap : snap;
  const showImportNext = navigationPreview && intent === "building" && validPlan(plan)
    && !scene.floors[floor].geometry.walls.length && !canvasFocus && tool === "select";
  const planStamp = plan?.imported_at || plan?.data_url;
  const previousPlan = useRef(planStamp);
  useEffect(() => { if (planStamp && previousPlan.current !== planStamp) { setDimension("2d"); setShowPlan(true); setTool("select"); } previousPlan.current = planStamp; }, [planStamp]);
  const [showPopulation, setShowPopulation] = useState(true);
  const population = check.state === "valid" ? check.population : null;
  const fieldsKey = `archflow.studio.fields.v1:${scope}`;
  const [inputs, setInputs] = useState<any>(() => { try { return JSON.parse(localStorage.getItem(fieldsKey) || "{}"); } catch { return {}; } });
  const previousFieldsKey = useRef(fieldsKey);
  const [legacy, setLegacy] = useState<any>(() => { try { return readEditorBackup(localStorage); } catch { return null; } });
  const nativeRef = useRef(scene);
  nativeRef.current = scene;
  const objects = useMemo(() => objectsFor(scene), [scene]), object = objects.find((o) => o.id === selected), fields = fieldsFor(object);
  const stairFields = [["x_m", "楼梯横坐标（m）"], ["lower_y_m", "一层端点 Y（m）"], ["upper_y_m", "二层端点 Y（m）"], ["width_m", "楼梯设计宽度"]];
  const defaults = selected === "stair" ? Object.fromEntries(Object.entries(scene.stair).map(([k, v]) => [k, String(v)])) : Object.fromEntries(fields.map(([k, , v]) => [k, String(v)]));
  const form = inputs[selected]?.form || defaults;
  const limits = knownLimits(scene, selected).fields;
  const crowd = object?.kind === "crowd" ? crowdSummary(object.source) : null;
  const targets = validationTargets(scene, check.state === "invalid" ? check.message : "");
  const pendingInputs = Object.keys(inputs).filter((id) => objects.some((o) => o.id === id));
  useEffect(() => {
    if (previousFieldsKey.current !== fieldsKey) {
      previousFieldsKey.current = fieldsKey;
      try { setInputs(JSON.parse(localStorage.getItem(fieldsKey) || "{}")); } catch { setInputs({}); }
      return;
    }
    onFieldIssues(pendingInputs.length > 0 || interacting, pendingInputs.map((id) => ({ id, name: objects.find((o) => o.id === id)?.name || id, error: inputs[id]?.error })));
    try { if (pendingInputs.length) localStorage.setItem(fieldsKey, JSON.stringify(inputs)); else localStorage.removeItem(fieldsKey); }
    catch { setError("浏览器不能保留属性输入，请及时保存布局。"); }
  }, [inputs, interacting, fieldsKey, scene]);
  useEffect(() => { if (focusRequest) setFocus((n) => n + 1); }, [focusRequest]);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('[role="dialog"]') || ["INPUT", "TEXTAREA", "SELECT"].includes((e.target as HTMLElement).tagName)) return;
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
  function commitDrag(result: any) {
    const next = constrainDrag && result.selected === selected ? boundDrag(scene, result, selected) : result;
    setDragNotice(next.notice || ""); commit(next);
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
  useEffect(() => { if (!canvasFocus) return; const key = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector("dialog[open], [aria-modal=true]")) setCanvasFocus(false); }; window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key); }, [canvasFocus]);
  function startTracing(kind: "wall" | "exit") {
    setCopy("");
    setDimension("2d");
    setShowPlan(true);
    setTool(kind);
    onSelect(`floor:${floor}`);
  }
  const editable = object && !["floor", "stair"].includes(object.kind) && (intent === "building" || object.kind === "crowd");
  const rotatable = editable && ["facility", "wall", "crowd"].includes(object?.kind);
  const panel = <div className="unified-properties" data-testid="editor-properties"><div className="property-object"><div><h2>{object?.name || "选择一个构件"}</h2><span>{kindLabels[object?.kind] || "建筑"} · {object?.source.id || (selected === "stair" ? "L1 ↔ L2" : `L${floor + 1}`)}</span></div></div>
    {object && object.kind !== "floor" && object.kind !== "crowd" && <ConstraintGuide scene={scene} id={selected} />}
    <p className="editor-property-help">拖动画面上的方向箭头移动，旋转圈调整方向。数值按回车或离开输入框后进入草稿。</p>
    {crowd && <section className="crowd-guide" aria-label="初始人员分布区说明"><b>计算开始时：{crowd.count} 人从这里分布</b><p>这是“初始人员分布区”，不是房间、精确站位或持续入场口。系统会按可走网格生成起点；本产品暂不支持逐人摆放。</p><p>绘制面积 {crowd.area.toFixed(2)} m² · 按绘制面积估算 {crowd.nominalDensity == null ? "—" : crowd.nominalDensity.toFixed(2)} 人/m²</p><small>估算未扣除墙、设施和不可走格，不等于实际网格密度或安全容量。改区域不会自动改人数；重新计算时会重新生成起点。新设计会避开设施生成起点；如果剩余空间不足则提示修正。比较候选不能改变基准人员起点。</small><button onClick={onProblems}>查看人员与设施冲突</button></section>}
    {object?.kind === "facility" && <div className="rotation-settings"><label className="editor-field">方向（°）<input aria-label="方向（°）" type="number" min={limits.rotation_deg?.min} max={limits.rotation_deg?.max} step="any" disabled={disabled} value={form.rotation_deg ?? ""} onChange={(e) => updateForm("rotation_deg", e.target.value)} onBlur={commitForm} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} /><LimitHint limit={limits.rotation_deg} /></label><div className="rotation-shortcuts">{[-1, 1].map((sign) => <button disabled={disabled} key={sign} onClick={() => { try { commit(transformLayout(scene, selected, { rotation: sign * (rotationSnap || 1) })); } catch (e: any) { setError(e.message); } }}>{sign < 0 ? "右转" : "左转"} {rotationSnap || 1}°</button>)}<button disabled={disabled} onClick={() => execute({ type: "edit", id: selected, values: { rotation_deg: 0 } })}>归正 0°</button></div><p className="editor-property-help">可输入任意角度，如 37.5°；二维拖圆形手柄，三维拖旋转圈。关闭角度吸附可自由调整。</p></div>}
    {object && ["obstacle", "passage", "exit", "stair"].includes(object.kind) && <p className="editor-property-help">{object.kind === "exit" ? "出口沿外边界设置，不支持任意旋转。" : object.kind === "stair" ? "楼梯按两端位置与宽度调整，保持跨层连接。" : "当前矩形障碍与通道按横向或纵向表达，支持 90° 转向。"}</p>}
    {selected === "stair" && <p className="editor-property-help">一座楼梯连接两层；修改端点后重新检查平台及通路。当前层高固定为 3.5 m。</p>}
    {object?.kind === "facility" && <div className="facility-type-properties"><div><FacilityGlyph kind={object.source.kind} /><span>设施类型</span></div><label className="editor-field">类型<select aria-label="设施类型" value={object.source.kind || ""} disabled={disabled} onChange={(e) => execute({ type: "edit", id: selected, values: { kind: e.target.value } })}>{!facilityPreset(object.source.kind) && <option value={object.source.kind || ""}>{facilityLabel(object.source.kind)}</option>}{facilityCatalog.map((p) => <option value={p.kind} key={p.kind}>{p.label}</option>)}</select></label><p className="editor-property-help">名称可按位置或用途修改。更换类型保留名称、占地和位置；目前按占地阻挡人流。</p></div>}
    {(selected === "stair" ? stairFields.map(([key, label]) => [key, label, null, "number"]) : fields.filter(([key]) => key !== "rotation_deg")).map(([key, label, , type]) => <label className="editor-field" key={key}>{label}{type === "polygon" ? <textarea disabled={disabled} aria-label={label} rows={5} value={form[key] ?? ""} onChange={(e) => updateForm(key, e.target.value)} onBlur={commitForm} /> : ["side", "direction"].includes(type) ? <select disabled={disabled} aria-label={label} value={form[key] ?? ""} onChange={(e) => updateForm(key, e.target.value)} onBlur={commitForm}>{(type === "side" ? [["S", "南边界"], ["N", "北边界"], ["W", "西边界"], ["E", "东边界"]] : [["x", "沿 X"], ["y", "沿 Y"]]).map(([v, text]) => <option value={v} key={v}>{text}</option>)}</select> : <input aria-label={label} type={type} min={limits[key]?.min} max={limits[key]?.max} step="any" disabled={disabled} value={form[key] ?? ""} onChange={(e) => updateForm(key, e.target.value)} onBlur={commitForm} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} />}<LimitHint limit={limits[key]} /></label>)}
    {inputs[selected]?.error && <p role="alert" className="parameter-error">{inputs[selected].error}</p>}
    {pendingInputs.length > 0 && <div className="editor-input-issues"><p>{pendingInputs.length} 个对象有待处理的属性输入；可以先选择其他对象继续编辑。</p>{pendingInputs.map((id) => <button key={id} onClick={() => choose(id)}>{objects.find((o) => o.id === id)?.name}</button>)}<button onClick={() => setInputs({})}>放弃这些未完成输入</button></div>}
    {object && <RepairActions key={JSON.stringify(object.source)} scene={scene} reference={lastPassedScene} ids={[selected]} onRepair={onRepair} disabled={disabled || pendingInputs.length > 0} />}
    {object?.source.allowed_region && <p className="editor-property-help">原有允许区域保留；移动后的整个设施仍须位于该范围内。</p>}
    <button className="outlined full" onClick={onProblems}>查看检查与问题</button><div className={`layout-check ${check.state}`} role="status" data-testid="layout-check"><b>{check.state === "valid" ? "布局检查通过" : check.state === "invalid" ? "需要修正布局" : check.state === "unavailable" ? "暂时无法检查" : "检查布局"}</b><p>{check.message}</p><button onClick={onCheck} disabled={disabled || check.state === "pending"}>重新检查</button>{targets.map((id) => <button key={id} onClick={() => { choose(id); setFocus((v) => v + 1); }}>定位：{objects.find((o) => o.id === id)?.name || "连接楼梯"}</button>)}</div><p className="editor-property-help">草稿自动保留在本浏览器。保存和运行仍会执行完整检查；修改后旧回放与指标属于原版本。</p>
  </div>;
  return <div className={"unified-editor" + (canvasFocus ? " is-canvas-focus" : "")} data-testid="unified-editor">
    <div className="editor-history">{intent === "building" && !navigationPreview && <button disabled={disabled || interacting} onClick={onImport}>导入建筑</button>}<button aria-label="撤销修改" disabled={!canUndo || disabled || interacting} onClick={onUndo}>↶ 撤销</button><button aria-label="重做修改" disabled={!canRedo || disabled || interacting} onClick={onRedo}>↷ 重做</button><button className="problem-entry" onClick={onProblems}>检查与问题</button>{navigationPreview && intent === "building" && <button onClick={onPeople}>设置人群</button>}</div>
    <div className="unified-toolbar"><div className="editor-view-switch" aria-label="编辑视图">{[["3d", "三维"], ["2d", "二维"], ["split", "分屏"]].map(([key, name]) => <button key={key} aria-pressed={dimension === key} disabled={interacting} onClick={() => setDimension(key)}>{name}</button>)}</div><select aria-label="编辑楼层" value={floor} disabled={interacting} onChange={(e) => { onFloor(Number(e.target.value)); onSelect(`floor:${e.target.value}`); setCopy(""); }}><option value={0}>L1 · 一层</option><option value={1}>L2 · 二层</option></select>{intent === "building" ? navigationPreview ? <><button disabled={disabled || interacting} onClick={onImport}>{validPlan(plan) ? "管理本层图纸" : "添加本层图纸"}</button><button onClick={onStair}>连接楼梯</button></> : <button disabled={interacting} onClick={onNew}>新建场馆</button> : <button onClick={() => { onSelect(`floor:${floor}`); onOpenProperties(); }}>全场人群</button>}<button aria-label="编辑视图复位" onClick={() => setReset((n) => n + 1)}><Focus size={14} /></button><button onClick={() => setCanvasFocus(!canvasFocus)}>{canvasFocus ? <Minimize2 size={14}/> : <Maximize2 size={14}/>} {canvasFocus ? "恢复工作区" : "放大编辑区"}</button><button className="editor-mobile-properties" onClick={onOpenProperties}>属性</button></div>
    <div className="unified-tools"><button aria-pressed={tool === "pan"} onClick={() => { setCopy(""); setTool(tool === "pan" ? "select" : "pan"); }} disabled={interacting}><Hand size={14} />平移画面</button><select aria-label="建筑工具" value={tool} disabled={disabled || interacting} onChange={(e) => { setTool(e.target.value); setCopy(""); if (!["select", "pan"].includes(e.target.value) && dimension === "3d") setDimension("split"); }}><optgroup label="选择"><option value="select">选择构件</option><option value="pan">平移平面</option></optgroup>{intent === "scenario" ? <option value="crowd">绘制人群区</option> : <optgroup label="结构与设施"><option value="wall">绘制墙体</option><option value="obstacle">绘制固定障碍</option><option value="facility">放置设施</option><option value="passage">设置可调通道</option><option value="exit" disabled={floor !== 0}>设置外部出口</option></optgroup>}</select><button aria-pressed={transform === "translate"} disabled={!editable || interacting} onClick={() => setTransform("translate")}>移动</button><button aria-pressed={transform === "rotate"} disabled={!rotatable || interacting} onClick={() => setTransform("rotate")}>旋转</button><label>吸附<select aria-label="绘图吸附" value={planSnap} onChange={(e) => (tracingPlan ? setWallTraceSnap : setSnap)(Number(e.target.value))}><option value={.5}>0.5 m</option><option value={.1}>0.1 m</option><option value={0}>关闭</option></select></label><label>角度吸附<select aria-label="角度吸附" value={rotationSnap} disabled={interacting} onChange={(e) => setRotationSnap(Number(e.target.value))}><option value={0}>关闭 · 自由</option><option value={1}>1°</option><option value={5}>5°</option><option value={15}>15°</option><option value={45}>45°</option></select></label><label className="constrain-drag"><input type="checkbox" checked={constrainDrag} onChange={(e) => setConstrainDrag(e.target.checked)} />拖动保持已知范围</label><span>L{floor + 1} 本层编辑</span></div>
    {editable && <div className="editor-selection-actions" aria-label="选中构件操作"><span>{object.name}</span><button disabled={disabled} onClick={() => { setCopy(selected); setDimension("2d"); setTool("select"); }}><Copy size={14} />复制并放置</button>{object.kind !== "exit" && <button disabled={disabled} onClick={() => { try { commit(transformLayout(scene, selected, { rotation: 90 })); } catch (e: any) { setError(e.message); } }}><RotateCcw size={14} />转向 90°</button>}<button disabled={disabled} onClick={() => execute({ type: "delete", id: selected })}><Trash2 size={14} />删除</button></div>}
    {dragNotice && <div className="drag-range-notice" role="status">{dragNotice}</div>}
    {legacy && !sameLayout(legacy.scene, scene) && <div className="editor-recovery"><span>发现上次未应用的编辑草稿。</span><button onClick={() => { onChange(legacy.scene); choose(legacy.selected || `floor:${legacy.floor || 0}`); onFloor(legacy.floor === 1 ? 1 : 0); setLegacy(null); localStorage.removeItem(editorBackupKey); }}>恢复旧编辑草稿</button><button onClick={() => { setLegacy(null); localStorage.removeItem(editorBackupKey); }}>保留当前布局</button></div>}
    {error && <div className="editor-feedback error" role="alert">{error}<button aria-label="关闭编辑提示" onClick={() => setError("")}>×</button></div>}
    {tool === "facility" && intent === "building" && <div className="facility-catalog" aria-label="设施目录"><div className="facility-catalog-heading"><label className="placement-angle">放置方向<input aria-label="放置方向（°）" type="number" step="any" value={placementAngle} onChange={(e) => setPlacementAngle(e.target.value)} onBlur={() => { try { setPlacementAngle(String(angleDegrees(placementAngle))); setError(""); } catch (e: any) { setError(e.message); } }} />°</label><strong>选择设施，点击平面放置</strong><span>尺寸为可修改的示例；目前不包含排队、服务或就座行为。</span></div><div className="facility-catalog-items">{facilityCatalog.map((p) => <button key={p.kind} aria-pressed={facilityKind === p.kind} disabled={disabled} onClick={() => setFacilityKind(p.kind)} aria-label={`添加${p.label}`}><FacilityGlyph kind={p.kind} /><span><b>{p.label}</b><small>{p.length} × {p.width} m</small></span></button>)}</div></div>}
    {validPlan(plan) && <div className="floorplan-tools" aria-label="底图设置"><label><input type="checkbox" checked={showPlan} onChange={(e) => setShowPlan(e.target.checked)} />显示本层底图</label><label>透明度<input aria-label="底图透明度" type="range" min=".1" max="1" step=".05" value={planOpacity} onChange={(e) => setPlanOpacity(Number(e.target.value))} /></label>{validPlan(scene.floors[1-floor].meta.floorplan) && <label><input type="checkbox" checked={ghostPlan} onChange={(e) => setGhostPlan(e.target.checked)} />叠看另一层底图（二维）</label>}<small title={plan.file_name}>{plan.file_name}</small>{intent === "building" && <>{!navigationPreview && <button disabled={disabled} onClick={onImport}>调整底图</button>}<button disabled={disabled} onClick={() => onChange(removeFloorplan(scene, floor))}>移除底图</button></>}</div>}
    {showImportNext && <div className="import-next" aria-label="从图纸开始建模">
      <p>沿实体墙描绘，走廊和门洞留空。</p>
      <button disabled={disabled || interacting} onClick={() => startTracing("wall")}>沿底图画墙</button>
    </div>}
    <div className={`unified-canvases ${dimension}`}>
      {dimension !== "3d" && <PlanEditor reset={reset} showPlan={showPlan} planOpacity={planOpacity} ghostPlan={ghostPlan} population={showPopulation ? population : null} scene={scene} floor={floor} selected={selected} onSelect={choose} tool={tool} snap={planSnap} copy={copy} onCopyDone={() => setCopy("")} onChange={commitDrag} onError={setError} disabled={disabled} issues={targets} facilityKind={facilityKind} placementAngle={placementAngle} rotationSnap={rotationSnap} onPlaced={() => setTool("select")} />}
      {dimension !== "2d" && <div className="editor-three viewports"><div className="editor-three-caption">{tool === "pan" ? "拖动平移 · 滚轮缩放" : "拖动旋转 · 右键平移 · 滚轮缩放"}</div><SceneView view={null} native={scene} geometryOnly panMode={tool === "pan"} showFloorplan={showPlan} floorplanOpacity={planOpacity} initialPopulation={showPopulation ? population : null} time={0} floor={floor} selected={selected} onSelect={choose} dimension="3d" exploded={false} cutaway labels legend={false} heat={false} people={false} grid={false} reset={reset} focus={focus} hotspotFocus={0} editing pose={pose} onPose={setPose} transformMode={transform} transformSnap={snap} rotationSnap={rotationSnap} onInteraction={setInteracting} onTransform={disabled || !editable ? undefined : (id, change) => { try { commitDrag(transformLayout(nativeRef.current, id, change)); } catch (e: any) { setError(e.message); } }} label="建筑编辑" /></div>}
    </div><div className="editor-footnote">{copy ? "正在放置副本，点击二维平面确定位置。" : check.state === "invalid" ? "布局有待修正项，可继续编辑或撤销；保存和运行前须通过检查。" : "修改直接进入同一份草稿 · 可撤销 · 不会套用旧计算结果"}</div>
    {intent === "building" && <ImportGuide scene={scene} floor={floor} check={check} disabled={disabled || interacting} onPlan={onImport} onDraw={startTracing} onStair={onStair} onPeople={onPeople} onCheck={onCheck} onProblems={onProblems} />}
    {intent === "building" && validPlan(plan) && <details className="editor-reference-details">
      <summary>实验工具</summary>
      <p>线段候选可能包含通道标记、图框、比例尺或同一面墙的两侧。加入前请逐段核对。</p>
      <button className="outlined" disabled={disabled || interacting} onClick={() => setReviewWalls(true)}>试用墙线候选</button>
    </details>}
    <details className="editor-reference-details"><summary>人员起点与检查说明</summary>
    <div className="initial-crowd-note">淡蓝区域是开始时的人员分布范围；新设计允许设施占用其中一部分，人数保持不变。比较候选固定基准起点，不会自动搬动人员。</div>
    <section className="population-preview" aria-label="初始起点预览"><label><input type="checkbox" aria-label="显示初始起点" checked={showPopulation} onChange={(e) => setShowPopulation(e.target.checked)} />显示真实初始起点{population && <b> · {population.count} 人 · 本层 {population.floors[floor].agents.length} 人</b>}</label>{population ? <><p>蓝色圆点为当前草稿检查通过的起点，正式新计算使用相同生成方法；不是运动轨迹。模型最小间距 {population.model_spacing_m.toFixed(3)} m，不代表人体标准或安全容量。</p><p>本层分布涉及的可走栅格面积 {population.floors[floor].usable_area_m2.toFixed(2)} m²；{(check.problems || []).length} 条提示。<button onClick={onProblems}>查看说明</button></p></> : <p>{check.state === "invalid" ? "起点未通过检查，请查看问题并修正。" : "当前草稿尚无有效起点预览，检查完成前不显示旧位置。"}</p>}</section>
    </details>
    {reviewWalls && validPlan(plan) && <RecognizeFloorplan scene={scene} floor={floor} onClose={() => setReviewWalls(false)} onApply={(items) => {
      onChange(addSuggestedWalls(scene, floor, items));
      setReviewWalls(false); setTool("select"); setDimension("3d"); setShowPlan(false);
    }} />}
    {properties && createPortal(panel, properties)}
  </div>;
}
