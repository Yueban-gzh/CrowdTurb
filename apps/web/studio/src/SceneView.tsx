import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { buildingProjection } from "../../workbench-building.js";
import {
  adaptTrajectory,
} from "./adapters.js";
import {
  createTrajectoryFigures,
  updateTrajectoryFigures,
} from "./trajectory-figures.js";
import { planMesh } from "./floorplan.mjs";
import { slabGeometry } from "./slab-geometry.mjs";
import { floorOf } from "./model.mjs";
import { materials as palette, densityHex, HEAT_DISPLAY_MAX } from "./visuals.mjs";
import { SceneAnnotations } from "./annotations";
import { geometryDisplay, objectCenter } from "./layout-editor.mjs";

export type Pose = { position: number[]; target: number[] };
type Props = {
  view: any;
  native: any;
  time: number;
  floor: number;
  selected: string;
  onSelect: (id: string) => void;
  onHeatCell?: (ix: number, iy: number) => void;
  dimension: string;
  exploded: boolean;
  cutaway: boolean;
  heat: boolean;
  grid: boolean;
  people: boolean;
  pose?: Pose;
  onPose?: (pose: Pose) => void;
  reset: number;
  label: string;
  labels: boolean;
  legend: boolean;
  focus: number;
  editing: boolean;
  hotspot?: any;
  hotspotFocus: number;
  geometryOnly?: boolean;
  figureCapacity?: number;
  showFloorplan?: boolean;
  panMode?: boolean;
  floorplanOpacity?: number;
  initialPopulation?: any;
  transformMode?: "translate" | "rotate";
  transformSnap?: number;
  rotationSnap?: number;
  onTransform?: (id: string, change: any) => void;
  onInteraction?: (active: boolean) => void;
};
function floorSlab(geometry: THREE.BufferGeometry, material: THREE.Material) {
  const fascia = new THREE.MeshStandardMaterial({
    color: palette.fascia,
    roughness: 0.9,
  });
  return new THREE.Mesh(geometry, [
    fascia,
    fascia,
    material,
    fascia,
    fascia,
    fascia,
  ]);
}
export class StudioScene {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera: any;
  perspective: any;
  ortho: any;
  controls: any;
  roots: THREE.Group[] = [];
  stairRoot = new THREE.Group();
  pickables: THREE.Object3D[] = [];
  objectGroups = new Map<string, THREE.Object3D[]>();
  outline = new THREE.Group();
  hotspotMarker = new THREE.Group();
  initialMarkers = new THREE.Group();
  hotspotStamp = "";
  appearances = new Map<
    THREE.Material,
    { base: THREE.Color; id: string; kind: string }
  >();
  annotations: SceneAnnotations;
  hovered = "";
  appearanceStamp = "";
  figures: any;
  projection: any;
  heatLayers: any[] = [];
  savedCells = new Set<number>();
  heatLut: Uint8Array = new Uint8Array(1024);
  lastHeat = -1;
  disposed = false;
  observer: ResizeObserver;
  props: Props;
  displayScene: any;
  transform: any;
  transformPivot = new THREE.Group();
  transformParents: { object: THREE.Object3D; parent: THREE.Object3D }[] = [];
  transformStamp = "";
  transformStart: any;
  transformActive = false;
  frame = 0;
  onDown: any;
  onUp: any;
  onMove: any;
  onLeave: any;
  controlsChanged: any;
  lastPose = "";
  applyingPose = false;
  constructor(
    public host: HTMLElement,
    props: Props,
  ) {
    this.props = props;
    const scene = this.displayScene = props.geometryOnly || !props.view ? geometryDisplay(props.native) : props.view.scene;
    this.projection = buildingProjection(scene);
    const [w, d] = props.native.floors[0].geometry.size;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
    this.renderer.setClearColor(0xe9edf0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1;
    this.renderer.localClippingEnabled = true;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.setAttribute(
      "aria-label",
      props.label + "建筑视图",
    );
    this.renderer.domElement.setAttribute("data-testid", "scene-canvas");
    host.append(this.renderer.domElement);
    this.perspective = new THREE.PerspectiveCamera(38, 1, 0.1, 300);
    const distance =
      (Math.hypot(w, d, 9) / 2 / Math.sin((19 * Math.PI) / 180)) * 1.06;
    this.perspective.position.copy(
      new THREE.Vector3(0.8, 0.9, 1)
        .normalize()
        .multiplyScalar(distance)
        .add(new THREE.Vector3(w / 2, 3, -d / 2)),
    );
    this.ortho = new THREE.OrthographicCamera(
      -w * 0.65,
      w * 0.65,
      d * 0.65,
      -d * 0.65,
      0.1,
      300,
    );
    this.ortho.position.set(w / 2, 100, -d / 2 + 0.001);
    this.camera = props.dimension === "2d" ? this.ortho : this.perspective;
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(w / 2, 2.5, -d / 2);
    this.controls.enableDamping = false;
    this.controls.enableRotate = props.dimension !== "2d";
    if (props.dimension === "2d")
      this.controls.target.set(w / 2, props.floor === 1 ? 3.5 : 0, -d / 2);
    this.controls.minDistance = 8;
    this.controls.maxDistance = 130;
    this.controls.maxPolarAngle = Math.PI * 0.485;
    this.controlsChanged = () => {
      if (this.applyingPose) return;
      const pose = this.getPose(),
        key = JSON.stringify(pose);
      if (key !== this.lastPose) {
        this.lastPose = key;
        this.props.onPose?.(pose);
        this.annotations?.invalidate();
      }
    };
    this.controls.addEventListener("change", this.controlsChanged);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8d9ca8, 1.45));
    const key = new THREE.DirectionalLight(0xfff7e7, 2.7);
    key.position.set(w * 0.4, 60, 20);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    Object.assign(key.shadow.camera, {
      left: -65,
      right: 65,
      top: 65,
      bottom: -65,
      near: 0.1,
      far: 160,
    });
    key.shadow.bias = -0.0005;
    key.shadow.normalBias = 0.06;
    key.shadow.radius = 3;
    this.scene.add(key);
    const fill = new THREE.DirectionalLight(0xe1ebff, 0.7);
    fill.position.set(-20, 25, -30);
    this.scene.add(fill);
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(240, 240),
      new THREE.ShadowMaterial({ opacity: 0.14 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.3;
    ground.receiveShadow = true;
    this.scene.add(ground);
    this.build(props.native, scene);
    this.scene.add(this.initialMarkers);
    this.outline.visible = false;
    this.outline.renderOrder = 20;
    this.scene.add(this.outline);
    this.hotspotMarker.visible = false;
    this.scene.add(this.hotspotMarker);
    this.registerAppearance();
    this.annotations = new SceneAnnotations(this);
    if (!props.geometryOnly && props.view) {
    // Fixed population: the first frame contains every person. The renderer
    // then adapts only the visible frame, without indexing a second full trace.
    const trace = props.view.trajectory;
    const playback = adaptTrajectory({ frames: [trace.frames[0]] });
    this.figures = createTrajectoryFigures(playback, props.figureCapacity);
    for (const k of [
      "torsoMesh",
      "headMesh",
      "leftLegMesh",
      "rightLegMesh",
      "leftArmMesh",
      "rightArmMesh",
    ])
      this.scene.add(this.figures[k]);
    }
    this.setupHeat();
    let down = [0, 0], transformingPointer = false;
    this.onDown = (e) => {
      down = [e.clientX, e.clientY];
      transformingPointer = !!this.transform?.axis;
    };
    this.onUp = (e) => {
      if (transformingPointer || this.props.panMode || e.button !== 0) return;
      if (Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
      const ray = this.pointerRay(e.clientX, e.clientY);
      const hit = this.pickObject(ray);
      const id = hit?.object.userData.objectId;
      if (this.props.heat && this.props.onHeatCell && id !== "stair" && !id?.startsWith("exit:")) {
        const s = this.displayScene;
        const planes = this.heatLayers.filter(l => l.mesh.visible && l.mesh.parent.visible);
        const cellHit = ray.intersectObjects(planes.map(l => l.mesh), false)[0];
        if (cellHit?.uv && (!hit || cellHit.distance < hit.distance)) {
          const i = this.heatLayers.findIndex(l => l.mesh === cellHit.object);
          const { w, d } = this.heatLayers[i];
          const { dx, dy, origin, nx, ny } = s.grid;
          const ix = Math.floor((cellHit.uv.x * w - origin[0]) / dx);
          const iy = s.building.floors[i].row + Math.floor((cellHit.uv.y * d - origin[1]) / dy);
          if (ix >= 0 && iy >= 0 && ix < nx && iy < ny) {
            this.props.onHeatCell(ix, iy);
            return;
          }
        }
      }
      if (hit) this.props.onSelect(hit.object.userData.objectId);
    };
    this.onMove = (e: PointerEvent) => {
      if (e.buttons) return;
      const hit = this.pickObject(this.pointerRay(e.clientX, e.clientY)),
        id = hit?.object.userData.objectId || "";
      if (id !== this.hovered) {
        this.hovered = id;
        this.applyAppearance();
        this.annotations.invalidate();
      }
      this.renderer.domElement.style.cursor = id ? "pointer" : "grab";
    };
    this.onLeave = () => {
      this.hovered = "";
      this.applyAppearance();
      this.annotations.invalidate();
    };
    this.renderer.domElement.addEventListener("pointerdown", this.onDown);
    this.renderer.domElement.addEventListener("pointerup", this.onUp);
    this.renderer.domElement.addEventListener("pointermove", this.onMove);
    this.renderer.domElement.addEventListener("pointerleave", this.onLeave);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(host);
    this.update(props);
    if (props.transformMode) this.setupTransform();
    this.resize();
    this.animate();
    (host as any).__studioScene = this;
  }
  setupHeat() {
    if (this.props.geometryOnly || !this.props.view || !this.props.native?.floors) return;
    const lut = this.heatLut;
    lut.fill(0);
    for (let i = 1; i < 256; i++) {
      const ratio = i / 255;
      const hex = densityHex(ratio * HEAT_DISPLAY_MAX);
      lut[i * 4] = (hex >> 16) & 255;
      lut[i * 4 + 1] = (hex >> 8) & 255;
      lut[i * 4 + 2] = hex & 255;
      lut[i * 4 + 3] = Math.round(Math.min(0.88, Math.pow(ratio, 0.65) * 0.9) * 255);
    }
    const ppm = 4;
    this.heatLayers = this.roots.map((root, index) => {
      const floor = this.props.native.floors[index];
      const [w, d] = floor.geometry.size;
      const width = Math.max(1, Math.round(w * ppm));
      const height = Math.max(1, Math.round(d * ppm));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d")!;
      const image = ctx.createImageData(width, height);
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.minFilter = THREE.LinearFilter;
      texture.magFilter = THREE.LinearFilter;
      texture.generateMipmaps = false;
      const material = new THREE.MeshBasicMaterial({
        map: texture,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d), material);
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(w / 2, 0.045, -d / 2);
      mesh.renderOrder = 2;
      mesh.visible = Boolean(this.props.heat);
      root.add(mesh);
      return {
        ctx, image, texture, material, mesh,
        field: new Float32Array(width * height),
        width, height, ppm, w, d,
      };
    });
  }
  renderHeat(agents: any[], s: any) {
    if (!this.heatLayers.length || !s?.building) return;
    const sigma = 0.55;
    const twoSigma2 = 2 * sigma * sigma;
    const norm = 1 / (Math.PI * twoSigma2);
    const cutoff = 9 * sigma * sigma;
    const floors = s.building.floors || [];
    const dy = s.grid?.dy || 0.5;
    for (const layer of this.heatLayers) layer.field.fill(0);
    for (const agent of agents) {
      const y = agent.position_m[1];
      const floorIndex = floorOf(y, s);
      if (floorIndex !== 0 && floorIndex !== 1) continue;
      const layer = this.heatLayers[floorIndex];
      const floor = floors[floorIndex];
      if (!layer || !floor) continue;
      const localX = agent.position_m[0];
      const localY = y - floor.row * dy;
      if (localY < 0 || localY > layer.d || localX < 0 || localX > layer.w) continue;
      const cx = localX * layer.ppm;
      const cy = (1 - localY / layer.d) * layer.height;
      const reach = Math.ceil(3 * sigma * layer.ppm);
      const minX = Math.max(0, Math.floor(cx) - reach);
      const maxX = Math.min(layer.width - 1, Math.floor(cx) + reach);
      const minY = Math.max(0, Math.floor(cy) - reach);
      const maxY = Math.min(layer.height - 1, Math.floor(cy) + reach);
      for (let py = minY; py <= maxY; py++) {
        const yMeters = layer.d * (1 - (py + 0.5) / layer.height);
        const ddy = yMeters - localY;
        const rowOffset = py * layer.width;
        for (let px = minX; px <= maxX; px++) {
          const dxMeters = (px + 0.5) / layer.ppm - localX;
          const r2 = dxMeters * dxMeters + ddy * ddy;
          if (r2 > cutoff) continue;
          layer.field[rowOffset + px] += norm * Math.exp(-r2 / twoSigma2);
        }
      }
    }
    const lut = this.heatLut;
    for (const layer of this.heatLayers) {
      const data = layer.image.data;
      const field = layer.field;
      for (let i = 0; i < field.length; i++) {
        const value = field[i];
        const offset = i * 4;
        if (value <= 0.012) {
          data[offset + 3] = 0;
          continue;
        }
        const lutOffset =
          Math.min(255, Math.round((value / HEAT_DISPLAY_MAX) * 255)) * 4;
        data[offset] = lut[lutOffset];
        data[offset + 1] = lut[lutOffset + 1];
        data[offset + 2] = lut[lutOffset + 2];
        data[offset + 3] = lut[lutOffset + 3];
      }
      layer.ctx.putImageData(layer.image, 0, 0);
      layer.texture.needsUpdate = true;
    }
  }
  isShown(obj: THREE.Object3D) {
    for (let p: any = obj; p; p = p.parent) if (!p.visible) return false;
    return true;
  }
  setupTransform() {
    this.scene.add(this.transformPivot);
    this.transform = new TransformControls(this.camera, this.renderer.domElement);
    this.transform.setSize(0.85);
    this.scene.add(this.transform.getHelper());
    this.transform.addEventListener("dragging-changed", (event: any) => {
      const active = event.value;
      this.transformActive = active;
      this.controls.enabled = !active;
      this.props.onInteraction?.(active);
      if (active) this.transformStart = { position: this.transformPivot.position.clone(), angle: this.transformPivot.rotation.y, id: this.props.selected, mode: this.props.transformMode || "translate" };
      else if (this.transformStart) {
        const start = this.transformStart;
        const change = start.mode === "rotate" ? { rotation: THREE.MathUtils.radToDeg(this.transformPivot.rotation.y - start.angle) } : { delta: [this.transformPivot.position.x - start.position.x, -(this.transformPivot.position.z - start.position.z)] };
        this.transformPivot.position.copy(start.position); this.transformPivot.rotation.y = start.angle; this.transformPivot.updateMatrixWorld(true);
        this.transformStart = null;
        if (change.delta ? Math.hypot(...change.delta) > 1e-5 : Math.abs(change.rotation) > 1e-5) this.props.onTransform?.(start.id, change);
      }
    });
    this.transform.addEventListener("objectChange", () => this.annotations.invalidate());
    this.syncTransform();
  }
  clearTransform() {
    this.transform?.detach();
    for (const item of this.transformParents) item.parent.attach(item.object);
    this.transformParents = [];
    this.transformPivot.position.set(0, 0, 0); this.transformPivot.rotation.set(0, 0, 0);
  }
  syncTransform() {
    if (!this.transform || this.transformActive) return;
    const p = this.props, stamp = `${p.selected}/${p.floor}/${p.dimension}/${p.transformMode}/${p.transformSnap}/${p.rotationSnap}/${!!p.onTransform}`;
    if (stamp === this.transformStamp) return;
    this.transformStamp = stamp;
    this.clearTransform();
    const object = p.selected.split(":"), fi = Number(object[1]), kind = object[0];
    const center = objectCenter(p.native, p.selected);
    if (!center || !p.onTransform || p.dimension !== "3d" || fi !== p.floor) return;
    const meshes = (this.objectGroups.get(p.selected) || []).filter((mesh) => {
      for (let parent = mesh.parent; parent && parent !== this.scene; parent = parent.parent) if (parent.userData.objectId === p.selected) return false;
      return this.isShown(mesh);
    });
    if (!meshes.length) return;
    const rotating = p.transformMode === "rotate";
    if (rotating && !["facility", "wall", "crowd"].includes(kind)) return;
    this.transformPivot.position.set(center[0], fi === 1 ? 3.55 : .05, -center[1]); this.transformPivot.updateMatrixWorld(true);
    for (const mesh of meshes) { this.transformParents.push({ object: mesh, parent: mesh.parent! }); this.transformPivot.attach(mesh); }
    this.transform.camera = this.camera;
    this.transform.setMode(rotating ? "rotate" : "translate");
    this.transform.showX = !rotating; this.transform.showY = rotating; this.transform.showZ = !rotating;
    if (kind === "exit") { const exit = p.native.floors[fi].exits.find((o) => o.id === object.slice(2).join(":")); this.transform.showX = ["N", "S"].includes(exit.side); this.transform.showZ = !this.transform.showX; }
    this.transform.setTranslationSnap(p.transformSnap || null); this.transform.setRotationSnap(p.rotationSnap === 0 ? null : THREE.MathUtils.degToRad(p.rotationSnap ?? 15));
    this.transform.attach(this.transformPivot);
  }
  pointShown(object: any, point: THREE.Vector3) {
    const materials = Array.isArray(object.material)
      ? object.material
      : [object.material];
    return (
      this.isShown(object) &&
      materials.every(
        (m) =>
          !(m?.clippingPlanes || []).some((p) => p.distanceToPoint(point) < 0),
      )
    );
  }
  pointerRay(x: number, y: number) {
    const rect = this.renderer.domElement.getBoundingClientRect(),
      ray = new THREE.Raycaster();
    ray.setFromCamera(
      new THREE.Vector2(
        ((x - rect.left) / rect.width) * 2 - 1,
        (-(y - rect.top) / rect.height) * 2 + 1,
      ),
      this.camera,
    );
    return ray;
  }
  pickObject(ray: THREE.Raycaster) {
    return ray
      .intersectObjects(this.pickables, false)
      .find((h) => this.pointShown(h.object, h.point));
  }
  tag(mesh: THREE.Object3D, id: string) {
    mesh.userData.objectId = id;
    this.pickables.push(mesh);
    this.objectGroups.set(id, [...(this.objectGroups.get(id) || []), mesh]);
    return mesh;
  }
  box(
    parent: THREE.Object3D,
    sx: number,
    sy: number,
    sz: number,
    x: number,
    y: number,
    z: number,
    color: number,
    id?: string,
  ) {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(sx, sy, sz),
      new THREE.MeshStandardMaterial({ color, roughness: 0.85 }),
    );
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    if (id) this.tag(mesh, id);
    return mesh;
  }
  edge(mesh: THREE.Mesh, color = palette.wallEdge) {
    const line = new THREE.LineSegments(
      new THREE.EdgesGeometry(mesh.geometry),
      new THREE.LineBasicMaterial({
        color,
        transparent: true,
        opacity: 0.66,
        depthWrite: false,
      }),
    );
    mesh.add(line);
    return line;
  }
  build(native: any, derived: any) {
    native.floors.forEach((floor: any, fi: number) => {
      const root = new THREE.Group();
      root.userData.floor = fi;
      this.roots.push(root);
      this.scene.add(root);
      const [w, d] = floor.geometry.size;
      const slab = floorSlab(
        slabGeometry(floor.geometry, fi === 1 ? native.stair : null, derived),
        new THREE.MeshStandardMaterial({
          color: fi ? palette.upperFloor : palette.floor,
          roughness: 0.94,
        }),
      );
      slab.userData.floorSlab = true;
      slab.position.set(w / 2, -0.16, -d / 2);
      slab.receiveShadow = true;
      slab.castShadow = true;
      root.add(slab);
      this.tag(slab, `floor:${fi}`);
      const plan = floor.meta.floorplan, meshData = planMesh(plan, [w, d]);
      if (meshData) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.Float32BufferAttribute(meshData.positions, 3));
        geometry.setAttribute("uv", new THREE.Float32BufferAttribute(meshData.uv, 2));
        geometry.setIndex(meshData.indices); geometry.computeVertexNormals();
        const texture = new THREE.TextureLoader().load(plan.data_url, (loaded) => { if (this.disposed) loaded.dispose(); });
        texture.colorSpace = THREE.SRGBColorSpace;
        const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, opacity: this.props.floorplanOpacity ?? .65, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
        const image = new THREE.Mesh(geometry, material); image.userData.floorplan = true; image.renderOrder = 1; root.add(image);
      }
      const edges = new THREE.LineSegments(
        new THREE.EdgesGeometry(slab.geometry),
        new THREE.LineBasicMaterial({ color: palette.fascia }),
      );
      edges.position.copy(slab.position);
      root.add(edges);
      const grid = new THREE.GridHelper(
        Math.max(w, d),
        Math.round(Math.max(w, d) / 2),
        0xaebbc2,
        0xd4dbdd,
      );
      grid.position.set(w / 2, 0.004, -d / 2);
      grid.userData.grid = true;
      root.add(grid);
      for (const wall of floor.geometry.walls || []) {
        const [ax, ay] = wall.a,
          [bx, by] = wall.b;
        const length = Math.hypot(bx - ax, by - ay),
          height = 1.35;
        const mesh = this.box(
          root,
          length,
          height,
          0.16,
          (ax + bx) / 2,
          height / 2,
          -(ay + by) / 2,
          palette.wall,
          `wall:${fi}:${wall.id}`,
        );
        mesh.rotation.y = Math.atan2(by - ay, bx - ax);
        mesh.userData.wall = true;
        const line = new THREE.LineSegments(
          new THREE.EdgesGeometry(mesh.geometry),
          new THREE.LineBasicMaterial({
            color: palette.wallEdge,
            transparent: true,
            opacity: 0.65,
          }),
        );
        mesh.add(line);
      }
      // The original floor boundary and door gaps are retained; no invented atrium or shop partitions.
      const exits = fi === 0 ? floor.exits : [];
      for (const side of ["N", "S", "E", "W"]) {
        const length = side === "N" || side === "S" ? w : d;
        const gaps = exits
          .filter((e) => e.side === side)
          .map((e) => [e.offset, e.offset + e.width])
          .sort((a, b) => a[0] - b[0]);
        let cursor = 0;
        for (const [a, b] of [...gaps, [length, length]]) {
          if (a > cursor) {
            const horizontal = side === "N" || side === "S";
            this.box(
              root,
              horizontal ? a - cursor : 0.16,
              1.1,
              horizontal ? 0.16 : a - cursor,
              horizontal ? (cursor + a) / 2 : side === "E" ? w : 0,
              0.55,
              horizontal ? (side === "N" ? -d : 0) : -(cursor + a) / 2,
              palette.wall,
              `floor:${fi}`,
            );
          }
          cursor = Math.max(cursor, b);
        }
      }
      for (const obj of floor.geometry.facilities || []) {
        const height = obj.kind === "bench" ? 0.48 : obj.kind === "equipment" ? 1.65 : 0.85;
        const m = this.box(
          root,
          obj.length,
          height,
          obj.width,
          obj.center[0],
          height / 2,
          -obj.center[1],
          obj.kind === "bench"
            ? palette.bench
            : obj.kind === "info"
              ? palette.counterBase
              : palette.kiosk,
          `facility:${fi}:${obj.id}`,
        );
        m.rotation.y = ((obj.rotation_deg || 0) * Math.PI) / 180;
        this.edge(m, 0x89979d);
        const top = new THREE.Mesh(
          new THREE.BoxGeometry(obj.length, 0.065, obj.width),
          new THREE.MeshStandardMaterial({
            color: obj.kind === "bench" ? palette.bench : palette.counter,
            roughness: 0.72,
          }),
        );
        top.position.y = height / 2 - 0.035;
        m.add(top);
        this.tag(top, `facility:${fi}:${obj.id}`);
        // Schematic details stay within the source footprint and never add collision geometry.
        const detail = (length: number, high: number, width: number, x: number, y: number, z: number, color: number) => this.box(m, length, high, width, x, y, z, color, `facility:${fi}:${obj.id}`);
        if (obj.kind === "kiosk") {
          for (const x of [-.43, .43]) for (const z of [-.4, .4]) detail(Math.min(.08, obj.length * .08), 1.25, Math.min(.08, obj.width * .08), x * obj.length, height / 2 + .625, z * obj.width, palette.metal);
          detail(obj.length, .12, obj.width, 0, height / 2 + 1.25, 0, palette.kiosk);
        } else if (obj.kind === "exhibit") {
          detail(obj.length * .55, .3, obj.width * .55, 0, height / 2 + .15, 0, palette.wall);
        } else if (obj.kind === "equipment") {
          for (const x of [-.06, .06]) detail(Math.min(.025, obj.length * .03), .2, .02, x * obj.length, .1, -obj.width / 2 + .012, palette.metal);
          detail(.025, height * .92, .015, 0, 0, -obj.width / 2 + .012, palette.metal);
        } else if (obj.kind === "info") {
          detail(obj.length * .22, .23, obj.width * .18, 0, height / 2 + .115, -obj.width * .2, palette.metal);
        }
        if (obj.kind === "bench") {
          detail(obj.length * .94, .35, obj.width * .12, 0, height / 2 + .175, obj.width * .4, palette.bench);
          for (const z of [-obj.width / 4, obj.width / 4]) {
            const seam = new THREE.Line(
              new THREE.BufferGeometry().setFromPoints([
                new THREE.Vector3(-obj.length / 2, height / 2 + 0.001, z),
                new THREE.Vector3(obj.length / 2, height / 2 + 0.001, z),
              ]),
              new THREE.LineBasicMaterial({ color: 0x607988 }),
            );
            m.add(seam);
          }
        }
      }
      for (const obj of floor.geometry.obstacles || []) {
        const height = /柱/.test(obj.name || "") ? 2.2 : 1.1;
        const obstacle = this.box(
          root,
          obj.w,
          height,
          obj.h,
          obj.x + obj.w / 2,
          height / 2,
          -obj.y - obj.h / 2,
          palette.column,
          `obstacle:${fi}:${obj.id}`,
        );
        this.edge(obstacle, 0x8595a1);
      }
      for (const obj of exits) {
        const horizontal = ["N", "S"].includes(obj.side),
          center = obj.offset + obj.width / 2;
        const x = horizontal ? center : obj.side === "E" ? w : 0,
          z = horizontal ? (obj.side === "N" ? -d : 0) : -center;
        const gate = this.box(
          root,
          horizontal ? obj.width : 0.25,
          0.065,
          horizontal ? 0.25 : obj.width,
          x,
          0.06,
          z,
          palette.exit,
          `exit:${fi}:${obj.id}`,
        );
        gate.userData.exit = true;
        // Exit frames are display markers on the existing opening boundary.
        for (const sign of [-1, 1])
          this.box(
            root,
            0.07,
            1.5,
            0.07,
            x + (horizontal ? sign * (obj.width / 2 + 0.035) : 0),
            0.75,
            z + (horizontal ? 0 : sign * (obj.width / 2 + 0.035)),
            palette.exit,
            `exit:${fi}:${obj.id}`,
          );
        this.box(
          root,
          horizontal ? obj.width + 0.14 : 0.07,
          0.08,
          horizontal ? 0.07 : obj.width + 0.14,
          x,
          1.5,
          z,
          palette.exit,
          `exit:${fi}:${obj.id}`,
        );
      }
      for (const obj of floor.geometry.passages || []) {
        const horizontal = obj.direction === "x",
          sx = horizontal ? obj.length : obj.width,
          sz = horizontal ? obj.width : obj.length;
        const mesh = new THREE.Mesh(
          new THREE.BoxGeometry(sx, 0.03, sz),
          new THREE.MeshBasicMaterial({
            color: 0x8195a4,
            transparent: true,
            opacity: 0.08,
            depthWrite: false,
          }),
        );
        mesh.position.set(obj.center[0], 0.02, -obj.center[1]);
        root.add(mesh);
        this.tag(mesh, `passage:${fi}:${obj.id}`);
        const blocked = (obj.envelope_width - obj.width) / 2;
        if (blocked > 0)
          for (const sign of [-1, 1]) {
            this.box(
              root,
              horizontal ? obj.length : blocked,
              0.7,
              horizontal ? blocked : obj.length,
              obj.center[0] +
                (horizontal ? 0 : (sign * (obj.width + blocked)) / 2),
              0.35,
              -obj.center[1] +
                (horizontal ? (sign * (obj.width + blocked)) / 2 : 0),
              palette.passage,
              `passage:${fi}:${obj.id}`,
            );
          }
      }
      for (const zone of floor.crowd?.zones || []) {
        const points = zone.polygon.map(([x, y]) => new THREE.Vector2(x, y));
        const area = new THREE.Mesh(
          new THREE.ShapeGeometry(new THREE.Shape(points)),
          new THREE.MeshBasicMaterial({
            color: 0x9db8dd,
            transparent: true,
            opacity: this.props.geometryOnly ? 0.1 : 0.025,
            depthWrite: false,
            side: THREE.DoubleSide,
          }),
        );
        area.rotation.x = -Math.PI / 2;
        area.position.y = 0.025;
        root.add(area);
        this.tag(area, `crowd:${fi}:${zone.id}`);
        if (this.props.geometryOnly) {
          const outline = new THREE.Line(new THREE.BufferGeometry().setFromPoints([...zone.polygon, zone.polygon[0]].map(([x, y]) => new THREE.Vector3(x, .04, -y))), new THREE.LineDashedMaterial({ color: 0x819fc4, dashSize: .25, gapSize: .15, depthWrite: false }));
          outline.computeLineDistances(); root.add(outline);
        }
      }
    });
    this.scene.add(this.stairRoot);
    this.buildStair();
  }
  buildStair() {
    const original = this.displayScene.building.stair,
      s = { ...original, ...this.props.native.stair },
      height =
        this.displayScene.building.floors[1].height_m +
        (this.props.exploded && this.props.floor === -1 ? 5 : 0);
    const draftWidth = s.width_m !== original.width_m;
    const steps = Math.ceil(3.5 / 0.18),
      width = draftWidth ? s.width_m : s.right_m - s.left_m,
      depth = (s.upper_y_m - s.lower_y_m) / steps;
    s.left_m = s.x_m - width / 2;
    for (let i = 0; i < steps; i++) {
      const ratio = (i + 0.5) / steps;
      this.box(
        this.stairRoot,
        width,
        0.15,
        Math.abs(depth) + 0.03,
        s.x_m,
        height * ratio - 0.08,
        -THREE.MathUtils.lerp(s.lower_y_m, s.upper_y_m, ratio),
        palette.stair,
        "stair",
      );
      const tread = this.stairRoot.children[i] as THREE.Mesh;
      const z = -(
        THREE.MathUtils.lerp(s.lower_y_m, s.upper_y_m, ratio) -
        Math.abs(depth) / 2
      );
      const nosing = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(s.x_m - width / 2, height * ratio + 0.001, z),
          new THREE.Vector3(s.x_m + width / 2, height * ratio + 0.001, z),
        ]),
        new THREE.LineBasicMaterial({ color: palette.stairNosing }),
      );
      // Add the stripe to the tread so the first children remain actual treads.
      nosing.geometry.translate(
        -tread.position.x,
        -tread.position.y,
        -tread.position.z,
      );
      tread.add(nosing);
    }
    const curve = new THREE.LineCurve3(
      new THREE.Vector3(s.left_m, 0.95, -s.lower_y_m),
      new THREE.Vector3(s.left_m, height + 0.95, -s.upper_y_m),
    );
    for (const side of [0, width]) {
      const mesh = new THREE.Mesh(
        new THREE.TubeGeometry(curve, 1, 0.035, 6, false),
        new THREE.MeshStandardMaterial({
          color: palette.metal,
          roughness: 0.4,
          metalness: 0.35,
        }),
      );
      mesh.position.x = side;
      this.stairRoot.add(mesh);
      this.tag(mesh, "stair");
    }
    for (const step of [0, 5, 10, 15, steps - 1])
      for (const side of [-1, 1]) {
        const t = (step + 0.5) / steps;
        this.box(
          this.stairRoot,
          0.045,
          0.9,
          0.045,
          s.x_m + (side * width) / 2,
          height * t + 0.45,
          -THREE.MathUtils.lerp(s.lower_y_m, s.upper_y_m, t),
          palette.metal,
          "stair",
        );
      }
  }
  getPose(): Pose {
    return {
      position: this.camera.position.toArray(),
      target: this.controls.target.toArray(),
    };
  }
  registerAppearance() {
    for (const mesh of this.pickables as any[]) {
      const id = mesh.userData.objectId;
      for (const material of Array.isArray(mesh.material)
        ? mesh.material
        : [mesh.material])
        if (material?.color && !this.appearances.has(material))
          this.appearances.set(material, {
            base: material.color.clone(),
            id,
            kind: id.split(":")[0],
          });
    }
    this.appearanceStamp = "";
  }
  clearHighlight() {
    for (const child of [...this.outline.children]) {
      this.outline.remove(child);
      this.disposeObject(child);
    }
  }
  applyAppearance() {
    const p = this.props,
      stamp = `${p.selected}/${this.hovered}/${p.heat}/${p.floor}/${p.exploded}/${p.cutaway}/${p.editing}/${this.appearances.size}`;
    if (this.appearanceStamp === stamp) return;
    this.appearanceStamp = stamp;
    const neutral = new THREE.Color(palette.analysisBase),
      blue = new THREE.Color(palette.selection);
    for (const [material, style] of this.appearances) {
      const m = material as THREE.MeshStandardMaterial;
      m.color.copy(style.base);
      if (p.heat) m.color.lerp(neutral, style.kind === "exit" ? 0.5 : 0.82);
      if (style.id === p.selected)
        m.color.lerp(blue, style.kind === "floor" ? 0.07 : 0.28);
      else if (style.id === this.hovered)
        m.color.lerp(blue, style.kind === "floor" ? 0.035 : 0.12);
    }
    this.clearHighlight();
    this.scene.updateMatrixWorld(true);
    const selected = this.objectGroups.get(p.selected) || [];
    for (const mesh of selected as THREE.Mesh[]) {
      if (!this.isShown(mesh)) continue;
      const geometry = new THREE.EdgesGeometry(mesh.geometry).applyMatrix4(
        mesh.matrixWorld,
      );
      const source = Array.isArray(mesh.material)
        ? mesh.material[0]
        : mesh.material;
      const line = new THREE.LineSegments(
        geometry,
        new THREE.LineBasicMaterial({
          color: palette.selection,
          transparent: true,
          opacity: 0.85,
          depthWrite: false,
          clippingPlanes: source.clippingPlanes,
        }),
      );
      line.renderOrder = 3;
      this.outline.add(line);
    }
    this.outline.visible = this.outline.children.length > 0;
    if (p.editing && p.selected.startsWith("facility:") && selected.some((m) => this.isShown(m))) {
      const [, floorText, ...id] = p.selected.split(":"), fi = Number(floorText);
      const facility = p.native.floors[fi].geometry.facilities.find((f) => f.id === id.join(":"));
      if (facility?.movable && facility.allowed_region?.length >= 3) {
        const root = this.roots[fi], first = selected[0] as THREE.Mesh;
        const material = Array.isArray(first.material) ? first.material[0] : first.material;
        const points = [...facility.allowed_region, facility.allowed_region[0]].map(([x, y]) => root.localToWorld(new THREE.Vector3(x, 0.05, -y)));
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineDashedMaterial({ color: palette.selection, dashSize: 0.3, gapSize: 0.18, depthWrite: false, clippingPlanes: material.clippingPlanes }));
        line.computeLineDistances();
        line.userData.editingRegion = true;
        this.outline.add(line);
      }
    }
    if (p.selected === "stair" && this.stairRoot.visible) {
      const s = p.native.stair,
        x0 = s.x_m - s.width_m / 2,
        x1 = s.x_m + s.width_m / 2,
        z = -s.lower_y_m + 0.65,
        y = 0.16;
      const points = [
        new THREE.Vector3(x0, y, z),
        new THREE.Vector3(x1, y, z),
        new THREE.Vector3(x0, y, z - 0.18),
        new THREE.Vector3(x0, y, z + 0.18),
        new THREE.Vector3(x1, y, z - 0.18),
        new THREE.Vector3(x1, y, z + 0.18),
      ];
      this.outline.add(
        new THREE.LineSegments(
          new THREE.BufferGeometry().setFromPoints(points),
          new THREE.LineBasicMaterial({
            color: palette.selection,
            depthWrite: false,
          }),
        ),
      );
    }
  }
  focusObject() {
    const meshes = this.objectGroups.get(this.props.selected) || [],
      bounds = new THREE.Box3();
    this.scene.updateMatrixWorld(true);
    for (const mesh of meshes)
      if (this.isShown(mesh)) bounds.expandByObject(mesh);
    if (bounds.isEmpty()) return;
    const center = bounds.getCenter(new THREE.Vector3()),
      size = bounds.getSize(new THREE.Vector3());
    if (this.props.dimension === "2d") {
      this.ortho.zoom = Math.min(
        4,
        Math.max(1, 38 / Math.max(size.x, size.z, 1)),
      );
      this.ortho.updateProjectionMatrix();
      this.setPose({
        position: [center.x, 100, center.z + 0.001],
        target: center.toArray(),
      });
    } else {
      const direction = this.camera.position
          .clone()
          .sub(this.controls.target)
          .normalize(),
        distance = Math.max(13, Math.max(size.x, size.y, size.z) * 2.1);
      this.setPose({
        position: center
          .clone()
          .add(direction.multiplyScalar(distance))
          .toArray(),
        target: center.toArray(),
      });
    }
    this.props.onPose?.(this.getPose());
    this.annotations.invalidate();
  }
  displayPoint(x: number, y: number, lift = 0) {
    const s = this.props.view.scene, f = floorOf(y, s), v = this.projection.point(x, y, lift);
    if (this.props.exploded && this.props.floor === -1) {
      if (f === 1) v[1] += 5;
      else if (f === 2) v[1] += 5 * ((y - s.building.stair.row * s.grid.dy) / (s.building.stair.rows * s.grid.dy));
    }
    return v;
  }
  updateHotspot() {
    const p = this.props, item = p.hotspot;
    this.hotspotMarker.visible = !!item && (item.floor === -1 || p.floor === -1 || p.floor === item.floor);
    const stamp = `${item?.id}/${p.floor}/${p.exploded}`;
    if (stamp === this.hotspotStamp) return;
    this.hotspotStamp = stamp;
    for (const child of [...this.hotspotMarker.children]) { this.hotspotMarker.remove(child); this.disposeObject(child); }
    if (!item) return;
    const grid = p.view.scene.grid, cx = grid.origin[0] + (item.ix + 0.5) * grid.dx, cy = grid.origin[1] + (item.iy + 0.5) * grid.dy;
    const points = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([x, y]) => new THREE.Vector3(...this.displayPoint(cx + x * grid.dx, cy + y * grid.dy, 0.12)));
    this.hotspotMarker.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: palette.selection, depthWrite: false })));
    const cross = [[-0.16, 0], [0.16, 0], [0, -0.16], [0, 0.16]].map(([x, y]) => new THREE.Vector3(...this.displayPoint(cx + x * grid.dx, cy + y * grid.dy, 0.13)));
    this.hotspotMarker.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(cross), new THREE.LineBasicMaterial({ color: palette.selection, depthWrite: false })));
  }
  focusHotspot() {
    const item = this.props.hotspot;
    if (!item) return;
    const center = new THREE.Vector3(...this.displayPoint(item.x, item.y, 0.1));
    if (this.props.dimension === "2d") {
      this.ortho.zoom = 6; this.ortho.updateProjectionMatrix();
      this.setPose({ position: [center.x, 100, center.z + 0.001], target: center.toArray() });
    } else {
      const direction = this.camera.position.clone().sub(this.controls.target).normalize();
      this.setPose({ position: center.clone().add(direction.multiplyScalar(13)).toArray(), target: center.toArray() });
    }
    this.props.onPose?.(this.getPose()); this.annotations.invalidate();
  }
  setPose(pose: Pose) {
    this.applyingPose = true;
    this.camera.position.fromArray(pose.position);
    this.controls.target.fromArray(pose.target);
    this.controls.update();
    this.lastPose = JSON.stringify(this.getPose());
    this.applyingPose = false;
  }
  resize() {
    const w = this.host.clientWidth,
      h = this.host.clientHeight;
    if (!w || !h) return;
    this.perspective.aspect = w / h;
    this.perspective.zoom = Math.min(1.2, Math.max(0.45, (w / h) * 1.02));
    this.perspective.updateProjectionMatrix();
    const extent = 31;
    this.ortho.left = (-extent * w) / h;
    this.ortho.right = (extent * w) / h;
    this.ortho.top = extent;
    this.ortho.bottom = -extent;
    this.ortho.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.annotations?.invalidate();
  }
  update(props: Props) {
    const previous = this.props;
    this.props = props;
    this.controls.mouseButtons.LEFT = props.panMode ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    this.controls.touches.ONE = props.panMode ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
    if (previous.initialPopulation !== props.initialPopulation || previous.floor !== props.floor || previous.exploded !== props.exploded || !this.initialMarkers.userData.ready) {
      for (const child of [...this.initialMarkers.children]) { this.initialMarkers.remove(child); this.disposeObject(child); }
      this.initialMarkers.userData.ready = true;
      for (const f of props.initialPopulation?.floors || []) {
        if (props.floor !== -1 && props.floor !== f.floor_index) continue;
        const height = this.displayScene.building.floors[f.floor_index].height_m + (f.floor_index === 1 && props.exploded && props.floor === -1 ? 5 : 0);
        const material = new THREE.MeshBasicMaterial({ color: 0x245dcc });
        const mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(props.initialPopulation.model_spacing_m / 2, 10, 8), material, f.agents.length);
        const matrix = new THREE.Matrix4();
        f.agents.forEach((agent, index) => { matrix.makeTranslation(agent.position_m[0], height + .18, -agent.position_m[1]); mesh.setMatrixAt(index, matrix); });
        mesh.userData.initialCount = f.agents.length;
        mesh.instanceMatrix.needsUpdate = true;
        this.initialMarkers.add(mesh);
      }
    }
    if (
      previous.dimension !== props.dimension ||
      (props.dimension === "2d" && previous.floor !== props.floor)
    ) {
      this.camera = props.dimension === "2d" ? this.ortho : this.perspective;
      this.controls.object = this.camera;
      this.controls.enableRotate = props.dimension !== "2d";
      const [w, d] = props.native.floors[0].geometry.size;
      if (props.dimension === "2d") {
        this.controls.target.set(w / 2, props.floor === 1 ? 3.5 : 0, -d / 2);
        this.camera.position.set(w / 2, 100, -d / 2 + 0.001);
      }
      this.controls.update();
      this.resize();
    }
    if (
      previous.exploded !== props.exploded ||
      previous.floor !== props.floor
    ) {
      const doomed = [...this.stairRoot.children];
      for (const obj of doomed) this.stairRoot.remove(obj);
      this.pickables = this.pickables.filter((o) => !doomed.includes(o));
      this.objectGroups.delete("stair");
      for (const obj of doomed) this.disposeObject(obj);
      this.buildStair();
      this.registerAppearance();
      this.lastHeat = -1;
    }
    const clip =
      props.cutaway && props.floor === -1
        ? [
            new THREE.Plane(
              new THREE.Vector3(0, 0, -1),
              -props.native.stair.upper_y_m + 0.25,
            ),
          ]
        : [];
    this.roots.forEach((root, i) => {
      root.position.y =
        this.displayScene.building.floors[i].height_m +
        (i === 1 && props.exploded && props.floor === -1 ? 5 : 0);
      root.visible = props.floor === -1 || props.floor === i;
      root.traverse((o: any) => {
        if (o.userData.floorplan) { o.visible = props.showFloorplan ?? !!props.geometryOnly; o.material.opacity = props.floorplanOpacity ?? .65; }
        if (o.userData.grid) o.visible = props.grid;
        if (o.userData.wall) o.scale.y = props.cutaway ? 0.75 : 1;
        for (const material of Array.isArray(o.material)
          ? o.material
          : o.material
            ? [o.material]
            : []) {
          material.clippingPlanes = i === 1 ? clip : [];
          material.clipShadows = true;
        }
      });
    });
    this.stairRoot.visible = props.floor === -1 || props.selected === "stair";
    this.applyAppearance();
    if (
      previous.selected !== props.selected ||
      previous.heat !== props.heat ||
      previous.labels !== props.labels ||
      previous.legend !== props.legend ||
      previous.floor !== props.floor ||
      previous.exploded !== props.exploded ||
      previous.cutaway !== props.cutaway
    )
      this.annotations.invalidate();
    if (
      previous.dimension === props.dimension &&
      props.pose &&
      JSON.stringify(props.pose) !== JSON.stringify(this.getPose())
    )
      this.setPose(props.pose);
    for (const layer of this.heatLayers) layer.mesh.visible = props.heat;
    this.updateHotspot();
    this.syncTransform();
  }
  updateTime() {
    if (this.props.geometryOnly || !this.props.view) return;
    const p = this.props,
      raw = p.view.trajectory,
      s = p.view.scene;
    // Reuse B's identity-based figure updates but use sample-and-hold positions.
    // Exact exit events hide people between saved frames; no interpolated path is invented.
    const projection = {
      point: (x, y) => this.displayPoint(x, y),
    };
    let index = 0;
    while (
      index + 1 < raw.frames.length &&
      raw.frames[index + 1].time_s <= p.time
    )
      index++;
    const sample = raw.frames[index],
      exited = new Set(
        raw.exit_events
          .filter((e) => e.time_s <= p.time)
          .map((e) => e.agent_id),
      );
    const visibleAgents = sample.agents
      .filter(
        (a) =>
          !exited.has(a.agent_id) &&
          (p.floor === -1 ||
            floorOf(a.position_m[1], s) === p.floor ||
            floorOf(a.position_m[1], s) === 2),
      )
      .map((a) => ({
        id: a.agent_id,
        x: a.position_m[0],
        y: a.position_m[1],
        vx: a.velocity_mps[0],
        vy: a.velocity_mps[1],
      }));
    // Single saved frame deliberately disables cross-frame linear interpolation.
    this.figures.frames = [{ timeS: sample.time_s, agents: visibleAgents }];
    this.figures.idIndexPerFrame = [new Map(visibleAgents.map((a, i) => [a.id, i]))];
    updateTrajectoryFigures(this.figures, p.time, projection);
    for (const k of [
      "torsoMesh",
      "headMesh",
      "leftLegMesh",
      "rightLegMesh",
      "leftArmMesh",
      "rightArmMesh",
    ])
      this.figures[k].visible = p.people;
    if (p.heat) {
      // The live workspace reuses one stable trajectory object and replaces its
      // single frame in place, so include sample time in the cache stamp.
      const stamp = index * 1000000 + Math.round(sample.time_s * 1000) + exited.size / (raw.frames[0].agents.length + 1);
      if (stamp !== this.lastHeat) {
        this.lastHeat = stamp;
        const activeAgents = sample.agents.filter((a) => !exited.has(a.agent_id));
        // The analysis uses saved-frame grid occupancy, independent of visual diffusion.
        this.savedCells.clear();
        const { origin, dx, dy, nx } = s.grid;
        for (const { position_m: [x, y] } of sample.agents) {
          this.savedCells.add(Math.floor((y - origin[1]) / dy) * nx + Math.floor((x - origin[0]) / dx));
        }
        this.renderHeat(activeAgents, s);
      }
    }
  }
  animate = () => {
    if (this.disposed) return;
    this.controls.update();
    this.updateTime();
    this.renderer.render(this.scene, this.camera);
    this.annotations.update();
    this.frame = requestAnimationFrame(this.animate);
  };
  disposeObject(obj: any) {
    obj.traverse?.((o: any) => {
      o.geometry?.dispose();
      for (const m of Array.isArray(o.material)
        ? o.material
        : o.material
          ? [o.material]
          : []) {
        this.appearances.delete(m);
        if (o.userData.floorplan) m.map?.dispose();
        m.dispose();
      }
    });
  }
  dispose() {
    this.clearTransform();
    this.transform?.dispose();
    this.disposed = true;
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    this.controls.dispose();
    this.annotations.dispose();
    this.renderer.domElement.removeEventListener("pointermove", this.onMove);
    this.renderer.domElement.removeEventListener("pointerleave", this.onLeave);
    for (const layer of this.heatLayers) layer.texture.dispose();
    this.disposeObject(this.scene);
    this.renderer.dispose();
    this.renderer.domElement.remove();
    delete (this.host as any).__studioScene;
  }
}
export default function SceneView(props: Props) {
  const host = useRef<HTMLDivElement>(null),
    engine = useRef<StudioScene>(undefined),
    previousPose = useRef<Pose>(undefined),
    previousDimension = useRef<string>(undefined);
  useEffect(() => {
    const scene = new StudioScene(host.current!, {
      ...props,
      pose:
        props.pose ||
        (previousDimension.current === props.dimension
          ? previousPose.current
          : undefined),
    });
    engine.current = scene;
    return () => {
      previousPose.current = scene.getPose();
      previousDimension.current = scene.props.dimension;
      scene.dispose();
    };
  }, [props.view?.trajectory, props.native, props.geometryOnly]);
  useEffect(() => {
    engine.current?.update(props);
  }, [props]);
  useEffect(() => {
    if (engine.current && props.reset) {
      const [w, d] = props.native.floors[0].geometry.size;
      const distance =
        (Math.hypot(w, d, 9) / 2 / Math.sin((19 * Math.PI) / 180)) * 1.06;
      const position = new THREE.Vector3(0.8, 0.9, 1)
        .normalize()
        .multiplyScalar(distance)
        .add(new THREE.Vector3(w / 2, 3, -d / 2))
        .toArray();
      if (props.dimension === "2d") {
        engine.current.ortho.zoom = 1;
        engine.current.ortho.updateProjectionMatrix();
        engine.current.setPose({
          position: [w / 2, 100, -d / 2 + 0.001],
          target: [w / 2, props.floor === 1 ? 3.5 : 0, -d / 2],
        });
      } else engine.current.setPose({ position, target: [w / 2, 2.5, -d / 2] });
      // Keep the shared pose in sync, so the next mode update cannot restore
      // the old close-up after the user explicitly chose fit-to-scene.
      props.onPose?.(engine.current.getPose());
    }
  }, [props.reset]);
  useEffect(() => {
    if (props.focus) engine.current?.focusObject();
  }, [props.focus]);
  useEffect(() => {
    if (props.hotspot && props.hotspotFocus) engine.current?.focusHotspot();
  }, [props.hotspotFocus]);
  return <div ref={host} className="scene-host" data-view={props.label} />;
}
