# Web 模块（A：场景配置 / B：双层回放 / E：工作台）

当前只支持双层工作台。E 提供统一入口和运行 API，A 负责每层场景编辑，B 负责 3D / 俯视回放。单层产品流程、W1 页面、`/review` 和 B 独立单层演示已移除。

## 页面与入口

| 路径 | 负责人 | 内容 |
| --- | --- | --- |
| `/` | E | 双层人流沙盘着陆页：场景化介绍、实时目的地与工作台入口 |
| `/workbench` | E | 双层工作台：只从着陆页 `?enter=1` 进入；直接访问会返回 `/`。城市首页、楼层编辑、楼梯、评估、实时会话、方案比较 |
| `/editor/index.html` | A | 嵌入工作台的楼层场景编辑器；两楼共用同一编辑器 |
| `/viewer/index.html` | B | 双层 3D / 2D 回放；由工作台按 `run` 或 `live` 加载 |
| `scene-config/editor/editor.html` | A | A 的独立编辑器；仍用于楼层场景模板 |

着陆页使用 `landing.html` / `landing.css` / `landing.js`，以 8×12 栅格、45° 斜切和酸绿/余烬/米白构成五个场景化区块；入口按钮跳转 `/workbench?enter=1`。这是进入工作台的唯一前门，直接访问 `/workbench` 会被送回着陆页；进入后同标签页的刷新与深链保持可用。开场先逐字输入两行标题，再放大到首屏尺度；可跳过、按 Esc 或按 `prefers-reduced-motion` 直接进入，会话内只播放一次。工作台通过 `/api/workbench/scene` 获取 `crowdturb-building-1` 场景，通过 `POST /api/workbench/runs` 创建评估，通过 `/api/workbench/live/*` 管理实时会话。回放器不自行读取单层样例或 `.onnx` 文件。

默认场景来自 `scene-config/scenes/mall_demo.json`：48×32 m 合成中庭商场，南北商铺门面、入口街、侧向疏散门和四个中庭设施，36 人/层、评估 45 s。B 的透视相机降低到中庭视角，行人由躯干/头/四肢实例组成并带步态；这些是显示和演示场景，不是实测建筑或模型精度证据。

## A：楼层场景与编辑

`apps/web/scene-config/` 保留 A 的场景 Schema、栅格化、几何校验、通道/设施编辑和测试。单层场景 JSON 只作为双层 `floors[0]` / `floors[1]` 的输入模板，不再作为产品单层入口。

```powershell
python -m unittest discover -s apps/web/scene-config/tests -v
```

## B：双层回放

`prototype/` 是工作台使用的回放源码：

```text
adapters.js    数据适配层：场景包、轨迹、聚合场、分析 → 内部表示
main.js        3D / 2D 渲染、指标面板、时间轴、实时帧
lib/           Three.js r169 与 OrbitControls（本地 vendored）
```

工作台启动时由 `tools/start_legacy_workbench.py` 准备 `/viewer/`，并注入运行/实时加载逻辑；不再提供独立单层数据集。坐标映射与 [契约](../../contracts/README.md) 一致：计算平面 x/y，单位米，数组 `[iy][ix]`，Three.js 使用 `(x, height, -y)`。

运行回放需要先启动工作台：

```powershell
.\.venv\Scripts\python.exe tools/start_legacy_workbench.py --onnx-model "<本地 ONNX 路径>"
```

打开 `http://127.0.0.1:8770/`，评估或开始实时仿真后即可在「人流与热点」查看 3D / 2D。回放器不读取模型权重，只消费运行产物。

## E：工作台

`workbench.html` / `workbench.js` 提供双层工作区、楼层切换、楼梯参数、评估、候选比较、实时流量和同屏对比。场景编辑通过 iframe 调用 A 的编辑器，回放通过 iframe 调用 B 的 viewer。

工作台 v2 使用深墨 / 暖纸 / 琥珀的“精密控制台”视觉，统一按钮、标签页、面板、指标卡和候选卡；`workbench-sound.js` 用 Web Audio 合成轻量点击/成功/错误/实时音效，`SOUND ON/OFF` 会记忆偏好。A 编辑器与 B 回放通过 `postMessage` 接入同一套按压反馈和声音。

实时仿真与回放支持**全屏 Stage**：`viewer-stage` 把 B 回放铺满视口，`live-stage` 额外浮出模式/时间 HUD、实时指标、两层流量、暂停/继续、重置、应用布局和退出按钮；`Esc` 可退出。Stage 使用 8×12 等距网格与暖墨/琥珀控制台语言。

城市首页由 `workbench-city.js` 渲染：四座建筑对应布局、实时、比较、记录，围绕测绘广场和南部街道布置；支持拖拽旋转、滚轮缩放、建筑标签点击和镜头拉近。工作台只从着陆页的 `?enter=1` 入口进入；直接访问 `/workbench` 会返回着陆页，进入后同标签页的刷新与 `?run=` / `?live=` 深链保持可用，顶部「城市总览」可随时返回。从着陆页带 `?enter=1` 进入时播放“街道第一视角 → 镜头脱离人物 → 城市总览”的 5.6 秒转场，使用单条缓动和后拉弧线，并以深色入场帘遮住首帧；`prefers-reduced-motion` 直接落到城市。

工作台只接受双层场景；没有 ONNX 权重时拒绝启动或评估。接口细节见 [双层工作台联调接口](../../docs/workbench-interfaces.md)。

## 第三方库

- `lib/three.module.js`：three.js r169 的 module 构建，SHA-256 `0a3368c165eea773490aec7b77c22de70e3eac288503409256fdbf4d12578416`
- `lib/OrbitControls.js`：three.js r169 官方 examples 控制器（本地适配版），SHA-256 `80efaadea4f8a636a65fb0bd08bfef62f3d93a0bb94e2e7500f23176c5c07f4e`

技术栈最终去留由 BOOT-08 评审决定；确认后若引入包管理，以上文件改由锁文件管理。
