# 双层工作台联调接口

2026-12-08：默认场景改为 `apps/web/scene-config/scenes/mall_demo.json` 的合成中庭商场，36 人/层、评估 45 s；C 的横向偏好、局部排斥、侧步和入口/楼梯口入场不改变轨迹契约字段，但会改变轨迹与 `planner_version`（`grid-four-neighbor-2-lane`）。聚合场改为按单元向量化，接口格式不变。合成场景不代表实测建筑或疏散结论。

2026-12-02 Issue #12：D 主导恢复完整双层场景读写、楼层参数与预算比较，新增按需聚合场和产物身份检查。接口与兼容约定见 [恢复草案](../contracts/building-restoration.md)，待 A/B/C/E 评审。以下历史说明中的“仅楼梯候选”不再代表恢复分支范围。

2026-11-30：用户确认只保留双层工作台，单层评估、单层实时、Mock/PDE/FNO 回退和 W1 项目/任务接口已移除。工作台必须提供本地 STDDN ONNX 权重；A 的单层场景文件只作为双层每层的输入模板。

E 提供双层场景、评估运行和回放加载接口。C 提供轨迹与实时推进，D 提供聚合分析和楼梯宽度比较，B 负责 3D / 俯视回放。

## B 按运行加载

入口通过查询参数传入 `run` 和 `view`，例如 `?run=preview-…&view=baseline`。基准方案键为 `baseline`，其他方案键由该运行的 `views` 列出。

1. `GET /api/workbench/runs/{run}` 返回场景快照和运行状态。
2. `GET /api/workbench/runs/{run}/views/{view}` 返回版本为 `1.0.0` 的清单，含运行编号、方案键、来源和可用产物地址。运行未完成时返回 409，方案不存在时返回 404。
3. 从 `artifacts` 读取 `scene`、`trajectory` 和 `analysis`。依次用于双层几何与出口、逐人回放和 D 指标；显示热力由 B 从轨迹聚合，避免传输整张密度场。双层运行不提供单层参考路线 `route`。B 可复用 [ES 模块加载器](../apps/web/workbench-api.js) 的 `loadWorkbenchView(run, view)`。

## 下载和只读查看归档

`POST /api/workbench/archives/inspect` 接收 ZIP 原始字节，校验标准归档或 Building 910 专项包，返回清单、可回放视图和比较。该请求不会创建任务或保存到项目。详见[请求限制与响应](../contracts/run-archive.md#在-studio-只读打开-zip)。

`GET /api/workbench/runs/{run_id}/archive` 只读返回已成功的 STDDN 运行 ZIP。先读 `manifest.json` 中的 `views`、`notes` 和运行编号，再按方案键读取对应的原生布局、组合网格、轨迹和分析。旧候选缺失原生布局时必须检查 `native_scene`。布局草稿不能替代历史场景。文件结构、错误码、只读批量导出与离线校验见[运行归档](../contracts/run-archive.md)。

## 创建与读取评估

Studio 从「运行当前方案」提交 `{scene, baseline_only: true}`。对比使用 `POST /api/workbench/runs/{run_id}/compare` 和 `{optimization}`，可指定单个 `target_value`。任务详情包含来源归档编号 `baseline_run_id`。过程、请求字段和旧调用的兼容规则见 [双层接入草案](../contracts/building-restoration.md#优化请求)。

`POST /api/workbench/runs` 需要 `scene` 为 `version: "crowdturb-building-1"` 的双层布局。接口返回 202 与已保存的 `run_id`，详情状态为 `queued`、`running`、`succeeded` 或 `failed`。失败记录含 `error.code` 与 `error.message`。服务重启时，遗留的评估标记为中断失败。

仅提交 `scene` 的原工作台请求沿用默认楼梯候选。指定比较按预算和合法性检查执行，未评价状态及无改善结果均保留。Studio 默认先读取原方案，选中候选后再请求同一运行下的对应视图。

`POST /api/workbench/runs/{run_id}/cancel` 与 `POST /api/workbench/runs/{run_id}/retry` 均接收 JSON 空对象。取消返回 200，保留原编号并记录 `failed` 与 `error.code=task_cancelled`。失败或取消后重试返回 202，新任务用 `retry_of` 指向原编号。列表和详情中的 `elapsed_s` 按可用时间戳计算。操作冲突返回 409。详见[任务状态、进程互斥及恢复](evidence/2026-12-16-E-run-control.md)。

## C 的替换点

E 将场景快照、修订、输入哈希、栅格和出口单元格、统一初始人员、时长、步长和种子整理为 `SimulationInput`。双层评估调用 `packages/solver` 的 `TrajectorySolver`，实时会话调用 `CrowdMotion`；两者共用 `StddnModel`，以 D 的 `trajectory 0.2.0` 作为输出。D 根据同一批运行产物计算指标和可比性。

## 双层场景

`GET /api/workbench/scene` 返回 `building` 和 `source: "stddn"`。双层场景用 `version: "crowdturb-building-1"`，`floors` 按一楼、二楼顺序保存两份 A 场景，`stair` 包含 `x_m`、`lower_y_m`、`upper_y_m`、`width_m`。两层使用相同宽度与网格分辨率，层高 3.5 米。当前运行使用一楼外部出口，二楼人群经楼梯到达一楼。速度、评估时长和拥堵阈值取自一楼设置。人数取自两个楼层的初始人群。

C 将两个楼层和楼梯映射到互不重叠的栅格区段。楼梯区段的长度对应斜面距离。层间连接为步行路径中的显式边，两端的行人转移保留 ID。轨迹按现有 D `0.2.0` 约定记录同一平面栅格的坐标和真正离场事件。D 使用相同分析契约聚合楼梯和各层密度。基准和楼梯宽度候选核对可比条件后，比较结束时在场人数和累计拥堵量。

实时会话中，人员从本层展台、人群区和一楼外部出口中随机选择目的地；到达非出口目的地后换下一个点，连续两次到访后优先离场。二楼人员经楼梯到一楼出口，实时帧的 `destination` 字段给出当前目的地标签。工作台实时与回放均可进入全屏 Stage；实时 Stage 浮出指标、两层流量、暂停/继续、重置和应用布局控制，`Esc` 退出。

工作台必须从着陆页的 `/workbench?enter=1` 进入；直接访问 `/workbench` 会返回着陆页。进入后在同标签页内刷新、`?run=` 和 `?live=` 深链仍可用。城市首页的四座建筑分别进入布局、实时、比较和记录；`?enter=1` 播放街道第一视角到城市总览的转场。城市首页只是 E 的导航外壳，不改变运行、实时或场景契约。

B 的 `scene` 产物在场景包内包含 `building`。`floors` 每项的 `row` 是区段首行，`rows` 是行数，`height_m` 是物理高度。`stair` 同时给出区段、原始端点和实际通行左右边界。2D 使用分区栅格，3D 将同一份轨迹和热力投影到物理楼层和楼梯。

## 启动 ONNX 工作台

在仓库根目录执行以下命令。启动器默认读取 `data/models/eth-hotel-joint.onnx`；没有权重时必须显式传入 `--onnx-model`，否则拒绝启动。

```powershell
python -m pip install -r requirements-stddn.txt
python tools/start_legacy_workbench.py --port 8773 --db data/workbench.sqlite3 --onnx-model "<本地路径>/eth-hotel-joint.onnx"
```

打开 [着陆页](http://127.0.0.1:8773/)，点「进入工作台」到 `/workbench`；确认顶栏显示 `STDDN / ONNX`，点击「评估当前布局」。运行详情和轨迹会记录 `source: stddn` 及模型 SHA-256，权重从本地读取。ONNX 运行失败时会记录失败状态和错误信息。

## E 平面图与多候选联调

联调版从同一检出目录加载 A 的导图编辑器、B 的查看器和 D 的多候选分析模块。

```powershell
python -m pip install -r requirements-stddn.txt
python tools/start_legacy_workbench.py --port 8774 --onnx-model "<本地 ONNX 权重路径>"
```

在布局编辑页按楼层保存 PNG/JPG，识别墙线，送入编辑器标定并校正后，确认保存双层场景。可调参数来源于 A 的声明，评估时从基准和预算内候选逐项运行。进度、超预算和失败状态随任务保存。一个已评估且可比较的候选可以应用为新版本；该操作保留原运行快照。真实权重、原图、测试库和运行记录保存在本地。

保存后，在布局编辑页可预览当前选中的楼层。在比较页打开候选的同屏对比，可进一步进入 B 的整页同步回放。

## 回归入口

```powershell
python tools/check_repository.py
python -m unittest discover -s tests/contracts -v
python -m unittest discover -s tests/system -v
python -m unittest discover -s tests/solver -v
```

系统测试在设置 `CROWDTURB_TEAM_FIXTURES` 和 `CROWDTURB_ONNX_MODEL` 后执行真实双层评估与实时会话；未设置权重时只执行不加载模型的外壳检查。浏览器用例见 `tests/e2e/workbench.mjs`，有真实权重时覆盖完整评估与 B 回放，无权重时只检查双层外壳。
