// Presentation presets use A's existing optional kind field; all retain effect=block.
export const facilityCatalog = [
  { kind: "info", label: "服务台", length: 3, width: 1.2, note: "咨询、接待柜台" },
  { kind: "exhibit", label: "展台", length: 2, width: 2, note: "展览、陈列台" },
  { kind: "kiosk", label: "售卖亭", length: 3, width: 2, note: "咖啡、零售亭台" },
  { kind: "bench", label: "座椅", length: 2, width: .8, note: "长凳、休息座椅" },
  { kind: "equipment", label: "设备柜", length: 1.2, width: .8, note: "落地设备、储物柜" },
  { kind: "custom", label: "自定义设施", length: 2, width: 1, note: "其他矩形占地设施" },
];
export function facilityPreset(kind) { return facilityCatalog.find((p) => p.kind === kind); }
export function facilityLabel(kind) { return facilityPreset(kind)?.label || (kind ? `其他设施（${kind}）` : "未分类设施"); }
export function nextFacilityName(items, kind) {
  const label = facilityLabel(kind); let number = 1;
  while (items.some((o) => o.name === `${label} ${number}`)) number++;
  return `${label} ${number}`;
}
export function facilityPlacement(kind, center) {
  const preset = facilityPreset(kind);
  if (!preset) throw new Error("请选择一个设施类型。");
  return { a: [center[0] - preset.length / 2, center[1] - preset.width / 2], b: [center[0] + preset.length / 2, center[1] + preset.width / 2] };
}
