// Display materials only. These values never enter geometry, metrics or solver input.
export const materials = {
  floor: 0xcdd5db,
  upperFloor: 0xd9dfe2,
  fascia: 0xa4b1bb,
  wall: 0xeee7dc,
  wallEdge: 0xa9aaa5,
  stair: 0x7d8e9c,
  stairNosing: 0xb2bdc5,
  metal: 0x5d6b78,
  counter: 0xd2b38a,
  counterBase: 0xe4d9c7,
  kiosk: 0xb9b09d,
  bench: 0x7d929e,
  column: 0x9ba9b2,
  passage: 0xc0bcae,
  exit: 0x287e70,
  selection: 0x376bcb,
  analysisBase: 0xcbd1d5,
};
export const materialLegend = [
  { label: "楼板", color: materials.floor },
  { label: "墙体", color: materials.wall },
  { label: "楼梯", color: materials.stair },
  { label: "服务台 / 亭台", color: materials.counter },
  { label: "座椅", color: materials.bench },
  { label: "出口标记", color: materials.exit },
];

// One sequential display ramp shared by the actual cell renderer and legend.
// Zero-valued cells remain unpainted; 6+ is the fixed comparison display ceiling.
export const densityStops = [
  "#140b34",
  "#5c126e",
  "#a52c60",
  "#df6045",
  "#f7a83b",
  "#fcffa4",
];
export function densityHex(value) {
  const position =
      Math.max(0, Math.min(1, value / 6)) * (densityStops.length - 1),
    index = Math.min(densityStops.length - 2, Math.floor(position)),
    fraction = position - index;
  const a = parseInt(densityStops[index].slice(1), 16),
    b = parseInt(densityStops[index + 1].slice(1), 16);
  const channels = [16, 8, 0].map((shift) =>
    Math.round(
      ((a >> shift) & 255) * (1 - fraction) + ((b >> shift) & 255) * fraction,
    ),
  );
  return (channels[0] << 16) | (channels[1] << 8) | channels[2];
}

export function overlaps(a, b, gap = 0) {
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  );
}

// Labels keep their world anchor, try nearby positions, and hide lower-priority
// items when they cannot fit. No pile-up at screen boundaries.
export function layoutAnnotations(
  items,
  width,
  height,
  blocked = [],
  limit = 6,
) {
  const occupied = [...blocked],
    result = [];
  const ordered = [...items].sort(
    (a, b) => b.priority - a.priority || a.id.localeCompare(b.id),
  );
  for (const item of ordered) {
    if (result.length >= limit) break;
    if (
      item.anchorX < 6 ||
      item.anchorX > width - 6 ||
      item.anchorY < 8 ||
      item.anchorY > height - 8
    )
      continue;
    const w = Math.min(item.width, width - 20),
      h = item.height;
    const candidates = [
      [item.anchorX + 14, item.anchorY - h - 10],
      [item.anchorX - w - 14, item.anchorY - h - 10],
      [item.anchorX + 14, item.anchorY + 10],
      [item.anchorX - w - 14, item.anchorY + 10],
      [item.anchorX - w / 2, item.anchorY - h - 25],
      [item.anchorX - w / 2, item.anchorY + 25],
      [item.anchorX - w / 2, item.anchorY + 45],
      [item.anchorX - w / 2, item.anchorY - h - 45],
    ];
    for (const [x, y] of candidates) {
      const rect = {
        x: Math.max(8, Math.min(width - w - 8, x)),
        y: Math.max(8, Math.min(height - h - 8, y)),
        width: w,
        height: h,
      };
      if (occupied.some((other) => overlaps(rect, other, 5))) continue;
      occupied.push(rect);
      result.push({ ...item, ...rect });
      break;
    }
  }
  return result;
}
