import { BuildingView, HEAT_DENSITY, MODEL_LIMIT } from "/simulation/building-view.js";

const ui = Object.fromEntries([...document.querySelectorAll("[id]")].map(element => [element.id, element]));
const buttons = attribute => [...document.querySelectorAll(`[data-${attribute}]`)];
const names = {block: "隔板", column: "圆柱", planter: "花槽", bench: "长椅", model: "导入模型"};
const sizes = {block: [.75, 2.6, 1.4], column: [.95, .95, 2.5], planter: [2.4, 1.1, 1.2], bench: [2.7, 1.0, .75]};
const gateNames = {entrance: "入口", exit: "出口", stairs: "楼梯端点"};
const assets = new Map();
const roundPoint = point => point.map(value => Math.round(value * 20) / 20);
const MAX_ASSETS = 8;
const MAX_SCENE_FILE = 60 * 1024 * 1024;

let meta, view, scene, session, pending, pendingFile, timer;
let playing = true, failed = false, busy = false, reset = false, loading = false;
let level = 0, visibleLevel = "all", topView = false, tool, selected, drag;
let rates;

function press(attribute, value) {
    for (const button of buttons(attribute)) button.setAttribute("aria-pressed", String(button.dataset[attribute] === value));
}

function notice(message = "") {
    ui["canvas-notice"].textContent = message;
}

function connection() {
    ui.status.textContent = failed ? "连接中断" : !meta ? "正在连接" : `STDDN · ${meta.device} · ${playing ? "实时运行" : "已暂停"}`;
    ui["connection-light"].dataset.state = failed ? "error" : !meta ? "" : playing ? "running" : "paused";
    ui.play.textContent = playing ? "暂停" : "继续";
}

function showDisplay() {
    if (!view) return;
    view.display(visibleLevel, topView, ui.heat.checked, ui.cutaway.checked);
    view.select(selected);
    press("view", visibleLevel);
    ui.camera.setAttribute("aria-pressed", String(topView));
    ui.camera.textContent = topView ? "透视" : "俯视";
    ui["view-label"].textContent = visibleLevel === "all" ? `全景 · 编辑 ${level + 1}F`
        : `${Number(visibleLevel) + 1}F · ${topView ? "俯视" : "楼层视图"}`;
    ui["view-help"].textContent = tool ?
        `${level + 1}F · ${names[tool] ? "连续点击放置" : "点击设置"} · Esc 退出`
        : "拖动旋转 · 滚轮缩放 · 右键平移";
    ui["density-legend"].hidden = !ui.heat.checked;
    ui["cutaway-control"].hidden = visibleLevel !== "all";
}

function showInspector() {
    if (!scene) return;
    press("floor", String(level));
    const objects = (pending ?? scene).floors[level].objects;
    ui["object-count"].textContent = `${objects.length} 件物件`;
    const item = objects.find(object => object.id === selected);
    ui.inspector.hidden = !item;
    if (item) {
        ui["object-name"].textContent = assets.get(item.asset)?.name ?? names[item.kind];
        for (const property of ["w", "d", "h", "yaw"]) ui[property].value = item[property];
        ui["custom-footprint"].checked = Boolean(item.footprint);
        ui["footprint-fields"].hidden = !item.footprint;
        ui["foot-w"].value = item.footprint?.[0] ?? item.w;
        ui["foot-d"].value = item.footprint?.[1] ?? item.d;
    }
    const stair = (pending ?? scene).stair;
    ui["stair-width"].value = stair.width;
    ui["up-speed"].value = stair.up_speed;
    ui["down-speed"].value = stair.down_speed;
    view.select(selected);
}

function setView(value) {
    visibleLevel = value;
    if (value !== "all") {
        const next = Number(value);
        if (level !== next) selected = undefined;
        level = next;
    }
    view.showPlacement(null);
    showDisplay();
    showInspector();
}

function selectFloor(next) {
    if (level !== next) selected = undefined;
    level = next;
    setView(visibleLevel === "all" ? "all" : String(next));
}

function selectTool(value) {
    tool = tool === value ? undefined : value;
    press("tool", tool);
    if (tool !== "model") ui.models.value = "";
    view.canvas.dataset.editing = String(Boolean(tool));
    ui["tool-hint"].textContent = tool === "stairs"
        ? "点击当前楼层放置楼梯端点，另一端作为轴向对齐基准。"
        : tool ? `确认预览落在选中的楼层，再点击放置${names[tool] ?? gateNames[tool]}。` : "点选物件可拖动、旋转或调整占地。";
    if (tool) selected = undefined;
    view.showPlacement(null);
    showDisplay();
    showInspector();
}

function renderFrame(frame) {
    ui.time.value = `${(frame.i * meta.dt).toFixed(1)} s`;
    ui.perf.value = frame.ms == null ? "— ms" : `${frame.ms.toFixed(1)} ms`;
    for (const [index, count] of frame.counts.entries()) ui[`count-${index}`].textContent = count;
    for (let floor = 0; floor < 2; floor++) {
        ui[`waiting-${floor}`].textContent = `${frame.waiting[floor]} 人`;
        ui[`crossed-${floor}`].textContent = `${frame.crossed[floor]} 人`;
    }
    ui.exits.textContent = frame.exited;
    view.accept(frame);
}

function schedule(delay = 0) {
    clearTimeout(timer);
    if (meta && (playing || pending || reset)) timer = setTimeout(update, delay);
}

async function update() {
    if (busy || !meta) return;
    busy = true;
    const starting = performance.now();
    const draft = pending;
    const opening = pendingFile;
    const restarting = reset;
    reset = false;
    try {
        const command = {session, rates: opening?.rates ?? rates, running: playing, reset: restarting};
        if (draft) command.scene = draft;
        const response = await fetch("/api/simulation/frame", {
            method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(command),
        });
        const frame = await response.json();
        if (frame.error?.code === "simulation_session_expired") {
            session = undefined;
            pending ??= scene;
            reset = true;
            notice("仿真会话已过期，正在用当前布局重新开始。");
            return;
        }
        if (!response.ok) throw new Error(frame.error?.message ?? `HTTP ${response.status}`);
        session = frame.session;
        failed = false;
        if (frame.scene) {
            if (opening && !frame.warning) {
                assets.clear();
                view.assets.clear();
                for (const [id, asset] of opening.assets) installModel(id, asset);
                refreshModels();
                setRates(opening.rates);
            }
            if (pendingFile === opening) pendingFile = undefined;
            scene = frame.scene;
            if (pending === draft) pending = undefined;
            if (!frame.warning) view.rebuild(scene, frame.opening);
            else view.restorePositions();
            showInspector();
            if (frame.warning) notice(frame.warning);
            else if (draft) notice("");
        }
        renderFrame(frame);
    } catch (error) {
        reset ||= restarting;
        failed = true;
        playing = false;
        notice(`仿真连接中断 · ${error.message}`);
    } finally {
        connection();
        busy = false;
        if (!failed) schedule(pending || reset ? 0 : Math.max(0, meta.dt * 1000 - (performance.now() - starting)));
    }
}

function edit(change) {
    if (!view || !scene || loading || pendingFile) return;
    const draft = structuredClone(pending ?? scene);
    change(draft);
    pending = draft;
    notice("");
    schedule();
}

function setObject(change) {
    edit(draft => {
        const item = draft.floors[level].objects.find(object => object.id === selected);
        if (item) change(item);
    });
}

function validPoint(point) {
    if (!point) return false;
    const [x0, z0, x1, z1] = meta.bounds;
    return point[0] >= x0 && point[0] <= x1 && point[1] >= z0 && point[1] <= z1;
}

function place(point) {
    if (!validPoint(point)) return;
    const [x, z] = roundPoint(point);
    if (tool === "entrance" || tool === "exit") {
        edit(draft => { draft.floors[level][tool] = [x, z]; });
    } else if (tool === "stairs") {
        const near = level === 0 ? "lower" : "upper", far = level === 0 ? "upper" : "lower";
        edit(draft => {
            const [otherX, otherZ] = draft.stair[far];
            draft.stair[near] = Math.abs(x - otherX) >= Math.abs(z - otherZ) ? [x, otherZ] : [otherX, z];
        });
    } else {
        const id = crypto.randomUUID();
        const kind = tool;
        const asset = kind === "model" ? ui.models.value : undefined;
        const dimensions = sizes[kind] ?? assets.get(asset)?.dimensions;
        if (!dimensions) return;
        const [w, d, h] = dimensions;
        selected = id;
        edit(draft => draft.floors[level].objects.push({id, kind, x, z, w, d, h, yaw: 0, asset}));
        return;
    }
    selectTool(tool);
}

function wireCanvas() {
    const canvas = view.canvas;
    canvas.addEventListener("pointerdown", event => {
        if (event.button !== 0 || !scene || loading || (!tool && pending)) return;
        const pick = !tool ? view.pick(event, level) : undefined;
        if (!tool && !pick) return;
        const start = view.pointAt(event, level);
        if (!start) return;
        event.stopImmediatePropagation();
        event.preventDefault();
        canvas.setPointerCapture(event.pointerId);
        const item = scene.floors[level].objects.find(object => object.id === pick);
        drag = {pointer: event.pointerId, pick, start, floor: level};
        if (item) {
            selected = pick;
            drag.origin = [item.x, item.z];
            showInspector();
        }
    }, true);
    canvas.addEventListener("pointermove", event => {
        if (tool) {
            const point = view.pointAt(event, level);
            const dimensions = sizes[tool] ?? (tool === "model" ? assets.get(ui.models.value)?.dimensions : undefined);
            view.showPlacement(validPoint(point) ? roundPoint(point) : null, level, dimensions);
        }
        if (drag?.pointer !== event.pointerId || !drag.origin) return;
        const point = view.pointAt(event, drag.floor);
        if (!point) return;
        const next = point.map((value, index) => drag.origin[index] + value - drag.start[index]);
        if (!validPoint(next)) return;
        drag.to = roundPoint(next);
        view.preview(drag.pick, drag.to);
    });
    canvas.addEventListener("pointerup", event => {
        if (drag?.pointer !== event.pointerId) return;
        const active = drag;
        drag = undefined;
        if (active.pick && active.to) {
            const [x, z] = active.to;
            edit(draft => {
                const item = draft.floors[active.floor].objects.find(object => object.id === active.pick);
                if (item) Object.assign(item, {x, z});
            });
        } else if (!active.pick && tool) {
            place(view.pointAt(event, active.floor));
        }
    });
    canvas.addEventListener("pointercancel", () => {
        if (drag?.origin) view.preview(drag.pick, drag.origin);
        drag = undefined;
        view.showPlacement(null);
    });
    canvas.addEventListener("pointerleave", () => view.showPlacement(null));
}

function refreshModels() {
    ui.models.replaceChildren(new Option("选择已导入模型", ""));
    for (const [id, asset] of assets) ui.models.add(new Option(asset.name, id));
    ui.models.hidden = assets.size === 0;
}

function encode(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    for (let start = 0; start < bytes.length; start += 32768) binary += String.fromCharCode(...bytes.subarray(start, start + 32768));
    return btoa(binary);
}

function decode(encoded) {
    if (typeof encoded !== "string" || encoded.length > Math.ceil(MODEL_LIMIT / 3) * 4) throw new Error("场景中的模型尺寸超限");
    return Uint8Array.from(atob(encoded), character => character.charCodeAt(0)).buffer;
}

async function prepareModel(name, buffer) {
    const model = await view.loadModel(buffer);
    const {x: w, y: h, z: d} = model.size;
    const factor = Math.min(1, 4 / Math.max(w, h, d));
    const dimensions = [w, d, h].map(value => Math.max(.35, Math.round(value * factor * 20) / 20));
    return {name, buffer, dimensions, model};
}

function installModel(id, asset) {
    view.assets.set(id, asset.model);
    assets.set(id, asset);
}

function saveScene() {
    if (!scene || loading || pendingFile) return;
    const current = scene;
    const used = new Set(current.floors.flatMap(floor => floor.objects).map(item => item.asset).filter(Boolean));
    const embeds = [...used].map(id => {
        const asset = assets.get(id);
        if (!asset) throw new Error("场景引用的模型未加载");
        return {id, name: asset.name, glb: encode(asset.buffer)};
    });
    const blob = new Blob([JSON.stringify({version: 1, scene: current, rates, assets: embeds})], {type: "application/json"});
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "crowdturb-building.json";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function openScene(file) {
    if (file.size > MAX_SCENE_FILE) throw new Error("场景文件不能超过 60 MB");
    const saved = JSON.parse(await file.text());
    const imported = saved?.assets;
    if (saved?.version !== 1 || !Array.isArray(saved.scene?.floors) || saved.scene.floors.length !== 2
        || !saved.scene.floors.every(floor => Array.isArray(floor?.objects))
        || !saved.scene.stair || !Array.isArray(imported) || imported.length > MAX_ASSETS) {
        throw new Error("请选择此编辑器保存的场景文件");
    }
    if (!Array.isArray(saved.rates) || saved.rates.length !== 2
        || !saved.rates.every(rate => Number.isFinite(rate) && rate >= 0 && rate <= 6)) {
        throw new Error("场景需要两项有效的入口流量");
    }
    const prepared = new Map();
    for (const {id, name, glb} of imported) {
        if (typeof id !== "string" || !id.length || id.length > 80 || typeof name !== "string" || prepared.has(id)) {
            throw new Error("场景模型编号无效或重复");
        }
        prepared.set(id, await prepareModel(name.slice(0, 120), decode(glb)));
    }
    for (const item of saved.scene.floors.flatMap(floor => floor.objects)) {
        if (item?.kind === "model" && !prepared.has(item.asset)) throw new Error("场景引用的模型文件缺失");
    }
    selected = undefined;
    if (tool) selectTool(tool);
    pending = saved.scene;
    pendingFile = {assets: prepared, rates: saved.rates};
    reset = true;
    schedule();
}

async function fromFile(input, action) {
    const file = input.files[0];
    input.value = "";
    if (!file || loading || pendingFile || !view) return;
    loading = true;
    notice("正在打开文件");
    try {
        await action(file);
        notice();
    } catch (error) {
        notice(error.message);
    } finally {
        loading = false;
    }
}

function numberEdit(input, action) {
    input.addEventListener("change", () => {
        const value = input.valueAsNumber;
        if (!Number.isFinite(value) || value < Number(input.min) || value > Number(input.max)) {
            notice("请输入允许范围内的数值");
            showInspector();
            return;
        }
        action(value);
    });
}

function showRate(floor) {
    ui[`rate-value-${floor}`].value = `${rates[floor].toFixed(2).replace(/0$/, "")} 人/秒`;
}

function setRates(values) {
    rates = [...values];
    for (let floor = 0; floor < 2; floor++) {
        ui[`rate-${floor}`].value = rates[floor];
        showRate(floor);
    }
}

function wireControls() {
    for (const button of buttons("view")) button.addEventListener("click", () => setView(button.dataset.view));
    for (const button of buttons("floor")) button.addEventListener("click", () => selectFloor(Number(button.dataset.floor)));
    for (const button of buttons("tool")) button.addEventListener("click", () => selectTool(button.dataset.tool));
    for (const button of buttons("pane")) button.addEventListener("click", () => {
        const pane = button.dataset.pane;
        press("pane", pane);
        for (const name of ["layout-pane", "flow-pane"]) ui[name].hidden = name !== pane;
    });
    ui.camera.addEventListener("click", () => { topView = !topView; view.showPlacement(null); showDisplay(); });
    ui.heat.addEventListener("change", showDisplay);
    ui.cutaway.addEventListener("change", showDisplay);
    ui.play.addEventListener("click", () => { playing = !playing; failed = false; connection(); schedule(); });
    ui.reset.addEventListener("click", () => { reset = true; schedule(); });
    for (const property of ["w", "d", "h", "yaw"]) numberEdit(ui[property], value => setObject(item => { item[property] = value; }));
    ui["rotate-object"].addEventListener("click", () => setObject(item => { item.yaw = (item.yaw + 90) % 360; }));
    ui["delete-object"].addEventListener("click", () => {
        edit(draft => { draft.floors[level].objects = draft.floors[level].objects.filter(item => item.id !== selected); });
        selected = undefined;
    });
    ui["custom-footprint"].addEventListener("change", () => setObject(item => {
        if (ui["custom-footprint"].checked) item.footprint = [item.w, item.d];
        else delete item.footprint;
    }));
    numberEdit(ui["foot-w"], value => setObject(item => { item.footprint[0] = value; }));
    numberEdit(ui["foot-d"], value => setObject(item => { item.footprint[1] = value; }));
    for (const [id, property] of [["stair-width", "width"], ["up-speed", "up_speed"], ["down-speed", "down_speed"]]) {
        numberEdit(ui[id], value => edit(draft => { draft.stair[property] = value; }));
    }
    for (let floor = 0; floor < 2; floor++) ui[`rate-${floor}`].addEventListener("input", event => {
        rates[floor] = Number(event.target.value);
        showRate(floor);
    });
    ui["save-scene"].addEventListener("click", () => {
        try { saveScene(); } catch (error) { notice(error.message); }
    });
    ui["open-scene"].addEventListener("click", () => ui["scene-file"].click());
    ui["scene-file"].addEventListener("change", () => fromFile(ui["scene-file"], openScene));
    ui["load-model"].addEventListener("click", () => ui["model-file"].click());
    ui["model-file"].addEventListener("change", () => fromFile(ui["model-file"], async file => {
        if (file.size > MODEL_LIMIT) throw new Error("请选择不超过 5 MB 的 GLB 文件");
        if (assets.size >= MAX_ASSETS) throw new Error("每个场景最多导入 8 个模型");
        const id = crypto.randomUUID();
        installModel(id, await prepareModel(file.name.slice(0, 120), await file.arrayBuffer()));
        refreshModels();
        ui.models.value = id;
        if (tool !== "model") selectTool("model");
    }));
    ui.models.addEventListener("change", () => {
        if (ui.models.value && tool !== "model") selectTool("model");
        else if (!ui.models.value && tool === "model") selectTool("model");
    });
    document.addEventListener("keydown", event => {
        if (event.key === "Escape" && tool) selectTool(tool);
    });
}

async function start() {
    try {
        const response = await fetch("/api/simulation/meta");
        const result = await response.json();
        if (!response.ok) throw new Error(result.error?.message ?? `HTTP ${response.status}`);
        meta = result;
        scene = meta.scene;
        ui["heat-scale"].textContent = `${HEAT_DENSITY} 人/m²`;
        setRates(meta.rates);
        view = new BuildingView(ui.viewport, meta, fps => { ui.fps.value = `${fps} FPS`; });
        view.rebuild(scene, meta.opening);
        showDisplay();
        showInspector();
        wireCanvas();
        wireControls();
        connection();
        schedule();
    } catch (error) {
        failed = true;
        playing = false;
        notice(`无法开启三维仿真 · ${error.message}`);
        connection();
    }
}

start();
