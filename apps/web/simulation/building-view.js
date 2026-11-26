import * as THREE from "three";
import { OrbitControls } from "/simulation/lib/OrbitControls.js";
import { GLTFLoader } from "/simulation/lib/loaders/GLTFLoader.js";

export const UP = 0x73e6c7;
export const DOWN = 0xffb66e;
export const MODEL_LIMIT = 5 * 1024 * 1024;
export const HEAT_DENSITY = 1.5;

const material = color => new THREE.MeshLambertMaterial({color});
const scratch = new THREE.Object3D();
const color = new THREE.Color();
const radians = THREE.MathUtils.degToRad;

function outline(bounds, height) {
    const [x0, z0, x1, z1] = bounds;
    return [[x0, z0], [x1, z0], [x1, z1], [x0, z1]].map(([x, z]) => new THREE.Vector3(x, height, z));
}

function shapeOf(bounds, opening) {
    const [x0, z0, x1, z1] = bounds;
    const surface = new THREE.Shape();
    surface.moveTo(x0, -z0);
    surface.lineTo(x0, -z1);
    surface.lineTo(x1, -z1);
    surface.lineTo(x1, -z0);
    surface.closePath();
    if (opening) {
        const [a, b, c, d] = opening;
        const hole = new THREE.Path();
        hole.moveTo(a, -b);
        hole.lineTo(c, -b);
        hole.lineTo(c, -d);
        hole.lineTo(a, -d);
        hole.closePath();
        surface.holes.push(hole);
    }
    return surface;
}

function gridPoints(bounds, y, hole) {
    const [x0, z0, x1, z1] = bounds;
    const points = [];
    const add = (a, b, c, d) => points.push(new THREE.Vector3(a, y, b), new THREE.Vector3(c, y, d));
    for (let x = Math.ceil(x0 / 2) * 2; x < x1; x += 2) {
        if (hole && x > hole[0] && x < hole[2]) {
            add(x, z0, x, hole[1]);
            add(x, hole[3], x, z1);
        } else add(x, z0, x, z1);
    }
    for (let z = Math.ceil(z0 / 2) * 2; z < z1; z += 2) {
        if (hole && z > hole[1] && z < hole[3]) {
            add(x0, z, hole[0], z);
            add(hole[2], z, x1, z);
        } else add(x0, z, x1, z);
    }
    return points;
}

function centerFootprint(item) {
    const [width, depth] = item.footprint || [item.w, item.d];
    const c = Math.abs(Math.cos(radians(item.yaw))), s = Math.abs(Math.sin(radians(item.yaw)));
    const x = (width * c + depth * s) / 2, z = (width * s + depth * c) / 2;
    return [-x, -z, x, z];
}

function embeddedGLB(buffer) {
    if (buffer.byteLength < 20 || buffer.byteLength > MODEL_LIMIT) throw new Error("请选择不超过 5 MB 的 GLB 文件");
    const view = new DataView(buffer);
    const length = view.getUint32(12, true);
    if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2
        || view.getUint32(8, true) !== buffer.byteLength || view.getUint32(16, true) !== 0x4e4f534a
        || length + 20 > buffer.byteLength) throw new Error("GLB 文件格式无效");
    const data = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, length)));
    const resources = [...(data.buffers ?? []), ...(data.images ?? [])];
    if (resources.some(resource => resource.uri && !resource.uri.startsWith("data:"))) {
        throw new Error("请导入资源已嵌入的 GLB 文件");
    }
}

export class BuildingView {
    constructor(host, meta, fps) {
        this.host = host;
        this.bounds = meta.bounds;
        this.height = meta.height;
        this.interval = meta.dt * 1000;
        this.fps = fps;
        this.renderer = new THREE.WebGLRenderer({antialias: true, powerPreference: "high-performance"});
        this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
        this.renderer.setClearColor(0x121b25);
        this.canvas = this.renderer.domElement;
        this.canvas.setAttribute("aria-label", "可交互的双层建筑三维视图");
        host.prepend(this.canvas);
        this.scene = new THREE.Scene();
        this.camera = new THREE.OrthographicCamera(-20, 20, 12, -12, 0.1, 180);
        this.controls = new OrbitControls(this.camera, this.canvas);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.12;
        this.controls.minZoom = 0.55;
        this.controls.maxZoom = 4.5;
        this.controls.maxPolarAngle = Math.PI * 0.49;
        this.ray = new THREE.Raycaster();
        this.pointer = new THREE.Vector2();
        this.assets = new Map();
        this.placements = new Map();
        this.disposables = [];
        this.labels = new Map();
        this.geometry = {
            box: new THREE.BoxGeometry(), column: new THREE.CylinderGeometry(0.5, 0.5, 1, 18),
            foliage: new THREE.IcosahedronGeometry(0.5, 0), pin: new THREE.CylinderGeometry(0.51, 0.51, .065, 24),
            foot: new THREE.CircleGeometry(0.24, 10).rotateX(-Math.PI / 2),
        };
        this.material = {
            slab: [material(0x385164), material(0x456174)],
            block: material(0xb0c0ca), column: material(0xd0d9db), rim: material(0x203743),
            planter: material(0x738476), foliage: material(0x66a47e), leaf: material(0x94bc7d),
            bench: material(0xbc916c), iron: material(0x657f93), stair: material(0x95aabd),
            grid: new THREE.LineBasicMaterial({color: 0x7797ac, opacity: .4, transparent: true}),
            edge: new THREE.LineBasicMaterial({color: 0x8dabb9}),
            selection: new THREE.LineBasicMaterial({color: UP, depthTest: false}),
            gate: [new THREE.MeshBasicMaterial({color: UP}), new THREE.MeshBasicMaterial({color: DOWN})],
        };
        const sky = new THREE.HemisphereLight(0xeff8ff, 0x788c9c, 2.0);
        const key = new THREE.DirectionalLight(0xfff5e6, 2.2);
        key.position.set(-13, 22, 9);
        this.scene.add(sky, key);
        this.architecture = new THREE.Group();
        this.scene.add(this.architecture);
        const instanceMaterial = new THREE.MeshLambertMaterial();
        const lineDirection = new THREE.ConeGeometry(.145, .3, 6).rotateX(Math.PI / 2);
        this.crowd = [
            new THREE.InstancedMesh(new THREE.CapsuleGeometry(.19, .84, 4, 7), instanceMaterial, meta.capacity),
            new THREE.InstancedMesh(new THREE.SphereGeometry(.139, 9, 7), instanceMaterial, meta.capacity),
            new THREE.InstancedMesh(lineDirection, new THREE.MeshBasicMaterial(), meta.capacity),
        ];
        for (const mesh of this.crowd) {
            mesh.count = 0;
            mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
            mesh.frustumCulled = false;
            this.scene.add(mesh);
        }
        this.heatmaps = [0, 1].map(() => this.makeHeatmap());
        this.current = new Map();
        this.previous = new Map();
        this.headings = new Map();
        this.lastFrame = -1;
        this.view = "all";
        this.showHeat = true;
        this.selection = this.makeSelection();
        const ring = new THREE.RingGeometry(.24, .36, 24).rotateX(-Math.PI / 2);
        const pointer = new THREE.MeshBasicMaterial({color: UP, depthTest: false, depthWrite: false, side: THREE.DoubleSide});
        this.marker = new THREE.Mesh(ring, pointer);
        this.marker.renderOrder = 6;
        this.marker.visible = false;
        this.footprintPreview = this.makeSelection();
        this.scene.add(this.selection, this.marker, this.footprintPreview);
        this.cameraHome(false);
        this.observer = new ResizeObserver(() => this.resize());
        this.observer.observe(host);
        this.render = this.render.bind(this);
        requestAnimationFrame(this.render);
    }

    resize() {
        const width = this.host.clientWidth, height = this.host.clientHeight;
        if (!width || !height) return;
        const aspect = width / height;
        const [x0, z0, x1, z1] = this.bounds;
        const radius = Math.max((z1 - z0) * .54, (x1 - x0) * .63 / aspect);
        Object.assign(this.camera, {left: -radius * aspect, right: radius * aspect, top: radius, bottom: -radius});
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(width, height, false);
    }

    cameraHome(top) {
        const [x0, z0, x1, z1] = this.bounds;
        const x = (x0 + x1) / 2, z = (z0 + z1) / 2;
        const y = this.view === "all" ? this.height * .45 : Number(this.view) * this.height;
        this.controls.target.set(x, y, z);
        if (top) this.camera.position.set(x, y + 34, z + .001);
        else this.camera.position.set(x + 25, y + 18, z + 30);
        this.camera.zoom = 1;
        this.camera.updateProjectionMatrix();
        this.controls.update();
    }

    makeHeatmap() {
        const canvas = document.createElement("canvas");
        const [x0, z0, x1, z1] = this.bounds;
        canvas.width = Math.ceil((x1 - x0) * 4);
        canvas.height = Math.ceil((z1 - z0) * 4);
        const texture = new THREE.CanvasTexture(canvas);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.generateMipmaps = false;
        texture.minFilter = THREE.LinearFilter;
        return {
            canvas, texture, draw: CrowdMap.makeDensity(this.bounds),
            material: new THREE.MeshBasicMaterial({map: texture, transparent: true, depthWrite: false,
                polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2}),
        };
    }

    drawHeatmap(people) {
        const slices = [[], []];
        for (const [id, x, , z, zone] of people) if (zone !== 2) slices[zone].push([id, x, z]);
        for (const [index, heat] of this.heatmaps.entries()) {
            const {canvas, texture, draw} = heat;
            const context = canvas.getContext("2d");
            context.clearRect(0, 0, canvas.width, canvas.height);
            draw(context, slices[index], {left: 0, top: 0, width: canvas.width, height: canvas.height}, HEAT_DENSITY, true);
            texture.needsUpdate = true;
        }
    }

    own(geometry) {
        this.disposables.push(geometry);
        return geometry;
    }

    solid(kind, finish, x = 0, y = 0, z = 0, w = 1, h = 1, d = 1) {
        const mesh = new THREE.Mesh(this.geometry[kind], this.material[finish]);
        mesh.position.set(x, y, z);
        mesh.scale.set(w, h, d);
        return mesh;
    }

    place(item, index) {
        const group = new THREE.Group();
        group.position.set(item.x, index * this.height, item.z);
        group.rotation.y = radians(item.yaw);
        group.userData.placement = item.id;
        const {w, h, d} = item;
        if (item.kind === "column") {
            group.add(this.solid("column", "column", 0, h * .51, 0, w * .84, h * .91, d * .84));
            for (const y of [h * .035, h * .965]) group.add(this.solid("column", "rim", 0, y, 0, w, h * .07, d));
        } else if (item.kind === "planter") {
            group.add(this.solid("box", "planter", 0, h * .23, 0, w, h * .46, d));
            group.add(this.solid("box", "rim", 0, h * .46, 0, w, .07, d));
            for (const j of [-1, 0, 1]) {
                group.add(this.solid("foliage", j === 0 ? "leaf" : "foliage", j * w / 3.6, h * .69, 0,
                    Math.min(w * .51, 1.6), h * .64, d * .88));
            }
        } else if (item.kind === "bench") {
            group.add(this.solid("box", "bench", 0, h * .63, 0, w, h * .14, d));
            group.add(this.solid("box", "bench", 0, h * .86, -d * .36, w, h * .28, d * .11));
            for (const x of [-w * .34, w * .34]) group.add(this.solid("box", "rim", x, h * .28, 0, .11, h * .56, d * .75));
        } else if (item.kind === "model" && this.assets.has(item.asset)) {
            const {source, size} = this.assets.get(item.asset);
            const sized = new THREE.Group();
            sized.scale.set(w / size.x, h / size.y, d / size.z);
            sized.add(source.clone(true));
            group.add(sized);
        } else {
            group.add(this.solid("box", "block", 0, h * .5, 0, w, h, d));
            group.add(this.solid("box", "rim", 0, .09, 0, w, .18, d));
        }
        this.placements.set(item.id, {group, item, index});
        return group;
    }

    label(text, tint) {
        if (!this.labels.has(text)) {
            const canvas = document.createElement("canvas");
            canvas.width = 160;
            canvas.height = 62;
            const ctx = canvas.getContext("2d");
            ctx.beginPath();
            ctx.roundRect(2, 2, 156, 58, 12);
            ctx.fillStyle = "#12252d";
            ctx.fill();
            ctx.strokeStyle = tint;
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.font = "600 29px Microsoft YaHei UI, sans-serif";
            ctx.fillStyle = tint;
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(text, 80, 31);
            const map = new THREE.CanvasTexture(canvas);
            map.colorSpace = THREE.SRGBColorSpace;
            this.labels.set(text, new THREE.SpriteMaterial({map, depthWrite: false}));
        }
        const sprite = new THREE.Sprite(this.labels.get(text));
        sprite.scale.set(1.75, .68, 1);
        return sprite;
    }

    gate(parent, point, y, floor, index) {
        const dot = new THREE.Mesh(this.geometry.pin, this.material.gate[index]);
        dot.position.set(point[0], y + .045, point[1]);
        parent.add(dot);
        const tag = this.label(`${floor + 1}F ${index ? "出口" : "入口"}`, index ? "#ffb66e" : "#73e6c7");
        tag.position.set(point[0], y + .75, point[1]);
        parent.add(tag);
    }

    floor(config, index, opening) {
        const level = new THREE.Group();
        const y = index * this.height;
        const outlineShape = shapeOf(this.bounds, index ? opening : null);
        const slab = new THREE.Mesh(this.own(new THREE.ExtrudeGeometry(outlineShape, {depth: .24, bevelEnabled: false})),
            this.material.slab[index]);
        slab.rotation.x = -Math.PI / 2;
        slab.position.y = y - .24;
        level.add(slab);
        const [x0, z0, x1, z1] = this.bounds;
        const surface = this.own(new THREE.ShapeGeometry(outlineShape));
        const attribute = surface.attributes.position;
        const uv = surface.attributes.uv;
        for (let i = 0; i < attribute.count; i++) uv.setXY(i,
            (attribute.getX(i) - x0) / (x1 - x0), (-attribute.getY(i) - z0) / (z1 - z0));
        const heat = new THREE.Mesh(surface, this.heatmaps[index].material);
        heat.rotation.x = -Math.PI / 2;
        heat.position.y = y + .021;
        level.add(heat);
        const grid = new THREE.LineSegments(
            this.own(new THREE.BufferGeometry().setFromPoints(gridPoints(this.bounds, y + .029, index ? opening : null))),
            this.material.grid);
        level.add(grid);
        for (const bounds of index ? [this.bounds, opening] : [this.bounds]) {
            level.add(new THREE.LineLoop(this.own(new THREE.BufferGeometry().setFromPoints(outline(bounds, y + .035))),
                this.material.edge));
        }
        if (index === 0) {
            for (const x of [x0 + .22, x1 - .22]) for (const z of [z0 + .22, z1 - .22]) {
                level.add(this.solid("box", "iron", x, (this.height - .24) / 2, z, .25, this.height - .24, .25));
            }
        }
        for (const item of config.objects) level.add(this.place(item, index));
        this.gate(level, config.entrance, y, index, 0);
        this.gate(level, config.exit, y, index, 1);
        return {level, heat};
    }

    stairs(spec) {
        const group = new THREE.Group();
        const [x0, z0] = spec.lower, [x1, z1] = spec.upper;
        const run = Math.hypot(x1 - x0, z1 - z0);
        const side = new THREE.Vector2(-(z1 - z0) / run, (x1 - x0) / run);
        const angle = Math.atan2(z0 - z1, x1 - x0);
        const steps = Math.ceil(this.height / .19);
        const objects = this.own(new THREE.InstancedMesh(this.geometry.box, this.material.stair, steps));
        const point = (fraction, offset = 0) => new THREE.Vector3(x0 + (x1 - x0) * fraction + side.x * offset,
            this.height * fraction, z0 + (z1 - z0) * fraction + side.y * offset);
        for (let i = 0; i < steps; i++) {
            const step = point((i + .5) / steps);
            scratch.position.set(step.x, this.height * (i + 1) / steps - .11, step.z);
            scratch.rotation.set(0, angle, 0);
            scratch.scale.set(run / steps + .025, .22, spec.width);
            scratch.updateMatrix();
            objects.setMatrixAt(i, scratch.matrix);
        }
        group.add(objects);
        for (const edge of [-spec.width / 2, spec.width / 2]) {
            const start = point(0, edge), end = point(1, edge);
            start.y += .88;
            end.y += .88;
            const rail = this.solid("box", "iron", 0, 0, 0, .072, start.distanceTo(end), .072);
            rail.position.copy(start).lerp(end, .5);
            rail.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), end.clone().sub(start).normalize());
            group.add(rail);
            for (let i = 0; i <= 5; i++) {
                const post = point(i / 5, edge);
                group.add(this.solid("box", "iron", post.x, post.y + .45, post.z, .075, .9, .075));
            }
        }
        return group;
    }

    rebuild(config, opening) {
        this.architecture.clear();
        for (const geometry of this.disposables) geometry.dispose();
        this.disposables.length = 0;
        this.placements.clear();
        this.levels = config.floors.map((floor, index) => this.floor(floor, index, opening));
        this.stairMesh = this.stairs(config.stair);
        this.architecture.add(...this.levels.map(({level}) => level), this.stairMesh);
        this.applyDisplay();
        this.select(this.selected);
    }

    applyDisplay() {
        if (!this.levels) return;
        for (const [index, {level, heat}] of this.levels.entries()) {
            level.visible = this.view === "all" || Number(this.view) === index;
            heat.visible = this.showHeat;
        }
        this.stairMesh.visible = this.view === "all" || !this.topView;
        const slit = this.view === "all" && this.cutaway;
        const slab = this.material.slab[1];
        if (slab.transparent !== Boolean(slit)) {
            slab.transparent = Boolean(slit);
            slab.depthWrite = !slit;
            slab.opacity = slit ? .25 : 1;
            slab.needsUpdate = true;
        }
    }

    display(view, top, heat, cutaway) {
        const resetCamera = this.view !== view || this.topView !== top;
        this.view = view;
        this.topView = top;
        this.showHeat = heat;
        this.cutaway = cutaway;
        this.applyDisplay();
        if (resetCamera) this.cameraHome(top);
    }

    makeSelection() {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(12), 3));
        const selection = new THREE.LineLoop(geometry, this.material.selection);
        selection.visible = false;
        selection.frustumCulled = false;
        selection.renderOrder = 5;
        return selection;
    }

    select(id) {
        this.selected = id;
        const entry = this.placements.get(id);
        this.selection.visible = Boolean(entry && (this.view === "all" || Number(this.view) === entry.index));
        if (!entry) return;
        const {group, item} = entry;
        const attribute = this.selection.geometry.attributes.position;
        for (const [i, point] of outline(centerFootprint(item), .055).entries()) attribute.setXYZ(i, point.x, point.y, point.z);
        this.selection.position.copy(group.position);
        attribute.needsUpdate = true;
    }

    aim(event) {
        const rectangle = this.canvas.getBoundingClientRect();
        this.pointer.set((event.clientX - rectangle.left) / rectangle.width * 2 - 1,
            1 - (event.clientY - rectangle.top) / rectangle.height * 2);
        this.ray.setFromCamera(this.pointer, this.camera);
    }

    pointAt(event, floor) {
        this.aim(event);
        const result = this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -floor * this.height),
            new THREE.Vector3());
        return result ? [result.x, result.z] : null;
    }

    pick(event, floor) {
        this.aim(event);
        const objects = [...this.placements.values()].filter(entry => entry.index === floor).map(entry => entry.group);
        const hit = this.ray.intersectObjects(objects, true)[0];
        for (let object = hit?.object; object; object = object.parent) {
            if (object.userData.placement) return object.userData.placement;
        }
    }

    preview(id, point) {
        const group = this.placements.get(id)?.group;
        if (!group) return;
        group.position.x = point[0];
        group.position.z = point[1];
        this.select(id);
    }

    restorePositions() {
        for (const {group, item} of this.placements.values()) {
            group.position.x = item.x;
            group.position.z = item.z;
        }
        this.select(this.selected);
    }

    showPlacement(point, floor, size) {
        this.marker.visible = Boolean(point);
        this.footprintPreview.visible = Boolean(point && size);
        if (!point) return;
        const [x, z] = point;
        const y = floor * this.height + .065;
        this.marker.position.set(x, y, z);
        if (!size) return;
        const [w, d] = size;
        const attribute = this.footprintPreview.geometry.attributes.position;
        for (const [i, vertex] of outline([-w / 2, -d / 2, w / 2, d / 2], 0).entries()) {
            attribute.setXYZ(i, vertex.x, vertex.y, vertex.z);
        }
        this.footprintPreview.position.set(x, y, z);
        attribute.needsUpdate = true;
    }

    async loadModel(buffer) {
        embeddedGLB(buffer);
        const model = await new GLTFLoader().parseAsync(buffer, "");
        const source = model.scene;
        const bounds = new THREE.Box3().setFromObject(source);
        const size = bounds.getSize(new THREE.Vector3());
        if (!Math.min(size.x, size.y, size.z) || !Number.isFinite(size.length())) throw new Error("模型没有有效的三维尺寸");
        const center = bounds.getCenter(new THREE.Vector3());
        source.position.sub(new THREE.Vector3(center.x, bounds.min.y, center.z));
        return {source, size};
    }

    accept(frame) {
        if (frame.i === this.lastFrame && this.current.size === frame.p.length && !frame.scene) return;
        const restarted = frame.reset || frame.i < this.lastFrame;
        if (restarted) this.headings.clear();
        const next = new Map(frame.p.map(row => [row[0], row]));
        this.previous = restarted || frame.i === this.lastFrame ? next : this.current;
        this.current = next;
        this.received = performance.now();
        this.lastFrame = frame.i;
        if (restarted || frame.scene || frame.i % 2 === 0) this.drawHeatmap(frame.p);
    }

    render(now) {
        requestAnimationFrame(this.render);
        this.controls.update();
        const t = Math.min(1, Math.max(0, (now - (this.received ?? now)) / this.interval));
        if (this.drawn !== this.current || this.alpha !== t || this.drawnView !== this.view) {
            this.updatePeople(t);
            this.drawn = this.current;
            this.alpha = t;
            this.drawnView = this.view;
        }
        this.renderer.render(this.scene, this.camera);
        this.frames = (this.frames ?? 0) + 1;
        this.lastReport ??= now;
        if (now - this.lastReport >= 1000) {
            this.fps(Math.round(1000 * this.frames / (now - this.lastReport)));
            this.frames = 0;
            this.lastReport = now;
        }
    }

    updatePeople(alpha) {
        let slot = 0;
        for (const [id, row] of this.current) {
            const [, x, y, z, zone, direction] = row;
            if (this.view !== "all" && zone !== 2 && zone !== Number(this.view)) continue;
            const [, ox, oy, oz] = this.previous.get(id) ?? row;
            const px = THREE.MathUtils.lerp(ox, x, alpha), py = THREE.MathUtils.lerp(oy, y, alpha);
            const pz = THREE.MathUtils.lerp(oz, z, alpha);
            const dx = x - ox, dz = z - oz;
            if (Math.abs(dx) + Math.abs(dz) > .003) this.headings.set(id, Math.atan2(dx, dz));
            const heading = this.headings.get(id) ?? (direction === 1 ? Math.PI / 2 : -Math.PI / 2);
            color.setHex(direction === 1 ? UP : DOWN);
            scratch.rotation.set(0, heading, 0);
            scratch.scale.set(1, 1, 1);
            const transforms = [[px, py + .69, pz], [px, py + 1.40, pz],
                [px + Math.sin(heading) * .32, py + .085, pz + Math.cos(heading) * .32]];
            for (const [i, mesh] of this.crowd.entries()) {
                scratch.position.set(...transforms[i]);
                scratch.updateMatrix();
                mesh.setMatrixAt(slot, scratch.matrix);
                mesh.setColorAt(slot, color);
            }
            slot++;
        }
        for (const mesh of this.crowd) {
            mesh.count = slot;
            mesh.instanceMatrix.needsUpdate = true;
            if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        }
        for (const id of this.headings.keys()) if (!this.current.has(id)) this.headings.delete(id);
    }
}
