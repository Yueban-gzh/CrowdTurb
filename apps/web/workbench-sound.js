const STORAGE_KEY = "crowdturb.workbench.sound";

class WorkbenchSound {
  constructor() {
    this.enabled = true;
    this.context = null;
    this.master = null;
    try {
      this.enabled = localStorage.getItem(STORAGE_KEY) !== "off";
    } catch {
      this.enabled = true;
    }
  }

  get available() {
    return typeof window !== "undefined" && Boolean(window.AudioContext || window.webkitAudioContext);
  }

  save() {
    try {
      localStorage.setItem(STORAGE_KEY, this.enabled ? "on" : "off");
    } catch {
      // Storage can be unavailable in private or embedded contexts.
    }
  }

  async unlock() {
    if (!this.enabled || !this.available) return;
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!this.context) {
      this.context = new Ctor();
      this.master = this.context.createGain();
      this.master.gain.value = 0.075;
      this.master.connect(this.context.destination);
    }
    if (this.context.state === "suspended") {
      try {
        await this.context.resume();
      } catch {
        // A later gesture can retry.
      }
    }
  }

  toggle() {
    this.enabled = !this.enabled;
    this.save();
    if (this.enabled) this.unlock();
    return this.enabled;
  }

  tone(frequency, {
    endFrequency = frequency,
    duration = 0.06,
    volume = 0.035,
    type = "triangle",
    delay = 0,
  } = {}) {
    if (!this.enabled || !this.context || !this.master) return;
    const start = this.context.currentTime + delay;
    const oscillator = this.context.createOscillator();
    const gain = this.context.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, start);
    oscillator.frequency.exponentialRampToValueAtTime(Math.max(40, endFrequency), start + duration);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(volume, start + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    oscillator.connect(gain);
    gain.connect(this.master);
    oscillator.start(start);
    oscillator.stop(start + duration + 0.02);
  }

  play(kind) {
    if (!this.enabled) return;
    this.unlock().then(() => {
      if (!this.context) return;
      if (kind === "press") {
        this.tone(170, { endFrequency: 118, duration: 0.09, volume: 0.045, type: "sine" });
        this.tone(760, { endFrequency: 540, duration: 0.035, volume: 0.018, type: "triangle", delay: 0.012 });
      } else if (kind === "success") {
        this.tone(523.25, { duration: 0.11, volume: 0.032, type: "sine" });
        this.tone(783.99, { duration: 0.16, volume: 0.028, type: "sine", delay: 0.085 });
      } else if (kind === "error") {
        this.tone(196, { endFrequency: 130, duration: 0.18, volume: 0.04, type: "sawtooth" });
      } else if (kind === "live") {
        this.tone(329.63, { endFrequency: 493.88, duration: 0.12, volume: 0.03, type: "sine" });
      } else if (kind === "toggle") {
        this.tone(392, { endFrequency: 587, duration: 0.07, volume: 0.03, type: "triangle" });
      } else {
        this.tone(620, { endFrequency: 780, duration: 0.04, volume: 0.024, type: "triangle" });
      }
    });
  }

  click(element) {
    if (!element || element.dataset.sound === "none") return;
    if (element.dataset.sound) {
      this.play(element.dataset.sound);
    } else if (element.matches(".primary, .heading-action button")) {
      this.play("press");
    } else {
      this.play("tick");
    }
  }

  success() { this.play("success"); }
  error() { this.play("error"); }
  live() { this.play("live"); }
}

export const workbenchSound = new WorkbenchSound();

export function bindSoundToggle(button) {
  if (!button) return;
  if (!workbenchSound.available) {
    button.hidden = true;
    return;
  }
  button.dataset.sound = "none";
  const render = () => {
    button.setAttribute("aria-pressed", String(workbenchSound.enabled));
    const label = button.querySelector(".sound-label");
    if (label) label.textContent = workbenchSound.enabled ? "SOUND ON" : "SOUND OFF";
    button.title = workbenchSound.enabled ? "关闭按钮声音反馈" : "开启按钮声音反馈";
  };
  button.addEventListener("click", () => {
    workbenchSound.toggle();
    render();
    if (workbenchSound.enabled) workbenchSound.play("toggle");
  });
  render();
}

export function installTactileFeedback() {
  const selector = "button, [role='tab']";
  document.addEventListener("pointerdown", (event) => {
    const target = event.target.closest(selector);
    if (!target || target.disabled) return;
    target.classList.add("is-pressed");
    workbenchSound.unlock();
  }, true);
  const release = (event) => {
    const target = event.target.closest(selector);
    if (target) target.classList.remove("is-pressed");
  };
  document.addEventListener("pointerup", release, true);
  document.addEventListener("pointercancel", release, true);
  document.addEventListener("click", (event) => {
    const target = event.target.closest(selector);
    if (!target || target.disabled) return;
    target.classList.remove("is-pressed");
    target.classList.add("is-tapped");
    window.setTimeout(() => target.classList.remove("is-tapped"), 500);
    workbenchSound.click(target);
  }, true);
}
