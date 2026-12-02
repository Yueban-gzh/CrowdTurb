"use strict";

const costs = ["exit_expansion_m", "passage_added_area_m2", "facility_move_m", "facility_rotation_deg", "stair_expansion_m"];
const supported = new Set(["exit_width", "passage_width", "facility_center_x", "facility_center_y", "facility_rotation"]);
export function showOptimization(scene, saved) {
  const select = document.getElementById("optimization-parameter");
  const previous = saved ? JSON.stringify(saved.parameter) : select.value;
  const choices = [new Option("楼梯宽度", JSON.stringify({type: "stair_width"}))];
  scene.floors.forEach((floor, floor_index) => {
    for (const item of floor.variable_parameters || []) {
      if (supported.has(item.type)) choices.push(new Option(`${floor_index + 1}F · ${item.name}`,
        JSON.stringify({type: item.type, floor_index, target_id: item.target_id})));
    }
  });
  select.replaceChildren(...choices);
  if (choices.some(option => option.value === previous)) select.value = previous;
  if (saved) {
    document.getElementById("optimization-runs").value = saved.max_runs;
    for (const key of costs) document.getElementById(`budget-${key}`).value = saved.limits[key];
  }
}

export function readOptimization() {
  const limits = Object.fromEntries(costs.map(key => [key, document.getElementById(`budget-${key}`).valueAsNumber]));
  const max_runs = document.getElementById("optimization-runs").valueAsNumber;
  if (!Number.isInteger(max_runs) || max_runs < 1 || max_runs > 6 ||
      Object.values(limits).some(value => !Number.isFinite(value) || value < 0)) {
    throw new Error("运行次数须为 1–6，修改预算须为非负有限数值。");
  }
  return {parameter: JSON.parse(document.getElementById("optimization-parameter").value), max_runs, limits};
}
