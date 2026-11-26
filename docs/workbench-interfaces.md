# 工作台方案评估接口

工作台使用 A 的栅格、C 的 STDDN 轨迹、D 的聚合与比较、B 的回放和 E 的异步任务。未配置权重时仍可运行 Mock 联调。

工作台的实时主流程使用 [实时帧接口](../contracts/workbench-live.md)。此处的异步方案评估用于带明确试验时段的基准、候选和历史结果。

E 提供布局任务和回放加载接口。B/C 的实际接入待双方联测。单层轨迹、场和分析继续使用 D 当前版本的契约。

## B 按运行加载

入口通过查询参数传入 `run` 和 `view`，例如 `?run=preview-…&view=baseline`。基准方案键为 `baseline`，其他方案键由该运行的 `views` 列出。

1. `GET /api/workbench/runs/{run}` 返回场景快照和运行状态。
2. `GET /api/workbench/runs/{run}/views/{view}` 返回版本为 `1.0.0` 的清单，含运行编号、方案键、来源和四个独立产物地址。运行未完成时返回 409，方案不存在时返回 404。
3. 从 `artifacts` 读取 `scene`、`trajectory`、`field` 和 `analysis`。依次用于几何与出口、逐人回放、D 聚合热力及指标。B 可复用 [ES 模块加载器](../apps/web/workbench-api.js) 的 `loadWorkbenchView(run, view)`。

运行创建接口 `POST /api/workbench/runs` 接收 `{"scene": {...}}`，返回 202 与已保存的 `run_id`，详情状态为 `queued`、`running`、`succeeded` 或 `failed`。失败记录含 `error.code` 与 `error.message`。服务重启时，遗留的评估标记为中断失败。

## C 的替换点

E 将场景快照、修订、输入哈希、栅格和出口单元格、统一初始人员、时长、步长和种子整理为 `SimulationInput`。后台编排逐个调用仿真适配器，以 D 的 `trajectory 0.2.0` 作为输出。D 根据同一批运行产物计算指标和可比性。

真实轨迹输出由 C 的 STDDN 适配器计算。使用 A 的通行掩码和出口单元格，基准和候选共享初始人员、种子、模型版本和采样时刻。

## 双层场景

已配置 ONNX 时，`GET /api/workbench/scene` 同时返回 `building`。双层场景用 `version: "crowdturb-building-1"`，`floors` 按一楼、二楼顺序保存两份 A 场景，`stair` 包含 `x_m`、`lower_y_m`、`upper_y_m`、`width_m`。两层使用相同宽度与网格分辨率，层高 3.5 米。当前运行使用一楼外部出口，二楼人群经楼梯到达一楼。速度、评估时长和拥堵阈值取自一楼设置。人数取自两个楼层的初始人群。

C 将两个楼层和楼梯映射到互不重叠的栅格区段。楼梯区段的长度对应斜面距离。层间连接为步行路径中的显式边，两端的行人转移保留 ID。轨迹按现有 D `0.2.0` 约定记录同一平面栅格的坐标和真正离场事件。D 使用相同分析契约聚合楼梯和各层密度。基准和楼梯宽度候选核对可比条件后，比较结束时在场人数和累计拥堵量。

B 的 `scene` 产物在现有场景包内新增 `building`。`floors` 每项的 `row` 是区段首行，`rows` 是行数，`height_m` 是物理高度。`stair` 同时给出区段、原始端点和实际通行左右边界。2D 使用分区栅格，3D 将同一份轨迹和热力投影到物理楼层和楼梯。单层已有场景包无需该字段。
