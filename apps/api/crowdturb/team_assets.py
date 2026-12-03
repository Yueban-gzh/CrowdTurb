"""Serve prepared team assets and assemble the pinned B compatibility view."""

import base64
import hashlib
import re

B_FILES = {
    "index.html": "text/html; charset=utf-8",
    "main.js": "text/javascript; charset=utf-8",
    "adapters.js": "text/javascript; charset=utf-8",
    "workbench-api.js": "text/javascript; charset=utf-8",
    "workbench-building.js": "text/javascript; charset=utf-8",
    "workbench-live.js": "text/javascript; charset=utf-8",
    "style.css": "text/css; charset=utf-8",
    "lib/OrbitControls.js": "text/javascript; charset=utf-8",
    "lib/three.module.js": "text/javascript; charset=utf-8",
}


def replace_once(source, old, new):
    if source.count(old) != 1:
        raise ValueError("B 加载器已改变，请更新联调适配或使用 B 的新版接口。")
    return source.replace(old, new, 1)


def viewer_script(source):
    source = viewer_building_live(viewer_comparison(source))
    source += """

document.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button || button.disabled) return;
  button.classList.add("is-tapped");
  window.setTimeout(() => button.classList.remove("is-tapped"), 500);
  window.parent.postMessage({
    type: "crowdturb:sound",
    kind: button.classList.contains("btn-primary") ? "press" : "tick",
  }, location.origin);
});
"""
    return source


def viewer_comparison(source):
    source = replace_once(source, "init3d(scene, playback, fieldForHeat, dMax, analysis);",
                          """if (params.get('paired') === '1') {
    initPairedPlan(scene, playback, fieldForHeat, analysis, route);
    return;
  }
  init3d(scene, playback, fieldForHeat, dMax, analysis, route, readWorkbenchPose(params));""")
    source = replace_once(source, "main().catch((err) => {", """main().catch((err) => {
  if (new URLSearchParams(location.search).get('paired') === '1') {
    window.parent.postMessage({type: 'crowdturb:pair-error'}, location.origin);
  }""")
    source += """

function initPairedPlan(scene, playback, field, analysis, route) {
  document.documentElement.classList.add('ct-paired-view');
  document.getElementById('view-2d-pane').classList.remove('hidden');
  const canvas = document.getElementById('view-2d');
  canvas.width = 760;
  canvas.height = 460;
  const full = document.createElement('canvas');
  full.width = 2800;
  full.height = 1800;
  const { nx, ny, dx, dy, origin } = scene.grid;
  const exitCells = new Set(scene.exits.flatMap((exit) => exit.cells.map(([x, y]) => `${x},${y}`)));
  const start = field.frames[0].timeS;
  const end = field.frames.at(-1).timeS;
  const densityMax = robustDensityMax(field.frames);
  let lastField, lastPeople, lastScale;
  function drawAt(time, scale) {
    const sampled = field.frames.findLast((frame) => frame.timeS <= time) || field.frames[0];
    const people = playback.frames.findLast((frame) => frame.timeS <= time) || playback.frames[0];
    if (sampled === lastField && people === lastPeople && scale === lastScale) return;
    draw2d(full, scene, sampled.density, sampled.velocity, scale, null, exitCells,
      analysis, sampled.timeS, people.agents, scene.grid, route?.points_m);
    const ctx = canvas.getContext('2d');
    const {nx, ny, dx, dy, origin} = scene.grid;
    const fw = full.width;
    const fh = full.height;
    const cs = Math.min((fw - 70) / nx, (fh - 70) / ny);
    const ox = (fw - cs * nx) / 2 + 25;
    const oy = (fh - cs * ny) / 2 + 25;
    const stair = new URLSearchParams(location.search).get("overview") === "1" ? null : scene.stair;
    const cx = ox + (((stair?.x_m ?? origin[0] + nx * dx / 2) - origin[0]) / dx) * cs;
    const cy = oy + (ny - 1 - (((stair?.lower_y_m ?? origin[1] + ny * dy / 2) - origin[1]) / dy)) * cs;
    const cropW = Math.min(fw, stair ? 16 / dx * cs : fw);
    const cropH = Math.min(fh, stair ? 10 / dy * cs : fh);
    const sx = Math.max(0, Math.min(fw - cropW, cx - cropW / 2));
    const sy = Math.max(0, Math.min(fh - cropH, cy - cropH / 2));
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(full, sx, sy, cropW, cropH, 0, 0, canvas.width, canvas.height);
    if (stair) {
      const width = Number(stair.width_m) || 2;
      const widthPx = (width / dx) * cs * (canvas.width / cropW);
      const depthPx = (3 / dy) * cs * (canvas.height / cropH);
      const mx = canvas.width / 2;
      const my = canvas.height / 2;
      ctx.save();
      ctx.fillStyle = 'rgba(180, 86, 46, .18)';
      ctx.strokeStyle = '#b4562e';
      ctx.lineWidth = 2;
      ctx.fillRect(mx - widthPx / 2, my - depthPx / 2, widthPx, depthPx);
      ctx.strokeRect(mx - widthPx / 2, my - depthPx / 2, widthPx, depthPx);
      ctx.fillStyle = 'rgba(243, 236, 221, .94)';
      ctx.fillRect(10, 10, 168, 24);
      ctx.fillStyle = '#5d574a';
      ctx.font = '600 11px "Cascadia Mono", monospace';
      ctx.fillText(`楼梯局部 · ${width.toFixed(1)} m`, 18, 26);
      ctx.strokeStyle = '#b4562e';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(mx - widthPx / 2, my + depthPx / 2 + 12);
      ctx.lineTo(mx + widthPx / 2, my + depthPx / 2 + 12);
      ctx.stroke();
      ctx.fillStyle = '#7b3a22';
      ctx.font = '10px "Cascadia Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(`${width.toFixed(1)} m`, mx, my + depthPx / 2 + 26);
      ctx.restore();
    }
    lastField = sampled;
    lastPeople = people;
    lastScale = scale;
  }
  let focusTime = start;
  let focusCount = -1;
  const focusX = scene.stair?.x_m ?? origin[0] + nx * dx / 2;
  const focusY = scene.stair?.lower_y_m ?? origin[1] + ny * dy / 2;
  for (const frame of playback.frames) {
    let count = 0;
    for (const agent of frame.agents) {
      if (Math.abs(agent.x - focusX) <= 8 && Math.abs(agent.y - focusY) <= 5) count++;
    }
    if (count > focusCount) {
      focusCount = count;
      focusTime = frame.timeS;
    }
  }
  window.crowdTurbPairedPlan = {start, end, densityMax, drawAt, focusTime};
  window.parent.postMessage({type: 'crowdturb:pair-ready'}, location.origin);
}

function drawStairMarker(canvas, scene) {
  const stair = scene.stair;
  if (!stair || !Number.isFinite(stair.x_m) || !Number.isFinite(stair.lower_y_m)) return;
  const ctx = canvas.getContext('2d');
  const {nx, ny, dx, dy, origin} = scene.grid;
  const W = canvas.width;
  const H = canvas.height;
  const cs = Math.min((W - 70) / nx, (H - 70) / ny);
  const ox = (W - cs * nx) / 2 + 25;
  const oy = (H - cs * ny) / 2 + 25;
  const width = Number(stair.width_m) || 2;
  const depth = 3;
  const ix0 = (stair.x_m - width / 2 - origin[0]) / dx;
  const ix1 = (stair.x_m + width / 2 - origin[0]) / dx;
  const iy0 = (stair.lower_y_m - depth / 2 - origin[1]) / dy;
  const iy1 = (stair.lower_y_m + depth / 2 - origin[1]) / dy;
  const x = ox + ix0 * cs;
  const y = oy + (ny - 1 - iy1) * cs;
  const w = Math.max(8, (ix1 - ix0) * cs);
  const h = Math.max(8, (iy1 - iy0) * cs);
  ctx.save();
  ctx.fillStyle = 'rgba(180, 86, 46, .2)';
  ctx.strokeStyle = '#b4562e';
  ctx.lineWidth = 2;
  ctx.fillRect(x, y, w, h);
  ctx.strokeRect(x, y, w, h);
  ctx.font = '600 20px "Cascadia Mono", monospace';
  ctx.strokeStyle = '#f3ecdd';
  ctx.lineWidth = 4;
  ctx.strokeText(`楼梯 ${width.toFixed(1)} m`, x, y - 7);
  ctx.fillStyle = '#7b3a22';
  ctx.fillText(`楼梯 ${width.toFixed(1)} m`, x, y - 7);
  ctx.restore();
}
"""
    source = replace_once(source, "function init3d(scene, playback, fieldForHeat, dMax, analysis) {",
                          "function init3d(scene, playback, fieldForHeat, dMax, analysis, route, pose) {")
    source = replace_once(source, "function markActive(name) {",
                          "let preset = 'persp';\n  function markActive(name) {\n    preset = name;")
    source = replace_once(source, "  window.addEventListener('resize', () => {", """  const routeToggle = document.getElementById('reference-route');
  routeToggle.closest('label').hidden = !route?.points_m?.length;
  routeToggle.checked = pose.reference === true;
  if (pose.position && pose.target) {
    camera.position.fromArray(pose.position);
    controls.target.fromArray(pose.target);
    controls.update();
    markActive(pose.preset === 'top' ? 'top' : 'persp');
  }
  setView2dEnabled(pose.mode === '2d');
  if (Number.isFinite(pose.time)) {
    tau = Math.min(tMax, Math.max(tMin, pose.time));
    slider.value = String(Math.round((tau - tMin) / span * 1000));
    playing = pose.playing === true;
    btnPlay.textContent = playing ? '暂停' : '播放';
  }
  window.crowdTurbViewState = () => ({
    mode: activeView,
    position: (camTween?.toPos || camera.position).toArray(),
    target: (camTween?.toTarget || controls.target).toArray(),
    preset,
    time: tau,
    playing,
    reference: routeToggle.checked,
  });

  window.addEventListener('resize', () => {""")
    source = replace_once(source, "agents, sceneSrcGrid) {", "agents, sceneSrcGrid, referenceRoute) {")
    source = replace_once(source, "frame2d ? frame2d.agents : null, scene.grid);",
                          "frame2d ? frame2d.agents : null, scene.grid, routeToggle.checked ? route?.points_m : null);")
    return replace_once(source, "  if (agents && agents.length > 0) {", """  if (referenceRoute?.length > 1) {
    const { dx, dy, origin } = scene.grid;
    ctx.save();
    ctx.beginPath();
    for (const [x, y] of referenceRoute) {
      ctx.lineTo(ox + (x - origin[0]) / dx * cs, oy + ny * cs - (y - origin[1]) / dy * cs);
    }
    ctx.setLineDash([7, 5]);
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#0d2338';
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#c6e9ff';
    ctx.stroke();
    ctx.restore();
  }
  if (agents && agents.length > 0) {""")


def viewer_building_live(source):
    changes = (
        ("  const worldD = ny * dy;", "  const projection = buildingProjection(scene);\n  const worldD = projection?.depth ?? ny * dy;"),
        ("  buildStaticStructure(scene, sceneRoot, exitCells);",
         "  if (projection) projection.structure(sceneRoot, buildStaticStructure);\n"
         "  else buildStaticStructure(scene, sceneRoot, exitCells);"),
        ("const agg3d = chooseHeatAggregation(scene.grid);", "const agg3d = projection || live ? 1 : chooseHeatAggregation(scene.grid);"),
        ("  sceneRoot.add(heat);", "  projection?.projectHeat(heat);\n  sceneRoot.add(heat);"),
        ("  // 单元（canvas 行号 = ny-1-iy，保证 y 向上）",
         "  drawBuildingLabels(ctx, scene, srcGrid, ox, oy, cs);\n  // 单元（canvas 行号 = ny-1-iy，保证 y 向上）"),
        ("const dMax = Math.max(robustDensityMax(scaleSource.frames), thresholdValue);",
         "const dMax = Math.max(robustDensityMax(scaleSource.frames), thresholdValue, live ? 1 / (scene.grid.dx * scene.grid.dy) : 0);"),
        ("  init3d(scene, playback, fieldForHeat, dMax, analysis, route, readWorkbenchPose(params));",
         "  if (live) document.getElementById('analysis-panel').hidden = true;\n"
         "  init3d(scene, playback, fieldForHeat, dMax, analysis, route, readWorkbenchPose(params), live);"),
        ("function init3d(scene, playback, fieldForHeat, dMax, analysis, route, pose) {",
         "function init3d(scene, playback, fieldForHeat, dMax, analysis, route, pose, live) {"),
        ("  const warningThreshold = analysis.threshold?.value ?? DENSITY_WARNING_THRESHOLD;",
         "  const warningThreshold = live?.threshold ?? analysis.threshold?.value ?? DENSITY_WARNING_THRESHOLD;"),
        ("function createTrajectoryFigures(playback) {", "function createTrajectoryFigures(playback, capacity = 0) {"),
        ("frames.reduce((m, f) => Math.max(m, f.agents.length), 0);",
         "frames.reduce((m, f) => Math.max(m, f.agents.length), capacity);"),
        ("? createTrajectoryFigures(playback)", "? createTrajectoryFigures(playback, live?.capacity)"),
        ("function updateTrajectoryFigures(holder, timeS) {",
         "function updateTrajectoryFigures(holder, timeS, projection) {\n"
         "  const world = (person) => projection?.point(person.x, person.y) ?? [person.x, 0, -person.y];"),
        ("""      const x = j === undefined ? agent.x : agent.x + (hiAgents[j].x - agent.x) * a;
      const y = j === undefined ? agent.y : agent.y + (hiAgents[j].y - agent.y) * a;
      dummy.position.set(x, 0, -y);          // 轮廓几何从脚底 y=0 开始
      dummy.updateMatrix();
      bodyMesh.setMatrixAt(n, dummy.matrix);
      dummy.position.set(x, holder.headY, -y);""",
         """      const start = world(agent);
      const end = j === undefined ? start : world(hiAgents[j]);
      dummy.position.set(
        THREE.MathUtils.lerp(start[0], end[0], a),
        THREE.MathUtils.lerp(start[1], end[1], a),
        THREE.MathUtils.lerp(start[2], end[2], a),
      );
      dummy.updateMatrix();
      bodyMesh.setMatrixAt(n, dummy.matrix);
      dummy.position.y += holder.headY;"""),
        ("updateTrajectoryFigures(trajectoryFigures, tau);", "updateTrajectoryFigures(trajectoryFigures, tau, projection);"),
        ("  let hover = null;\n\n  btnPlay.addEventListener('click', () => {",
         """  let hover = null;
  let latestPeople = playback.frames[0];
  let latestHeat = field.frames[0];
  let latest2d = latestHeat;
  let drawnHeat;
  let liveView;
  if (live) {
    slider.hidden = true;
    speedSel.hidden = true;
    timeMinEl.hidden = true;
    timeMaxEl.hidden = true;
    liveView = connectLiveViewer(live, (frame) => {
      latestPeople = adaptTrajectory({frames: [frame], source: live.source}).frames[0];
      latestHeat = trajectoryToField({...playback, frames: [latestPeople]}, scene).frames[0];
      latest2d = stride2d === 1 ? latestHeat : downsample(scene.grid, latestHeat.density, latestHeat.velocity, stride2d);
      trajectoryFigures.frames = [latestPeople];
      trajectoryFigures.idIndexPerFrame = [new Map(latestPeople.agents.map((person, index) => [person.id, index]))];
    });
  }

  btnPlay.addEventListener('click', () => {
    if (liveView) return liveView.toggle();"""),
        ("    if (playing) {\n      tau += dt * speed;", "    if (live) {\n      tau = latestPeople.timeS;\n    } else if (playing) {\n      tau += dt * speed;"),
        ("    const sampleHeat = sampleNearest(fieldHeat.frames, tau);\n"
         "    const sample2d = stride2d === agg3d ? sampleHeat : sampleNearest(field2d.frames, tau);",
         "    const sampleHeat = live ? latestHeat : sampleNearest(fieldHeat.frames, tau);\n"
         "    const sample2d = live ? latest2d : stride2d === agg3d ? sampleHeat : sampleNearest(field2d.frames, tau);"),
        ("      updateHeatSurface(heat, sceneHeat, sampleHeat.density, dMax);",
         "      if (!live || drawnHeat !== sampleHeat) {\n"
         "        updateHeatSurface(heat, sceneHeat, sampleHeat.density, dMax);\n"
         "        drawnHeat = sampleHeat;\n"
         "      }"),
        ("? sampleNearest(playback.frames, tau)", "? (live ? latestPeople : sampleNearest(playback.frames, tau))"),
    )
    for old, new in changes:
        source = replace_once(source, old, new)
    return source


def embedded_policy(html):
    html = html.replace("\r\n", "\n").replace("\r", "\n")
    scripts = re.findall(r"<script\b[^>]*>(.*?)</script>", html, re.I | re.S)
    hashes = []
    for script in scripts:
        if script:
            digest = hashlib.sha256(script.encode("utf-8")).digest()
            hashes.append("'sha256-" + base64.b64encode(digest).decode("ascii") + "'")
    return (
        f"default-src 'self'; script-src 'self' {' '.join(hashes)}; "
        "style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
        "connect-src 'self'; base-uri 'none'; frame-ancestors 'self'"
    )


def viewer_page(html):
    html = re.sub(r'<header class="app-header">.*?</header>', "", html, count=1, flags=re.S)
    html = re.sub(r'<footer class="page-footer">.*?</footer>', "", html, count=1, flags=re.S)
    html = replace_once(
        html, '<canvas id="view-2d" width="1200" height="900"></canvas>',
        '<label class="hint cell-info-bar" hidden><input type="checkbox" id="reference-route"> '
        '显示参考路线（虚线）</label>\n        <canvas id="view-2d" width="1200" height="900"></canvas>',
    )
    return re.sub(
        r'<div class="mock-banner" role="note">.*?</div>',
        '<div class="mock-banner" role="note">正在载入人流视图</div>',
        html, count=1, flags=re.S,
    )
