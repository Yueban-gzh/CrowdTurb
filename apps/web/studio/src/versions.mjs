// Presentation and browser notes only. Layout versions remain in E's store.
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
  return value;
}
export function layoutKey(scene) {
  if (!scene) return "";
  const floors = scene.floors.map((floor) => {
    const { revision, parent_revision, ...meta } = floor.meta || {};
    return { ...floor, meta };
  });
  return JSON.stringify(stable({ version: scene.version, name: scene.meta?.name, floors, stair: scene.stair }));
}
export function sameLayout(a, b) {
  return !!a && !!b && layoutKey(a) === layoutKey(b);
}
const show = (v) => Array.isArray(v) ? v.join(" / ") : String(v ?? "未设置");
export function sceneChanges(before, after) {
  if (!before || !after || sameLayout(before, after)) return [];
  const rows = [];
  const changed = (label, a, b, unit = "") => {
    if (JSON.stringify(a) !== JSON.stringify(b)) rows.push({ label, before: show(a), after: show(b), unit });
  };
  changed("场馆名称", before.meta?.name, after.meta?.name);
  for (const [key, label] of [["width_m", "楼梯设计宽度"], ["x_m", "楼梯横坐标"], ["lower_y_m", "楼梯一层端点"], ["upper_y_m", "楼梯二层端点"]])
    changed(label, before.stair[key], after.stair[key], "m");
  after.floors.forEach((floor, fi) => {
    const old = before.floors[fi], prefix = `L${fi + 1} · `;
    changed(prefix + "初始人数", old.crowd.zones.reduce((n, z) => n + z.count, 0), floor.crowd.zones.reduce((n, z) => n + z.count, 0), "人");
    changed(prefix + "观察时长", old.params.T, floor.params.T, "s");
    if (JSON.stringify(old.meta?.floorplan) !== JSON.stringify(floor.meta?.floorplan)) rows.push({ label: prefix + "底图、比例或对齐", before: old.meta?.floorplan?.file_name || "无底图", after: floor.meta?.floorplan?.file_name || "已移除", unit: "" });
    changed(prefix + "楼层尺寸", old.geometry.size, floor.geometry.size, "m");
    for (const [a, b, kind] of [[old.exits, floor.exits, "出口"], [old.geometry.passages, floor.geometry.passages, "通道"], [old.geometry.facilities, floor.geometry.facilities, "设施"],
      [old.geometry.openings, floor.geometry.openings, "楼板洞口"]]) {
      const previous = a || [], next = b || [];
      for (const item of previous) if (!next.some((o) => o.id === item.id)) rows.push({ label: prefix + (item.name || item.id), before: kind, after: "已移除", unit: "" });
      for (const item of next) {
        const original = previous.find((o) => o.id === item.id), name = prefix + (item.name || item.id);
        if (!original) { rows.push({ label: name, before: "无", after: "已新增" + kind, unit: "" }); continue; }
        if (kind === "楼板洞口") {
          changed(name + " · 名称", original.name, item.name);
          changed(name + " · 起点 X / Y", [original.x, original.y], [item.x, item.y], "m");
          changed(name + " · 宽 / 高", [original.w, original.h], [item.w, item.h], "m");
          continue;
        }
        for (const [key, label, unit] of [["width", kind === "通道" ? "净宽" : "宽度", "m"], ["length", "长度", "m"], ["center", "中心 X / Y", "m"], ["rotation_deg", "方向", "°"], ["offset", "沿边界起点", "m"]])
          changed(name + " · " + label, original[key], item[key], unit);
      }
    }
    if (JSON.stringify(old.geometry.walls) !== JSON.stringify(floor.geometry.walls) || JSON.stringify(old.geometry.obstacles) !== JSON.stringify(floor.geometry.obstacles))
      rows.push({ label: prefix + "墙体或固定障碍", before: "原布局", after: "已修改", unit: "" });
  });
  if (!rows.length) rows.push({ label: "其他场景配置", before: "原配置", after: "已修改", unit: "" });
  return rows;
}
export function versionState(native, draft, saved, run, viewKey) {
  const savedRevision = sameLayout(native, saved) ? saved.meta.revision : null;
  if (draft) return {
    title: savedRevision ? `已保存 V${savedRevision} · 待计算` : "未保存草稿 · 待计算",
    detail: savedRevision ? "布局已保存在本地服务，当前没有关联回放。" : "草稿尚未保存为版本。保存后可从版本列表重新打开。",
    savedRevision,
  };
  const revision = viewKey === "baseline" ? run?.confirmed_scene_revision : null;
  return {
    title: `已计算 · ${viewKey === "baseline" ? "原方案 A" : `方案 ${viewKey}`}`,
    detail: revision ? `结果对应已保存 V${revision}。` : "结果对应这次计算的归档快照。",
    savedRevision,
  };
}
export function decisionKey(runId) { return `archflow.studio.choice.v1:${runId}`; }
export function makeDecision(bundle, choice, candidate, note, revision, now = new Date().toISOString()) {
  const baseline = bundle.views.baseline, selected = bundle.views[choice];
  if (!selected || !bundle.views[candidate] || !Number.isSafeInteger(revision) || revision < 1)
    throw new Error("请先选择已有真实结果的方案，并保存布局版本。");
  return { format: "archflow-studio-choice-1", run_id: bundle.run.run_id, candidate_id: candidate,
    selected_view: choice, baseline_input_hash: baseline.trajectory.input_hash,
    selected_input_hash: selected.trajectory.input_hash, comparison_input_hash: bundle.views[candidate].trajectory.input_hash,
    saved_revision: revision, note: note.trim().slice(0, 2000), recorded_at: now, storage: "current_browser" };
}
export function readDecision(storage, bundle) {
  const raw = storage.getItem(decisionKey(bundle.run.run_id));
  if (!raw) return null;
  const record = JSON.parse(raw), selected = bundle.views[record.selected_view], compared = bundle.views[record.candidate_id];
  if (record.format !== "archflow-studio-choice-1" || record.run_id !== bundle.run.run_id || !selected || !compared ||
      record.baseline_input_hash !== bundle.views.baseline.trajectory.input_hash ||
      record.selected_input_hash !== selected.trajectory.input_hash || record.comparison_input_hash !== compared.trajectory.input_hash ||
      !Number.isSafeInteger(record.saved_revision) || record.saved_revision < 1 || typeof record.note !== "string" ||
      record.note.length > 2000 || typeof record.recorded_at !== "string") return null;
  return record;
}
