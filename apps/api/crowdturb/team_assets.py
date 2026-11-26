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
    source = ('import { loadWorkbenchView } from "./workbench-api.js";\n'
              'import { buildingProjection, drawBuildingLabels } from "./workbench-building.js";\n' + source)
    source = replace_once(source, "adaptAnalysis, adaptTrajectoryScene", "adaptAnalysis, adaptDerivedField, adaptTrajectoryScene")
    source = replace_once(
        source, "  const dataset = DATASETS[datasetId];",
        """  const {scene: rawScene, trajectory: rawPlayback, analysis: rawAnalysis, field} =
    await loadWorkbenchView(params.get('run'), params.get('view') || 'baseline');
  const dataset = {label: 'CrowdTurb 预演', scene: {format: 'bundle'}, playback: {format: 'trajectory'}};""",
    )
    source = replace_once(
        source,
        """  const [rawScene, rawPlayback, rawAnalysis] = await Promise.all([
    loadJson(dataset.scene.url),
    loadJson(dataset.playback.url),
    dataset.analysis ? loadJson(dataset.analysis.url).catch(() => null) : Promise.resolve(null),
  ]);
""",
        "",
    )
    changes = (
        ("  const dataset = {label: 'CrowdTurb 预演'",
         "  document.querySelector('.mock-banner').textContent = `${sourceLabel(rawPlayback.source)} · 热力来自 D 的轨迹聚合`;\n"
         "  const dataset = {label: 'CrowdTurb 预演'"),
        ("? adaptSceneBundle(rawScene)", "? {...adaptSceneBundle(rawScene), building: rawScene.building}"),
        ("  const worldD = ny * dy;", "  const projection = buildingProjection(scene);\n  const worldD = projection?.depth ?? ny * dy;"),
        ("  buildStaticStructure(scene, sceneRoot, exitCells);",
         "  if (projection) projection.structure(sceneRoot, buildStaticStructure);\n"
         "  else buildStaticStructure(scene, sceneRoot, exitCells);"),
        ("const agg3d = chooseHeatAggregation(scene.grid);", "const agg3d = projection ? 1 : chooseHeatAggregation(scene.grid);"),
        ("  sceneRoot.add(heat);", "  projection?.projectHeat(heat);\n  sceneRoot.add(heat);"),
        ("  // 单元（canvas 行号 = ny-1-iy，保证 y 向上）",
         "  drawBuildingLabels(ctx, scene, srcGrid, ox, oy, cs);\n  // 单元（canvas 行号 = ny-1-iy，保证 y 向上）"),
        ("function updateTrajectoryPoints(holder, timeS) {", "function updateTrajectoryPoints(holder, timeS, projection) {"),
        ("      const x = j === undefined ? agent.x : agent.x + (hiAgents[j].x - agent.x) * a;\n"
         "      const y = j === undefined ? agent.y : agent.y + (hiAgents[j].y - agent.y) * a;\n"
         "      positions[n * 3] = x;\n"
         "      positions[n * 3 + 1] = 0.55;\n"
         "      positions[n * 3 + 2] = -y;",
         "      const world = (person) => projection?.point(person.x, person.y, 0.55) ?? [person.x, 0.55, -person.y];\n"
         "      const start = world(agent);\n"
         "      const end = j === undefined ? start : world(hiAgents[j]);\n"
         "      for (let axis = 0; axis < 3; axis++) positions[n * 3 + axis] = THREE.MathUtils.lerp(start[axis], end[axis], a);"),
        ("updateTrajectoryPoints(trajectoryPoints, tau);", "updateTrajectoryPoints(trajectoryPoints, tau, projection);"),
    )
    for old, new in changes:
        source = replace_once(source, old, new)
    source = replace_once(
        source,
        "  const fieldForHeat = playback.kind === 'trajectory'\n    ? trajectoryToField(playback, scene)\n    : playback;",
        "  const fieldForHeat = adaptDerivedField(field);",
    )
    return viewer_live_script(source)


def viewer_live_script(source):
    source = ('import { connectLiveViewer } from "./workbench-live.js";\n' + source)
    changes = (
        ("import { loadWorkbenchView }", "import { loadWorkbenchView, requestLiveWorkbench }"),
        ("  const {scene: rawScene, trajectory: rawPlayback, analysis: rawAnalysis, field} =\n"
         "    await loadWorkbenchView(params.get('run'), params.get('view') || 'baseline');",
         """  const liveId = params.get('live');
  const live = liveId ? await requestLiveWorkbench(liveId) : null;
  const {scene: rawScene, trajectory: rawPlayback, analysis: rawAnalysis, field} = live
    ? {scene: live.layout, trajectory: {source: live.source, scene_id: live.layout.scene_id,
      scene_revision: live.layout.scene_revision, frames: [live.frame]}}
    : await loadWorkbenchView(params.get('run'), params.get('view') || 'baseline');"""),
        ("`${sourceLabel(rawPlayback.source)} · 热力来自 D 的轨迹聚合`",
         "live ? 'STDDN · 实时仿真' : `${sourceLabel(rawPlayback.source)} · 热力来自 D 的轨迹聚合`"),
        ("label: 'CrowdTurb 预演'", "label: live ? 'CrowdTurb 实时仿真' : 'CrowdTurb 预演'"),
        ("  const fieldForHeat = adaptDerivedField(field);",
         "  const fieldForHeat = live ? trajectoryToField(playback, scene) : adaptDerivedField(field);"),
        ("const dMax = robustDensityMax(scaleSource.frames);",
         "const dMax = live ? Math.max(live.threshold, 1 / (scene.grid.dx * scene.grid.dy)) : robustDensityMax(scaleSource.frames);"),
        ("  init3d(scene, playback, fieldForHeat, dMax, analysis);",
         "  if (live) document.getElementById('analysis-panel').hidden = true;\n"
         "  init3d(scene, playback, fieldForHeat, dMax, analysis, live);"),
        ("function init3d(scene, playback, fieldForHeat, dMax, analysis) {",
         "function init3d(scene, playback, fieldForHeat, dMax, analysis, live) {"),
        ("const agg3d = projection ? 1 : chooseHeatAggregation(scene.grid);",
         "const agg3d = projection || live ? 1 : chooseHeatAggregation(scene.grid);"),
        ("function createTrajectoryPoints(playback, colorHex, pointSize = 0.16) {",
         "function createTrajectoryPoints(playback, colorHex, pointSize = 0.16, capacity = 0) {"),
        ("frames.reduce((m, f) => Math.max(m, f.agents.length), 0);",
         "frames.reduce((m, f) => Math.max(m, f.agents.length), capacity);"),
        ("createTrajectoryPoints(playback, 0x8ff0cd, trajPointSize)",
         "createTrajectoryPoints(playback, 0x8ff0cd, trajPointSize, live?.capacity)"),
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
      trajectoryPoints.frames = [latestPeople];
      trajectoryPoints.idIndexPerFrame = [new Map(latestPeople.agents.map((person, index) => [person.id, index]))];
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
    html = re.sub(r'<title>.*?</title>', '<title>CrowdTurb 人流回放</title>', html, count=1)
    html = re.sub(r'<header class="app-header">.*?</header>', "", html, count=1, flags=re.S)
    html = re.sub(r'<footer class="page-footer">.*?</footer>', "", html, count=1, flags=re.S)
    return re.sub(
        r'<div class="mock-banner" role="note">.*?</div>',
        '<div class="mock-banner" role="note">正在载入回放</div>',
        html, count=1, flags=re.S,
    )
