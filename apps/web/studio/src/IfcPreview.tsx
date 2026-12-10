import { useEffect, useMemo, useRef, useState } from "react";
import { makeIfcDraft } from "./ifc-draft.mjs";
import "./ifc-preview.css";

const labels = { wall: "墙体", door: "门", stair: "楼梯" };
type Kind = keyof typeof labels;
type Part = {
  id: string;
  name: string;
  kind: Kind;
  rings: [number, number][][];
  wall: string | null;
  lowered_section: boolean;
  segments?: [number, number][][];
  preserved_doors?: number;
  width_m: number | null;
};
type Storey = {
  id: string;
  name: string;
  building: string | null;
  building_id: string | null;
  elevation_m: number;
  objects: Part[];
  unshown: Partial<Record<Kind, number>>;
};
type Report = {
  schema: string;
  section_height_m: number;
  floors: Storey[];
  unassigned: Partial<Record<Kind, number>>;
};
const kinds = Object.keys(labels) as Kind[];
const format = (value: number) => value.toLocaleString("zh-CN", { maximumFractionDigits: 3 });
const count = (values: Partial<Record<Kind, number>>) => Object.values(values).reduce((total, n) => total + n, 0);

function bounds(floors: Storey[]) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const floor of floors) for (const object of floor.objects) for (const ring of object.rings) for (const [x, y] of ring) {
    left = Math.min(left, x);
    top = Math.min(top, -y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, -y);
  }
  if (!Number.isFinite(left)) return null;
  const width = right - left, height = bottom - top;
  const margin = Math.max(width, height, 1) * .08;
  return { width, height, view: [left - margin, top - margin, width + 2 * margin, height + 2 * margin].join(" ") };
}

function StoreyPlan({ floor, view }: { floor: Storey; view?: string }) {
  const [activeId, setActive] = useState("");
  const active = floor.objects.find((object) => object.id === activeId);
  const drawn = floor.objects.filter((object) => object.rings.length);
  const unlinked = floor.objects.filter(({ kind, wall }) => kind === "door" && !wall).length;
  const missing = count(floor.unshown);
  return <section className="ifc-storey" aria-label={floor.name}>
    <header>
      <div><h3>{floor.name}</h3><p>{floor.building && `${floor.building} · `}标高 {format(floor.elevation_m)} m</p></div>
      <div className="ifc-counts">{kinds.map((kind) => <span key={kind}>{labels[kind]} {floor.objects.filter((object) => object.kind === kind).length}</span>)}</div>
    </header>
    {view && drawn.length > 0 ? <svg className="ifc-plan" aria-label={`${floor.name} 平面`} viewBox={view}>
      {kinds.flatMap((kind) => drawn.filter((object) => object.kind === kind).map((object) => <path
        key={object.id} className={`ifc-${kind}${active?.id === object.id ? " is-selected" : ""}`}
        data-ifc-kind={kind} d={object.rings.map((ring) => "M" + ring.map(([x, y]) => `${x},${-y}`).join("L") + "Z").join("")}
        fillRule="evenodd" onClick={() => setActive(object.id)}
      ><title>{object.name || `${labels[kind]} #${object.id}`}</title></path>))}
    </svg> : <div className="ifc-empty-plan">该标高暂无可绘制轮廓</div>}
    <label className="ifc-object-select">查看构件<select value={activeId} onChange={(event) => setActive(event.target.value)}>
      <option value="">选择墙体、门或楼梯</option>
      {kinds.map((kind) => <optgroup key={kind} label={labels[kind]}>
        {floor.objects.filter((object) => object.kind === kind).map((object) =>
          <option value={object.id} key={object.id}>{labels[kind]} #{object.id}{object.name && ` · ${object.name}`}</option>)}
      </optgroup>)}
    </select></label>
    {active && <div className="ifc-notes" aria-live="polite">
      {active.kind === "door" && <p>门宽 {active.width_m === null ? "文件未标注" : `${format(active.width_m)} m`} · {active.wall ? `关联墙体 #${active.wall}` : "待核对开洞与宿主墙"}</p>}
      {active.kind === "stair" && <p>显示楼梯俯视轮廓。后续转换时需核对它连接的楼层。</p>}
      {active.lowered_section && <p>这面墙低于常规截面，已用较低的高度绘制。</p>}
      {!active.rings.length && <p>文件包含该构件，当前平面无法绘制它的轮廓。</p>}
    </div>}
    {missing > 0 && <p>{missing} 个构件暂无平面轮廓，可在列表核对。</p>}
    {unlinked > 0 && <p>{unlinked} 扇门缺少开洞与墙体关联，图中位置需核对。</p>}
  </section>;
}

export default function IfcPreview({ source, onApply, onClose }: { source: any; onApply: (scene: any) => void; onClose: () => void }) {
  const [report, setReport] = useState<Report | null>(null);
  const [filename, setFilename] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [first, setFirst] = useState("");
  const [second, setSecond] = useState("");
  const [name, setName] = useState("");
  const pending = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    return () => pending.current?.abort();
  }, []);

  async function upload(file: File) {
    setError("");
    if (!/\.ifc$/i.test(file.name) || file.size === 0 || file.size > 32 * 1024 * 1024) {
      setError("请选择不超过 32 MiB 的 .ifc 文件。");
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    try {
      const response = await fetch("/api/workbench/ifc/preview", { method: "POST", body: file, signal: controller.signal });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message || "读取 IFC 失败，请重试。");
      const preview: Report = result;
      const candidates = preview.floors.map((floor) => ({
        floor, walls: floor.objects.filter((object) => object.kind === "wall" && object.rings.length).length,
      })).filter((entry) => entry.walls > 0).sort((a, b) => b.walls - a.walls).slice(0, 2).map((entry) => entry.floor);
      const choices = (candidates.length ? candidates : preview.floors.slice(0, 1)).sort((a, b) => a.elevation_m - b.elevation_m);
      setFirst(choices[0].id);
      setSecond(choices[1]?.id || "");
      setFilename(file.name);
      setName(file.name.replace(/\.ifc$/i, "").slice(0, 120));
      setReport(preview);
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "读取 IFC 失败，请重试。");
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const floors = useMemo(() => [first, second].map((id) => report?.floors.find((floor) => floor.id === id))
    .filter((floor): floor is Storey => !!floor).sort((a, b) => a.elevation_m - b.elevation_m), [first, second, report]);
  const fit = bounds(floors);
  const parts = floors.flatMap((floor) => floor.objects);
  const walls = parts.filter((part) => part.kind === "wall");
  const converted = walls.filter((wall) => wall.segments?.length).length;
  const doors = parts.filter((part) => part.kind === "door").length;
  const preserved = walls.reduce((total, wall) => total + (wall.preserved_doors || 0), 0);
  const draft = useMemo(() => {
    if (!report || floors.length !== 2) return { scene: null, issue: "请选择两层后生成草稿。" };
    try { return { scene: makeIfcDraft(source, floors, name), issue: "" }; }
    catch (failure) { return { scene: null, issue: (failure as Error).message }; }
  }, [source, floors, name, report]);
  return <div className="navigation-import-shell"><section
    className="navigation-import building-import ifc-preview"
    role="main" aria-label="IFC 建筑预览"
    onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } }}
  >
    <header className="import-title"><div><h2>IFC 建筑预览</h2><p>对照两层，核对墙体和门洞后生成草稿。</p></div>
      <button aria-label="关闭建筑导入" onClick={onClose}>退出导入</button>
    </header>
    <div className="ifc-toolbar">
      <button className="outlined ifc-file" autoFocus disabled={busy} onClick={() => fileInput.current?.click()}>{report ? "更换 IFC 文件" : "选择 IFC 文件"}</button>
      <input ref={fileInput} hidden aria-label="选择 IFC 文件" type="file" accept=".ifc" disabled={busy} onChange={(event) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (file) void upload(file);
      }} />
      {!report && <p>.ifc · 最大 32 MiB</p>}
      {report && <p className="ifc-filename">{filename} · {report.schema} · {report.floors.length} 条楼层标高</p>}
    </div>
    {busy && <p role="status">正在读取模型并绘制平面…</p>}
    {error && <p className="parameter-error" role="alert">{error}</p>}
    {report && <>
      <div className="ifc-toolbar ifc-levels">
        <label>预览楼层<select aria-label="第一预览楼层" value={first} onChange={(event) => setFirst(event.target.value)}>
          {report.floors.filter((level) => level.id !== second).map((level) => <option key={level.id} value={level.id}>{level.name} · {format(level.elevation_m)} m</option>)}
        </select></label>
        {report.floors.length > 1 && <label>并排对照<select aria-label="第二预览楼层" value={second} onChange={(event) => setSecond(event.target.value)}>
          <option value="">只看一层</option>
          {report.floors.filter((level) => level.id !== first).map((level) => <option key={level.id} value={level.id}>{level.name} · {format(level.elevation_m)} m</option>)}
        </select></label>}
        <div className="ifc-legend" aria-label="构件图例">{kinds.map((kind) => <span key={kind}><i className={`ifc-${kind}`} />{kind === "door" ? "门／开洞位置" : labels[kind]}</span>)}</div>
      </div>
      <p>单位为米 · 墙体通常在本层标高上方 {report.section_height_m} m 处截取
        {fit && ` · 预览范围 ${format(fit.width)} × ${format(fit.height)} m`}</p>
      <div className={`ifc-storeys${floors.length === 2 ? " is-paired" : ""}`}>
        {floors.map((floor) => <StoreyPlan key={floor.id} floor={floor} view={fit?.view} />)}
      </div>
      {report.floors.length === 1 && <p className="import-warning">文件只有一层，可以检查平面轮廓。当前疏散场景需要两层。</p>}
      {count(report.unassigned) > 0 && <p className="import-warning">有 {count(report.unassigned)} 个构件缺少楼层归属，请在原模型中核对。</p>}
      <section className="ifc-draft-controls" aria-label="生成双层草稿">
        <label className="editor-field">场馆名称<input maxLength={120} value={name} onChange={(event) => setName(event.target.value)} /></label>
        {floors.length === 2 && <p>转换 {converted}/{walls.length} 面墙为可编辑墙段，保留 {preserved}/{doors} 处可定位的门洞。{converted < walls.length || preserved < doors ? "其余构件请对照 IFC 预览手动核对。" : ""}</p>}
        <p>草稿采用一座待调整的楼梯，疏散出口和初始人群可在编辑器设置。</p>
        {draft.issue && <p>{draft.issue}</p>}
      </section>
    </>}
    <footer className="new-building-actions"><button className="outlined" onClick={onClose}>返回场馆首页</button>
      {report && <button className="run-button" disabled={busy || !draft.scene} onClick={() => onApply(draft.scene)}>生成可编辑草稿</button>}
    </footer>
  </section></div>;
}
