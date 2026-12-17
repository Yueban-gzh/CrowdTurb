import assert from "node:assert/strict";
import { chromium } from "playwright";

const baseURL = process.env.CROWDTURB_STUDIO_URL;
assert.equal(process.env.CROWDTURB_DISPOSABLE_DB, "1");
assert.equal(new URL(baseURL).hostname, "127.0.0.1");
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || "chrome" });
try {
  const page = await browser.newPage({ baseURL, viewport: { width: 1600, height: 1000 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const click = name => page.getByRole("button", { name, exact: true }).click();
  await page.goto("/");
  await click("进入实时观察");
  await click("密度热力");
  await page.waitForFunction(() => {
    const engine = document.querySelector(".scene-host")?.__studioScene;
    return engine?.figures?.count > 0 && engine.heatLayers.length === 2 &&
      engine.heatLayers.some(layer => layer.mesh.visible && layer.field.some(value => value > 0));
  });
  await click("暂停实时");
  await click("2D");
  await page.waitForFunction(() => document.querySelector(".scene-host")?.__studioScene?.props.dimension === "2d");
  await click("继续实时");
  await click("重置人流");
  await page.getByRole("button", { name: "暂停实时" }).waitFor();
  assert.deepEqual(errors, []);
  console.log("PASS Studio live figures, heat, pause, 2D, resume and reset controls");
} finally {
  await browser.close();
}
