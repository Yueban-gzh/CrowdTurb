import { objectsFor } from "./model.mjs";
import { editableParameters } from "./editing.mjs";

export const defaultLimits = {
  exit_expansion_m: 1, passage_added_area_m2: 8,
  facility_move_m: 14, facility_rotation_deg: 0, stair_expansion_m: 1,
};
const budgets = {
  stair_width: ["stair_expansion_m", "最多拓宽楼梯", "m", "只限制拓宽量；缩窄仍需通过几何检查，效果由真实计算决定。"],
  exit_width: ["exit_expansion_m", "最多拓宽出口", "m", "只限制新增开口宽度，保留现有开口起点。"],
  passage_width: ["passage_added_area_m2", "最多增加通道面积", "m²", "新增面积按通道长度与拓宽量计算，不是施工费用。"],
  facility_center_x: ["facility_move_m", "设施最多移动", "m", "同一设施相对本次输入布局的移动距离。"],
  facility_center_y: ["facility_move_m", "设施最多移动", "m", "同一设施相对本次输入布局的移动距离。"],
  facility_rotation: ["facility_rotation_deg", "设施最多旋转", "°", "额度为 0 时，不会执行需要旋转的候选。"],
};
export function runParameters(scene) {
  const parameters = [{ id: "stair_width", parameter: { type: "stair_width" }, label: "连接楼梯 · 设计宽度", value: scene.stair.width_m, min: 1, max: 4, unit: "m" }];
  for (const object of objectsFor(scene)) {
    for (const field of editableParameters(scene, object)) {
      if (!budgets[field.type]) continue;
      const parameter = { type: field.type, floor_index: object.floor, target_id: object.source.id };
      parameters.push({ ...field, id: JSON.stringify(parameter), parameter, label: `L${object.floor + 1} · ${object.name} · ${field.label}` });
    }
  }
  return parameters.map((p) => ({ ...p, budget: budgets[p.parameter.type] }));
}
const finiteInput = (value) => typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
export function optimizationRequest(scene, parameterId, maxRuns, inputs) {
  const selected = runParameters(scene).find((p) => p.id === parameterId);
  if (!selected) throw new Error("所选比较参数已不可用，请重新选择。");
  const problems = executionProblems(scene);
  if (problems.length) throw new Error(problems.join("；"));
  const count = finiteInput(maxRuns);
  if (!Number.isInteger(count) || count < 1 || count > 6) throw new Error("候选最多执行数量须为 1～6 的整数。");
  const limits = {};
  for (const key of Object.keys(defaultLimits)) {
    const value = finiteInput(inputs[key]);
    if (!Number.isFinite(value) || value < 0) throw new Error("修改额度须为非负的有限数值，不能留空。");
    limits[key] = value;
  }
  return { parameter: selected.parameter, max_runs: count, limits };
}
export function runSummary(scene) {
  const counts = scene.floors.map((f) => f.crowd.zones.reduce((n, z) => n + z.count, 0));
  return { counts, total: counts.reduce((a, b) => a + b, 0), duration: scene.floors[0].params.T };
}
// Mirror the current solver's MAX_PEOPLE and MAX_STEPS * DT (trajectory.py).
// These are this prototype's execution limits, not building safety criteria.
export const executionLimits = { people: 120, seconds: 128 };
export function executionProblems(scene) {
  const { total, duration } = runSummary(scene), problems = [];
  if (!Number.isInteger(total) || total < 0) problems.push("初始总人数须为非负整数，请到人群页修正各区域人数。");
  else if (total > executionLimits.people) problems.push(`两层合计 ${total} 人，超过当前单次计算上限 ${executionLimits.people} 人。请到人群页减少人数后再运行。`);
  if (!Number.isFinite(duration) || duration <= 0 || duration > executionLimits.seconds) problems.push(`观察时长 ${duration} 秒，当前单次计算支持大于 0 且不超过 ${executionLimits.seconds} 秒。请到人群页修改观察时长。`);
  return problems;
}
export const stageLabels = {
  preparing: "准备输入", baseline: "计算当前布局", planning: "生成与检查候选",
  candidates: "计算候选", comparing: "整理比较结果", complete: "保存计算结果",
};
export const candidateLabels = {
  pending: "待处理", running: "计算中", evaluated: "已完成计算", not_evaluated: "未执行",
  over_budget: "超出修改额度", duplicate: "相同计算输入", invalid: "布局无效", failed: "计算失败",
  incomparable: "条件不可比", tradeoff: "已完成 · 存在取舍", improved: "已完成 · 部分指标改善",
  worsened: "已完成 · 指标变差", unchanged: "已完成 · 指标无变化",
};
export function taskRows(job) {
  const final = job.status === "succeeded" && job.comparison?.candidates;
  const rows = final || job.progress?.candidates || [];
  return rows.map((c) => ({ ...c, label: final && c.status === "pending" ? "未执行" : candidateLabels[c.status] || c.status }));
}
export function taskSummary(job) {
  const rows = taskRows(job);
  const completed = rows.filter((r) => job.views?.includes(r.candidate_id) || r.metrics != null || r.status === "evaluated").length;
  return { rows, completed, attempts: job.progress?.attempts ?? null,
    limit: job.optimization?.max_runs ?? job.progress?.max_runs ?? null,
    stage: job.status === "succeeded" ? "计算完成" : job.status === "failed" ? "计算失败" : job.status === "connecting" ? "正在读取任务状态" : job.status === "queued" ? "等待计算" : stageLabels[job.progress?.stage] || "计算中" };
}
