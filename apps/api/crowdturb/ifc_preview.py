"""Read-only IFC geometry for the Studio import preview."""
from __future__ import annotations

import json
import math
import subprocess
import sys
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock

MAX_IFC_BYTES = 32 * 1024 * 1024
MAX_PREVIEW_OBJECTS = 2000
MAX_PREVIEW_POINTS = 300_000
SECTION_HEIGHT_M = 0.8
_preview_slot = Lock()


class IfcPreviewError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code = status, code


def preview_ifc(raw: bytes) -> dict:
    if not raw.lstrip(b"\xef\xbb\xbf \t\r\n").startswith(b"ISO-10303-21;"):
        raise IfcPreviewError(422, "invalid_ifc", "请选择有效的 .ifc 建筑文件。")
    if not _preview_slot.acquire(blocking=False):
        raise IfcPreviewError(503, "ifc_busy", "正在读取另一份 IFC，请稍后重试。")
    try:
        with TemporaryDirectory(prefix="crowdturb-ifc-") as folder:
            source = Path(folder) / "model.ifc"
            source.write_bytes(raw)
            result = subprocess.run(
                [sys.executable, "-m", "apps.api.crowdturb.ifc_preview", str(source)],
                cwd=Path(__file__).resolve().parents[3],
                capture_output=True, timeout=35, check=False,
                creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
            )
    except subprocess.TimeoutExpired as error:
        raise IfcPreviewError(422, "ifc_timeout", "这份 IFC 读取超时，可尝试只导出需要的楼层和建筑构件。") from error
    finally:
        _preview_slot.release()
    if result.returncode not in (0, 2):
        raise IfcPreviewError(422, "ifc_read_failed", "无法读取这份 IFC 的几何。可重新导出建筑模型后重试。")
    report = json.loads(result.stdout)
    if result.returncode == 2:
        raise IfcPreviewError(report["status"], report["code"], report["message"])
    return report


def _wall_section(vertices, faces, z):
    from shapely import build_area, union_all
    from shapely.geometry import LineString

    # Section the actual wall solid, including IFC voids. Mid-air openings
    # such as windows only appear when they intersect this section plane.
    segments = []
    for i, j, k in faces:
        points = []
        for a, b in ((vertices[i], vertices[j]), (vertices[j], vertices[k]), (vertices[k], vertices[i])):
            if (a[2] < z) == (b[2] < z):
                continue
            t = (z - a[2]) / (b[2] - a[2])
            points.append(tuple(round(a[axis] + t * (b[axis] - a[axis]), 4) for axis in (0, 1)))
        if len(points) == 2 and points[0] != points[1]:
            segments.append(LineString(points))
    return build_area(union_all(segments))


def _footprint(vertices, faces):
    from shapely import union_all
    from shapely.geometry import Polygon

    triangles = [Polygon([vertices[index][:2] for index in face]) for face in faces]
    return union_all([triangle for triangle in triangles if triangle.area > 1e-8], grid_size=0.001)


def _rings(shape):
    if shape.is_empty:
        return []
    if shape.geom_type == "Polygon":
        return [[list(point) for point in ring.coords] for ring in (shape.exterior, *shape.interiors)]
    if hasattr(shape, "geoms"):
        return [ring for part in shape.geoms for ring in _rings(part)]
    return []


def _draft_segments(section, opening_rings):
    from shapely import union_all
    from shapely.geometry import LineString, Polygon

    box = section.minimum_rotated_rectangle
    if section.geom_type != "Polygon" or box.area == 0 or section.area < .85 * box.area:
        return [], 0
    points = list(box.exterior.coords)
    sides = [math.dist(a, b) for a, b in zip(points, points[1:])]
    index = 0 if sides[0] < sides[1] else 1
    if sides[index] * 1.5 >= sides[index + 1]:
        return [], 0
    a = [(points[index][axis] + points[index + 1][axis]) / 2 for axis in (0, 1)]
    b = [(points[index + 2][axis] + points[index + 3][axis]) / 2 for axis in (0, 1)]
    line = LineString([a, b]).intersection(section)
    if line.geom_type != "LineString" or line.length < .01:
        return [], 0
    cuts = []
    for rings in opening_rings:
        if rings:
            hit = line.intersection(union_all([Polygon(ring) for ring in rings]))
            if hit.length >= .01:
                cuts.append(hit)
    clipped = line.difference(union_all(cuts)) if cuts else line
    parts = clipped.geoms if hasattr(clipped, "geoms") else [clipped]
    segments = []
    for part in parts:
        if part.geom_type == "LineString" and part.length >= .01:
            segments.append([list(part.coords[0]), list(part.coords[-1])])
    return segments, len(cuts) if segments else 0


def read_ifc(path: Path) -> dict:
    try:
        import ifcopenshell
        import ifcopenshell.geom
        import shapely
        from ifcopenshell.util.element import get_container, get_parts
        from ifcopenshell.util.placement import get_storey_elevation
        from ifcopenshell.util.unit import calculate_unit_scale, get_project_unit
    except ImportError as error:
        raise IfcPreviewError(503, "ifc_unavailable", "此工作台尚未安装 IFC 读取组件。") from error

    try:
        model = ifcopenshell.open(path)
    except (RuntimeError, ValueError, OSError) as error:
        raise IfcPreviewError(422, "invalid_ifc", "IFC 内容不完整或格式不受支持，请检查原文件。") from error
    if not model.by_type("IfcProject"):
        raise IfcPreviewError(422, "invalid_ifc", "文件缺少 IFC 项目信息。")
    if not model.by_type("IfcBuildingStorey"):
        raise IfcPreviewError(422, "missing_storeys", "模型没有建筑楼层，请在原软件中保留楼层后重新导出。")

    scale = float(calculate_unit_scale(model))
    if get_project_unit(model, "LENGTHUNIT") is None or not math.isfinite(scale) or scale <= 0:
        raise IfcPreviewError(422, "invalid_ifc_units", "无法读取模型的长度单位。")
    elements = {kind: model.by_type(entity) for kind, entity in (
        ("wall", "IfcWall"), ("door", "IfcDoor"), ("stair", "IfcStair")
    )}
    ungrouped_flights = [
        flight for flight in model.by_type("IfcStairFlight")
        if not any(rel.RelatingObject.is_a("IfcStair") for rel in flight.Decomposes)
    ]
    elements["stair"].extend(ungrouped_flights)
    if sum(map(len, elements.values())) > MAX_PREVIEW_OBJECTS:
        raise IfcPreviewError(422, "ifc_too_complex", "构件超过预览范围，可只导出所需楼层的墙、门和楼梯。")
    settings = ifcopenshell.geom.settings()
    settings.set("use-world-coords", True)
    wall_settings = ifcopenshell.geom.settings()
    wall_settings.set("use-world-coords", True)
    wall_settings.set("disable-opening-subtractions", True)
    floors = {}
    for storey in model.by_type("IfcBuildingStorey"):
        relations = storey.Decomposes
        building = next((r.RelatingObject for r in relations if r.RelatingObject.is_a("IfcBuilding")), None)
        elevation = get_storey_elevation(storey)
        elevation_m = float(elevation * scale)
        if not math.isfinite(elevation_m):
            continue
        floors[storey.id()] = {
            "id": str(storey.id()), "name": storey.Name or f"楼层 #{storey.id()}",
            "building": (building.Name or f"建筑 #{building.id()}") if building else None,
            "building_id": str(building.id()) if building else None,
            "elevation_m": round(elevation_m, 4),
            "objects": [], "unshown": Counter(),
        }
    if not floors:
        raise IfcPreviewError(422, "missing_storeys", "文件中的楼层标高无法读取。")

    def mesh(obj, geometry_settings=settings):
        try:
            shape = ifcopenshell.geom.create_shape(geometry_settings, obj)
            xyz, indices = shape.geometry.verts, shape.geometry.faces
        except (RuntimeError, ValueError):
            return [], []
        if not all(map(math.isfinite, xyz)):
            return [], []
        return list(zip(*[iter(xyz)] * 3)), list(zip(*[iter(indices)] * 3))

    unassigned = Counter()
    points = 0
    draft_walls = {}
    door_openings = {}
    for kind, objects in elements.items():
        for obj in objects:
            relations = getattr(obj, "FillsVoids", ())
            opening = relations[0].RelatingOpeningElement if relations else None
            voids = getattr(opening, "VoidsElements", ())
            host = voids[0].RelatingBuildingElement if voids else None
            storey = get_container(host if host and host.is_a("IfcWall") else obj, ifc_class="IfcBuildingStorey")
            floor = floors.get(storey.id()) if storey else None
            if floor is None:
                unassigned[kind] += 1
                continue
            rings = []
            lowered = False
            try:
                if kind == "wall":
                    vertices, faces = mesh(obj)
                    if vertices:
                        preferred = floor["elevation_m"] + SECTION_HEIGHT_M + 0.0001
                        lower = max(min(vertex[2] for vertex in vertices), floor["elevation_m"])
                        upper = max(vertex[2] for vertex in vertices)
                        lowered = lower < upper <= preferred
                        height = (lower + upper) / 2 if lowered else preferred
                        rings = _rings(_wall_section(vertices, faces, height))
                        if rings:
                            draft_walls[str(obj.id())] = _wall_section(*mesh(obj, wall_settings), height)
                elif kind == "door":
                    vertices, faces = mesh(opening if opening is not None else obj)
                    rings = _rings(_footprint(vertices, faces))
                    if host and host.is_a("IfcWall") and rings:
                        door_openings.setdefault(str(host.id()), []).append(rings)
                else:
                    parts = get_parts(obj) if obj.is_a("IfcStair") else []
                    shapes = [_footprint(*mesh(part)) for part in [obj, *parts]]
                    rings = _rings(shapely.union_all(shapes))
            except shapely.GEOSException:
                rings = []
            points += sum(len(ring) for ring in rings)
            if points > MAX_PREVIEW_POINTS:
                raise IfcPreviewError(422, "ifc_too_complex", "平面轮廓过于复杂，可尝试简化构件后重新导出。")
            if not rings:
                floor["unshown"][kind] += 1
            raw_width = getattr(obj, "OverallWidth", None)
            width_m = raw_width * scale if raw_width is not None else None
            floor["objects"].append({
                "id": str(obj.id()), "name": obj.Name or "", "kind": kind,
                "rings": rings, "wall": str(host.id()) if host and host.is_a("IfcWall") else None,
                "lowered_section": lowered,
                "width_m": round(width_m, 4) if width_m is not None and math.isfinite(width_m) and width_m > 0 else None,
            })
    # Preserve a shared XY origin across all floors, including georeferenced exports.
    origin = [
        min((point[axis] for floor in floors.values() for obj in floor["objects"]
             for ring in obj["rings"] for point in ring), default=0)
        for axis in (0, 1)
    ]
    for floor in floors.values():
        for obj in floor["objects"]:
            section = draft_walls.get(obj["id"])
            if section is not None:
                try:
                    segments, preserved = _draft_segments(section, door_openings.get(obj["id"], []))
                except shapely.GEOSException:
                    segments, preserved = [], 0
                obj["segments"] = [
                    [[round(x - origin[0], 4), round(y - origin[1], 4)] for x, y in segment]
                    for segment in segments
                ]
                obj["preserved_doors"] = preserved
            obj["rings"] = [
                [[round(x - origin[0], 4), round(y - origin[1], 4)] for x, y in ring]
                for ring in obj["rings"]
            ]
    return {
        "schema": model.schema, "meters_per_unit": scale, "section_height_m": SECTION_HEIGHT_M,
        "floors": sorted(floors.values(), key=lambda floor: floor["elevation_m"]),
        "unassigned": unassigned,
    }


if __name__ == "__main__":
    try:
        report = read_ifc(Path(sys.argv[1]))
    except IfcPreviewError as error:
        print(json.dumps({"status": error.status, "code": error.code, "message": str(error)}))
        raise SystemExit(2)
    print(json.dumps(report, allow_nan=False))
