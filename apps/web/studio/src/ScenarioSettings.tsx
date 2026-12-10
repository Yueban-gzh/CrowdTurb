import { useEffect, useState } from "react";
import { Check, DoorOpen, Focus, Users } from "lucide-react";
import { executionLimits } from "./run-model.mjs";
import { populationAllocationPreview } from "./model.mjs";
export default function ScenarioSettings({ counts, horizon, onCount, onHorizon, onApply, onValidate, busy, zones, templates, onZoneCount, onFocusZone }: any) {
  const total = counts.reduce((sum, n) => sum + (String(n).trim() ? Number(n) : NaN), 0);
  const zoneKey = JSON.stringify(zones.map((floor) => floor.map((zone: any) => [zone.id, zone.count])));
  const [zoneCounts, setZoneCounts] = useState<Record<string, string>>({});
  useEffect(() => {
    const next: Record<string, string> = {};
    zones.forEach((items: any[], floor: number) => items.forEach((zone: any) => { next[`${floor}:${zone.id}`] = String(zone.count); }));
    setZoneCounts(next);
  }, [zoneKey]);
  return <><div className="property-object"><span className="object-symbol"><Users size={21} /></span><div><h2>固定人群离场</h2><span>两层人员从一楼出口离场</span></div></div><div className="property-section"><h3>初始人群总览</h3><p className="property-note">总人数按楼层显示；每层人数按现有区域比例分配。区域只用于开始时放置人员，不是房间或持续入口。</p><div className="task-kind"><Users size={17} /><div>全场合计<span>{zones.flat().reduce((sum: number, zone: any) => sum + zone.count, 0)} 人</span></div></div>{[0, 1].map((floor) => {
    let preview: any[] = [];
    const validCount = String(counts[floor]).trim() && Number.isInteger(Number(counts[floor])) && Number(counts[floor]) >= 0 && Number(counts[floor]) <= 500;
    try { if (validCount) preview = populationAllocationPreview(templates[floor], Number(counts[floor])); } catch { /* The apply button reports invalid values. */ }
    const allocated = new Map(preview.map((zone) => [zone.id, zone.count]));
    return <div className="population-floor" key={floor}>
      <div className="population-floor-heading"><b>L{floor + 1} · {floor ? "二层" : "一层"}</b><span>当前 {zones[floor].reduce((sum: number, zone: any) => sum + zone.count, 0)} 人</span></div>
      <label className="property-field">调整本层总人数<div><input aria-label={floor ? "二层初始人数" : "一层初始人数"} type="number" min={0} max={500} value={counts[floor]} onChange={(e) => onCount(floor, e.target.value)} /><span>人</span></div></label>
      <ul className="population-zone-list">{templates[floor].map((zone: any) => {
        const next = allocated.get(zone.id) ?? 0;
        const activeCount = zones[floor].find((item: any) => item.id === zone.id)?.count ?? 0;
        const inputKey = `${floor}:${zone.id}`, inputCount = zoneCounts[inputKey] ?? String(zones[floor].find((item: any) => item.id === zone.id)?.count || 1);
        return <li key={`${floor}:${zone.id}`}>
          <button className="population-zone-locate" type="button" disabled={busy || activeCount === 0} onClick={() => onFocusZone(floor, zone.id)}><Focus size={13} /><span>{zone.name || zone.id}</span><small>现有 {activeCount} 人{!validCount ? " · 请填写有效楼层人数" : next === 0 ? " · 调整后暂停" : ` · 调整后 ${next} 人`}</small></button>
          <label className="population-zone-count">区域人数<input aria-label={`L${floor + 1} ${zone.name || zone.id} 区域人数`} type="number" min={1} max={500} value={inputCount} onChange={(e) => setZoneCounts((current) => ({ ...current, [inputKey]: e.target.value }))} /></label>
          <button className="outlined" type="button" disabled={busy} onClick={() => onZoneCount(floor, zone.id, inputCount)}>应用单区人数</button>
        </li>;
      })}</ul>
      {!templates[floor].length && <p className="property-note">本层还没有人群区域，请先在建筑编辑中绘制区域。</p>}
    </div>;
  })}<p className={total > executionLimits.people ? "parameter-error" : "property-note"} role="status">待应用全场共 {Number.isFinite(total) ? total : "—"} 人；单次计算上限为 {executionLimits.people} 人。{total > executionLimits.people ? "可保存草稿，运行前需减少人数。" : "修改楼层总数会按区域原比例分配，人数为 0 的区域将暂停。"}</p><label className="property-field">观察时长<div><input aria-label="观察时长" type="number" min={0} max={executionLimits.seconds} value={horizon} onChange={(e) => onHorizon(e.target.value)} /><span>s</span></div></label><p className="property-note">时长须大于 0 且不超过 {executionLimits.seconds} 秒；这是当前计算范围，不代表建筑容量标准。</p><button className="outlined full" disabled={busy} onClick={onApply}>预览后应用全场设置</button><p className="property-note">单区修改会立即进入草稿；调整总人数后请先查看每个区域的分配，再应用。场景改动可撤销并需要重新计算。</p></div><div className="property-section"><h3>场景任务</h3><div className="task-kind"><DoorOpen size={17} /><div>集中离场<span>从二层经楼梯到一层出口</span></div><Check size={14} /></div><a className="inline-link" href="http://127.0.0.1:8770/" target="_blank" rel="noopener">在原工作台使用持续人流</a></div><div className="property-section"><h3>运行前检查</h3><p className="property-note">检查几何、人群与两层通路；尚未校验时不会预先显示通过。</p><button className="outlined full" disabled={busy} onClick={onValidate}>校验当前场景</button></div></>;
}
