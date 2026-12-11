import * as THREE from "three";
import { objectsFor, kindLabels } from "./model.mjs";
import { layoutAnnotations } from "./visuals.mjs";
import type { StudioScene } from "./SceneView";

// DOM callouts stay legible when zooming. Anchors come from actual scene objects;
// ray tests honor floor visibility and the same clipping planes as the renderer.
export class SceneAnnotations {
  root = document.createElement("div");
  leaders = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  nodes = new Map<string, HTMLDivElement>();
  stamp = "";
  constructor(public engine: StudioScene) {
    this.root.className = "scene-annotations";
    this.root.setAttribute("aria-label", "场馆构件标签");
    this.leaders.classList.add("annotation-leaders");
    this.leaders.setAttribute("aria-hidden", "true");
    this.root.append(this.leaders);
    engine.host.append(this.root);
  }
  invalidate() {
    this.stamp = "";
  }
  node(id: string) {
    if (this.nodes.has(id)) return this.nodes.get(id)!;
    const node = document.createElement("div");
    node.setAttribute("role", "note");
    node.className = "scene-label";
    node.dataset.objectId = id;
    const badge = document.createElement("span");
    badge.className = "label-symbol";
    const copy = document.createElement("span");
    copy.className = "label-copy";
    const title = document.createElement("strong"),
      detail = document.createElement("small");
    copy.append(title, detail);
    node.append(badge, copy);
    this.root.append(node);
    this.nodes.set(id, node);
    return node;
  }
  update() {
    const e = this.engine,
      p = e.props,
      w = e.host.clientWidth,
      h = e.host.clientHeight;
    this.root.hidden = !p.labels;
    if (!p.labels || !w || !h) return;
    const stamp =
      [...e.camera.matrixWorld.elements, ...e.camera.projectionMatrix.elements]
        .map((v) => v.toFixed(3))
        .join(",") +
      `/${p.floor}/${p.exploded}/${p.cutaway}/${p.selected}/${p.hotspot?.id}/${e.hovered}/${p.heat}/${p.legend}/${w}/${h}`;
    if (stamp === this.stamp) return;
    this.stamp = stamp;
    const objects = objectsFor(p.native),
      candidates: any[] = [];
    this.nodes.forEach((node) => {
      node.style.visibility = "hidden";
    });
    for (const object of objects) {
      const selected = object.id === p.selected,
        hovered = object.id === e.hovered;
      if (
        !selected &&
        !hovered &&
        !["floor", "stair", "exit"].includes(object.kind)
      )
        continue;
      const meshes = e.objectGroups.get(object.id) || [],
        visible = meshes.find((m) => e.isShown(m));
      if (!visible) continue;
      let anchor: THREE.Vector3;
      if (object.kind === "floor") {
        const [width, depth] = object.source.size;
        // Anchor on the exposed fascia, away from the walls on the floor top.
        // The cut upper slab keeps its northern part; use that visible side.
        anchor =
          object.floor === 0
            ? new THREE.Vector3(Math.min(2, width * 0.12), -0.08, 0.22)
            : new THREE.Vector3(
                width + 0.22,
                -0.08,
                -Math.min(
                  depth - 1,
                  p.cutaway && p.floor === -1
                    ? p.native.stair.upper_y_m + 0.6
                    : depth * 0.7,
                ),
              );
        e.roots[object.floor].localToWorld(anchor);
      } else {
        const box = new THREE.Box3();
        for (const mesh of meshes)
          if (e.isShown(mesh)) box.expandByObject(mesh);
        if (box.isEmpty()) continue;
        anchor = box.getCenter(new THREE.Vector3());
        if (object.kind !== "stair") anchor.y = box.max.y + 0.18;
      }
      if (object.kind !== "floor" && !e.pointShown(visible, anchor)) continue;
      const projected = anchor.clone().project(e.camera);
      if (projected.z < -1 || projected.z > 1) continue;
      const direction = anchor.clone().sub(e.camera.position),
        distance = direction.length(),
        ray = new THREE.Raycaster(
          e.camera.position,
          direction.normalize(),
          0,
          distance - 0.12,
        );
      const obscured = ray
        .intersectObjects(e.pickables, false)
        .some(
          (hit) =>
            hit.object.userData.objectId !== object.id &&
            e.pointShown(hit.object, hit.point),
        );
      if (obscured && !selected && !hovered) continue;
      const node = this.node(object.id),
        symbol = node.children[0] as HTMLElement,
        copy = node.children[1] as HTMLElement;
      node.className =
        "scene-label" +
        (selected ? " is-selected" : hovered ? " is-hovered" : "") +
        (object.kind === "exit" ? " is-exit" : "");
      symbol.textContent =
        object.kind === "floor"
          ? `L${object.floor + 1}`
          : object.kind === "stair"
            ? "↗"
            : object.kind === "exit"
              ? "出"
              : "·";
      let title =
        object.kind === "floor"
          ? object.floor
            ? "二层空间"
            : "一层空间"
          : object.kind === "stair"
            ? "连接楼梯 ST-01"
            : object.kind === "exit"
              ? `出口 ${object.source.id}`
              : object.name;
      let detail = "";
      if (selected || hovered) {
        if (object.kind === "stair") {
          const old = e.displayScene.building.stair,
            design = p.native.stair.width_m;
          detail =
            `设计 ${design.toFixed(2)} m` +
            (!p.geometryOnly && design === old.width_m
              ? ` · 计算 ${(old.right_m - old.left_m).toFixed(2)} m`
              : " · 草稿");
        } else if (object.kind === "floor")
          detail = `${object.source.size.join(" × ")} m`;
        else if (object.kind === "exit")
          detail = `${object.name} · ${object.source.width.toFixed(2)} m`;
        else
          detail =
            `${kindLabels[object.kind]} · L${object.floor + 1}` +
            (object.source.length
              ? ` · ${object.source.length} × ${object.source.width} m`
              : "");
        if (obscured) detail += " · 已遮挡";
      }
      copy.children[0].textContent = title;
      copy.children[1].textContent = detail;
      (copy.children[1] as HTMLElement).hidden = !detail;
      node.setAttribute("aria-label", `${title}${detail ? "，" + detail : ""}`);
      const width = node.offsetWidth,
        height = node.offsetHeight;
      candidates.push({
        id: object.id,
        priority: selected
          ? 130
          : hovered
            ? 120
            : object.kind === "exit" && object.source.id === "E1"
              ? 100
              : object.kind === "stair"
                ? 95
                : object.kind === "floor"
                  ? 80
                  : 60,
        anchorX: ((projected.x + 1) * w) / 2,
        anchorY: ((1 - projected.y) * h) / 2,
        width,
        height,
      });
    }
    const host = e.host.getBoundingClientRect(),
      blocked: any[] = [];
    for (const widget of e.host
      .closest(".viewports")
      ?.querySelectorAll<HTMLElement>(
        ".canvas-tools,.orientation,.heat-legend,.viewport-label,.viewport-caption,.material-legend,.hotspot-focus-note",
      ) || []) {
      const r = widget.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      blocked.push({
        x: r.left - host.left,
        y: r.top - host.top,
        width: r.width,
        height: r.height,
      });
    }
    const placements = layoutAnnotations(
      candidates,
      w,
      h,
      blocked,
      w < 420 ? 3 : w < 650 ? 4 : 6,
    );
    this.leaders.replaceChildren();
    this.leaders.setAttribute("viewBox", `0 0 ${w} ${h}`);
    for (const item of placements) {
      const node = this.nodes.get(item.id)!;
      node.style.left = `${item.x}px`;
      node.style.top = `${item.y}px`;
      node.style.visibility = "visible";
      const line = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "line",
      );
      line.setAttribute("x1", String(item.anchorX));
      line.setAttribute("y1", String(item.anchorY));
      line.setAttribute(
        "x2",
        String(Math.max(item.x, Math.min(item.x + item.width, item.anchorX))),
      );
      line.setAttribute(
        "y2",
        String(Math.max(item.y, Math.min(item.y + item.height, item.anchorY))),
      );
      this.leaders.append(line);
    }
  }
  dispose() {
    this.root.remove();
    this.nodes.clear();
  }
}
