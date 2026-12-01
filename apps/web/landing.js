document.documentElement.classList.add("js");

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

async function runIntro() {
  const intro = document.querySelector("#intro");
  if (!intro) return;
  const seen = (() => {
    try {
      return sessionStorage.getItem("crowdturb.intro.seen") === "1";
    } catch {
      return false;
    }
  })();
  if (reduceMotion || seen || new URLSearchParams(location.search).get("intro") === "0") {
    intro.remove();
    return;
  }

  const lineA = document.querySelector("#intro-line-a");
  const lineB = document.querySelector("#intro-line-b");
  const skip = document.querySelector("#intro-skip");
  const textA = "让每一层人流";
  const textB = "成为可见的路径。";
  let finished = false;
  let skipped = false;
  const timer = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

  const finish = () => {
    if (finished) return;
    finished = true;
    try {
      sessionStorage.setItem("crowdturb.intro.seen", "1");
    } catch {
      // Storage is optional.
    }
    intro.classList.add("is-leaving");
    window.setTimeout(() => {
      intro.remove();
      document.body.classList.remove("intro-settling");
    }, 460);
  };

  const type = async (element, text) => {
    for (const char of text) {
      if (skipped) return;
      element.textContent += char;
      await timer(42);
    }
  };

  const skipIntro = () => {
    if (finished) return;
    skipped = true;
    finish();
  };
  skip.addEventListener("click", skipIntro);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !finished) skipIntro();
  });

  await type(lineA, textA);
  if (skipped) return;
  await timer(180);
  await type(lineB, textB);
  if (skipped) return;
  await timer(240);
  intro.classList.add("is-zoomed");
  await timer(1050);

  intro.classList.add("is-settling");
  document.body.classList.add("intro-settling");
  const lines = intro.querySelector(".intro-lines");
  const heroTitle = document.querySelector("#hero-title");
  if (lines && heroTitle) {
    const from = lines.getBoundingClientRect();
    const to = heroTitle.getBoundingClientRect();
    const scale = Math.min(0.7, to.width / Math.max(from.width, 1));
    const dx = (to.left + to.width / 2) - (from.left + from.width / 2);
    const dy = (to.top + to.height * 0.22) - (from.top + from.height / 2);
    const settle = lines.animate([
      { transform: "translate(0, 0) scale(1)", opacity: 1, filter: "blur(0)" },
      {
        transform: `translate(${dx * 0.42}px, ${dy * 0.28}px) scale(${1 - (1 - scale) * 0.32})`,
        opacity: 0.92,
        offset: 0.42,
      },
      {
        transform: `translate(${dx}px, ${dy}px) scale(${scale})`,
        opacity: 0,
        filter: "blur(2px)",
      },
    ], {
      duration: 1080,
      easing: "cubic-bezier(.22, .72, .16, 1)",
      fill: "forwards",
    });
    await settle.finished.catch(() => {});
  } else {
    await timer(900);
  }
  finish();
}

runIntro();

class FlowField {
  constructor(canvas, options) {
    this.canvas = canvas;
    if (!canvas) return;
    this.ctx = canvas.getContext("2d");
    this.options = options;
    this.pointer = { x: 0, y: 0, active: false };
    this.particles = [];
    this.resize = this.resize.bind(this);
    this.tick = this.tick.bind(this);
    this.resize();
    this.reset();
    if (reduceMotion) {
      this.draw();
    } else {
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.tick);
    }
    canvas.addEventListener("pointermove", (event) => {
      const rect = canvas.getBoundingClientRect();
      this.pointer.x = ((event.clientX - rect.left) / rect.width) * this.width;
      this.pointer.y = ((event.clientY - rect.top) / rect.height) * this.height;
      this.pointer.active = true;
    });
    canvas.addEventListener("pointerleave", () => { this.pointer.active = false; });
    if ("ResizeObserver" in window) {
      this.observer = new ResizeObserver(() => {
        this.resize();
        this.reset();
        if (reduceMotion) this.draw();
      });
      this.observer.observe(canvas);
    } else {
      window.addEventListener("resize", () => { this.resize(); this.reset(); });
    }
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.width = Math.max(1, rect.width);
    this.height = Math.max(1, rect.height);
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  reset() {
    const count = this.options.count;
    this.particles = Array.from({ length: count }, () => this.spawn(true));
  }

  spawn(initial = false) {
    const dark = this.options.dark;
    const palette = dark
      ? ["#d8ff3e", "#ffc83d", "#ff4b1f", "#f1ead9"]
      : ["#0d3b2e", "#ff4b1f", "#080a09", "#d8ff3e"];
    return {
      x: Math.random() * this.width,
      y: initial ? Math.random() * this.height : Math.random() * this.height,
      vx: (Math.random() - 0.5) * 18,
      vy: (Math.random() - 0.5) * 18,
      radius: 1 + Math.random() * 2.2,
      color: palette[Math.floor(Math.random() * palette.length)],
      phase: Math.random() * Math.PI * 2,
      speed: 0.65 + Math.random() * 1.2,
    };
  }

  draw() {
    const ctx = this.ctx;
    const { width: w, height: h } = this;
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = this.options.clear;
    ctx.fillRect(0, 0, w, h);

    // A quiet 8 x 12 field grid, derived from the art direction.
    ctx.strokeStyle = this.options.grid;
    ctx.lineWidth = 1;
    for (let i = 1; i < 12; i += 1) {
      const x = (w / 12) * i;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let i = 1; i < 8; i += 1) {
      const y = (h / 8) * i;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    ctx.globalCompositeOperation = this.options.blend;
    for (const p of this.particles) {
      ctx.strokeStyle = p.color;
      ctx.fillStyle = p.color;
      ctx.globalAlpha = 0.55;
      ctx.beginPath();
      ctx.moveTo(p.x - p.vx * this.options.trail, p.y - p.vy * this.options.trail);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      ctx.globalAlpha = 0.95;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  step(dt) {
    const { width: w, height: h } = this;
    const gate = { x: w * 0.88, y: h * 0.6 };
    const pointer = this.pointer;
    for (const p of this.particles) {
      const dx = gate.x - p.x;
      const dy = gate.y - p.y;
      const distance = Math.max(18, Math.hypot(dx, dy));
      const pull = this.options.pull;
      p.vx += (dx / distance) * pull * dt + (-dy / distance) * pull * 0.34 * dt;
      p.vy += (dy / distance) * pull * dt + (dx / distance) * pull * 0.34 * dt;
      p.phase += dt * 1.4;
      p.vx += Math.cos(p.phase + p.y * 0.01) * 5 * dt;
      p.vy += Math.sin(p.phase + p.x * 0.01) * 5 * dt;

      if (pointer.active) {
        const px = p.x - pointer.x;
        const py = p.y - pointer.y;
        const pd = Math.max(30, Math.hypot(px, py));
        if (pd < 190) {
          const force = (1 - pd / 190) * 140;
          p.vx += (px / pd) * force * dt;
          p.vy += (py / pd) * force * dt;
        }
      }

      p.vx *= 0.985;
      p.vy *= 0.985;
      p.x += p.vx * dt * p.speed;
      p.y += p.vy * dt * p.speed;

      if (p.x < -20 || p.y < -20 || p.y > h + 20 || Math.hypot(gate.x - p.x, gate.y - p.y) < 14) {
        Object.assign(p, this.spawn(false), { x: -10 - Math.random() * 80 });
      }
    }
  }

  tick(now) {
    const dt = Math.min(0.034, (now - this.last) / 1000 || 0.016);
    this.last = now;
    this.step(dt);
    this.draw();
    this.raf = requestAnimationFrame(this.tick);
  }
}

// Carry the dark stage through the page change instead of cutting to a white shell.
for (const link of document.querySelectorAll('a[href^="/workbench"]')) {
  link.addEventListener("click", (event) => {
    try {
      sessionStorage.setItem("crowdturb.entered", "1");
    } catch {
      // The workbench falls back to ?enter=1 when storage is unavailable.
    }
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (link.target && link.target !== "_self") return;
    if (reduceMotion) return;
    event.preventDefault();
    document.body.classList.add("page-leaving");
    window.setTimeout(() => location.assign(link.href), 250);
  });
}
window.addEventListener("pageshow", () => document.body.classList.remove("page-leaving"));

new FlowField(document.querySelector("#hero-flow"), {
  count: 96,
  dark: true,
  clear: "rgba(8, 10, 9, 0.16)",
  grid: "rgba(241, 234, 217, 0.055)",
  blend: "screen",
  pull: 34,
  trail: 0.35,
});

new FlowField(document.querySelector("#flow-canvas"), {
  count: 96,
  dark: false,
  clear: "rgba(241, 234, 217, 0.22)",
  grid: "rgba(8, 10, 9, 0.09)",
  blend: "multiply",
  pull: 28,
  trail: 0.9,
});

const revealItems = [...document.querySelectorAll(".reveal")];
if ("IntersectionObserver" in window) {
  const revealObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add("is-visible");
        revealObserver.unobserve(entry.target);
      }
    }
  }, { threshold: 0.12 });
  revealItems.forEach((item) => revealObserver.observe(item));
} else {
  revealItems.forEach((item) => item.classList.add("is-visible"));
}

const counters = [...document.querySelectorAll("[data-count]")];
const counterObserver = "IntersectionObserver" in window
  ? new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const element = entry.target;
      const target = Number(element.dataset.count);
      const start = performance.now();
      const duration = 1300;
      const update = (now) => {
        const progress = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        element.textContent = String(Math.round(target * eased)).padStart(target > 99 ? 3 : 2, "0");
        if (progress < 1) requestAnimationFrame(update);
      };
      requestAnimationFrame(update);
      counterObserver.unobserve(element);
    }
  }, { threshold: 0.5 })
  : null;
counters.forEach((counter) => {
  if (counterObserver) counterObserver.observe(counter);
  else counter.textContent = counter.dataset.count;
});

const navLinks = [...document.querySelectorAll(".scene-nav a")];
const sections = [...document.querySelectorAll("[data-scene]")];
if ("IntersectionObserver" in window && sections.length) {
  const sectionObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const id = entry.target.id;
      navLinks.forEach((link) => link.classList.toggle("is-active", link.getAttribute("href") === `#${id}`));
    }
  }, { rootMargin: "-35% 0px -55% 0px" });
  sections.forEach((section) => sectionObserver.observe(section));
}
