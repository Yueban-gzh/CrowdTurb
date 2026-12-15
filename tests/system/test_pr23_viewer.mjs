// Run with node --test tests/system/test_pr23_viewer.mjs.
// Synthetic display fixtures only. No ONNX, database, WebGL or HTTP service.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import * as adapters from '../../apps/web/prototype/adapters.js';

// The legacy viewer boots immediately. Load its real functions without the
// browser entry point, replacing the browser imports and supplying a tiny DOM.
const readWeb = path => readFileSync(new URL('../../apps/web/' + path, import.meta.url), 'utf8')
  .replace(/^import [^;]+;/gm, '').replace(/^export /gm, '');
const main = readWeb('prototype/main.js').replace(/^main\(\)\.catch\([\s\S]*?^\}\);/m, '');
const building = readWeb('workbench-building.js');

function element(tag) {
  const handlers = {};
  return {
    tag, children: [], style: {}, classList: { add() {}, remove() {}, contains: () => false },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    insertBefore(child) { this.children.unshift(child); },
    querySelector: selector => selector === '.cmp-grid' ? {} : null,
    setAttribute(key, value) { this[key] = value; },
    addEventListener(type, fn) { handlers[type] = fn; },
    emit(type, event = {}) { handlers[type]?.({ currentTarget: this, preventDefault() {}, ...event }); },
  };
}

function scene(nx = 3, ny = 3, step = 1) {
  return {
    grid: { nx, ny, dx: step, dy: step, origin: [0, 0] },
    walkable: Array.from({ length: ny }, () => Array(nx).fill(true)), exits: [],
  };
}

function viewer() {
  const ids = Object.fromEntries(['cmp-pane', 'btn-play', 'timeline', 'speed'].map(id => [id, element(id)]));
  const document = {
    body: element('body'), documentElement: element('html'),
    getElementById: id => ids[id] ?? null, querySelector: () => null,
    createElement: element, createTextNode: text => ({ textContent: text }),
  };
  const candidates = ['V0001', 'V0002'].map(candidate_id => ({ candidate_id, status: 'unchanged' }));
  const run = { views: ['baseline', 'V0001', 'V0002'], comparison: { candidates, baseline_metrics: {} } };
  const ctx = createContext({
    ...adapters, document, ids, URLSearchParams, URL, performance, window: {},
    location: new URL('http://localhost/viewer/index.html'),
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    requestAnimationFrame(callback) { ctx.frame = callback; },
    fetch: async () => ({ ok: true, json: async () => ({ run }) }),
    loadWorkbenchView: async () => ({
      scene: { ...scene(), building: { floors: [{ row: 0, rows: 1 }, { row: 2, rows: 1 }] } },
      trajectory: { frames: [0, 20].map(time_s => ({ time_s, agents: [] })) },
    }),
  });
  runInContext(building, ctx, { filename: 'workbench-building.js' });
  runInContext(main, ctx, { filename: 'prototype/main.js' });
  return ctx;
}

function canvas(width, height) {
  const calls = [];
  const ctx = { save() {}, restore() {}, beginPath() {}, closePath() {}, fill() {}, stroke() {}, clearRect() {} };
  for (const op of ['fillRect', 'strokeRect', 'fillText', 'moveTo', 'lineTo']) {
    ctx[op] = (...args) => calls.push({ op, args, color: ctx.fillStyle });
  }
  return {
    width, height, calls, getContext: () => ctx,
    getBoundingClientRect: () => ({ left: 0, top: 0, width, height }),
  };
}

function draw(v, target, view, source = view, row = -1) {
  const density = view.walkable.map((line, y) => line.map((_, x) => Number(y === row && x === 1)));
  const velocity = density.map(line => line.map(d => [d, 0]));
  v.draw2d(target, view, density, velocity, 1, null, v.cmpExitCells(source), null, 0, [], source.grid);
}

// Exercise the same 2D click handler as init3d without constructing Three.js.
function pick(v, source, display, ix, iy, tau = 0, hotspots = [], [u, w] = [0.5, 0.5]) {
  const { nx, ny } = display.grid;
  const canvas2d = Object.assign(element('canvas'), canvas(nx * 10 + 70, ny * 10 + 70));
  const listener = main.match(/canvas2d\.addEventListener\('click',[\s\S]*?^  \}\);/m);
  assert.ok(listener, '2D click handler not found');
  Object.assign(v, {
    canvas2d, scene: source, scene2d: display, tau, stride2d: v.chooseStride(source.grid),
    analysis: { available: true, hotspots, gridNx: source.grid.nx }, renderObjectInfo() {},
  });
  runInContext(listener[0], v);
  canvas2d.emit('click', { clientX: 60 + (ix + u) * 10, clientY: 60 + (ny - iy - w) * 10 });
  return runInContext('selectedObject', v);
}

test('velocity arrows share the density cell on both outer rows', () => {
  const v = viewer();
  for (const [row, y] of [[0, 310], [2, 110]]) {
    const target = canvas(370, 370);
    draw(v, target, scene(), undefined, row);
    const hot = target.calls.find(c => c.op === 'fillRect' && c.color === 'rgb(164, 74, 45)');
    assert.equal(hot.args[1] + hot.args[3] / 2, y);
    assert.equal(target.calls.find(c => c.op === 'moveTo').args[1], y);
  }
});

function twoFloors() {
  const src = scene(80, 135, 0.6);
  src.building = {
    floors: [{ row: 0, rows: 60 }, { row: 75, rows: 60 }],
    stair: { row: 61, rows: 13, left_m: 22, right_m: 26 },
  };
  return src;
}

test('floor labels and selected stairs use display rows after downsampling', () => {
  const v = viewer(), src = twoFloors();
  const display = { ...scene(40, 68, 1.2), building: src.building };
  const target = canvas(470, 750);
  v.drawBuildingLabels(target.getContext(), display, src.grid, 0, 0, 1);
  const labels = Object.fromEntries(target.calls.map(({ args: [label, , y] }) => [label, y]));
  for (const [label, y] of [['1F', 53], ['楼梯', 34.25], ['2F', 15.5]]) {
    assert.ok(Math.abs(labels[label] - y) < 0.5, label + ' displayed at ' + labels[label]);
  }
  runInContext("selectedObject = { kind: 'stair' }", v);
  draw(v, target, display, src);
  const band = target.calls.find(c => c.op === 'fillRect' && c.args[2] > 10 && c.args[2] < target.width);
  assert.ok(band && Math.abs(band.args[1] - 370) < 5 && Math.abs(band.args[3] - 65) < 5);
});

test('a single-floor comparison maps source rows to only the selected floor label', async () => {
  for (const floor of [0, 1]) {
    const v = viewer(), pair = 'baseline,V0001';
    const targets = [canvas(870, 670), canvas(870, 670)];
    [v.ids['cmp-canvas-a'], v.ids['cmp-canvas-b']] = targets;
    v.loadWorkbenchView = async () => ({
      scene: twoFloors(), trajectory: { frames: [0, 20].map(time_s => ({ time_s, agents: [] })) },
    });
    // The legacy launcher injects drawBuildingLabels at the start of draw2d.
    // Use the actual comparison call's grid arguments for both canvases.
    v.draw2d = (target, cropped, ...rest) => {
      assert.equal(cropped.grid.ny, 60);
      v.drawBuildingLabels(target.getContext(), cropped, rest[8], 60, 60, 10);
    };
    await v.runCompare(new URLSearchParams('run=test&cmp=' + pair + '&floor=' + floor), pair);
    v.frame(performance.now());
    for (const target of targets) {
      const labels = target.calls.filter(c => c.op === 'fillText');
      assert.deepEqual(labels.map(c => c.args[0]), [floor === 0 ? '1F' : '2F']);
      assert.ok(Math.abs(labels[0].args[2] - 360) < 1e-6);
    }
  }
});

test('sampling holds the preceding observation until the exact next or last timestamp', () => {
  const v = viewer();
  const frames = [0, 0.4, 0.8, 1].map(timeS => ({ timeS }));
  for (const frame of frames) assert.equal(v.sampleNearest(frames, frame.timeS), frame);
  assert.equal(v.sampleNearest(frames, 0.79), frames[1]);
  assert.equal(v.sampleNearest(frames, 1.01), frames.at(-1));
});

test('a hotspot click selects only the visible time interval', () => {
  const v = viewer(), src = scene(8, 8);
  const hotspots = [{ ix: 2, iy: 2, startS: 0, endS: 1 }, { ix: 2, iy: 2, startS: 4, endS: 8 }];
  assert.equal(pick(v, src, src, 2, 2, 5, hotspots)?.hotspot.startS, 4);
  assert.equal(pick(v, src, src, 2, 2, 3, hotspots), null);
});

test('a single hotspot draws and selects one source cell, excluding adjacent cells', () => {
  const v = viewer(), src = scene(8, 8), target = canvas(150, 150);
  const hotspots = [{ ix: 2, iy: 2, startS: 4, endS: 8 }];
  const analysis = { available: true, hotspots, gridNx: 8, gridNy: 8 };
  const density = src.walkable.map(line => line.map(() => 0));
  const velocity = src.walkable.map(line => line.map(() => [0, 0]));
  v.draw2d(target, src, density, velocity, 1, null, new Set(), analysis, 5, [], src.grid);
  const overlay = target.calls.filter(c => c.op === 'fillRect' && c.color.startsWith('rgba('));
  assert.deepEqual(overlay.map(c => c.args), [[80, 110, 10, 10]]);
  assert.equal(pick(v, src, src, 2, 2, 5, hotspots)?.kind, 'hotspot');
  for (const [x, y] of [[1, 2], [3, 2], [2, 1], [2, 3]]) {
    assert.equal(pick(v, src, src, x, y, 5, hotspots), null);
  }
  // One displayed cell contains four source cells. Only its lower-left
  // quarter corresponds to the original hotspot at (2, 2).
  const coarse = scene(4, 4, 2);
  assert.equal(pick(v, src, coarse, 1, 1, 5, hotspots, [0.25, 0.25])?.kind, 'hotspot');
  assert.equal(pick(v, src, coarse, 1, 1, 5, hotspots, [0.75, 0.25]), null);
});

test('an odd-index single-cell exit remains clickable after downsampling', () => {
  const v = viewer(), src = scene(80, 135, 0.6), display = scene(40, 68, 1.2);
  src.exits = [{ exitId: 'E1', cells: [[35, 0]] }];
  const target = canvas(470, 750);
  draw(v, target, display, src);
  const exit = target.calls.find(c => c.op === 'fillRect' && c.color === 'rgb(47, 141, 118)');
  assert.deepEqual(exit.args, [230, 730, 10, 10]);
  assert.equal(pick(v, src, display, 17, 0)?.exitId, 'E1');
  assert.equal(pick(v, src, display, 16, 0), null);
});

function links(node) {
  return node.tag === 'a' ? [node] : (node.children || []).flatMap(links);
}
const params = link => new URL(link.href, 'http://localhost/').searchParams;

test('overview offers only distinct baseline/candidate pairs', async () => {
  const v = viewer();
  await v.runCompareOverview(new URLSearchParams('run=test&cmp=overview'));
  const pairs = links(v.ids['cmp-pane']).map(link => params(link).get('cmp')).filter(Boolean);
  assert.deepEqual(pairs, ['baseline,V0001', 'baseline,V0002']);
});

test('returning through overview keeps the scrubbed time, floor and field source', async () => {
  const v = viewer(), pair = 'baseline,V0001';
  await v.runCompare(new URLSearchParams('run=test&cmp=' + pair + '&floor=1&field=1&t=2'), pair);
  v.ids.timeline.value = '600'; // 60% of a 20 s run
  v.ids.timeline.emit('input');
  const back = links(v.ids['cmp-pane']).find(link => link.className === 'cmp-sync-overview-link');
  back.emit('click');
  const overview = params(v.location).has('cmp') ? params(v.location) : params(back);
  assert.equal(overview.get('cmp'), 'overview');
  assert.equal(Number(overview.get('t')), 12);
  assert.equal(overview.get('floor'), '1');
  assert.equal(overview.get('field'), '1');
  const page = viewer();
  page.location.search = overview.toString();
  await page.runCompareOverview(overview);
  const next = links(page.ids['cmp-pane']).map(params).find(p => p.get('cmp') === 'baseline,V0002');
  assert.equal(next.get('run'), 'test');
  assert.equal(Number(next.get('t')), 12);
  assert.equal(next.get('floor'), '1');
  assert.equal(next.get('field'), '1');
});

test('reopening a comparison at an explicit time stays paused, including at the final frame', async () => {
  for (const time of [0, 12, 20]) {
    const v = viewer(), pair = 'baseline,V0002';
    v.ids['time-label'] = element('span');
    v.ids['cmp-canvas-a'] = canvas(370, 370);
    v.ids['cmp-canvas-b'] = canvas(370, 370);
    v.location.search = 'run=test&cmp=' + pair + '&t=' + time;
    await v.runCompare(v.location.searchParams, pair);
    const now = performance.now();
    for (const delay of [100, 200]) {
      v.frame(now + delay);
      assert.equal(v.ids['time-label'].textContent, 't = ' + time.toFixed(2) + ' s');
      assert.equal(Number(v.ids.timeline.value), time * 50);
      assert.equal(v.ids['btn-play'].textContent, '播放');
    }
    v.ids['btn-play'].emit('click');
    v.frame(now + 300);
    assert.notEqual(v.ids['time-label'].textContent, 't = ' + time.toFixed(2) + ' s');
  }
});
