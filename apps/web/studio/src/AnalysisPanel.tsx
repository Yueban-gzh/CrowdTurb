import { useEffect, useMemo, useRef, useState } from "react";
import { Focus, Grip, Info, X } from "lucide-react";
import { analysisOverview, filterHotspots, cellDensitySeries, savedSeries, valueAt, frameDescription, stationaryLocations } from "./analysis-model.mjs";
import { densityStops } from "./visuals.mjs";
import CrowdDiagnostics from "./CrowdDiagnostics";

const fmt = (n: number) => Number.isFinite(n) ? n.toFixed(2) : "—";
function StepChart({ points, time, label, unit, threshold, interval, onTime }: {
  points: { time: number; value: number }[]; time: number; label: string; unit: string;
  threshold?: number; interval?: number[]; onTime: (n: number) => void;
}) {
  if (!points.length) return null;
  const left = 35, right = 9, top = 12, bottom = 28, W = 248, H = 126;
  const start = points[0].time, end = points.at(-1).time, span = Math.max(end - start, 0.001);
  const max = Math.max(1, ...points.map((p) => p.value), threshold || 0) * 1.12;
  const x = (t: number) => left + (t - start) / span * (W - left - right), y = (n: number) => H - bottom - n / max * (H - top - bottom);
  let d = `M${x(start)},${y(points[0].value)}`;
  for (const p of points.slice(1)) d += ` H${x(p.time)} V${y(p.value)}`;
  return <div className="analysis-chart"><b>{label}</b><small>纵轴：{unit} · 横轴：秒；点击曲线定位</small><svg role="img" aria-label={`${label}，横轴秒，纵轴${unit}`} viewBox={`0 0 ${W} ${H}`} onClick={(e) => { const rect = e.currentTarget.getBoundingClientRect(); onTime(Math.max(start, Math.min(end, start + ((e.clientX - rect.left) / rect.width * W - left) / (W - left - right) * span))); }}>
    {interval && <rect x={x(interval[0])} width={Math.max(2, x(interval[1]) - x(interval[0]))} y={top} height={H - top - bottom} fill="#e9edf8" />}
    {[0, max / 2, max].map((v) => <g key={v}><line x1={left} x2={W - right} y1={y(v)} y2={y(v)} stroke="#e6ebf2" /><text x={left - 4} y={y(v) + 3} textAnchor="end">{v.toFixed(1)}</text></g>)}
    {[...new Set([start, (start + end) / 2, end])].map((t) => <text key={t} x={x(t)} y={H - 11} textAnchor="middle">{t.toFixed(1)}</text>)}
    {threshold != null && <line x1={left} x2={W - right} y1={y(threshold)} y2={y(threshold)} stroke="#b88a59" strokeDasharray="3 3" />}
    <path d={d} fill="none" stroke="#526faf" strokeWidth="1.8" />
    <line x1={x(time)} x2={x(time)} y1={top} y2={H - bottom} stroke="#7288b6" strokeDasharray="3 3" />
  </svg></div>;
}

export default function AnalysisPanel({ runId, view, time, heat, selected, onHeat, onLocate, onClear, onTime, views, viewKey, onView, onCompare, onNewComparison, busy }: {
  runId: string;
  view: any; time: number; heat: boolean; selected: any; onHeat: () => void;
  onLocate: (hotspot: any) => void; onClear: () => void; onTime: (n: number) => void;
  views: string[]; viewKey: string; onView: (key: string) => void; onCompare: () => void;
  onNewComparison: (fromHotspot: boolean) => void; busy: boolean;
}) {
  const overview = useMemo(() => { try { return { ...analysisOverview(view), error: "" }; } catch (e: any) { return { error: e.message, hotspots: [], cells: 0, longest: 0, areaTime: null, threshold: view.analysis.threshold.value, cellArea: view.scene.grid.dx * view.scene.grid.dy }; } }, [view]);
  const [zone, setZone] = useState("all"), [order, setOrder] = useState("duration"), [limit, setLimit] = useState(6);
  const items = useMemo(() => filterHotspots(overview.hotspots, zone, order), [overview, zone, order]);
  const density = useMemo(() => selected ? cellDensitySeries(view, selected.ix, selected.iy) : [], [view, selected?.id]);
  const area = useMemo(() => savedSeries(view.analysis, "congested_area"), [view]);
  const stationary = useMemo(() => stationaryLocations(view), [view]);
  const sample = frameDescription(view, time), cellMethod = view.analysis.density_estimator?.method === "cell";
  const detail = useRef<HTMLDivElement>(null);
  useEffect(() => { if (selected && innerWidth > 900) detail.current?.scrollIntoView({ block: "start" }); }, [selected?.id]);
  return <div className="analysis-panel">
    <div className="analysis-overview"><h2>{view.stats.initial === 0 ? "记录中没有初始人员" : view.stats.remaining ? `观察结束仍有 ${view.stats.remaining} 人` : "本次记录全员已离场"}</h2><p>全场 · {fmt(view.analysis.time_range_s[0])}–{fmt(view.analysis.time_range_s[1])} s 的已保存结果</p>
      <p>已离场 {view.stats.initial - view.stats.remaining} 人 · 仍在场 {view.stats.remaining} 人</p>
      {stationary.length > 0 && <div className="property-section"><h3>末段持续停留</h3><p>这些人在最后至少 20 秒的保存帧中位置相同。</p>{stationary.map(({ people, location }) => <button key={location.zone} className="text-action" onClick={() => onLocate(location)}><Focus size={13} />定位{location.label} · {people} 人</button>)}</div>}
      {viewKey === "baseline" && <button className="outlined full" disabled={busy} onClick={() => onNewComparison(false)}>基于本次结果新建对比</button>}
      <dl><dt>超门槛面积累计</dt><dd>{fmt(overview.areaTime)} m²·s</dd><dt>有记录的网格</dt><dd>{overview.error ? "无法核对" : `${overview.cells} 格`}</dd><dt>最长单段记录</dt><dd>{overview.error ? "—" : `${fmt(overview.longest)} s`}</dd></dl>
      <p className="property-note">累计量把每一帧超门槛的面积乘持续时间后相加；不是人数或疏散完成时间。下方筛选仅改变热点列表，不改变全场指标。</p></div>
    <CrowdDiagnostics runId={runId} viewKey={viewKey} view={view} onLocate={onLocate} />
    <div className="property-section"><h3>当前帧密度</h3><button className={"outlined full " + (heat ? "chosen" : "")} onClick={onHeat}><Grip size={14} />{heat ? "关闭密度图" : "显示密度图"}</button>
      <div className="analysis-color-scale"><i style={{ background: `linear-gradient(90deg,${densityStops.join(",")})` }} /><span>0 · 不着色</span><span>1</span><span>2+ 人/m²</span></div>
      <p className="analysis-sample">图层使用 {fmt(sample.sampleTime)} s 保存帧<br />回放时刻 {fmt(time)} s；当前帧图不是历史累计图。</p>
      <p className="property-note">画布热力把当前保存帧的人员密度按距离做高斯扩散显示，颜色随密度连续变化，便于看出聚集与流动；热点定位、指标与右侧数值仍按保存帧格内计数，二者局部数值不要求相同。颜色不代表安全等级，2 以上使用同一端点色。</p>
      <details className="analysis-method"><summary>怎样理解网格和门槛</summary><p>每格 {view.scene.grid.dx} × {view.scene.grid.dy} m，1 人占满一格约 {fmt(1 / overview.cellArea)} 人/m²。</p><p>热点使用保存门槛：密度严格大于 {overview.threshold} 人/m²。{1 / overview.cellArea > overview.threshold ? "本例单人占格也可能超门槛，不能据此认定危险。" : "门槛属于本次分析设置。"}</p><p>来源：{view.analysis.threshold.basis}</p><p>保存分析：{cellMethod ? "格内计数" : view.analysis.density_estimator?.method || "口径未说明"}。画布热力仅为扩散显示，不参与热点、指标或排名计算。{!cellMethod && "保存热点与画布扩散显示的局部数值不要求相同。"}</p><p>本页不改门槛、原指标或排名。没有实测校准，不能作为建筑安全认证。</p></details>
    </div>
    <div className="property-section"><h3>超限热点记录 <span>{overview.hotspots.length} 段</span></h3><p className="property-note">每条是一格连续超门槛的片段；同一格可出现多条，尚未合并成拥挤区域。</p>
      {overview.error ? <p className="parameter-error" role="alert">{overview.error}</p> : <><div className="hotspot-filters"><select aria-label="热点位置筛选" value={zone} onChange={(e) => { setZone(e.target.value); setLimit(6); }}><option value="all">全部位置</option><option value="lower">一层</option><option value="upper">二层</option><option value="stair">连接楼梯</option></select><select aria-label="热点排序" value={order} onChange={(e) => { setOrder(e.target.value); setLimit(6); }}><option value="duration">按持续时间</option><option value="peak">按峰值密度</option></select></div>
        {!items.length && <p className="analysis-empty">当前筛选下没有保存的超限记录；这不等于已经证明安全。</p>}
        <div className="hotspot-list">{items.slice(0, limit).map((h) => <button key={h.id} data-hotspot={h.id} aria-pressed={selected?.id === h.id} onClick={() => onLocate(h)}><strong>{h.label} · 网格 {h.ix}, {h.iy}<Focus size={13} /></strong><span>{fmt(h.start_time_s)}–{fmt(h.end_time_s)} s · {h.observed_duration_s ? `${fmt(h.observed_duration_s)} s` : "仅单帧观测"}</span><small>峰值 {fmt(h.peak_density)} 人/m² · 定位到起点</small></button>)}</div>
        {items.length > limit && <button className="text-action" onClick={() => setLimit((n) => n + 12)}>再显示 12 条（共 {items.length} 条）</button>}</>}
    </div>
    {selected && <div ref={detail} className="property-section selected-hotspot" data-testid="selected-hotspot"><h3>{selected.diagnostic ? "人员片段起点" : selected.stationary ? "末段停留最集中的网格" : "选中网格的过程"}<button className="icon-button" aria-label="取消热点定位" onClick={onClear}><X size={13} /></button></h3><p>{selected.label} · 平面中心 X {fmt(selected.x)} / Y {fmt(selected.localY)} m</p>{selected.stationary ? <p>结束时此格有 {selected.people} 人符合末段停留条件。</p> : <p>保存片段 {fmt(selected.start_time_s)}–{fmt(selected.end_time_s)} s，观测持续 {fmt(selected.observed_duration_s)} s。</p>}<p>当前保存帧的格内密度：<b data-testid="selected-cell-density">{fmt(valueAt(density, time))} 人/m²</b></p>
      <button className="outlined full" onClick={() => onLocate(selected)}><Focus size={13} />{selected.stationary ? "回到观察结束时" : "回到这段记录起点"}</button>
      {viewKey === "baseline" && <button className="text-action" disabled={busy} onClick={() => onNewComparison(true)}>从此热点新建对比</button>}
      <StepChart points={density} time={time} label="选中网格密度" unit="人/m²" threshold={cellMethod ? overview.threshold : undefined}
        interval={selected.stationary || selected.diagnostic ? undefined : [selected.start_time_s, selected.end_time_s]} onTime={onTime} />
      {selected.diagnostic ? <p className="property-note">指示框标记人员片段的起点。播放可查看其后续移动。</p>
        : !selected.stationary && <p className="property-note">曲线取保存帧逐格计数，阶梯保持到下一帧；浅色区为所选片段。{cellMethod ? "虚线为保存的研究门槛。" : "此曲线与保存热点的估计方法不同。"}离开该片段后指示框仍只标记位置，不表示当前仍超限。</p>}
    </div>}
    <div className="property-section"><StepChart points={area} time={time} label="全场超门槛面积" unit="m²" onTime={onTime} /><p className="property-note">曲线直接读取保存分析；不是当前楼层独立指标，也不把各时刻人数叠加成密度。</p></div>
    {views.length > 1 && <div className="property-section"><h3>结果视图</h3><select className="full-select" aria-label="结果方案" value={viewKey} onChange={(e) => onView(e.target.value)}>{views.map((key) => <option key={key} value={key}>{key === "baseline" ? "原方案 A" : `修改方案 ${key}`}</option>)}</select><button className="text-action" onClick={onCompare}><Info size={14} />进入方案比较</button></div>}
  </div>;
}
