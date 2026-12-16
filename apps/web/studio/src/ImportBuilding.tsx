import { componentCount } from "./floor-components.mjs";
import { useRef, useState, type PointerEvent } from "react";
import { applyFloorplan, calibrationFor, floorplanCore as core, fittedFloorSizes, planCorners, planMatrix, placePlanAtOrigin, validPlan } from "./floorplan.mjs";
import FloorplanOverlay from "./FloorplanOverlay";
import ImportExample, { exampleFile, type FloorplanExample } from "./ImportExample";
import "./floorplan.css";

const values = (v: string) => v.trim().split(/[\s,，]+/).map((n) => n.trim() ? Number(n) : NaN);
function finite(v: string) { if (!v.trim() || !Number.isFinite(Number(v))) throw new Error("请完整填写数值。"); return Number(v); }
async function readImage(file: File) {
  if (!/\.(png|jpe?g)$/i.test(file.name)) throw new Error("请选择 PNG 或 JPG 图片。");
  if (file.size > core.MAX_IMAGE_BYTES) throw new Error("原图须不超过 8 MiB。");
  const url = URL.createObjectURL(file), image = new Image();
  try {
    image.src = url; await image.decode();
    const check = core.validateImageMetadata({ file_name: file.name, media_type: file.type || (/\.png$/i.test(file.name) ? "image/png" : "image/jpeg"), size_bytes: file.size, width_px: image.naturalWidth, height_px: image.naturalHeight });
    if (!check.ok) throw new Error(check.errors.join("；"));
    const canvas = document.createElement("canvas"); let scale = Math.min(1, 1800 / Math.max(image.naturalWidth, image.naturalHeight)), data = "";
    for (let n = 0; n < 8; n++) {
      canvas.width = Math.round(image.naturalWidth * scale); canvas.height = Math.round(image.naturalHeight * scale);
      const ctx = canvas.getContext("2d")!; ctx.fillStyle = "white"; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      data = canvas.toDataURL("image/webp", .82);
      if (data.length < 400000) break; scale *= .8;
    }
    if (data.length >= 400000) throw new Error("图片预览过大，请先压缩后重试。");
    return { format: core.IMAGE_FORMAT, file_name: file.name, media_type: file.type || (/\.png$/i.test(file.name) ? "image/png" : "image/jpeg"), size_bytes: file.size, width_px: image.naturalWidth, height_px: image.naturalHeight, data_url: data, storage_width_px: canvas.width, storage_height_px: canvas.height, storage_media_type: data.slice(5, data.indexOf(";")), storage_bytes: Math.floor((data.length - data.indexOf(",") - 1) * 3 / 4), crop_px: [0, 0, image.naturalWidth, image.naturalHeight], object_map: [] };
  } finally { URL.revokeObjectURL(url); }
}
export default function ImportBuilding({ scene, initialFloor, entry, onApply, onClose, onJSON }: {
  scene: any; initialFloor: number; entry?: "new" | "layer";
  onApply: (scene: any, floor: number) => void; onClose: () => void; onJSON: () => void;
}) {
  const [floor, setFloor] = useState(initialFloor), [step, setStep] = useState(0), [image, setImage] = useState<any>(null), [file, setFile] = useState<File | null>(null);
  const [a, setA] = useState(""), [b, setB] = useState(""), [anchor, setAnchor] = useState(""), [world, setWorld] = useState("0, 0"), [distance, setDistance] = useState(""), [rotation, setRotation] = useState("0"), [crop, setCrop] = useState("");
  const [pick, setPick] = useState("a"), [impact, setImpact] = useState<"layer" | "keep" | "building">("layer"), [fit, setFit] = useState(true), [positionByHand, setPositionByHand] = useState(false), [resize, setResize] = useState(false), [size, setSize] = useState(scene.floors[0].geometry.size.map(String));
  const [error, setError] = useState(""), [busy, setBusy] = useState(false), [preview, setPreview] = useState<any>(null), [zoom, setZoom] = useState(1), [alignOther, setAlignOther] = useState(false), [referencePicked, setReferencePicked] = useState(false), [alignmentDone, setAlignmentDone] = useState(false);
  const [exampleHint, setExampleHint] = useState("");
  const [venueName, setVenueName] = useState("");
  const [pan, setPan] = useState(false);
  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const svg = useRef<SVGSVGElement>(null), sequence = useRef(0);
  function initialize(plan: any, source: File | null, hint = "") {
    setExampleHint(hint);
    const replacingPlan = validPlan(scene.floors[floor].meta.floorplan);
    setImpact(entry === "new" ? "building" : entry === "layer" ? "keep" : source && !replacingPlan ? "layer" : "keep");
    setFit(true); setResize(false); setPositionByHand(!!plan.calibration);
    setImage(plan); setFile(source); setZoom(1); setPan(false); setAlignOther(false); setReferencePicked(false); setAlignmentDone(false); setA(plan.calibration?.point_a_px?.join(", ") || ""); setB(plan.calibration?.point_b_px?.join(", ") || "");
    const reference = plan.calibration?.point_a_px || [0, plan.height_px];
    setAnchor(reference.join(", ")); setWorld(plan.calibration ? core.imageToWorld(reference, plan.calibration).map((v) => Number(v.toFixed(8))).join(", ") : "0, 0"); setDistance(String(plan.calibration?.real_distance_m || "")); setRotation(String(plan.calibration?.rotation_deg || 0));
    setCrop((plan.crop_px || [0, 0, plan.width_px, plan.height_px]).join(", ")); setPick(plan.calibration ? "none" : "a"); setStep(1); setError("");
  }
  async function loadExample(example: FloorplanExample) {
    setBusy(true);
    setError("");
    try {
      const source = await exampleFile(example);
      const plan = await readImage(source);
      initialize(plan, source, example.scale || "请用现场或可靠图纸上的真实长度标定这张图。");
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function loadFile(file: File) {
    if (busy) return;
    const seq = ++sequence.current;
    setBusy(true);
    setError("");
    try {
      const plan = await readImage(file);
      if (seq === sequence.current) initialize(plan, file);
    } catch (e: any) {
      setError(e.name === "EncodingError" ? "这张图片无法完整读取，请换用可正常打开的 PNG 或 JPG；当前建筑保留。" : e.message);
    } finally {
      setBusy(false);
    }
  }
  function startPan(event: PointerEvent<HTMLDivElement>) {
    if (!pan || event.button !== 0) return;
    const el = event.currentTarget;
    drag.current = { x: event.clientX, y: event.clientY, left: el.scrollLeft, top: el.scrollTop };
    el.setPointerCapture(event.pointerId);
  }
  function movePan(event: PointerEvent<HTMLDivElement>) {
    const origin = drag.current;
    if (!origin) return;
    event.currentTarget.scrollTo(origin.left + origin.x - event.clientX, origin.top + origin.y - event.clientY);
  }
  function endPan() { drag.current = null; }
  function click(e: any) {
    if (pan) return;
    const p = svg.current!.createSVGPoint(); p.x = e.clientX; p.y = e.clientY;
    const q = p.matrixTransform(svg.current!.getScreenCTM()!.inverse());
    const pair = [Math.round(Math.max(0, Math.min(image.width_px, q.x))), Math.round(Math.max(0, Math.min(image.height_px, q.y)))];
    const text = pair.join(", ");
    if (entry && (pick === "a" || pick === "b")) setError("");
    if (pick === "a") { setA(text); setPick("b"); }
    if (pick === "b") { setB(text); setPick("none"); }
    if (pick === "anchor") { setAnchor(text); setPositionByHand(true); setPick("none"); if(referencePicked) setAlignmentDone(true); }
    if (pick === "cropA") { setCrop([...pair, image.width_px, image.height_px].join(", ")); setPick("cropB"); }
    if (pick === "cropB") { const old = values(crop); setCrop([Math.min(old[0], pair[0]), Math.min(old[1], pair[1]), Math.max(old[0], pair[0]), Math.max(old[1], pair[1])].join(", ")); setPick("none"); }
  }
  function prepare() {
    try {
      if (entry && (!a || !b)) throw new Error("先在图上标出一段已知长度的起点和终点。");
      if (entry && !(Number(distance) > 0 && Number.isFinite(Number(distance)))) throw new Error("请填写大于 0 的实际长度（米）。");
      const cropBounds = values(crop);
      const usePosition = positionByHand && (!referencePicked || alignmentDone);
      const calibration = calibrationFor(image, {
        a: values(a), b: values(b), distance: finite(distance),
        anchor: usePosition ? values(anchor) : [cropBounds[0], cropBounds[3]],
        world: usePosition ? values(world) : [0, 0], rotation: finite(rotation), crop: cropBounds,
      });
      const plan = { ...image, crop_px: cropBounds, calibration };
      const positioned = usePosition ? plan : placePlanAtOrigin(plan);
      if (!usePosition && fit && !resize) {
        const fitted = fittedFloorSizes(scene, floor, positioned, impact === "building");
        setSize(fitted[0].map(String));
      }
      setPreview(positioned);
      setStep(2); setError("");
    } catch (e: any) { setError(e.message); }
  }
  async function apply() {
    setBusy(true); setError("");
    try {
      if (previewIssue) throw new Error(previewIssue);
      let hash = scene.floorplan_hashes?.[floor];
      let plan = preview;
      if (file) {
        const res = await fetch(`/api/workbench/floorplans?floor=${floor}&filename=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file });
        const data = await res.json(); if (!res.ok) throw new Error(data.error?.message || "原图保存失败，请重试。"); hash = data.image.image_sha256;
        plan = { ...plan, imported_at: data.image.uploaded_at };
      }
      onApply(applyFloorplan(scene, { ...previewOptions(), plan: impact === "building" ? placePlanAtOrigin(plan) : plan, hash }), floor);
    } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  const target = scene.floors[floor], currentPlan = target.meta.floorplan, otherPlan = scene.floors[1 - floor].meta.floorplan;
  const objects = componentCount(target.geometry);
  function previewOptions() {
    return { floor, plan: impact === "building" ? placePlanAtOrigin(preview) : preview,
      hash: scene.floorplan_hashes?.[floor] || "0".repeat(64),
      clear: impact !== "keep", fresh: impact === "building",
      name: entry === "new" ? venueName.trim() || "未命名场馆" : undefined,
      fit: impact !== "keep" && fit && !resize,
      size: resize ? size.map(finite) : undefined };
  }
  const points = [a, b, positionByHand ? anchor : ""].map(values);
  const cropValues = values(crop);
  let previewScene = scene, previewIssue = "";
  if (step === 2) {
    try { previewScene = applyFloorplan(scene, previewOptions()); }
    catch (e: any) { previewIssue = e.message; }
  }
  const displaySize = previewScene.floors[floor].geometry.size;
  const visiblePlan = step === 2 && impact === "building" ? placePlanAtOrigin(preview) : preview;
  const box = preview && core.bounds(planCorners(visiblePlan));
  const outside = box && (box.minX < -.001 || box.minY < -.001 || box.maxX > displaySize[0] + .001 || box.maxY > displaySize[1] + .001);
  return <div className={entry ? "navigation-import-shell" : "modal-backdrop"}><section className={entry ? "navigation-import building-import" : "modal building-import"} role={entry ? "main" : "dialog"} aria-modal={entry ? undefined : true} aria-label="导入建筑" onKeyDown={(e) => { if (e.key === "Escape" && !busy) { e.stopPropagation(); onClose(); } }}>
    <header className="import-title"><div><h2>{entry === "new" ? "从图纸新建场馆" : entry === "layer" ? `L${floor + 1} 楼层图纸` : "导入建筑"}</h2><p>{entry === "new" ? "两层从空布局开始，先加入一层图纸。" : entry === "layer" ? "给当前楼层添加或替换底图。" : "把楼层图放进工作区，再核对并建立构件。"}</p></div><button aria-label="关闭建筑导入" disabled={busy} onClick={onClose}>{entry ? "退出导入" : "×"}</button></header>
    <ol className="import-steps">{["选择内容", "设置实际尺寸", "确认影响"].map((s, i) => <li key={s} aria-current={step === i ? "step" : undefined}>{i + 1} · {s}</li>)}</ol>
    {step === 0 ? <div className="import-choose">
      <div className="import-choose-main">{entry !== "layer" && <label className="editor-field">目标楼层<select aria-label="导入目标楼层" value={floor} disabled={busy} onChange={(e) => setFloor(Number(e.target.value))}><option value={0}>L1 · 一层</option><option value={1}>L2 · 二层</option></select></label>}
      {entry === "new" && <label className="editor-field">场馆名称<input value={venueName} onChange={(e) => setVenueName(e.target.value)} placeholder="例如：教学楼东区" /></label>}
      <h3>楼层平面图片</h3><p>选一层的俯视图，并准备一段已知的实际长度。导入后可沿图描绘墙体。</p>
      <label className="import-file"
        onDragOver={entry ? (event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); } : undefined}
        onDrop={entry ? (event) => {
          event.preventDefault();
          if (busy || !event.dataTransfer.files.length) return;
          if (event.dataTransfer.files.length !== 1) { setError("请一次选择一层的图纸。"); return; }
          void loadFile(event.dataTransfer.files[0]);
        } : undefined}>
        <b>{entry ? "选择或拖入平面图" : "选择平面图"}</b>
        <input aria-label="选择平面图" type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" disabled={busy} onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void loadFile(file);
        }} />
        <small>PNG / JPG · 最大 8 MiB · 长边不超过 6000 px</small>
      </label>
      {entry !== "new" && validPlan(currentPlan) && <button className="outlined" disabled={busy} onClick={() => initialize(structuredClone(currentPlan), null)}>调整本层已有底图</button>}
      </div>
      <ImportExample busy={busy} onUse={loadExample} />
      {entry !== "layer" && <div className="import-json">
        <h3>完整场景文件</h3>
        <p>导入本项目 JSON 场景可替换整个建筑草稿。应用后可以撤销。</p>
        <button className="outlined" disabled={busy} onClick={onJSON}>选择 JSON 场景</button>
        <small>PDF 或 CAD 图纸请先按楼层导出为 PNG / JPG。</small>
      </div>}
    </div> : step === 1 ? <div className="import-calibration">
      <div className="import-image"><p>{image.file_name} · L{floor + 1} · {image.width_px} × {image.height_px} px</p><div className="import-pick-tools">{[["a", "长度起点"], ["b", "长度终点"], ["cropA", "裁剪两角"]].map(([key, text]) => <button key={key} aria-pressed={pick === key || key === "cropA" && pick === "cropB"} onClick={() => setPick(key)}>{text}</button>)}</div><p className="import-pick-hint" role="status">{({ a: "在图片上点击已知长度的起点", b: "点击同一段长度的终点", anchor: "点击两层都能辨认的参考点，例如楼梯角点", cropA: "点击需要保留范围的第一个角", cropB: "点击需要保留范围的对角", none: "已选好长度两端，可以填写实际长度并继续。" })[pick]}</p>
        {Math.max(image.width_px, image.height_px) < 1200 || Math.min(image.width_px, image.height_px) < 600 ? <p className="import-warning">图片较小，仍可作底图。请放大核对尺寸与线条，不需要为导入而放大原图。</p> : null}<label className="import-zoom">图片缩放<input aria-label="标定图片缩放" type="range" min="1" max="4" step=".25" value={zoom} onChange={(e) => setZoom(Number(e.target.value))} />{Math.round(zoom * 100)}%<button onClick={() => { setZoom(1); setPan(false); }}>查看全图</button>{entry && <button type="button" aria-pressed={pan} onClick={() => setPan(!pan)}>拖动图纸</button>}</label><div className={`import-image-scroll${zoom === 1 ? " is-fit" : ""}${pan ? " is-panning" : ""}`} onPointerDown={startPan} onPointerMove={movePan} onPointerUp={endPan} onPointerCancel={endPan}><svg style={{width: `${zoom * 100}%`}} ref={svg} aria-label="图片标定画布" viewBox={`0 0 ${image.width_px} ${image.height_px}`} onClick={click}><image preserveAspectRatio="none" href={image.data_url} width={image.width_px} height={image.height_px} />
          {cropValues.length === 4 && cropValues.every(Number.isFinite) && <rect x={cropValues[0]} y={cropValues[1]} width={Math.max(0, cropValues[2] - cropValues[0])} height={Math.max(0, cropValues[3] - cropValues[1])} fill="none" stroke="#e29414" strokeWidth={image.width_px / 350} />}
          {points[0].length === 2 && points[1].length === 2 && <line x1={points[0][0]} y1={points[0][1]} x2={points[1][0]} y2={points[1][1]} stroke="#156ef3" strokeWidth={image.width_px / 300} />}
          {points.map((p, i) => p.length === 2 && p.every(Number.isFinite) && <g key={i}><circle cx={p[0]} cy={p[1]} r={image.width_px / 90} fill={i === 2 ? "#d22d64" : "#156ef3"} /><text x={p[0]} y={p[1]} textAnchor="middle" dominantBaseline="central" fill="white" fontSize={image.width_px / 65}>{i + 1}</text></g>)}
        </svg></div><small>图片默认锁定；导入后通过“调整底图”重新标定，不会误拖动建筑。</small></div>
      <div className="import-fields"><h3>设置实际尺寸</h3><p>{exampleHint || "先在图片上点起点和终点，再填这段有多长。"}</p><label className="editor-field">这段实际长度（m）<input aria-label="这段实际长度（m）" type="number" step="any" value={distance} onChange={(e) => { setDistance(e.target.value); if (entry) setError(""); }} /></label><p>已知长度用来换算米数。新图会自动摆放，两层对齐时才需要选额外的点。</p><details><summary>旋转、对齐和裁剪设置（可选）</summary><label className="editor-field">图片旋转角度（°）<input aria-label="图片旋转角度（°）" type="number" step="any" value={rotation} onChange={(e) => setRotation(e.target.value)} /></label><div className="import-pick-tools"><button onClick={() => setRotation(String((Number(rotation) || 0) - 90))}>顺时针 90°</button><button onClick={() => setRotation(String((Number(rotation) || 0) + 90))}>逆时针 90°</button></div><h3>两层对齐（可选）</h3><p>{file ? "另一层也有图纸时，可各点一次同一个楼梯或柱角。" : "沿用当前图纸的位置，可按需要再对齐。"}</p>{entry !== "new" && validPlan(otherPlan) && <><button className="outlined" onClick={() => setAlignOther(!alignOther)}>{alignOther ? "收起两层对齐参考" : `与 L${2-floor} 底图选点对齐`}</button>{alignOther && <div className="import-other-reference"><p>{alignmentDone ? "两层参考点已对应，下一步预览确认重叠位置。" : referencePicked ? "已选好另一层参考点，现在点左侧本图中相同的角点。" : `先点下面 L${2-floor} 图中的楼梯角点，再点左侧本图相同的角点。`}</p><svg aria-label="另一层对齐选点" viewBox={`0 0 ${otherPlan.width_px} ${otherPlan.height_px}`} onClick={(e) => {const el=e.currentTarget, p=el.createSVGPoint();p.x=e.clientX;p.y=e.clientY;const q=p.matrixTransform(el.getScreenCTM()!.inverse());setWorld(core.imageToWorld([q.x,q.y],otherPlan.calibration).map((v)=>Number(v.toFixed(5))).join(", "));setReferencePicked(true);setAlignmentDone(false);setPick("anchor");}}><image preserveAspectRatio="none" href={otherPlan.data_url} width={otherPlan.width_px} height={otherPlan.height_px} />{referencePicked && values(world).length === 2 && values(world).every(Number.isFinite) && (()=>{const p=core.worldToImage(values(world),otherPlan.calibration);return <circle cx={p[0]} cy={p[1]} r={otherPlan.width_px/65} fill="#d22d64"/>;})()}</svg></div>}</>}<details><summary>精确位置、坐标与裁剪数值（可选）</summary><label className="editor-field">对应建筑位置 X, Y（m）<input aria-label="对应建筑位置 X, Y（m）" value={world} onChange={(e) => { setPositionByHand(true); setWorld(e.target.value); }} /></label>{[["长度起点（px）", a, setA], ["长度终点（px）", b, setB], ["图片参考点（px）", anchor, (value: string) => { setPositionByHand(true); setAnchor(value); }], ["裁剪范围 左, 上, 右, 下（px）", crop, setCrop]].map(([label, v, setter]: any) => <label key={label} className="editor-field">{label}<input aria-label={label} value={v} onChange={(e) => setter(e.target.value)} /></label>)}</details><p>比例、方向和位置只调整底图。已有构件保留米制坐标，不会跟着移动或缩放。</p>
        <label><input type="checkbox" checked={resize} onChange={(e) => setResize(e.target.checked)} />手动指定双层画布尺寸</label>{resize && <div className="import-size">{["横向", "纵向"].map((label, i) => <label className="editor-field" key={label}>{label}（m）<input aria-label={`导入画布${label}`} value={size[i]} onChange={(e) => setSize(size.map((v, n) => n === i ? e.target.value : v))} /></label>)}</div>}<p>调整画布不会缩放或移动已有构件、底图和楼梯；超界对象需在编辑器修正。</p></details>
      </div></div> : <div className="import-review"><div><h3>L{floor + 1} · {preview.file_name}</h3><p>已知长度 {preview.calibration.real_distance_m} m · 每米 {preview.calibration.pixels_per_meter.toFixed(2)} px · 方向 {preview.calibration.rotation_deg}°</p><svg aria-label="楼层对齐预览" viewBox={`-2 -2 ${displaySize[0] + 4} ${displaySize[1] + 4}`}><g transform={`translate(0 ${displaySize[1]}) scale(1 -1)`}><rect width={displaySize[0]} height={displaySize[1]} fill="#fff" stroke="#65758b" strokeWidth=".15" />{impact !== "building" && validPlan(otherPlan) && <FloorplanOverlay plan={otherPlan} size={displaySize} opacity={.25} />}{impact !== "building" && validPlan(otherPlan) && <polygon points={planCorners(otherPlan).map((p) => p.join(",")).join(" ")} fill="#bca5eb" opacity=".3" stroke="#7846b7" strokeWidth=".15" />}<g transform={`matrix(${planMatrix(visiblePlan.calibration).join(" ")})`}><defs><clipPath id="import-preview-crop"><rect x={preview.crop_px[0]} y={preview.crop_px[1]} width={preview.crop_px[2] - preview.crop_px[0]} height={preview.crop_px[3] - preview.crop_px[1]} /></clipPath></defs><image preserveAspectRatio="none" href={visiblePlan.data_url} width={visiblePlan.width_px} height={visiblePlan.height_px} opacity=".7" clipPath="url(#import-preview-crop)" /></g><circle cx={Number(previewScene.stair.x_m)} cy={floor ? previewScene.stair.upper_y_m : previewScene.stair.lower_y_m} r=".35" fill="#d22d64" /></g></svg><p>实线框为共同画布 · 紫色为另一层底图范围 · 红点为本层楼梯端点。</p>{outside && <p className="import-warning">图片部分超出画布，编辑器仅显示画布内底图。返回可修改裁剪、参考点或共同画布尺寸。</p>}</div>
      <div className="import-impact"><h3>{entry === "new" ? "应用到新场馆" : "选择如何应用"}</h3>
        {entry === "new" && <label className="editor-field">场馆名称<input disabled={busy} value={venueName} onChange={(e) => setVenueName(e.target.value)} placeholder="未命名场馆" /></label>}
        {file && <>
          {entry !== "new" && <label className="import-choice"><input type="radio" name="import-impact" checked={impact === "layer"} onChange={() => setImpact("layer")} /><span><b>清空本层后重新描绘</b><small>移除本层 {objects} 个构件{target.geometry.openings?.length ? `（含 ${target.geometry.openings.length} 处楼板洞口）` : ""}、{target.exits.length} 处出口、{target.crowd.zones.length} 个人群区及相关可调参数。另一层和共用楼梯保留。</small></span></label>}
          {entry === "new" && <p className="import-new-note">两层从空布局开始。楼梯预留一个位置，导入后按图核对。可随后添加另一层图纸。</p>}{!entry && <label className="import-choice"><input type="radio" name="import-impact" checked={impact === "building"} onChange={() => setImpact("building")} /><span><b>从图纸新建整栋</b><small>两层从空布局开始。共用楼梯预留一个位置，之后可按图确认。适合替换整个示例场馆。</small></span></label>}
          {entry !== "new" && <label className="import-choice"><input type="radio" name="import-impact" checked={impact === "keep"} onChange={() => setImpact("keep")} /><span><b>保留构件，只替换底图</b><small>适合给正在编辑的场馆补图，保留当前画布。</small></span></label>}
          {impact !== "keep" && !resize && <label><input type="checkbox" checked={fit} onChange={(e) => setFit(e.target.checked)} />按图纸比例适配画布</label>}
        </>}
        {!file && <p>重新设置已导入图纸的比例或位置，构件和楼梯保持原位置。</p>}
        <p>一层画布 {previewScene.floors[0].geometry.size.join(" × ")} m，二层 {previewScene.floors[1].geometry.size.join(" × ")} m。两层采用相同宽度，图片保持标定比例。</p>
        {previewIssue && <p className="parameter-error" role="alert">{previewIssue}</p>}
        <p>应用到当前草稿，可一次撤销。之后可沿图描绘，再核对出口、楼梯和人员。</p>
      </div></div>}
    {error && <p className="parameter-error" role="alert">{error}</p>}
    <footer className="new-building-actions"><button className="outlined" disabled={busy} onClick={() => step ? (setStep(step - 1), setError("")) : onClose()}>{step ? "上一步" : "取消"}</button>{step === 1 && <button className="run-button" onClick={prepare}>预览导入影响</button>}{step === 2 && <button className="run-button" disabled={busy || !!previewIssue} onClick={apply}>{busy ? "正在保留原图…" : `应用到 L${floor + 1} 草稿`}</button>}</footer>
  </section></div>;
}
