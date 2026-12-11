import { objectsFor } from "./model.mjs";
import { executionProblems } from "./run-model.mjs";

function readableReason(text) {
  return String(text).replace(/stair_expansion_m|exit_expansion_m|passage_added_area_m2|facility_move_m|facility_rotation_deg/g, (key) => ({ stair_expansion_m: "楼梯拓宽量（m）", exit_expansion_m: "出口拓宽量（m）", passage_added_area_m2: "通道新增面积（m²）", facility_move_m: "设施移动距离（m）", facility_rotation_deg: "设施旋转角度（°）" })[key]);
}

export function messageProblems(scene, message, level = "error", source = "当前布局") {
  if (!message) return [];
  const objects = objectsFor(scene), floorMatch = message.match(/([一二])(?:楼|层)(?:场景)?(?:校验失败|检查提示)[：:]/);
  const floor = floorMatch ? floorMatch[1] === "一" ? 0 : 1 : null;
  const body = message.replace(/^[一二](?:楼|层)(?:场景)?(?:校验失败|检查提示)[：:]/, "");
  return [...new Set((level === "warning" ? [body] : body.split(/[；\n]+/)).map((s) => s.trim()).filter(Boolean))].map((raw, index) => {
    let targets = objects.filter((o) => o.kind !== "floor" && (floor == null || o.floor === floor) &&
      (o.name?.length > 1 && raw.includes(o.name) || o.source.id && new RegExp(`(?:^|[\\s『“])${String(o.source.id).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=$|[\\s『』“”,:：，])`).test(raw))).map((o) => o.id);
    if (/楼梯|平台/.test(raw)) targets.push("stair");
    // Names repeated on both floors are ambiguous: offer the known floor, not a false pinpoint.
    if (floor == null) {
      const floors = new Set(targets.filter((id) => id !== "stair").map((id) => id.split(":")[1]));
      if (floors.size > 1) targets = targets.filter((id) => id === "stair");
    }
    let title = raw, reason = level === "warning" ? "当前检查返回的提示，不代表布局检查失败。" : "当前输入未通过检查，需要修正后才能保存或运行。", advice = "查看涉及对象和原始详情，修改后重新检查。", action = "building";
    if (/预算|实际耗时|计算资源/.test(raw)) { title = "计算资源预算需要调整"; reason = "这是计算服务的资源保护，不是建筑几何、人数容量或疏散成败结论。"; advice = "保留场景和规定人数，查看资源预算说明并调整计算配置后重试；不会自动减人或缩短观察时段。"; action = "task";
    } else if (/剩余空间生成起点/.test(raw)) { title = "初始分布区已避开设施"; reason = "新建设计保留人数，在剩余可用空间生成起点；这不是永久禁放区。"; advice = "查看蓝色初始点与人数。若不符合预期，可主动移动区域或设施；候选比较固定基准起点。"; action = "scenario";
    } else if (/当前摆放方法|间距不足/.test(raw)) { title = "当前区域无法合理生成指定人数"; reason = "按当前模型间距和障碍检查，尚未找到足够的有效起点；不是建筑容量判定。"; advice = "扩大或移动分布区域、移动设施，或主动调整人数，再查看起点预览；不会自动减人。"; action = "scenario";
    } else if (/allowed_range|current_value|可变参数/.test(raw)) { title = "布局与原方案的比较范围不一致"; reason = "当前值需要符合保留的比较声明；这不等同于建筑本身不可通行。"; advice = "将该参数改回原范围。要建立独立设计时请另建场馆，不会自动扩大原比较范围。";
      for (let fi = 0; fi < scene.floors.length; fi++) if (floor == null || fi === floor) for (const d of scene.floors[fi].variable_parameters || []) if (raw.includes(`『${d.name}』`)) { const kind = d.type.startsWith("exit_") ? "exit" : d.type.startsWith("passage_") ? "passage" : "facility"; targets.push(`${kind}:${fi}:${d.target_id}`); advice = `${d.name}：当前 ${d.current_value}，允许 ${d.allowed_range.join("～")} ${d.unit || ""}。请在此范围内调整，原范围保留。`; }
    } else if (/楼梯平台被|平台.*占用/.test(raw)) { title = "楼梯平台被占用"; reason = "上下楼的连接位置需要可通行。"; advice = "先定位楼梯，检查两端附近的墙或设施；移动阻挡物，或调整端点后再检查。";
    } else if (/无法到达|被隔断|没有任何出口/.test(raw)) { title = "人员通往离场目的地的路线不通"; reason = "一层需要通往外部出口，二层需要先通往楼梯。"; advice = "检查人群区与目标之间的墙、通道和楼梯连接，保留连续通路后重新检查。";
    } else if (/重叠|覆盖|压到|穿过/.test(raw)) { title = "构件或初始人员区域发生冲突"; reason = "同一位置被不兼容的对象占用，可能遮挡人员或通路。"; advice = /人群/.test(raw) ? "已有人员从这里开始。可将设施恢复到上次通过的位置；若主动重设人员分布，请到人群页调整区域，保持人数并重新计算。不会自动挪动或删除人员。" : "定位有明确关联的对象，移动或调整冲突部分。不会自动删人或缩小设施。";
    } else if (/超出.*边界|超出场地|超出允许|距出口|墙角|小于.*米/.test(raw)) { title = "位置或预留空间不符合当前约束"; reason = "构件的整个占地及出口周围空间需要满足场景中保留的要求。"; advice = "调整位置、方向或尺寸，查看允许区域和原始要求，再重新检查。";
    } else if (/栅格|网格|分辨率/.test(raw)) { title = level === "warning" ? "当前网格可能忽略部分细节" : "当前网格配置需要调整"; reason = "计算采用离散网格，画面上的细节不一定被当前网格表示。"; advice = "核对尺寸与网格设置；更改网格会影响计算与比较条件，请明确修改后重新运行。";
    } else if (/人数|人员|时长/.test(raw)) { action = "scenario"; advice = "前往人群页核对两层总人数和观察时长，再开始新计算。"; }
    return { id: `${source}:${level}:${index}:${raw}`, level, title, raw, detail: /allowed_range|current_value|可变参数/.test(raw) ? "" : readableReason(raw), reason, advice, targets: [...new Set(targets)], floor, action, source };
  });
}

export function collectProblems(scene, check, { fields = [], rows = [], archiveWarnings = [], runtimeError = "", connection = "", interfaceError = "" } = {}) {
  if (!scene) return [];
  const issues = [];
  if (check.state === "invalid") issues.push(...messageProblems(scene, check.message));
  if (check.state === "valid") for (const problem of check.problems || []) issues.push(...messageProblems(scene, problem.msg, problem.level, "当前布局检查"));
  if (check.state === "unavailable") issues.push({ id: "check-connection", level: "service", title: check.errorCode === "resource_budget_exceeded" ? "当前检查达到计算资源预算" : "暂时无法完成检查", raw: check.message, reason: "尚未取得检查结果，不能据此认定布局有错。", advice: check.errorCode === "resource_budget_exceeded" ? "当前草稿与人数保留；核对服务的资源预算并调整计算配置后重新检查。" : "检查服务状态后重新检查；当前草稿保留。", targets: [], action: "check", source: "检查服务" });
  for (const [i, raw] of executionProblems(scene).entries()) issues.push({ id: `execution:${i}`, level: "error", title: "人数或观察时长填写无效", raw, reason: "人数须为有效整数，观察时长须为正的有限秒数。", advice: raw, targets: [], action: "scenario", source: "计算范围" });
  for (const field of fields) issues.push({ id: `field:${field.id}`, level: "error", title: `${field.name}：有未完成的属性输入`, raw: field.error || "请完整填写有效数值，或放弃未完成输入。", reason: "输入尚未进入布局，避免计算时误用旧数值。", advice: "回到该对象修正字段，或在属性中放弃这些未完成输入。", targets: [field.id], action: field.id.startsWith("crowd:") ? "scenario" : "building", source: "属性输入" });
  for (const warning of archiveWarnings) issues.push(...messageProblems(scene, warning.msg, warning.level === "warning" ? "warning" : "error", "已保存计算提示"));
  for (const row of rows) {
    if (!["invalid", "over_budget", "duplicate", "pending", "not_evaluated", "failed", "incomparable"].includes(row.status)) continue;
    const descriptions = { invalid: ["布局未通过", "调整相关布局后，建立一次新计算。"], over_budget: ["超出本次修改额度", "如需评估此候选，请调整额度后建立新计算；不会自动提高额度。"], duplicate: ["与已有计算输入相同", "复用已有结果，无需重复计算。"], pending: ["没有执行", "查看本次执行数量与原因；未执行不等于效果差。"], not_evaluated: ["没有执行", "查看本次执行数量与原因。"], failed: ["计算未成功", "查看失败原因和原输入，不要把缺失指标当作零。"], incomparable: ["不能作公平比较", "核对真实记录中的条件差异；可分别查看结果，不进入同一正式排名。"] };
    const [label, advice] = descriptions[row.status];
    const raw = row.reasons?.join("；") || "这条记录没有提供更具体的原因。";
    issues.push({ id: `candidate:${row.candidate_id}`, level: "candidate", title: `${row.candidate_id} · ${label}`, raw, detail: readableReason(raw), reason: "这是所选运行的候选处理状态，不代表当前草稿有错。", advice, targets: [], action: "compare", source: "所选运行" });
  }
  if (runtimeError || connection) issues.push({ id: "runtime", level: "service", title: connection ? "任务状态连接中断" : "所选任务未成功完成", raw: connection || runtimeError, reason: "这是任务或服务状态，不应一律归为建筑输入错误。", advice: connection ? "重新连接只读取任务状态，不会重复提交。" : "查看原任务输入和失败详情，再决定是否调整或重新计算。", targets: [], action: "task", source: "所选任务" });
  if (interfaceError && interfaceError !== runtimeError && interfaceError !== check.message) issues.push({ id: "interface", level: "service", title: "上次界面操作未完成", raw: interfaceError, detail: readableReason(interfaceError), reason: "这是上次操作返回的说明，不能直接认定当前布局有错。", advice: "先核对原始说明及当前检查结果，再重试对应操作；当前草稿保留。", targets: [], action: "check", source: "上次界面操作" });
  return issues;
}
