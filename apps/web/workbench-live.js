import { requestLiveWorkbench } from "./workbench-api.js";

export function connectLiveViewer(initial, onFrame) {
  let latest = initial;
  let timer;
  let queue = Promise.resolve();
  let disconnected = false;
  let stopped = false;
  const play = document.getElementById("btn-play");
  const panelToggle = document.getElementById("live-panel-toggle");
  const panelState = document.getElementById("live-panel-state");
  const rateInputs = [0, 1].map((index) => document.getElementById(`live-panel-rate-${index}`));
  const rateOutputs = [0, 1].map((index) => document.getElementById(`live-panel-out-${index}`));
  const trendCanvas = document.getElementById("live-trend");
  const trendHistory = [];

  function drawTrend() {
    if (!trendCanvas) return;
    const ctx = trendCanvas.getContext("2d");
    const W = trendCanvas.width;
    const H = trendCanvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "#fbf7ed";
    ctx.fillRect(0, 0, W, H);
    if (!trendHistory.length) {
      ctx.fillStyle = "#978c78";
      ctx.font = '10px "Cascadia Mono", monospace';
      ctx.fillText("等待帧", 14, 24);
      return;
    }
    const lastT = trendHistory.at(-1).t;
    const t0 = Math.max(0, lastT - 30);
    const t1 = Math.max(30, lastT);
    const vMax = Math.max(4, ...trendHistory.map((point) => point.value));
    const pad = {left: 26, right: 10, top: 14, bottom: 20};
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;
    const xOf = (t) => pad.left + ((t - t0) / Math.max(t1 - t0, 1e-9)) * plotW;
    const yOf = (v) => pad.top + plotH - (v / vMax) * plotH;
    ctx.strokeStyle = "rgba(90, 74, 48, .13)";
    ctx.lineWidth = 1;
    for (const ratio of [0, 0.5, 1]) {
      const y = pad.top + plotH * ratio;
      ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(W - pad.right, y); ctx.stroke();
    }
    ctx.fillStyle = "#978c78";
    ctx.font = '9px "Cascadia Mono", monospace';
    ctx.textAlign = "right";
    ctx.fillText(String(vMax), pad.left - 5, pad.top + 3);
    ctx.fillText("0", pad.left - 5, pad.top + plotH + 3);
    ctx.textAlign = "center";
    ctx.fillText(`${t0.toFixed(0)}s`, pad.left, H - 6);
    ctx.fillText(`${t1.toFixed(0)}s`, W - pad.right, H - 6);
    const line = new Path2D();
    trendHistory.forEach((point, index) => {
      const x = xOf(point.t);
      const y = yOf(point.value);
      if (index === 0) line.moveTo(x, y);
      else line.lineTo(x, y);
    });
    ctx.strokeStyle = "#b4562e";
    ctx.lineWidth = 1.8;
    ctx.stroke(line);
    const last = trendHistory.at(-1);
    ctx.fillStyle = "#b4562e";
    ctx.beginPath();
    ctx.arc(xOf(last.t), yOf(last.value), 3, 0, Math.PI * 2);
    ctx.fill();
  }

  function notify(message) {
    window.parent.postMessage({live_id: initial.live_id, ...message}, location.origin);
  }

  function renderPanel(packet) {
    const frame = packet.frame;
    const counts = frame.counts || [];
    const set = (id, value) => {
      const node = document.getElementById(id);
      if (node) node.textContent = value;
    };
    set("live-panel-time", `${Number(frame.time_s || 0).toFixed(2)} s`);
    const present = (counts[0] || 0) + (counts[1] || 0);
    set("live-panel-present", `${present} 人`);
    set("live-panel-split", `一楼 ${counts[0] || 0} · 二楼 ${counts[1] || 0}`);
    if (!trendHistory.length || frame.time_s > trendHistory.at(-1).t) {
      trendHistory.push({t: Number(frame.time_s) || 0, value: present});
      if (trendHistory.length > 600) trendHistory.shift();
      drawTrend();
    }
    set("live-panel-stair", `${counts[2] ?? 0} 人`);
    set("live-panel-exited", `${frame.exited ?? 0} 人`);
    set("live-panel-crossed", `上行 ${frame.crossed?.[1] ?? 0} · 下行 ${frame.crossed?.[0] ?? 0}`);
    if (panelState) {
      panelState.textContent = packet.running ? "LIVE" : "PAUSED";
      panelState.className = `status-badge ${packet.running ? "ok" : "warn"}`;
    }
    if (panelToggle) panelToggle.textContent = packet.running ? "暂停" : "继续";
    if (Array.isArray(packet.rates)) {
      packet.rates.forEach((rate, index) => {
        if (rateInputs[index]) rateInputs[index].value = String(rate);
        if (rateOutputs[index]) rateOutputs[index].value = `${Number(rate).toFixed(1)} 人/秒`;
      });
    }
  }

  function send(action, body) {
    clearTimeout(timer);
    queue = queue.then(async () => {
      if (stopped) return;
      const start = performance.now();
      try {
        const packet = await requestLiveWorkbench(initial.live_id, action, body?.());
        if (stopped) return;
        show(packet);
        schedule(start);
      } catch (failure) {
        if (!stopped) error(failure);
      }
    });
  }

  if (panelToggle) {
    panelToggle.addEventListener("click", () => {
      if (disconnected) send();
      else send("controls", () => ({running: !latest.running}));
    });
  }
  const panelReset = document.getElementById("live-panel-reset");
  if (panelReset) {
    panelReset.addEventListener("click", () => send("controls", () => ({reset: true})));
  }
  rateInputs.forEach((input, index) => {
    if (!input) return;
    input.addEventListener("input", () => {
      if (rateOutputs[index]) rateOutputs[index].value = `${Number(input.value).toFixed(1)} 人/秒`;
    });
    input.addEventListener("change", () => {
      send("controls", () => ({rates: rateInputs.map((item) => Number(item.value))}));
    });
  });

  function show(packet) {
    if (packet.layout_version !== initial.layout_version) {
      stopped = true;
      clearTimeout(timer);
      location.reload();
      return;
    }
    const changed = packet.version !== latest.version || packet.frame.step !== latest.frame.step;
    latest = packet;
    disconnected = false;
    play.textContent = packet.running ? "暂停" : "继续";
    renderPanel(packet);
    if (changed || packet === initial) onFrame(packet.frame);
    notify({type: "crowdturb:live-frame", frame: packet.frame, running: packet.running,
      version: packet.version, rates: packet.rates});
  }

  function error(error) {
    disconnected = true;
    clearTimeout(timer);
    play.textContent = "重连";
    if (panelToggle) panelToggle.textContent = "重连";
    if (panelState) {
      panelState.textContent = "已断开";
      panelState.className = "status-badge fail";
    }
    notify({type: "crowdturb:live-error", message: error.message});
  }

  function schedule(start) {
    clearTimeout(timer);
    if (!stopped && !disconnected && latest.running) {
      timer = setTimeout(() => send("step", () => ({version: latest.version, step: latest.frame.step})),
        Math.max(0, latest.dt * 1000 - (performance.now() - start)));
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || event.origin !== location.origin) return;
    if (event.data?.type === "crowdturb:live-control" && event.data.live_id === initial.live_id) {
      send("controls", () => event.data.controls);
    }
  });
  window.addEventListener("pagehide", () => {
    stopped = true;
    clearTimeout(timer);
  }, {once: true});

  show(initial);
  schedule(performance.now());
  return {
    toggle() {
      if (disconnected) send();
      else send("controls", () => ({running: !latest.running}));
    },
  };
}
