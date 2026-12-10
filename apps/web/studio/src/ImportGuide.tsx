import { useState } from "react";
import { validPlan } from "./floorplan.mjs";

type Props = {
  scene: any;
  floor: number;
  check: { state: string };
  disabled: boolean;
  onPlan: () => void;
  onDraw: (kind: "wall" | "exit") => void;
  onStair: () => void;
  onPeople: () => void;
  onCheck: () => void;
  onProblems: () => void;
};

export default function ImportGuide({ scene, floor, check, disabled, onPlan, onDraw, onStair, onPeople, onCheck, onProblems }: Props) {
  const [expanded, setExpanded] = useState(false);
  const target = scene.floors[floor];
  if (!validPlan(target.meta.floorplan)) return null;
  const walls = target.geometry.walls?.length || 0;
  const zones = target.crowd.zones || [];
  const people = zones.reduce((count, zone) => count + zone.count, 0);
  const checkText = {
    valid: "布局和人员起点通过检查。保存前再对照原图核对。",
    pending: "正在检查草稿，可以继续编辑。",
    invalid: "当前布局需要修正。",
    unavailable: "暂时无法检查，可以重试。",
  }[check.state] || "检查后即可确认通路和人员起点。";

  return <details className="import-guide" open={expanded} onToggle={(e) => setExpanded(e.currentTarget.open)} aria-label="导入后的描绘指引">
    <summary>按底图描绘建筑</summary>
    <div className="import-guide-steps">
      <section>
        <b>核对范围与比例</b>
        <span>本层画布 {target.geometry.size.join(" × ")} m。查看是否有需要描绘的部分超出边界。</span>
        <button disabled={disabled} onClick={onPlan}>调整比例和位置</button>
      </section>
      <section>
        <b>沿图画墙并留出内部门洞</b>
        <span>沿实体隔墙描绘。走廊和门洞留空，疏散箭头保留在底图上。需要比较两侧隔挡之间的净宽时，再设置可调通道。</span>
        <span>本层 {walls} 段内墙。{floor ? "二层通过共同楼梯离场。" : `一层 ${target.exits.length} 处外部出口。`}</span>
        <div>
          <button disabled={disabled} onClick={() => { setExpanded(false); onDraw("wall"); }}>对照底图画墙</button>
          {floor === 0 && <button disabled={disabled} onClick={() => { setExpanded(false); onDraw("exit"); }}>设置外部出口</button>}
        </div>
      </section>
      <section>
        <b>核对楼梯和人员</b>
        <span>本层 {zones.length} 个人群区，共 {people} 人。</span>
        <div>
          <button disabled={disabled} onClick={onStair}>定位共同楼梯</button>
          <button disabled={disabled} onClick={onPeople}>设置初始人群</button>
        </div>
      </section>
      <section>
        <b>检查后保存或运行</b>
        <span>{checkText}</span>
        <div>
          <button disabled={disabled || check.state === "pending"} onClick={onCheck}>检查当前布局</button>
          <button onClick={onProblems}>查看问题与修改位置</button>
        </div>
      </section>
    </div>
  </details>;
}
