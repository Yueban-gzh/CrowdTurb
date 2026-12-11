# B 查看器集成补丁清单（待 D 分支合并后应用）

背景：B 分支（`feat/B-w1-visualization`）的两方案对比页与场景预览页使用未合并 PR 的契约口径开发：

- A：`origin/feat/A-floorplan-import`（`apps/web/scene-config/FLOORPLAN_IMPORT.md`，`meta.floorplan = crowdturb.floorplan-image.v1`，墙用稳定 ID 对象 `{id, name, a, b}`）
- D：`origin/feat/D-workflow-restoration`（`contracts/building-restoration.md` + `building-optimization.schema.json`；候选 `changes = {floor_index, exit_id|passage_id|facility_id, width/center/rotation_deg}` 或 `{stair_width_m}`）

以下改动因为涉及跨分支不同的文件（`workbench.js`、`team_assets.py`、`server.py`），不能在 B 分支上未提交修改，需在 D 的 PR 合并后应用。

## 补丁 1：工作台对比页增加“整页对比”入口（#3 方案总览）

文件：`apps/web/workbench.js`（D 分支版本）。

`openPairedComparison` 的现有同屏对比保留；在其结尾锚点 `  byId("paired-title").focus();` 之前插入：

```js
  const fullPage = document.createElement("button");
  fullPage.type = "button";
  fullPage.textContent = "整页对比（同步回放 · 指标差值 · 几何标注）";
  fullPage.addEventListener("click", () => {
    window.open(`/viewer/index.html?${new URLSearchParams({
      run: currentRun.run_id, cmp: `baseline,${candidate}`, field: "1",
    })}`, "_blank");
  });
  byId("paired-delta").append(fullPage);
```

整页对比地址格式：`/viewer/index.html?run=<运行编号>&cmp=<视图A>,<视图B>&field=1`（field 可选，加载 D 聚合场复核）。

## 补丁 2：场景预览页纳入服务端伺服（#1 场景即时预览 + #2 待确认高亮）

现状态：`apps/web/scene-preview.{html,js,css}` 以“打开场景 JSON / 拖放”方式使用，用任意静态服务器以 `apps/web` 为根即可访问（例如 `python -m http.server 8771 --directory apps/web` 后打开 `/scene-preview.html`）。工作台伺服需三步：

1. 把三个文件移入 `apps/web/prototype/`（`start_workbench.prepare_viewer` 会按 `B_FILES` 自动复制 prototype 下的其余文件）。
2. `apps/api/crowdturb/team_assets.py` 的 `B_FILES` 增加三条：
   ```python
   "scene-preview.html": "text/html; charset=utf-8",
   "scene-preview.js": "text/javascript; charset=utf-8",
   "scene-preview.css": "text/css; charset=utf-8",
   ```
3. 移动后同步两处相对路径：
   - `scene-preview.html` 的 importmap：`./prototype/lib/three.module.js` → `./lib/three.module.js`，`./prototype/lib/` → `./lib/`。
   - `scene-preview.js` 的“加载内置样例”fetch 路径改为可伺服的演示数据（把 `apps/web/scene-config/scenes/floorplan_review_demo.json` 一并复制进 `prototype/`，或去掉该按钮只留文件选择器）。

## 已完成、无需补丁的部分

- #4 几何变化标注：对比页（`prototype/main.js`）直接读 `GET /api/workbench/runs/{run}` 的保存场景 + 各候选 `changes` 做 diff，在两侧 2D 画布叠琥珀虚线标记，delta 区列清单；不依赖 workbench 侧改动。
- #6 异常展示：整页对比的异常卡片（`cmpRenderError`）已列出可用视图并支持一键改用；候选 invalid/duplicate/over_budget/failed/incomparable 的状态与原因展示由 D 的 PR 在工作台比较页提供。
- B 查看器复核入口：工具栏“加载聚合场复核”（`?field=1`），配合 D 的 `loadWorkbenchView` 第三参 `{includeField}`。

## 验证口径

- 双层工作台：`python tools/start_legacy_workbench.py --onnx-model data/models/eth-hotel-joint.onnx --port 8770`，创建带优化参数的运行（出口/通道/设施/楼梯），在浏览器核对用户可见流程。
- 场景预览：静态服务器打开 `apps/web/scene-preview.html`，加载 `scene-config/scenes/floorplan_review_demo.json`：应看到 W1、O1 琥珀高亮（needs_review），W2、F1 无高亮；“叠加原图”后底图墙线与场景几何对齐。
