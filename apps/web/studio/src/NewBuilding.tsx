import { useState } from "react";
import { blankBuilding } from "./layout-editor.mjs";
export default function NewBuilding({ source, onCreate, onClose }: any) {
  const [name, setName] = useState("新建双层场馆"), [width, setWidth] = useState("48"), [depth, setDepth] = useState("32"), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  return <div className="modal-backdrop"><section className="modal new-building" role="dialog" aria-modal="true" aria-label="新建场馆" onKeyDown={(e) => { if (e.key === "Escape" && !busy) { e.stopPropagation(); onClose(); } }}><h2>新建场馆</h2><p className="modal-description">建立独立的双层布局草稿。旧场馆和计算记录保留。</p><form onSubmit={async (e) => {
    e.preventDefault(); setError("");
    if (!name.trim() || [width, depth].some((v) => !v.trim() || !Number.isFinite(Number(v)) || Number(v) < 8 || Number(v) > 80)) { setError("请填写名称，长和宽须为 8～80 米；较大场地还需符合网格上限。"); return; }
    const base = structuredClone(source); base.floors.forEach((f) => f.geometry.size = [Number(width), Number(depth)]);
    const scene = blankBuilding(base); scene.meta.name = name.trim();
    setBusy(true); try { await onCreate(scene); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }}><label className="editor-field">场馆名称<input aria-label="场馆名称" value={name} onChange={(e) => setName(e.target.value)} /></label><label className="editor-field">横向尺寸（m）<input aria-label="场馆横向尺寸" type="number" value={width} onChange={(e) => setWidth(e.target.value)} /></label><label className="editor-field">纵向尺寸（m）<input aria-label="场馆纵向尺寸" type="number" value={depth} onChange={(e) => setDepth(e.target.value)} /></label><p className="editor-property-help">两层 · 层高 3.5 m · 网格 {source.floors[0].geometry.resolution} m；初始每层 4 人、一处外部出口和一座连接楼梯。创建后可调整。</p>{error && <p className="parameter-error" role="alert">{error}</p>}<div className="new-building-actions"><button type="button" className="outlined" disabled={busy} onClick={onClose}>返回当前场馆</button><button type="submit" className="run-button" disabled={busy}>{busy ? "正在检查…" : "创建场馆草稿"}</button></div></form></section></div>;
}
