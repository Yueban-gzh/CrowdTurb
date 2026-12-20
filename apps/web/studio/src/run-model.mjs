import { objectsFor } from "./model.mjs";
import { editableParameters, parameterSpecs } from "./editing.mjs";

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
const stairField = { label: "连接楼梯 · 设计宽度", unit: "m" };
export function runParameters(scene, { manualExit = false } = {}) {
  const parameters = [{ id: "stair_width", objectId: "stair", parameter: { type: "stair_width" }, ...stairField, value: scene.stair.width_m, min: 1, max: 4, manual: false }];
  for (const object of objectsFor(scene)) {
    const fields = editableParameters(scene, object);
    if (manualExit && object.kind === "exit" && object.floor === 0 && !fields.some((field) => field.type === "exit_width")) {
      fields.push({ type: "exit_width", label: "开口宽度", value: object.source.width, unit: "m", manual: true });
    }
    for (const field of fields) {
      if (!budgets[field.type]) continue;
      const parameter = { type: field.type, floor_index: object.floor, target_id: object.source.id };
      parameters.push({ ...field, id: JSON.stringify(parameter), objectId: object.id, parameter, label: `L${object.floor + 1} · ${object.name} · ${field.label}` });
    }
  }
  return parameters.map((p) => ({ ...p, budget: budgets[p.parameter.type] }));
}
const finiteInput = (value) => typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
export function optimizationRequest(scene, parameterId, maxRuns, inputs, target) {
  const selected = runParameters(scene, { manualExit: target !== undefined }).find((p) => p.id === parameterId);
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
  const request = { parameter: selected.parameter, max_runs: count, limits };
  if (target === undefined) return request;
  const targets = Array.isArray(target) ? target : [target];
  if (targets.length < 1 || targets.length > 6) throw new Error("请填写 1～6 个目标值。");
  const values = targets.map((input) => {
    const value = finiteInput(input);
    const normalized = selected.parameter.type === "facility_rotation" ? value % 360 : value;
    if (selected.manual && (!Number.isFinite(value) || value <= 0)) {
      throw new Error("请输入大于 0 米的出口宽度。");
    }
    if (!selected.manual && (!Number.isFinite(value) || value < selected.min || value > selected.max || normalized < selected.min || normalized > selected.max)) {
      throw new Error(`目标值须在 ${selected.min}～${selected.max} ${selected.unit} 的允许范围内。`);
    }
    if (normalized === selected.value) throw new Error("目标值与原方案相同，请输入另一数值。");
    if (selected.manual && value - selected.value > limits.exit_expansion_m + 1e-9) {
      throw new Error("目标值超出本次拓宽额度，请调整目标值或修改额度。");
    }
    return normalized;
  });
  if (new Set(values).size !== values.length) throw new Error("请填写不同的目标值。");
  return values.length === 1
    ? { ...request, max_runs: 1, target_value: values[0] }
    : { ...request, max_runs: values.length, target_values: values };
}
export function runSummary(scene) {
  const counts = scene.floors.map((f) => f.crowd.zones.reduce((n, z) => n + z.count, 0));
  return { counts, total: counts.reduce((a, b) => a + b, 0), duration: scene.floors[0].params.T };
}
export function executionProblems(scene) {
  const { total, duration } = runSummary(scene), problems = [];
  if (!Number.isSafeInteger(total) || total < 0 || scene.floors.some((f) => f.crowd.zones.some((z) => !Number.isSafeInteger(z.count) || z.count < 1))) problems.push("初始区域人数须为正整数，总人数须能准确表示，请到人群页修正。");
  if (!Number.isFinite(duration) || duration <= 0) problems.push("观察时长须为大于 0 的有限秒数。请到人群页修改观察时长。");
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
export function comparisonParameter(scene, policy) {
  if (!policy?.parameter) return undefined;
  const { type, floor_index, target_id } = policy.parameter;
  const id = type === "stair_width" ? type : JSON.stringify({ type, floor_index, target_id });
  return runParameters(scene, { manualExit: true }).find((parameter) => parameter.id === id);
}
export function comparisonTarget(row, parameter) {
  const change = row.changes?.[0];
  if (!change || !parameter) return undefined;
  switch (parameter.parameter.type) {
    case "stair_width": return change.stair_width_m;
    case "facility_center_x": return change.center?.[0];
    case "facility_center_y": return change.center?.[1];
    case "facility_rotation": return change.rotation_deg;
    default: return change.width;
  }
}
export function taskRows(job) {
  const final = job.status === "succeeded" && job.comparison?.candidates;
  const rows = final || job.progress?.candidates || [];
  return rows.map(c => {
    let label = candidateLabels[c.status] || c.status;
    if ((final || job.status === "failed") && c.status === "pending") label = "未执行";
    if (job.status === "failed" && c.status === "running") label = "已中止";
    return { ...c, label };
  });
}
export function runStatus(job) {
  return job.status === "failed" && job.error?.code === "task_cancelled" ? "cancelled" : job.status;
}

function originalParameter(optimization) {
  if (Array.isArray(optimization.combination))
    return `组合试验 · ${optimization.combination.map(parameter => originalParameter({ parameter }).split(" · 参数试验")[0]).join("、")}`;
  const { type, target_id, floor_index } = optimization.parameter || {};
  const stair = type === "stair_width";
  const field = stair ? stairField : parameterSpecs[type];
  if (!field?.label || (!stair && (![0, 1].includes(floor_index) || typeof target_id !== "string" || !target_id)))
    return "原对比参数不可用";
  const label = stair ? field.label : `L${floor_index + 1} · ${target_id} · ${field.label}`;
  const targets = "target_values" in optimization ? optimization.target_values
    : "target_value" in optimization ? [optimization.target_value] : undefined;
  if (targets === undefined) return `${label} · 参数试验`;
  if (!Array.isArray(targets) || !targets.length || !targets.every(Number.isFinite))
    return `${label} · 目标值不可用`;
  return `${label} · 目标 ${targets.join("、")} ${field.unit}`;
}

// Match retry_preview: a saved comparison checks the candidate, never its baseline.
export function taskInputSource(job) {
  const candidate = Object.hasOwn(job, "candidate_revision");
  const baseline = job.confirmed_scene_revision;
  const revision = candidate ? job.candidate_revision : baseline;
  const versioned = candidate || baseline != null;
  const invalid = versioned && (!Number.isSafeInteger(revision) || revision < 1);
  const original = baseline ? `原方案 V${baseline}` : "原方案快照";
  if (Array.isArray(job.candidate_revisions)) {
    const label = `候选布局 ${job.candidate_revisions.map(value => `V${value}`).join("、")}`;
    return { revision: null, invalid: false, label, parameter: "", source: `${original} · ${label}`, action: "查看原方案输入" };
  }
  const layout = candidate ? "候选布局" : "输入布局";
  const label = !versioned ? "保存的任务输入" : invalid ? `${layout}版本无效` : `${layout} V${revision}`;
  const parameter = !candidate && job.baseline_run_id && job.optimization ? originalParameter(job.optimization) : "";
  return {
    revision, invalid, label, parameter,
    source: candidate ? `${original} · ${label}` : label,
    action: candidate ? `检查${label}` : "返回检查输入",
  };
}

export async function readTaskInput(job, read) {
  const { revision, invalid, label } = taskInputSource(job);
  if (invalid) throw new Error(label);
  if (revision == null) {
    const { scene } = await read(`/api/workbench/runs/${encodeURIComponent(job.run_id)}`);
    if (!scene) throw new Error("任务快照不可用。");
    return { scene };
  }
  const { building } = await read(`/api/workbench/scene/confirmed/${revision}`);
  if (building?.meta?.revision !== revision) throw new Error(`未返回指定的${label}。`);
  return { scene: building, revision };
}

export function filterRuns(runs, search, status) {
  const query = search.trim().toLowerCase();
  return runs.filter(r => (!status || status === runStatus(r)) &&
    (!query || [r.scene_name, r.run_id, r.retry_of, r.baseline_run_id,
      r.confirmed_scene_revision != null ? "V" + r.confirmed_scene_revision : null]
      .some(value => value?.toLowerCase().includes(query))));
}

export function taskSummary(job) {
  const rows = taskRows(job);
  const completed = rows.filter((r) => job.views?.includes(r.candidate_id) || r.metrics != null || r.status === "evaluated").length;
  return { rows, completed, attempts: job.progress?.attempts ?? null,
    limit: job.optimization?.max_runs ?? job.progress?.max_runs ?? null,
    stage: job.status === "succeeded" ? "计算完成" : runStatus(job) === "cancelled" ? "已取消" : job.status === "failed" ? "计算失败" : job.status === "connecting" ? "正在读取任务状态" : job.status === "queued" ? "等待计算" : stageLabels[job.progress?.stage] || "计算中" };
}
