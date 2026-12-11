import { blankBuilding } from "./layout-editor.mjs";

export function makeIfcDraft(source, floors, name) {
  const [lower, upper] = floors;
  if (!lower || !upper || lower.building_id !== upper.building_id || lower.elevation_m >= upper.elevation_m) {
    throw new Error("请选择同一栋建筑中标高不同的两层，下层放在第一位。");
  }
  const walls = floors.map((floor) => floor.objects.filter((part) => part.kind === "wall" && part.segments?.length));
  if (walls.some((level) => level.length === 0)) throw new Error("两层都需要至少一面可转换的墙。");

  const points = walls.flatMap((level) => level.flatMap((wall) => wall.segments.flat()));
  const xy = [0, 1].map((axis) => points.map((point) => point[axis]));
  const minima = xy.map((values) => Math.min(...values));
  const resolution = source.floors[0].geometry.resolution;
  const margin = 1.2;
  const size = xy.map((values, axis) =>
    Number((Math.ceil(Math.max(8, Math.max(...values) - minima[axis] + 2 * margin) / resolution) * resolution).toFixed(4)));
  const [width, depth] = size;
  const rows = 2 * Math.round(depth / resolution) + 2 * Math.ceil(4.25 / resolution)
    + Math.ceil(Math.hypot(4, 3.5) / resolution);
  if (size.some((value) => value > 80) || rows * Math.round(width / resolution) > 12000) {
    throw new Error("所选楼层超出当前工作台的画布范围。可以从 IFC 中选取较小的楼层组合。");
  }

  const scene = blankBuilding(source);
  scene.meta.name = name.trim() || "IFC 双层场馆";
  scene.floors.forEach((floor, index) => {
    floor.meta.name = floors[index].name;
    floor.geometry.size = [...size];
    floor.geometry.resolution = resolution;
    floor.geometry.walls = walls[index].flatMap((wall) => wall.segments.map(([a, b], part) => {
      const local = (point) => point.map((value, axis) => Number((value - minima[axis] + margin).toFixed(4)));
      return { id: `W-IFC-${wall.id}-${part + 1}`, name: wall.name || `IFC 墙体 ${wall.id}`, a: local(a), b: local(b) };
    }));
    floor.exits = [];
    floor.crowd.zones = [];
  });
  scene.stair = { x_m: width / 2, lower_y_m: depth / 2 - 2, upper_y_m: depth / 2 + 2, width_m: 2 };
  return scene;
}
