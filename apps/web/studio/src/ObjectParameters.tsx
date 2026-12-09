import { useEffect, useState } from "react";
import { Check, LoaderCircle, LockKeyhole, RotateCcw } from "lucide-react";
import { editableParameters, editObject } from "./editing.mjs";

const display = (v: number) => Number.isInteger(v) ? String(v) : v.toFixed(2);
const sides = { N: "北侧", S: "南侧", E: "东侧", W: "西侧" };

export default function ObjectParameters({ native, object, disabled, onApply, onPending }: {
  native: any; object: any; disabled: boolean;
  onApply: (next: any) => Promise<void>; onPending: (pending: boolean) => void;
}) {
  const fields = editableParameters(native, object), source = object?.source || {};
  const initial = Object.fromEntries(fields.map((f) => [f.type, String(f.value)]));
  const [values, setValues] = useState<Record<string, string>>(initial);
  const [error, setError] = useState(""), [applying, setApplying] = useState(false);
  const pending = fields.some((f) => values[f.type] !== String(f.value));
  useEffect(() => { onPending(pending); return () => onPending(false); }, [pending, onPending]);
  const locked = disabled || applying;
  async function apply(e: any) {
    e.preventDefault();
    setError("");
    try {
      const next = editObject(native, object.id, values);
      if (JSON.stringify(next) === JSON.stringify(native)) {
        setValues(initial); return;
      }
      setApplying(true);
      await onApply(next);
    } catch (e: any) { setError(e.message); }
    finally { setApplying(false); }
  }
  const info: [string, string][] = [];
  if (source.size) info.push(["楼层平面", `${source.size.map(display).join(" × ")} m`]);
  if (source.count != null) info.push(["区域人数", `${display(source.count)} 人`]);
  if (source.a && source.b) info.push(["墙线起点 X / Y", `${source.a.map(display).join(" / ")} m`], ["墙线终点 X / Y", `${source.b.map(display).join(" / ")} m`]);
  if (source.x != null && source.y != null) info.push(["左下角 X / Y", `${display(source.x)} / ${display(source.y)} m`]);
  if (source.center) info.push(["当前中心 X / Y", `${source.center.map(display).join(" / ")} m`]);
  if (source.length != null) info.push(["固定长度", `${display(source.length)} m`]);
  if (source.width != null) info.push([object?.kind === "passage" ? "当前净宽" : "当前宽度", `${display(source.width)} m`]);
  if (source.rotation_deg != null) info.push(["当前方向", `${display(source.rotation_deg)}°`]);
  if (source.side) info.push(["所在边界", sides[source.side] || source.side]);
  if (source.offset != null) info.push(["沿边界起点", `${display(source.offset)} m`]);
  if (source.direction) info.push(["通道走向", source.direction === "x" ? "横向 X" : "纵向 Y"]);
  if (source.envelope_width != null) info.push(["预留总宽", `${display(source.envelope_width)} m`]);
  if (object?.kind === "facility") info.push(["尺寸调整", source.resizable ? "本轮保留原尺寸" : "固定尺寸"]);
  if (source.w != null && source.h != null) info.push(["平面尺寸", `${display(source.w)} × ${display(source.h)} m`]);
  return <>
    {info.length > 0 && <div className="property-section"><h3>当前几何</h3><dl>{info.map(([label, value]) => <div className="data-pair" key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></div>}
    <div className="property-section object-editor">
      <h3>{fields.length ? "调整构件" : object?.kind === "crowd" ? "人群区域" : "固定构件"}<span>{fields.length ? "使用场景允许范围" : <LockKeyhole size={13} />}</span></h3>
      {fields.length ? <form onSubmit={apply} noValidate>
        <p className="property-note">先填写数值，再检查并应用。模型在检查通过后更新。</p>
        {fields.map((f) => <div className="parameter-field" key={f.type}>
          <label className="property-field">{f.label}<div><input aria-label={f.label} type="number" min={f.min} max={f.max} step="any" value={values[f.type] ?? ""} disabled={locked} aria-describedby={`range-${f.type}`} onChange={(e) => { setValues((v) => ({ ...v, [f.type]: e.target.value })); setError(""); }} /><span>{f.unit}</span></div></label>
          <div className="parameter-range" id={`range-${f.type}`}><span>允许 {f.min}～{f.max} {f.unit}</span><span>当前 {display(f.value)} {f.unit}</span></div>
        </div>)}
        {object.kind === "exit" && <p className="property-note">沿边界的起点保持不变，宽度向开口另一端增加或减少。</p>}
        {object.kind === "passage" && <p className="property-note">中心和长度保持不变，两侧隔挡随净宽对称调整。</p>}
        {object.kind === "facility" && <p className="property-note">X 为平面向右，Y 为向北；角度从 X 方向逆时针计算。{source.allowed_region && "模型上的蓝色虚线为允许区域。"}设施整体须留在允许区域内，不能遮挡通路或人群。</p>}
        {error && <div className="parameter-error" role="alert">未应用：{error}</div>}
        {pending && <p className="parameter-pending" role="status">数值尚未应用，模型仍显示当前布局。</p>}
        <button className="outlined full" type="submit" disabled={locked || !pending}>{applying ? <LoaderCircle size={14} className="spin" /> : <Check size={14} />}{applying ? "正在检查几何…" : "检查并应用修改"}</button>
        {pending && <button className="quiet full parameter-reset" type="button" disabled={locked} onClick={() => { setValues(initial); setError(""); }}><RotateCcw size={13} />放弃本次输入</button>}
        <p className="property-note">检查通过后生成布局草稿；原记录保留，旧回放和指标收起。保存与重新计算使用修改后的场景。</p>
      </form> : <p className="property-note">{object?.kind === "crowd" ? "人数可在“人群”模式按楼层调整，本轮保留区域形状。" : object?.kind === "facility" && source.movable ? "此设施虽允许移动，但尚未声明本轮可调方向和范围，暂时保留位置。" : object?.kind === "exit" ? "此出口未声明可调宽度，保留现有开口。" : object?.kind === "passage" ? "此通道没有可用的宽度调整声明，保留现有净宽。" : "此对象没有已声明的可调参数，保留原几何。"}</p>}
    </div>
  </>;
}
