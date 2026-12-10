"use strict";
const D = window.CROWD_EXAMPLE;
const $ = id => document.getElementById(id);
const defaults = () => ({step: 1, unlocked: 1, counts: [36, 36], horizon: 60, baselineLoaded: false,
  width: 1, budget: 1, floor: 1, object: "stair", time: 0, mobileSide: "baseline", decision: null, editingChange: false});
let state = defaults(), route = "home", returnRoute = "home", playing = false, lastPaint = 0;
try {
  const saved = JSON.parse(localStorage.getItem("crowdturb-flow-sketch-v1"));
  if (saved && Number.isInteger(saved.step) && saved.step >= 1 && saved.step <= 5) {
    state = {...defaults(), ...saved};
    if (![1, 3.2, 4].includes(state.width)) state.width = 1;
    if (![0, 1, 2].includes(state.floor)) state.floor = 1;
    if (!["baseline", "S0002", null].includes(state.decision)) state.decision = null;
  }
} catch {}
const names = ["准备场馆", "设置人群", "运行原方案", "修改并比较", "保存结论"];
const descriptions = ["确认两层、出口和楼梯。图上只保留必要标记，详细信息跟随选择。",
  "先把人数、去向和观察时长说清楚，再运行原方案。",
  "原方案保留不动。此草图读取已有的真实计算记录，不启动新仿真。",
  "从原方案复制，只改变一处楼梯。两边人数和观察时长保持相同。",
  "记录你的选择与理由。正式工作台及原来的计算结果不会被覆盖。"];

function persist() {
  try { localStorage.setItem("crowdturb-flow-sketch-v1", JSON.stringify(state)); } catch {}
}
function notice(text, error = false) {
  $("notice").textContent = text; $("notice").hidden = !text;
  $("notice").classList.toggle("error", error);
}
function modal(title, body) {
  $("dialog-content").innerHTML = `<h2>${title}</h2>${body}`;
  $("dialog").showModal();
}
function exampleMatches() { return state.counts?.[0] === 36 && state.counts?.[1] === 36 && state.horizon === 60; }
function stopPlayback() { playing = false; if ($("play")) $("play").textContent = "播放这一段"; persist(); }
function navigate(next) {
  stopPlayback(); route = next;
  for (const id of ["home", "workspace", "study", "history"]) $(id).hidden = id !== (next === "work" ? "workspace" : next);
  $("resume").hidden = state.unlocked === 1;
  notice("");
  if (next === "work") renderWork();
  if (next === "study") renderStudy();
  if (next === "history") renderHistory();
  history.replaceState(null, "", `#${next === "work" ? `step-${state.step}` : next}`);
  window.scrollTo(0, 0);
}
function enterStep(step) {
  if (step > state.unlocked) return;
  state.step = step; persist(); navigate("work");
}
function footer(nextText, action, note, disabled = false) {
  $("step-footer").innerHTML = `<p class="footer-note">${note}</p><div class="footer-buttons">${state.step > 1 ? '<button data-action="back">上一步</button>' : '<button data-action="home">返回首页</button>'}<button class="primary" id="next" data-action="${action}" ${disabled ? "disabled" : ""}>${nextText}</button></div>`;
}
function floorButtons() {
  return `<div class="floor-buttons" role="group" aria-label="查看位置">${["一楼", "二楼", "楼梯"].map((label, i) => `<button data-floor="${i}" aria-pressed="${state.floor === i}">${label}</button>`).join("")}</div>`;
}
function mapShell(view, label) {
  return `<div class="map ${state.mobileSide === view ? "mobile-visible" : ""}" data-view="${view}"><div class="map-title"><strong>${label}</strong><span class="frame-count" data-count="${view}"></span></div><div data-map="${view}"></div></div>`;
}
function legend() {
  const people = state.step === 4
    ? '<span><i class="person-dot"></i>原方案人员 / 曲线</span><span><i style="background:#bd6a24"></i>修改方案人员 / 曲线</span>'
    : '<span><i class="person-dot"></i>已保存轨迹中的人员</span>';
  return `<div class="legend">${people}<span><i class="exit-dot"></i>外部出口</span><span>虚线框：楼梯连接位置</span></div>`;
}
function viewTools() {
  return `<div class="map-toolbar">${floorButtons()}<div><button data-action="3d">打开已有 3D 回放</button></div></div>`;
}
function renderWork() {
  $("steps").innerHTML = names.map((name, i) => `<button class="step-button ${i + 1 === state.step ? "active" : ""}" data-step="${i + 1}" ${i + 1 > state.unlocked ? "disabled" : ""} ${i + 1 === state.step ? 'aria-current="step"' : ""}><span>${i + 1 < state.step ? "✓" : i + 1}</span><span>${name}<small>${i + 1 === state.step ? "当前步骤" : i + 1 <= state.unlocked ? "可以返回查看" : "完成前一步后继续"}</small></span></button>`).join("");
  $("step-kicker").textContent = `第 ${state.step} 步，共 5 步`;
  $("step-title").textContent = names[state.step - 1];
  $("step-description").textContent = descriptions[state.step - 1];
  $("source-context").textContent = state.decision ? "草图中已记录选择；原结果保留。" : "只读取已保存的真实记录，不生成新结果。";
  if (state.step === 1) renderScene();
  if (state.step === 2) renderPeople();
  if (state.step === 3) renderBaseline();
  if (state.step === 4) renderComparison();
  if (state.step === 5) renderSaved();
  paintMaps(); paintCurve();
}
function renderScene() {
  state.time = 0;
  $("stage-content").innerHTML = `<div class="grid-edit"><div>${viewTools()}${mapShell("baseline", "原方案 · 2D 场馆")}<div class="object-list" role="group" aria-label="选择对象"><button data-object="stair">楼梯</button><button data-object="exit">一楼外部出口</button><button data-object="crowd">初始人群</button></div><p class="small muted" id="selected-summary"></p>${legend()}</div><aside class="details-panel"><h2>当前场馆</h2><dl><dt>楼层</dt><dd>两层</dd><dt>原方案楼梯</dt><dd>2 米</dd><dt>每层人数</dt><dd>36 人</dd><dt>主要去向</dt><dd>一楼外部出口</dd></dl><p>本稿展示已有场馆。图纸上传和任意对象编辑在正式接入时提供，不用示例结果替代新布局的计算。</p></aside></div><div class="check"><strong>示例场馆已有几何与轨迹校验记录。</strong><p class="muted small">二楼经楼梯到一楼离场；所见画面来自已保存的通行区域。这里不作现实建筑合规认证。</p></div>`;
  footer("下一步：设置人群", "next-scene", "原方案保持 2 米楼梯；稍后复制方案，再试修改。");
  updateSelectedSummary();
}
function renderPeople() {
  $("stage-content").innerHTML = `<div class="form-grid"><label for="people-0">一楼初始人数<input id="people-0" type="number" min="0" step="1" value="${state.counts[0] ?? ""}"></label><label for="people-1">二楼初始人数<input id="people-1" type="number" min="0" step="1" value="${state.counts[1] ?? ""}"></label><label for="horizon">观察多久（秒）<input id="horizon" type="number" min="0.08" max="128" step="0.08" value="${state.horizon ?? ""}"></label><div class="field"><span>人群的任务</span><p>从仿真开始时一起离开，最终从一楼外部出口离场。</p></div></div><div class="input-summary" id="people-summary"></div><div id="form-errors" class="form-errors" role="alert"></div><button data-action="restore-example">恢复 36 + 36 人、60 秒示例</button><details class="note"><summary>其他人数为什么暂时不能继续？</summary><p>此稿只包含这组设置的真实记录。你可以检查表单和提示，但修改人数或时长后，必须在正式接入计算后才能得到新结果；不会给你展示不匹配的旧数字。</p></details>`;
  footer("下一步：运行原方案", "next-people", "先确认这次要比较的是同一批人、同样的观察时长。");
  updatePeopleValidation();
}
function updatePeopleValidation() {
  const errors = [];
  for (let i = 0; i < 2; i++) {
    const invalid = !Number.isInteger(state.counts[i]) || state.counts[i] < 0 || state.counts[i] > 500;
    $("people-" + i).setAttribute("aria-invalid", String(invalid));
    if (invalid) errors.push(`<a href="#people-${i}">${i + 1} 楼人数需要填写 0～500 的整数。</a>`);
  }
  const invalidTime = !Number.isFinite(state.horizon) || state.horizon <= 0 || state.horizon > 128;
  $("horizon").setAttribute("aria-invalid", String(invalidTime));
  if (invalidTime) errors.push('<a href="#horizon">观察时长需要大于 0 且不超过 128 秒。</a>');
  $("form-errors").innerHTML = errors.join("<br>");
  const total = state.counts.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
  $("people-summary").innerHTML = `<strong>这次共 ${total} 人，观察 ${Number.isFinite(state.horizon) ? state.horizon : "待填写"} 秒。</strong><p>${errors.length ? "请先修正上方填写问题。" : exampleMatches() ? "与已保存的真实示例一致，可以继续。" : "这组设置还没有已保存的示例结果。请恢复示例，或等待正式计算接入。"}</p>`;
  $("next").disabled = errors.length > 0 || !exampleMatches();
}
function metrics(view) {
  const t = D.views[view].timing;
  return `<div class="metrics"><div class="metric"><span>60 秒结束后，还剩多少人</span><strong>${t.remaining_people} 人</strong><small>初始 ${t.initial_people} 人，全部有退出记录</small></div><div class="metric"><span>最后一人离开需要多久</span><strong>${t.completion_s.toFixed(2)} 秒</strong><small>从仿真开始计时</small></div><div class="metric"><span>90% 的人什么时候已离开</span><strong>${t.t90_s.toFixed(2)} 秒</strong><small>至少 65 人；同时保留最后一人时间</small></div></div>`;
}
function playbackTools() {
  return `<div class="play-controls"><button id="play" data-action="play">播放这一段</button><label for="timeline" class="small">查看时刻</label><input id="timeline" type="range" min="0" max="60" step="0.08" value="${state.time}"><output id="time-label">${state.time.toFixed(2)} 秒 / 60 秒</output></div><p class="small muted">位置按已有记录帧显示，精确完成时间取退出事件。点击下方曲线，也可以跳到相应时刻。</p><div class="chart"><h3>累计离场过程：横轴为时间，纵轴为已离场人数</h3><div id="curve"></div></div>`;
}
function renderBaseline() {
  if (!state.baselineLoaded) {
    $("stage-content").innerHTML = '<div class="input-summary"><strong>原方案：2 米楼梯，72 人，观察 60 秒。</strong><p>正式版本会在这里开始计算。本草图先读取已经保存的真实结果，让你检查操作和解释是否清楚。</p></div><button class="primary" id="load-baseline" data-action="load-baseline">读取原方案示例结果</button><p class="small muted">不会启动新仿真，不改变正式工作台。</p>';
    footer("先读取原方案结果", "load-baseline", "程序算完与所有人离场是两件事；结果中会分别说明。", true);
    return;
  }
  $("stage-content").innerHTML = `<div class="result-head"><h2>72 人都已离场，最后一人于 55.20 秒离开。</h2><p>这是已保存的原方案结果。接下来复制它，再只改变一处楼梯。</p></div>${metrics("baseline")}${viewTools()}${mapShell("baseline", "原方案 · 2 米楼梯")}${legend()}${playbackTools()}`;
  footer("复制原方案，试着修改", "next-baseline", "原方案和退出记录保留，不在原结果上直接改布局。");
}
function hasCandidateData() { return state.width === 1 && state.budget >= 0 && Number.isFinite(state.budget); }
function renderComparison() {
  const expansion = Math.max(0, state.width - 2);
  const over = !Number.isFinite(state.budget) || state.budget < 0 || expansion > state.budget + 1e-9;
  const available = hasCandidateData() && !over;
  const chooser = `<h2>只改变楼梯宽度，其余条件沿用原方案。</h2><div class="plan-picker" role="group" aria-label="选择楼梯修改方案">${[1, 3.2, 4].map(width => `<button class="plan-option" data-width="${width}" aria-pressed="${state.width === width}"><strong>楼梯改为 ${width.toFixed(1)} 米</strong><small>${width === 1 ? "有真实示例结果 · 不增加拓宽量" : `需加宽 ${(width - 2).toFixed(1)} 米 · 原实验未运行`}</small></button>`).join("")}</div><div class="select-summary"><span class="small muted">当前只改这一处楼梯；仍为 72 人、60 秒。</span><label class="field">允许楼梯最多加宽多少米<input id="budget" type="number" min="0" max="4" step="0.1" value="${state.budget ?? ""}"></label></div>`;
  let body;
  if (!available) {
    body = `<div class="not-run"><h2>${over ? "这项修改超出了允许范围，还没有运行。" : "这项修改尚无真实结果，暂时不能比较。"}</h2><p>${over ? `需要加宽 ${expansion.toFixed(1)} 米，你允许的是 ${Number.isFinite(state.budget) ? state.budget : "待填写"} 米。请改选方案或检查允许范围。` : "扩大允许范围并不会自动生成结果。正式接入计算后，才能评价这个布局；草图不会给它补造数字。"}</p><p class="small">可以先选择 1 米楼梯，体验已有真实记录的比较过程。</p></div>`;
  } else {
    body = `<div class="result-head"><h2>多数人略早离开，最后一人却更晚。</h2><p>不直接说“整体改善”。下面把好处和代价放在一起，由你选择。</p></div><table class="compare-table"><thead><tr><th scope="col">要回答的问题</th><th scope="col">原方案 · 2 米</th><th scope="col">修改方案 · 1 米</th><th scope="col">这次的差别</th></tr></thead><tbody><tr><th scope="row">60 秒后还剩多少人</th><td>0 人</td><td>0 人</td><td>相同</td></tr><tr><th scope="row">最后一人何时离开</th><td>55.20 秒</td><td>56.96 秒</td><td>晚 1.76 秒</td></tr><tr><th scope="row">90% 人员何时离开</th><td>43.60 秒</td><td>43.20 秒</td><td>早 0.40 秒</td></tr></tbody></table><div class="note"><strong>当前先解释取舍，不给没有依据的总分。</strong><p>拥堵量对测量办法和门槛敏感，不能因为略有降低就认定这个布局整体更好。<button data-action="study">看看换量尺会怎样</button></p></div>${viewTools()}<div class="comparison-view-mobile"><button data-side="baseline">查看原方案</button><button data-side="S0002">查看修改方案</button></div><div class="pair">${mapShell("baseline", "原方案 · 2 米楼梯")}${mapShell("S0002", "修改方案 · 1 米楼梯")}</div>${legend()}${playbackTools()}<div class="compare-actions"><button class="primary" data-decision="baseline">保留原方案</button><button data-decision="S0002">采用修改方案继续编辑</button></div><p class="small muted">选择仅记录在本草图。缩窄是否符合现实约束，仍需建筑与模型方面的复核。</p>`;
  }
  $("stage-content").innerHTML = `<details id="candidate-changes" class="change-panel" ${state.editingChange ? "open" : ""}><summary>本次示例改动：楼梯 2 → ${state.width.toFixed(1)} 米 · 查看或更换修改</summary>${chooser}</details>` + body;
  $("step-footer").innerHTML = '<button data-action="back">返回原方案结果</button><p class="footer-note">未运行的方案不显示成零指标，也不参与推荐。原方案记录保留。</p>';
}
function renderSaved() {
  const selected = state.decision === "S0002" ? "修改方案：楼梯 1 米" : "原方案：楼梯 2 米";
  $("stage-content").innerHTML = `<div class="result-head"><h2>已在草图中记录你的选择。</h2><p>这只是流程草图记录。正式场馆、旧计算结果和数据库都保持原样。</p></div><div class="saved"><h2>${selected}</h2><dl><dt>比较条件</dt><dd>两层 72 人，观察 60 秒</dd><dt>这次看见的取舍</dt><dd>1 米方案的 90% 离场时间早 0.40 秒，但全部离场晚 1.76 秒</dd><dt>原始记录</dt><dd>保留已保存的原方案及修改方案轨迹</dd><dt>接下来</dt><dd>可以继续尝试修改，或导出这次的选择说明</dd></dl><div class="actions"><button data-action="export">下载选择说明</button><button data-action="history">查看草图记录</button></div></div>`;
  footer("回到比较，再试一种修改", "back-compare", "正式接入时，会从选定方案创建新草稿，并保留这一次的历史结果。");
}
function getFrame(view) {
  return D.views[view].frames.findLast(f => f.time <= state.time) || D.views[view].frames[0];
}
function paintMaps() {
  document.querySelectorAll("[data-map]").forEach(host => {
    const view = host.dataset.map, data = D.views[view], g = data.grid;
    const section = state.floor === 2 ? {row: data.building.stair.row, rows: data.building.stair.rows} : data.building.floors[state.floor];
    const x0 = state.floor === 2 ? Math.max(0, Math.floor(data.building.stair.x_m / g.dx) - 7) : 0;
    const width = state.floor === 2 ? Math.min(14, g.nx - x0) : g.nx;
    const height = section.rows;
    const parts = [`<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${state.floor === 2 ? "楼梯" : (state.floor + 1) + "楼"}已保存人员位置" data-action="focus-stair"><rect width="${width}" height="${height}" fill="#d9e0e7"/>`];
    for (let y = section.row; y < section.row + height; y++) {
      for (const [start, count] of data.rows[y]) {
        const left = Math.max(start, x0), right = Math.min(start + count, x0 + width);
        if (right > left) parts.push(`<rect x="${left - x0}" y="${height - (y - section.row) - 1}" width="${right - left}" height="1.01" fill="#fff"/>`);
      }
    }
    for (const exit of data.exits) for (const [x, y] of exit.cells) {
      if (y >= section.row && y < section.row + height && x >= x0 && x < x0 + width) parts.push(`<rect x="${x - x0}" y="${height - (y - section.row) - 1}" width="1" height="1" fill="#27867c"/>`);
    }
    if (state.floor !== 2 && state.object === "stair") {
      const stair = data.building.stair, y = state.floor === 0 ? stair.lower_y_m : stair.upper_y_m;
      parts.push(`<rect x="${stair.left_m / g.dx - x0}" y="${height - y / g.dy - 1}" width="${(stair.right_m - stair.left_m) / g.dx}" height="2" fill="#bd6a2420" stroke="#bd6a24" stroke-width=".25" stroke-dasharray=".7 .4"/>`);
    }
    let visible = 0;
    for (const [x, y] of getFrame(view).people) {
      const px = (x - g.origin[0]) / g.dx - x0, py = (y - g.origin[1]) / g.dy - section.row;
      if (px >= 0 && px <= width && py >= 0 && py < height) {
        visible++;
        parts.push(`<circle cx="${px}" cy="${height - py}" r="${state.floor === 2 ? .2 : .34}" fill="${view === "baseline" ? "#28688a" : "#bd6a24"}"/>`);
      }
    }
    host.innerHTML = parts.join("") + "</svg>";
    const count = document.querySelector(`[data-count="${view}"]`);
    if (count) count.textContent = `当前画面 ${visible} 人`;
  });
  if ($("time-label")) $("time-label").textContent = `${state.time.toFixed(2)} 秒 / 60 秒`;
  if ($("timeline")) $("timeline").value = state.time;
}
function paintCurve() {
  if (!$("curve")) return;
  const w = Math.max(280, $("curve").clientWidth), h = 185, left = 36, right = w - 17, bottom = h - 30;
  const x = t => left + t / 60 * (right - left), y = n => bottom - n / 72 * (bottom - 12);
  const parts = [`<svg viewBox="0 0 ${w} ${h}" aria-label="累计离场人数随时间变化，点击可以跳到时刻" role="img"><path d="M${left} 10V${bottom}H${right}" fill="none" stroke="#c6d2df"/>`];
  for (const n of [0, 36, 72]) parts.push(`<text x="${left - 8}" y="${y(n) + 4}" text-anchor="end">${n}</text>`);
  for (const t of [0, 15, 30, 45, 60]) parts.push(`<text x="${x(t)}" y="${h - 7}" text-anchor="middle">${t} 秒</text>`);
  const views = state.step === 4 ? ["baseline", "S0002"] : ["baseline"];
  for (const view of views) {
    let path = `M${x(0)} ${y(0)}`;
    D.views[view].exit_times.forEach((t, i) => { path += `H${x(t)}V${y(i + 1)}`; });
    path += `H${x(60)}`;
    parts.push(`<path d="${path}" fill="none" stroke="${view === "baseline" ? "#28688a" : "#bd6a24"}" stroke-width="2"/>`);
  }
  parts.push(`<line x1="${x(state.time)}" x2="${x(state.time)}" y1="10" y2="${bottom}" stroke="#8093a7" stroke-dasharray="4 4"/></svg>`);
  $("curve").innerHTML = parts.join("");
}
function updateSelectedSummary() {
  if ($("selected-summary")) $("selected-summary").textContent = ({stair: "当前选中楼梯：原方案宽 2 米，连接两层；稍后复制方案后再修改。", exit: "外部出口在一楼；二楼人员先经过楼梯。绿色标记表示出口，不是优劣评分。", crowd: "初始每层 36 人。图上显示的是实际保存的初始位置，不是装饰粒子。"})[state.object];
}
function paintTime() { paintMaps(); paintCurve(); }
function tick(now) {
  if (!playing) return;
  if (now - lastPaint >= 80) {
    state.time = Math.min(60, state.time + (now - lastPaint) / 1000);
    lastPaint = now; paintTime();
    if (state.time >= 60) stopPlayback();
  }
  if (playing) requestAnimationFrame(tick);
}
function renderStudy() {
  const row = D.sensitivity.find(r => r.config === $("estimator").value && Number(r.threshold) === Number($("threshold").value));
  const candidate = row.candidates.find(c => c.candidate_id === "S0002");
  const labels = {improved: "当前拥堵指标下：修改方案数值更低", worsened: "当前拥堵指标下：修改方案数值更高", unchanged: "这把量尺下：未检出拥堵量差异"};
  const value = number => number.toFixed(3).replace(/\.?0+$/, "") || "0";
  $("study-result").innerHTML = `<div class="study-values"><div><span>2 米原方案</span><strong>${value(row.baseline_congestion_area_time)}</strong><small>平方米·秒</small></div><div><span>1 米修改方案</span><strong>${value(candidate.congestion_area_time)}</strong><small>平方米·秒</small></div><div><span>修改方案减去原方案</span><strong>${candidate.delta > 0 ? "+" : ""}${value(candidate.delta)}</strong><small>平方米·秒</small></div></div><h2>${labels[candidate.status]}</h2><p>${row.baseline_congestion_area_time === 0 && candidate.congestion_area_time === 0 ? "两边都没有达到这个测量配置的门槛。这不等于没有受阻，更不等于已经证明安全。" : "这里只评价这一种拥堵量，不能概括成整体更好或更坏。"}</p><div class="note"><strong>轨迹、人数与模型没有换。</strong><p>最后一人仍然分别在 55.20 和 56.96 秒离开。改变的是测量方式与研究门槛；这些参数没有写入正式产品默认值。</p></div>`;
}
function notes() { try { return JSON.parse(localStorage.getItem("crowdturb-flow-notes-v1")) || []; } catch { return []; } }
function renderHistory() {
  const items = notes();
  $("history-list").innerHTML = items.length ? items.map(item => `<div class="history-item"><h2>${item.decision === "S0002" ? "采用 1 米修改方案继续编辑" : "保留 2 米原方案"}</h2><p>72 人 · 60 秒 · 草图中的选择记录</p><p>原方案与修改方案的真实记录均保留；本条不代表新的正式计算。</p><button data-action="back-compare">重看比较依据</button></div>`).join("") : '<p class="empty-note">还没有在草图中保存选择。走完示例比较后，记录会出现在这里。</p>';
}
function choose(decision) {
  if (!hasCandidateData()) return;
  state.decision = decision; state.unlocked = 5; state.step = 5;
  try { localStorage.setItem("crowdturb-flow-notes-v1", JSON.stringify([{decision, time: new Date().toISOString()}, ...notes()].slice(0, 20))); } catch {}
  persist(); navigate("work");
}
function exportNote() {
  const label = state.decision === "S0002" ? "采用 1 米修改方案继续编辑" : "保留 2 米原方案";
  const text = `流构流程草图 · 我的选择\n\n选择：${label}\n条件：两层 72 人，观察 60 秒\n原方案：全部离场 55.20 秒；90% 离场 43.60 秒\n1 米修改方案：全部离场 56.96 秒；90% 离场 43.20 秒\n取舍：多数人略早，最后一人更晚。\n\n这是草图中的阅读与操作记录，不会修改正式工作台或原计算结果。\n示例归档 SHA-256：${D.meta.archive_sha256}\n`;
  const url = URL.createObjectURL(new Blob(["\ufeff" + text], {type: "text/plain;charset=utf-8"}));
  const a = document.createElement("a"); a.href = url; a.download = "流构-示例选择说明.txt"; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
document.addEventListener("click", event => {
  const button = event.target.closest("button,[data-action]");
  if (!button || button.disabled) return;
  if (button.dataset.step) { enterStep(Number(button.dataset.step)); return; }
  if (button.dataset.floor) { state.floor = Number(button.dataset.floor); persist(); renderWork(); return; }
  if (button.dataset.object) { state.object = button.dataset.object; updateSelectedSummary(); paintMaps(); return; }
  if (button.dataset.width) { state.width = Number(button.dataset.width); persist(); stopPlayback(); renderWork(); return; }
  if (button.dataset.side) { state.mobileSide = button.dataset.side; persist(); renderWork(); return; }
  if (button.dataset.decision) { choose(button.dataset.decision); return; }
  switch (button.dataset.action) {
    case "home": navigate("home"); break;
    case "start": state = defaults(); persist(); navigate("work"); break;
    case "resume": navigate("work"); break;
    case "next-scene": state.unlocked = Math.max(2, state.unlocked); enterStep(2); break;
    case "next-people": if (exampleMatches()) { state.unlocked = Math.max(3, state.unlocked); enterStep(3); } break;
    case "load-baseline": if (exampleMatches()) { state.baselineLoaded = true; state.unlocked = Math.max(4, state.unlocked); persist(); renderWork(); } break;
    case "next-baseline": if (state.baselineLoaded) enterStep(4); break;
    case "back": enterStep(Math.max(1, state.step - 1)); break;
    case "back-compare": if (state.unlocked >= 4) enterStep(4); break;
    case "restore-example": state.counts = [36, 36]; state.horizon = 60; state.baselineLoaded = false; state.unlocked = 2; persist(); renderWork(); break;
    case "study": returnRoute = route; navigate("study"); break;
    case "history": returnRoute = route; navigate("history"); break;
    case "return": navigate(returnRoute === "study" || returnRoute === "history" ? "home" : returnRoute); break;
    case "toggle-steps": $("workspace").classList.toggle("show-steps"); button.setAttribute("aria-expanded", String($("workspace").classList.contains("show-steps"))); break;
    case "focus-stair": state.object = "stair"; updateSelectedSummary(); paintMaps(); break;
    case "play": if (playing) stopPlayback(); else { if (state.time >= 60) state.time = 0; playing = true; lastPaint = performance.now(); $("play").textContent = "暂停"; requestAnimationFrame(tick); } break;
    case "export": exportNote(); break;
    case "close-dialog": $("dialog").close(); break;
    case "observe": modal("持续人流观察是另一条路线", "<p>它观察不断进入、离开和跨层的人群，不用“全部离场时间”评价。</p><p>正式接入时提供暂停、继续、入场率和布局调整。本稿先检查它与固定人群比较的入口分工，不制造假的实时人流。</p>"); break;
    case "3d": modal("3D 作为可选回放", '<p>编辑和分析默认留在 2D，3D 用于理解空间与展示。下面可以打开本机已有工作台的真实回放；它与此草图是独立页面。</p><p><a href="http://127.0.0.1:8770/viewer/index.html?run=preview-1fa5d9789bf049f392a38fa4549a74e4&view=baseline" target="_blank" rel="noopener">打开已有原方案回放</a></p><p class="small muted">需要原工作台仍在 8770 运行；本草图不会为回放启动新计算。</p>'); break;
    case "source": modal("数据来源与草图边界", `<p>场景、人员位置、退出事件来自此前真实 STDDN 归档；时间与人数已核对。研究检查复用相同轨迹，没有重新运行人群。</p><p>本稿只支持这组真实示例，其他人数、图纸导入和完整编辑仍需正式接入。图中的位置仅作显示精度缩减，原始轨迹未改。</p><p class="small muted">模型与建筑适用性仍需评审。原始记录校验摘要：</p><code class="small" style="overflow-wrap:anywhere">${D.meta.archive_sha256}</code>`); break;
  }
});
document.addEventListener("input", event => {
  const {id, valueAsNumber} = event.target;
  if (id === "people-0" || id === "people-1" || id === "horizon") {
    if (id === "horizon") state.horizon = valueAsNumber; else state.counts[Number(id.at(-1))] = valueAsNumber;
    state.baselineLoaded = false; state.decision = null; state.unlocked = 2; persist(); updatePeopleValidation();
  }
  if (id === "timeline") { state.time = valueAsNumber; paintTime(); }
});
document.addEventListener("change", event => {
  if (event.target.id === "budget") { state.budget = event.target.valueAsNumber; persist(); renderWork(); }
  if (event.target.id === "estimator" || event.target.id === "threshold") renderStudy();
  if (event.target.id === "timeline") persist();
});
document.addEventListener("toggle", event => {
  if (event.target.id === "candidate-changes") { state.editingChange = event.target.open; persist(); }
}, true);
document.addEventListener("click", event => {
  if (event.target.closest("#curve svg")) {
    const rect = $("curve").getBoundingClientRect();
    state.time = Math.max(0, Math.min(60, (event.clientX - rect.left - 36) / (rect.width - 53) * 60));
    paintTime(); persist();
  }
  if (event.target.matches('.form-errors a')) { event.preventDefault(); document.querySelector(event.target.getAttribute("href"))?.focus(); }
});
window.addEventListener("resize", () => paintCurve());
navigate("home");
