import test from "node:test";
import assert from "node:assert/strict";
import { archiveRunId, fetchRunArchive } from "../src/download.mjs";

const run = { run_id: "preview-comparison", baseline_run_id: "preview-original", source: "stddn", status: "succeeded" };

test("归档绑定当前真实运行，草稿和未成功的计算不沿用旧结果", () => {
  assert.equal(archiveRunId(run, false), run.run_id);
  assert.equal(archiveRunId(run, true), null);
  assert.equal(archiveRunId(null, false), null);
  assert.equal(archiveRunId({ ...run, source: "mock" }, false), null);
  for (const status of ["queued", "running", "failed"]) {
    assert.equal(archiveRunId({ ...run, status }, false), null);
  }
});

test("比较归档按当前运行编号请求一次，保留 ZIP 原始字节与文件名", async (t) => {
  const controller = new AbortController();
  const bytes = new Uint8Array([80, 75, 3, 4, 0, 255]);
  const request = t.mock.method(globalThis, "fetch", async () => new Response(bytes, { headers: {
    "Content-Type": "application/zip",
    "Content-Disposition": 'attachment; filename="crowdturb-preview-comparison.zip"',
  } }));
  const { filename, blob } = await fetchRunArchive(run.run_id, controller.signal);
  assert.equal(request.mock.callCount(), 1);
  assert.deepEqual(request.mock.calls[0].arguments, ["/api/workbench/runs/preview-comparison/archive", { signal: controller.signal }]);
  assert.equal(filename, "crowdturb-preview-comparison.zip");
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), bytes);
});

test("保留归档服务错误，拒绝错误页面、空文件及其他运行的附件", async (t) => {
  const responses = [
    Response.json({ error: { code: "unavailable", message: "缺少完整轨迹" } }, { status: 409 }),
    new Response("<html>Studio</html>", { headers: { "Content-Type": "text/html" } }),
    new Response(null, { headers: { "Content-Type": "application/zip" } }),
    new Response("other", { headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": 'attachment; filename="crowdturb-preview-original.zip"',
    } }),
  ];
  t.mock.method(globalThis, "fetch", async () => responses.shift());
  for (const reason of [/缺少完整轨迹/, /未返回本次运行/, /归档为空/, /未返回本次运行/]) {
    await assert.rejects(fetchRunArchive(run.run_id), reason);
  }
});
