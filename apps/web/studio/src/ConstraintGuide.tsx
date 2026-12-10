import { knownLimits } from "./constraints.mjs";
export function LimitHint({ limit }: any) {
  if (!limit) return null;
  const format = (v) => Number(v.toFixed(3));
  return <small className={"limit-hint" + (limit.min > limit.max ? " incompatible" : "")}>{limit.min > limit.max ? "当前尺寸或方向无法放入原允许范围，请调整尺寸/方向或恢复原布局。" : `可修改范围 ${format(limit.min)}～${format(limit.max)} ${limit.unit}`}<span>{limit.sources.join("；")}</span></small>;
}
export default function ConstraintGuide({ scene, id }: any) {
  const { fields, notes } = knownLimits(scene, id);
  return <section className="constraint-guide" aria-label="当前构件修改范围"><b>修改前先看范围</b>{Object.values(fields).map((limit: any) => <div key={limit.key}><span>{limit.label}</span><LimitHint limit={limit} /></div>)}{notes.map((note) => <p key={note}>{note}</p>)}<p>坐标范围只说明已知边界，不代表范围内任意位置都能通过；墙、楼梯、人员起点和通路仍需完整检查。</p></section>;
}
