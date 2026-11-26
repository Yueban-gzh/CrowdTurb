import { requestLiveWorkbench } from "./workbench-api.js";

export function connectLiveViewer(initial, onFrame) {
  let latest = initial;
  let timer;
  let queue = Promise.resolve();
  let disconnected = false;
  let stopped = false;
  const play = document.getElementById("btn-play");

  function notify(message) {
    window.parent.postMessage({live_id: initial.live_id, ...message}, location.origin);
  }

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
    if (changed || packet === initial) onFrame(packet.frame);
    notify({type: "crowdturb:live-frame", frame: packet.frame, running: packet.running,
      version: packet.version, rates: packet.rates});
  }

  function error(error) {
    disconnected = true;
    clearTimeout(timer);
    play.textContent = "重连";
    notify({type: "crowdturb:live-error", message: error.message});
  }

  function schedule(start) {
    clearTimeout(timer);
    if (!stopped && !disconnected && latest.running) {
      timer = setTimeout(() => send("step", () => ({version: latest.version, step: latest.frame.step})),
        Math.max(0, latest.dt * 1000 - (performance.now() - start)));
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
