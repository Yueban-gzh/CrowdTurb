// UI adapter for A's existing declarations. Full geometry checks stay in A/API.
const specs = {
  exit_width: { kind: "exit", field: "width", label: "出口宽度", unit: "m" },
  passage_width: { kind: "passage", field: "width", label: "通道净宽", unit: "m" },
  facility_center_x: { kind: "facility", field: "center", axis: 0, label: "横向位置 X", unit: "m" },
  facility_center_y: { kind: "facility", field: "center", axis: 1, label: "纵向位置 Y", unit: "m" },
  facility_rotation: { kind: "facility", field: "rotation_deg", label: "旋转角度", unit: "°" },
};
export { specs as parameterSpecs };
function targetFor(floor, declaration) {
  const kind = specs[declaration.type]?.kind;
  return (kind === "exit" ? floor.exits : floor.geometry?.[kind === "passage" ? "passages" : "facilities"])
    ?.find((o) => o.id === declaration.target_id);
}
function valueFor(target, spec) {
  return spec.axis == null ? target[spec.field] : target[spec.field]?.[spec.axis];
}
export function refreshFloorParameters(floor) {
  for (const d of floor.variable_parameters || []) {
    const spec = specs[d.type], target = spec && targetFor(floor, d);
    if (!target) continue;
    const value = valueFor(target, spec);
    d.current_value = d.type === "facility_rotation" ? value % 360 : value;
    if ("scene_diff" in d) {
      const binding = spec.kind === "exit" ? "exit_id" : spec.kind === "passage" ? "passage_id" : "facility_id";
      d.scene_diff = [{ [binding]: target.id, [spec.field]: structuredClone(target[spec.field]) }];
    }
  }
}
export function editableParameters(native, object) {
  if (!object || ![0, 1].includes(object.floor)) return [];
  const floor = native.floors[object.floor];
  return (floor.variable_parameters || []).flatMap((d) => {
    const spec = specs[d.type];
    if (!spec || spec.kind !== object.kind || d.target_id !== object.source.id) return [];
    const target = targetFor(floor, d);
    if (!target || (spec.kind === "facility" && !target.movable) ||
        (spec.kind === "passage" && !target.adjustable)) return [];
    let [min, max] = d.allowed_range;
    if (spec.kind === "passage") {
      min = Math.max(min, target.width_limits[0]);
      max = Math.min(max, target.width_limits[1], target.envelope_width);
    }
    if (d.type === "facility_rotation") { min = Math.max(0, min); max = Math.min(360, max); }
    const value = valueFor(target, spec);
    if (![min, max, value].every(Number.isFinite) || min > max) return [];
    return [{ type: d.type, label: spec.label, unit: spec.unit, min, max, value, name: d.name }];
  });
}
export function editObject(native, objectId, values) {
  // IDs include floor, so identical A object IDs on different floors stay separate.
  const [kind, floorText, ...parts] = objectId.split(":"), floorIndex = Number(floorText);
  if (![0, 1].includes(floorIndex)) throw new Error("请选择可调整的楼层构件。");
  const id = parts.join(":"), floor = native.floors[floorIndex];
  const target = (kind === "exit" ? floor.exits : floor.geometry[kind === "passage" ? "passages" : "facilities"])?.find((o) => o.id === id);
  const fields = editableParameters(native, { kind, floor: floorIndex, source: target || {} });
  if (!fields.length || !Object.keys(values).length) throw new Error("此构件没有已声明的可调参数。");
  const next = structuredClone(native), destination = targetFor(next.floors[floorIndex], { type: fields[0].type, target_id: id });
  for (const [type, input] of Object.entries(values)) {
    const field = fields.find((f) => f.type === type), spec = specs[type];
    if (!field) throw new Error("该参数没有调整权限，请保留原场景约束。");
    const value = typeof input === "number" ? input : typeof input === "string" && input.trim() ? Number(input) : NaN;
    if (!Number.isFinite(value) || value < field.min || value > field.max)
      throw new Error(`${field.label}需要在 ${field.min}～${field.max} ${field.unit}之间。`);
    // A stores rotation modulo 360. Reject a value that normalizes outside its range.
    const normalized = type === "facility_rotation" ? value % 360 : value;
    if (normalized < field.min || normalized > field.max)
      throw new Error("360° 与 0° 方向相同，但 0° 不在此构件的允许范围内。");
    if (spec.axis == null) destination[spec.field] = normalized;
    else destination[spec.field][spec.axis] = normalized;
  }
  refreshFloorParameters(next.floors[floorIndex]);
  return next;
}
