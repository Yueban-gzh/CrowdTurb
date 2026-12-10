(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.Floorplan = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const IMAGE_FORMAT = "crowdturb.floorplan-image.v1";
  const DRAFT_FORMAT = "crowdturb.floorplan-draft.v1";
  const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
  const MIN_LONG_SIDE = 1200;
  const MIN_SHORT_SIDE = 600;
  const MAX_LONG_SIDE = 6000;
  const EPS = 1e-9;

  function finite(value) {
    return typeof value === "number" && Number.isFinite(value);
  }

  function point(value, label) {
    if (!Array.isArray(value) || value.length !== 2 || !value.every(finite)) {
      throw new Error(`${label} 必须是 [x, y] 有限数`);
    }
    return [value[0], value[1]];
  }

  function polygon(value, label, minItems) {
    if (!Array.isArray(value) || value.length < minItems) {
      throw new Error(`${label} 至少需要 ${minItems} 个点`);
    }
    return value.map((item, index) => point(item, `${label}[${index}]`));
  }

  function normalizeAngle(value) {
    return ((value % 360) + 360) % 360;
  }

  function pixelsPerMeter(a, b, realDistanceM) {
    const p = point(a, "比例尺起点");
    const q = point(b, "比例尺终点");
    if (!finite(realDistanceM) || realDistanceM <= 0) {
      throw new Error("比例尺真实长度必须是正数（米）");
    }
    const distance = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (distance < 2) throw new Error("比例尺两个端点太近，请重新选择");
    return distance / realDistanceM;
  }

  function imageToWorld(value, calibration) {
    const p = point(value, "图片点");
    const origin = point(calibration.origin_px, "场地原点");
    const ppm = calibration.pixels_per_meter;
    if (!finite(ppm) || ppm <= 0) throw new Error("pixels_per_meter 必须是正数");
    const theta = Number(calibration.rotation_deg || 0) * Math.PI / 180;
    const c = Math.cos(theta), s = Math.sin(theta);
    const dx = p[0] - origin[0], dy = p[1] - origin[1];
    return [(c * dx + s * dy) / ppm, (s * dx - c * dy) / ppm];
  }

  function worldToImage(value, calibration) {
    const p = point(value, "场景点");
    const origin = point(calibration.origin_px, "场地原点");
    const ppm = calibration.pixels_per_meter;
    if (!finite(ppm) || ppm <= 0) throw new Error("pixels_per_meter 必须是正数");
    const theta = Number(calibration.rotation_deg || 0) * Math.PI / 180;
    const c = Math.cos(theta), s = Math.sin(theta);
    return [
      origin[0] + ppm * (c * p[0] + s * p[1]),
      origin[1] + ppm * (s * p[0] - c * p[1]),
    ];
  }

  function bounds(points) {
    if (!points.length) throw new Error("点集不能为空");
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of points) {
      minX = Math.min(minX, p[0]); minY = Math.min(minY, p[1]);
      maxX = Math.max(maxX, p[0]); maxY = Math.max(maxY, p[1]);
    }
    return {minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY};
  }

  function cropCorners(crop) {
    if (!Array.isArray(crop) || crop.length !== 4 || !crop.every(finite)) {
      throw new Error("crop_px 必须是 [u0, v0, u1, v1]");
    }
    const [u0, v0, u1, v1] = crop;
    if (u1 <= u0 || v1 <= v0) throw new Error("裁剪区域必须具有正宽度和高度");
    return [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
  }

  function shiftOrigin(calibration, minX, minY) {
    const origin = point(calibration.origin_px, "场地原点");
    const ppm = calibration.pixels_per_meter;
    const theta = Number(calibration.rotation_deg || 0) * Math.PI / 180;
    const c = Math.cos(theta), s = Math.sin(theta);
    return [
      origin[0] + ppm * (c * minX + s * minY),
      origin[1] + ppm * (s * minX - c * minY),
    ];
  }

  function normalizeCalibration(calibration, crop) {
    const world = cropCorners(crop).map((p) => imageToWorld(p, calibration));
    const box = bounds(world);
    if (box.width < 1 || box.height < 1) throw new Error("标定后的场地尺寸必须至少为 1m × 1m");
    const shifted = Object.assign({}, calibration, {origin_px: shiftOrigin(calibration, box.minX, box.minY)});
    return {
      calibration: shifted,
      size: [box.width, box.height],
      crop_world: world.map((p) => [p[0] - box.minX, p[1] - box.minY]),
    };
  }

  function calibrationForBoundary(calibration, boundaryPx) {
    const world = polygon(boundaryPx, "场地边界").map((p) => imageToWorld(p, calibration));
    const box = bounds(world);
    if (box.width < 1 || box.height < 1) throw new Error("识别边界太小，无法生成有效场地");
    const shifted = Object.assign({}, calibration, {origin_px: shiftOrigin(calibration, box.minX, box.minY)});
    return {
      calibration: shifted,
      size: [box.width, box.height],
      boundary_world: world.map((p) => [p[0] - box.minX, p[1] - box.minY]),
    };
  }

  function cross(o, a, b) {
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  }

  function convexHull(points) {
    const sorted = points.map((p) => [p[0], p[1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const unique = sorted.filter((p, i) => !i || Math.hypot(p[0] - sorted[i - 1][0], p[1] - sorted[i - 1][1]) > EPS);
    if (unique.length <= 2) return unique;
    const lower = [], upper = [];
    for (const p of unique) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= EPS) lower.pop();
      lower.push(p);
    }
    for (let i = unique.length - 1; i >= 0; i--) {
      const p = unique[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= EPS) upper.pop();
      upper.push(p);
    }
    lower.pop(); upper.pop();
    return lower.concat(upper);
  }

  function minimumAreaRect(points) {
    const hull = convexHull(points);
    if (hull.length < 3) {
      const box = bounds(points);
      return {center: [(box.minX + box.maxX) / 2, (box.minY + box.maxY) / 2],
        length: box.width, width: box.height, rotation_deg: 0, area: box.width * box.height};
    }
    let best = null;
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i], b = hull[(i + 1) % hull.length];
      const theta = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const c = Math.cos(theta), s = Math.sin(theta);
      const local = hull.map((p) => [c * p[0] + s * p[1], -s * p[0] + c * p[1]]);
      const box = bounds(local);
      const area = box.width * box.height;
      if (!best || area < best.area - EPS) {
        const cx = (box.minX + box.maxX) / 2, cy = (box.minY + box.maxY) / 2;
        best = {center: [c * cx - s * cy, s * cx + c * cy], length: box.width,
          width: box.height, rotation_deg: normalizeAngle(theta * 180 / Math.PI), area};
      }
    }
    return best;
  }

  function validateImageMetadata(metadata) {
    const errors = [];
    const name = String(metadata.file_name || "");
    const type = String(metadata.media_type || "").toLowerCase();
    const byExtension = /\.(png|jpe?g)$/i.test(name);
    if (!(type === "image/png" || type === "image/jpeg" || (!type && byExtension))) {
      errors.push("仅支持 PNG 或 JPG/JPEG 图片");
    }
    if (!finite(metadata.size_bytes) || metadata.size_bytes <= 0) errors.push("文件大小无效");
    else if (metadata.size_bytes > MAX_IMAGE_BYTES) errors.push("图片不能超过 8 MiB");
    const width = metadata.width_px, height = metadata.height_px;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      errors.push("图片尺寸无效");
    } else {
      const longSide = Math.max(width, height), shortSide = Math.min(width, height);
      // Small references remain usable for manual tracing; quality is a UI hint.
      if (longSide > MAX_LONG_SIDE) errors.push("图片长边不能超过 6000 px");
    }
    return {ok: errors.length === 0, errors};
  }

  function validateDraft(draft, calibration) {
    if (!draft || draft.format !== DRAFT_FORMAT) throw new Error(`草稿 format 必须是 ${DRAFT_FORMAT}`);
    if (!draft.source || !Array.isArray(draft.objects)) throw new Error("草稿缺少 source 或 objects");
    const width = draft.source.image_width_px, height = draft.source.image_height_px;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
      throw new Error("草稿 source 图片尺寸无效");
    }
    if (calibration && finite(calibration.width_px) && calibration.width_px !== width) {
      throw new Error("草稿与原图宽度不一致，请确认加载了对应图片");
    }
    if (calibration && finite(calibration.height_px) && calibration.height_px !== height) {
      throw new Error("草稿与原图高度不一致，请确认加载了对应图片");
    }
    const ids = new Set();
    draft.objects.forEach((object, index) => {
      const label = `草稿对象 #${index}`;
      if (!object || typeof object !== "object") throw new Error(`${label} 必须是对象`);
      if (!object.id || typeof object.id !== "string") throw new Error(`${label} 缺少稳定 id`);
      if (ids.has(object.id)) throw new Error(`草稿 id 重复: ${object.id}`);
      ids.add(object.id);
      if (!["boundary", "wall", "opening", "obstacle", "facility", "zone"].includes(object.type)) {
        throw new Error(`${label} 的 type 不支持: ${object.type}`);
      }
      if (object.type === "wall" || object.type === "opening") polygon(object.points, `${label}.points`, 2);
      else polygon(object.polygon, `${label}.polygon`, 3);
      if (object.type === "opening" && object.points.length !== 2) throw new Error(`${label} 开口必须有两个端点`);
      if (object.type === "zone" && (!finite(object.count) || object.count <= 0)) throw new Error(`${label} 人数必须为正数`);
      if (object.allowed_region_px) polygon(object.allowed_region_px, `${label}.allowed_region_px`, 3);
      if (!Array.isArray(object.source_region) || object.source_region.length !== 4 || !object.source_region.every(finite)) {
        throw new Error(`${label} 缺少有效 source_region`);
      }
      if (!finite(object.confidence) || object.confidence < 0 || object.confidence > 1) {
        throw new Error(`${label} confidence 必须在 0~1 之间`);
      }
      if (typeof object.needs_review !== "boolean") throw new Error(`${label} needs_review 必须是布尔值`);
    });
    return true;
  }

  function sourceRegion(object) {
    const region = object.source_region;
    const points = object.points || object.polygon || [];
    if (Array.isArray(region) && region.length === 4) return region.slice();
    const box = bounds(points);
    return [box.minX, box.minY, box.maxX, box.maxY];
  }

  function boundarySide(a, b, size) {
    const [L, H] = size, tol = Math.max(0.25, Math.min(L, H) * 0.01);
    if (Math.abs(a[1]) <= tol && Math.abs(b[1]) <= tol) return "S";
    if (Math.abs(a[1] - H) <= tol && Math.abs(b[1] - H) <= tol) return "N";
    if (Math.abs(a[0]) <= tol && Math.abs(b[0]) <= tol) return "W";
    if (Math.abs(a[0] - L) <= tol && Math.abs(b[0] - L) <= tol) return "E";
    return null;
  }

  function convertDraft(draft, calibration, options) {
    validateDraft(draft, calibration);
    const crop = options && options.crop_px ? options.crop_px :
      [0, 0, draft.source.image_width_px, draft.source.image_height_px];
    const boundary = draft.objects.find((object) => object.type === "boundary");
    const normalized = boundary ? calibrationForBoundary(calibration, boundary.polygon) :
      normalizeCalibration(calibration, crop);
    const cal = normalized.calibration;
    const size = normalized.size;
    const result = {calibration: cal, size, walls: [], obstacles: [], facilities: [], exits: [],
      zones: [], object_map: [], warnings: []};

    for (const object of draft.objects) {
      if (object.type === "boundary") {
        result.object_map.push({draft_id: object.id, scene_type: "boundary", scene_ref: {kind: "boundary"},
          source_region_px: sourceRegion(object), confidence: object.confidence,
          needs_review: object.needs_review, approximation: "polygon_bbox"});
        continue;
      }
      if (object.needs_review) result.warnings.push(`${object.id}『${object.name || object.type}』被标记为待确认。`);
      if (object.type === "wall") {
        const world = object.points.map((p) => imageToWorld(p, cal));
        const ids = [];
        for (let i = 1; i < world.length; i++) {
          const a = world[i - 1], b = world[i];
          if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.05) continue;
          const id = `${object.id}-${ids.length + 1}`;
          ids.push(id);
          result.walls.push({id, name: `${object.name || object.id} · ${ids.length}`, a, b});
        }
        result.object_map.push({draft_id: object.id, scene_type: "wall",
          scene_ref: {kind: "wall", ids}, source_region_px: sourceRegion(object),
          confidence: object.confidence, needs_review: object.needs_review});
        continue;
      }
      if (object.type === "opening") {
        const world = object.points.map((p) => imageToWorld(p, cal));
        const side = boundarySide(world[0], world[1], size);
        if (!side || object.opening_type !== "exit") {
          result.warnings.push(`${object.id} 不是边界出口，未转换为 exits；内部门洞应由 E 从墙线中留空。`);
          result.object_map.push({draft_id: object.id, scene_type: "opening",
            scene_ref: {kind: "opening"}, source_region_px: sourceRegion(object),
            confidence: object.confidence, needs_review: true, unconverted: true});
          continue;
        }
        const horizontal = side === "S" || side === "N";
        const offset = horizontal ? Math.min(world[0][0], world[1][0]) : Math.min(world[0][1], world[1][1]);
        const width = horizontal ? Math.abs(world[1][0] - world[0][0]) : Math.abs(world[1][1] - world[0][1]);
        if (width < 0.2) {
          result.warnings.push(`${object.id} 开口宽度小于 0.2m，未转换为出口。`);
          continue;
        }
        const id = object.id;
        result.exits.push({id, name: object.name || `出口${id}`, side, offset, width});
        result.object_map.push({draft_id: object.id, scene_type: "exit", scene_id: id,
          source_region_px: sourceRegion(object), confidence: object.confidence,
          needs_review: object.needs_review});
        continue;
      }
      const world = polygon(object.polygon, `${object.id}.polygon`, 3).map((p) => imageToWorld(p, cal));
      const box = bounds(world);
      if (box.width < 0.1 || box.height < 0.1) {
        result.warnings.push(`${object.id} 尺寸过小，未转换为场景对象。`);
        result.object_map.push({draft_id: object.id, scene_type: object.type,
          scene_ref: {kind: object.type}, source_region_px: sourceRegion(object),
          confidence: object.confidence, needs_review: true, unconverted: true});
        continue;
      }
      if (object.type === "obstacle") {
        const rotated = world.some((p, i) => {
          const q = world[(i + 1) % world.length];
          return Math.abs(p[0] - q[0]) > 1e-6 && Math.abs(p[1] - q[1]) > 1e-6;
        });
        result.obstacles.push({id: object.id, name: object.name || `固定障碍${object.id}`,
          x: box.minX, y: box.minY, w: box.width, h: box.height});
        result.object_map.push({draft_id: object.id, scene_type: "obstacle", scene_id: object.id,
          scene_ref: {kind: "obstacle", id: object.id}, source_region_px: sourceRegion(object),
          confidence: object.confidence, needs_review: object.needs_review,
          approximation: rotated ? "axis_aligned_bbox" : "axis_aligned_rect"});
        if (rotated) result.warnings.push(`${object.id} 不是轴对齐矩形，已用包围盒近似为固定障碍。`);
      } else if (object.type === "facility") {
        const rect = minimumAreaRect(world);
        const facility = {id: object.id, name: object.name || `设施${object.id}`, kind: "exhibit",
          effect: "block", center: rect.center, length: rect.length, width: rect.width,
          rotation_deg: rect.rotation_deg, movable: Boolean(object.movable), resizable: Boolean(object.resizable)};
        if (facility.resizable) {
          facility.size_limits = {length: [Math.max(0.1, rect.length * 0.5), rect.length * 1.5],
            width: [Math.max(0.1, rect.width * 0.5), rect.width * 1.5]};
        }
        if (object.allowed_region_px) facility.allowed_region = object.allowed_region_px.map((p) => imageToWorld(p, cal));
        result.facilities.push(facility);
        result.object_map.push({draft_id: object.id, scene_type: "facility", scene_id: object.id,
          source_region_px: sourceRegion(object), confidence: object.confidence,
          needs_review: object.needs_review, approximation: "minimum_area_rect"});
      } else if (object.type === "zone") {
        const id = object.id;
        result.zones.push({id, name: object.name || `人群区${id}`, polygon: world,
          count: object.count, profile: object.profile || "standing"});
        result.object_map.push({draft_id: object.id, scene_type: "zone", scene_id: id,
          source_region_px: sourceRegion(object), confidence: object.confidence,
          needs_review: object.needs_review});
      }
    }
    result.size = result.size.map((v) => Number(v.toFixed(6)));
    return result;
  }

  return {IMAGE_FORMAT, DRAFT_FORMAT, MAX_IMAGE_BYTES, MIN_LONG_SIDE, MIN_SHORT_SIDE, MAX_LONG_SIDE,
    normalizeAngle, pixelsPerMeter, imageToWorld, worldToImage, bounds, cropCorners,
    normalizeCalibration, calibrationForBoundary, minimumAreaRect, validateImageMetadata,
    validateDraft, convertDraft};
});
