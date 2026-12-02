# 工作台实时仿真接口 1.0.0

实时会话使用已配置的 STDDN ONNX 权重，并沿用 A 的布局校验、C 的路径与运动引擎、B 的 2D/3D 视图及 E 的工作台。实时热力按最新行人坐标与通行格聚合。方案评估的历史轨迹和 D 的固定人群指标仍使用 [评估接口](../docs/workbench-interfaces.md)。

## 会话

| 方法与路径 | 行为 |
| --- | --- |
| `POST /api/workbench/live` | 使用 `{scene, rates?}` 创建会话。`scene` 必须是 `crowdturb-building-1` 双层布局。 |
| `GET /api/workbench/live/{id}` | 获取现有布局和最新帧。读取操作不推进时间。 |
| `POST /api/workbench/live/{id}/step` | 提交 `{version, step}`。当前会话运行中且帧号和版本匹配时推进一步。重复请求返回当前帧。 |
| `POST /api/workbench/live/{id}/controls` | 接收 `running`、`rates` 或 `reset`。重置从当前布局的初始人群重新开始，并保留流量与暂停设置。 |
| `POST /api/workbench/live/{id}/layout` | 使用 `{version, scene}` 校验并应用布局。有效编辑保留在场人员、仿真时钟与计数。 |

会话仅保存在服务进程里。服务重启或会话过期后可从编辑器重新开始。默认闲置 30 分钟回收，同时最多保留 8 个会话。开始、读取和布局更新返回可编辑 `scene`、B 的栅格 `layout` 和热力参考阈值 `threshold`。

## 帧与控制

每个响应给出 `live_id`、`source`、`model_sha256`、`version`、`layout_version`、`seed`、`dt`、`capacity`、`rates`、`running` 和 `frame`。`seed` 用于复现该会话的目的地分配。重置或换布局增加 `version`，换布局另增加 `layout_version`。`frame.step` 是步号，`frame.time_s` 为仿真秒数。固定步长 0.08 秒，由打开的实时视图请求推进。没有推进请求时钟保持静止。

`frame.agents` 每项为 `agent_id`、`position_m`、`velocity_mps` 和可选的 `destination` 标签。坐标与评估场景包使用相同的分区栅格，B 将楼板和楼梯投影到 3D。`entered` 包括初始和后续入场，`exited` 是累计离场。双层 `counts` 依次是一楼、二楼与楼梯在场人数，`crossed` 依次是已到达一楼和二楼的跨层人数。

实时人员从本层可达目的地中随机选择：A 的展台附近、人群区，以及一楼外部出口。到达展台/人群区后换下一个目的地，连续到访两次后优先选择出口；二楼人员经楼梯到一楼出口。这样人员不会只追一个出口或长期停在同一点。

`rates` 必须为两层各一项，范围为 0–6 人/秒。入场从该楼层 A 的人群区域取点，需要能走到该层人群的目标出口。上下行分配独立的楼梯栅格通行侧。步行速度和热力参考阈值取自一楼场景。超过在场人数上限时等待可用空间。

会覆盖行人、切断当前路线的布局会被拒绝。楼梯上有人时限制移动楼梯端点或调整宽度。失败响应保留原布局，冲突使用 `409` 或 `422`，会话过期使用 `404`。
