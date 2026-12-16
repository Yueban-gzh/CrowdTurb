import * as THREE from "three";

const thickness = 0.24;
const inside = (r, x, y) => x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h;

// Drafts have no combined walkable grid yet. Check only the landing cells
// against the same blockers as scene_io.rasterize, without modifying the scene.
function blocked(g, x, y) {
  const r = g.resolution;
  if (x < r || y < r || x > g.size[0] - r || y > g.size[1] - r) return true;
  if (g.obstacles?.some((ob) => inside(ob, x, y))) return true;
  for (const { a, b } of g.walls || []) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = THREE.MathUtils.clamp(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1), 0, 1);
    if (Math.hypot(x - (a[0] + t * dx), y - (a[1] + t * dy)) <= r / 2) return true;
  }
  for (const p of g.passages || []) {
    const dx = Math.abs(x - p.center[0]), dy = Math.abs(y - p.center[1]);
    const [along, across] = p.direction === "x" ? [dx, dy] : [dy, dx];
    if (along < p.length / 2 && across > p.width / 2 && across < p.envelope_width / 2) return true;
  }
  for (const f of g.facilities || []) {
    const dx = x - f.center[0], dy = y - f.center[1];
    const a = THREE.MathUtils.degToRad(f.rotation_deg || 0), c = Math.cos(a), s = Math.sin(a);
    if (Math.abs(dx * c + dy * s) <= f.length / 2 + 1e-9 &&
        Math.abs(-dx * s + dy * c) <= f.width / 2 + 1e-9) return true;
  }
  return false;
}

function landingCells(g, stair, derived) {
  const r = g.resolution, cells = [];
  if (!stair || !(r > 0)) return cells;
  const row = Math.floor(stair.upper_y_m / r), y = (row + 0.5) * r;
  const offset = derived?.building?.floors?.[1]?.row;
  for (let col = 0; col < Math.round(g.size[0] / r); col++) {
    const x = (col + 0.5) * r;
    if (Math.abs(x - stair.x_m) > stair.width_m / 2 || !g.openings.some((op) => inside(op, x, y))) continue;
    const clear = derived?.walkable ? derived.walkable[offset + row]?.[col] : !blocked(g, x, y);
    if (clear) cells.push({ x: col * r, y: row * r, w: r, h: r });
  }
  return cells;
}

// Split at actual rectangle edges, not simulation grid lines. Merge the
// remaining horizontal spans so crossing or touching holes share one rim.
function slabRows(width, depth, openings, cells) {
  const rects = [...openings, ...cells];
  // Coordinates such as 6 * 0.6 + 0.6 and 7 * 0.6 must share one edge.
  const cuts = (values, limit) => [0, limit, ...values.filter(v => v > 0 && v < limit)]
    .sort((a, b) => a - b)
    .filter((v, i, sorted) => !i || v - sorted[i - 1] > 1e-9);
  const ys = cuts(rects.flatMap(r => [r.y, r.y + r.h]), depth);
  return ys.slice(1).map((y1, i) => {
    const y0 = ys[i], y = (y0 + y1) / 2;
    const active = r => y > r.y && y < r.y + r.h;
    const holes = openings.filter(active), fills = cells.filter(active);
    const xs = cuts([...holes, ...fills].flatMap(r => [r.x, r.x + r.w]), width);
    const spans = [];
    for (let j = 1; j < xs.length; j++) {
      const x0 = xs[j - 1], x1 = xs[j], x = (x0 + x1) / 2;
      if (holes.some(r => inside(r, x, y)) && !fills.some(r => inside(r, x, y))) continue;
      const last = spans.at(-1);
      if (last && last[1] === x0) last[1] = x1;
      else spans.push([x0, x1]);
    }
    return { y0, y1, spans };
  });
}

export function slabGeometry(g, upperStair, derived) {
  const [w, d] = g.size;
  if (!g.openings?.length) return new THREE.BoxGeometry(w, thickness, d);
  const rows = slabRows(w, d, g.openings, landingCells(g, upperStair, derived));
  const top = [], fascia = [];
  const point = (x, y) => [x - w / 2, thickness / 2, d / 2 - y];
  const lower = ([x, h, z]) => [x, -h, z];
  rows.forEach(({ y0, y1, spans }, i) => {
    for (const [x0, x1] of spans) {
      const center = point((x0 + x1) / 2, (y0 + y1) / 2);
      function edge(a, b, exposed) {
        top.push(...center, ...a, ...b);
        fascia.push(...lower(center), ...lower(b), ...lower(a));
        if (exposed) fascia.push(...a, ...lower(a), ...b, ...b, ...lower(a), ...lower(b));
      }
      // Match triangle edges on adjacent strips so EdgesGeometry produces
      // only the perimeter and hole outlines, with no seams across the slab.
      function horizontal(y, neighbors = [], reverse = false) {
        const xs = [x0, ...neighbors.flat().filter(x => x > x0 && x < x1), x1];
        if (reverse) xs.reverse();
        for (let j = 1; j < xs.length; j++) {
          const x = (xs[j - 1] + xs[j]) / 2;
          edge(point(xs[j - 1], y), point(xs[j], y), !neighbors.some(([a, b]) => x > a && x < b));
        }
      }
      horizontal(y0, rows[i - 1]?.spans);
      edge(point(x1, y0), point(x1, y1), true);
      horizontal(y1, rows[i + 1]?.spans, true);
      edge(point(x0, y1), point(x0, y0), true);
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(top.concat(fascia), 3));
  geometry.addGroup(0, top.length / 3, 2);
  geometry.addGroup(top.length / 3, fascia.length / 3, 0);
  geometry.computeVertexNormals();
  return geometry;
}
