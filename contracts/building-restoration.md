# 双层场景与优化接入草案

Issue #12，状态：由 D 主导恢复实现，待 A/B/C/E 非作者评审。原轨迹 0.2.0、分析/聚合场 0.3.0、单层比较 0.1.0 的字段与含义不变。

## 场景文件

完整 JSON 使用现有 `crowdturb-building-1`：`meta`、两个 `floors`（A 场景 0.3）和 `stair`。各楼层的设施、通道、人群、参数声明/范围/权限原样保留。`POST /api/workbench/scene/validate` 接收 `{scene}`，通过 A 楼层校验与既有楼梯校验后返回 `{scene}`，补齐既有求解参数默认值；失败返回 422，不创建运行或更改已保存场景。客户端校验成功后才替换编辑状态。文件大小限制 2 MiB。

导出先从两个编辑器读取当前草稿，再整体校验。导入不覆盖历史运行，清理旧回放关联并回到编辑状态；新场景需重新评估。现有楼层按钮保存/加载的是单层模板，完整双层文件通过工作台按钮操作。图片识别不在本次范围。

## 优化请求

### 初始分布规则与预览（2026-12-10 用户批准）

固定离场的新建设计允许设施占用初始分布区的一部分；人数不变，在剩余空间确定性生成起点，提供警告。没有可用格、实际起点间距/障碍足迹/可达性不成立仍拒绝。通道隔挡的既有专用限制不在本轮放开；不新增任意最小格数、不改拥堵阈值。A 的独立旧检查默认保留固定区域策略，双层固定离场显式选择重新分布策略；实时会话保留固定策略。

`POST /api/workbench/scene/validate` 成功时兼容保留 `scene`，增量返回 `problems`（原 level/msg）与 `initial_population`，格式见[预览 Schema](initial-population.schema.json)。预览坐标是各层本地 x/y 米，不是组合求解网格坐标，也不是实测数据或新的仿真轨迹；面积为初始密度正值且可走的栅格数乘整格面积，不是连续几何净面积或安全容量。没有调用 ONNX；界面仅在对应当前草稿检查通过时显示，草稿变化或服务失败即隐藏过期点。

预览和基准运行共用确定性三角点阵生成器。按现有模型间距和密度权重选点，失败只说明当前方法未找到足够位置。间距沿用求解器数值参数，不解释为人体尺寸或规范。正式轨迹行为摘要记录生成策略，旧结果不重算不改标签。

2026-12-16 E 分支实现说明，待 A/C/E 评审。每层最多一个人群区时 `placement_version` 仍为 `weighted-lattice-1`。任一层有多个区时返回 `weighted-lattice-2`，独立区保持各自人数，共享可站格的区域按组分配，不承诺重叠部分的人员逐区归属。两者使用相同的预览字段。旧多区归档可只读复核，不能跨起点策略复用基准。

候选逐项复用基准的 ID/位置/速度，先检查真实起点与新几何/支撑区域/连通性，再消耗仿真次数；冲突列为 invalid，保留原因，不重分布、不减人。不涉及共享轨迹 Schema 形状改变。服务端生产、Studio消费和测试同步修改；本轮用户批准产品规则，仍保留团队非作者代码评审，不写作已发生 A/C 评审。

`POST /api/workbench/runs` 继续接受 `{scene}` 和可选 `optimization`，旧调用缺省时沿用默认楼梯候选。Studio 的「运行当前方案」发送 `{scene, baseline_only: true}`，单次求解只保存 `baseline`，`run.comparison` 为 null。

`POST /api/workbench/runs/{run_id}/compare` 接受 `{optimization}`，例如 `{"optimization":{"parameter":{"type":"stair_width"},"target_value":2.5}}`。服务读取成功归档的原方案快照及轨迹，返回独立任务及 `baseline_run_id`。工作进程核对布局标识、修订、观察时长和模型哈希，候选结果继承正式可比性核对。原归档保留。请求字段见 [Schema](building-optimization.schema.json)。提供 `target_value` 时只计划所给值，仍检查参数范围、几何、初始点及修改额度。省略目标值时使用原候选采样规则。

`parameter` 为 `{type: "stair_width"}`，或 `{type, floor_index: 0|1, target_id}`。楼层变量支持已声明的 exit_width、passage_width、facility_center_x/y、facility_rotation；当前不扩展未定义尺寸代价的设施缩放。一次选择一个参数，复用 D 的端点/当前值采样和 A 几何评价，不宣称联合优化或全局最优。

从归档发起对比时，允许为一层现有外部出口手填正的目标宽度。该候选仅修改开口宽度，并沿用 A 的墙角、开口重叠、通路等检查和 D 的拓宽预算。已有声明的出口按声明范围校验，自动采样依赖原声明。

多个手填值使用 `target_values`，包含 2～6 个不同数值，与 `target_value` 互斥。每个值单独和同一份原方案对比。手填模式的运行次数上限采用目标数量，候选仍分别检查原范围、几何、修改预算和重复仿真输入。

同一路径也接收 `{"candidate_revision": 12}`，与 `optimization` 互斥。服务读取已保存布局的完整快照，由 A 检查几何及通路，并在同一计算网格沿用基准帧的实际起点。保存版本需沿用基准人群配置及运行参数。任务及该候选行返回 `candidate_revision`，已计算候选的清单另提供完整保存布局 `layout`。手动配置的布局按实算指标比较，组合修改成本当前不估算。

批量对比使用 `{"candidate_revisions":[12,15]}`，接受 2～6 个不同版本，与单版本或参数试验互斥。每组使用该次原方案的人群配置、运行参数和实际起点，将所选版本的几何作为候选。楼层计算网格须一致。任务与归档清单保留 `candidate_revisions`，每行各自记录 `candidate_revision`。重试使用原版本清单。

自动组合试验使用 `{"optimization":{"combination":[{"type":"stair_width"},{"type":"passage_width","floor_index":0,"target_id":"P1"}],"max_runs":6}}`。用户选择 2～3 个不同的已声明参数。D 生成有限取值网格，每个计划组合同时改动所选参数，按取值间距优先安排分布较广的候选，再检查修改额度、排除重复输入并实际求解。未评价、不可行、超预算及失败保留在结果里。多个保存版本与自动组合的比较行保留建筑几何摘要；多站位报告逐组核对完整几何、人员实际起点、模型和观察窗。

`max_runs` 为 1–6，仅计基准之外的候选执行尝试。`limits` 必须完整提供五项非负有限预算：出口拓宽 m、通道新增面积 m²、设施移动 m、设施旋转度、楼梯拓宽 m。缺省分别为 1、8、14、0、1。楼梯范围沿用现有 1–4 m。缩窄不消耗“拓宽”预算，不能把该预算解释为完整施工造价。

候选保留 invalid/duplicate/over_budget/pending/failed/incomparable/improved/worsened/unchanged/tradeoff。几何重复、超过预算、超过实际执行次数均不伪装成求解结果。固定同一批初始人员、模型、种子、时长与算法设置，重新应用每个候选的完整双层几何。

双层工作台新运行比较使用 `format: crowdturb-building-comparison-2`。包含 `baseline_metrics`、`candidates`、`recommendation`、`policy`、`threshold`、`density_estimator`、`time_range_s`。候选保留编号、修改、代价、状态、原因和已求解指标。

`recommendation` 采用 [建议 Schema](building-recommendation.schema.json)，原方案键为 `baseline`。在已求解且可比的方案中，比较剩余人数、累计拥堵量和全员离场时间。双方均清空才比较时间差，差在 1 秒以内按接近处理。候选至少一项改善且其余指标无退化时可进入建议。如另一个合格候选在三项中没有任何损失且至少一项有明确改善，则只保留后者。多个各有优点的方案可以并列。最快、剩余最少和拥堵最低分别记录，同项全部持平时省略该项领先者。尚未清空或空人群的完成时间为 `null`。不可比、非法、重复、超预算、失败和未执行的方案不参加评价。

`GET /api/workbench/runs/{run_id}/recommendation` 返回 `{recommendation}`。已有 `crowdturb-building-comparison-1` 仍用原有双指标字段和排名验证历史归档。读取历史运行建议时，从保存指标和离场事件按当前规则复核。新运行随比较保存结构化建议，Studio 与只读归档回放读取同一口径。多站位复核仍单独核对起点覆盖和拥堵口径。

## 产物与显示

### 运行进度

轮询 `GET /api/workbench/runs/{run}` 时，评估运行可以返回可选的 `run.progress`。阶段依次为 `preparing`、`baseline`、`planning`、`candidates`、`comparing` 和 `complete`。候选阶段提供当前候选 ID、实际已开始的求解次数、求解次数上限，以及每个候选的状态和原因。基准求解不占候选次数。求解完成的候选仍需通过可比性检查，最终结果以 `run.comparison` 为准。刷新后可以读取已持久化的最新进度。旧记录可以没有 `progress`。

单次运行直接从 `baseline` 进入 `complete`。基于归档的对比从 `planning` 开始，复用归档的 `baseline` 产物。

编辑场景保存在运行快照；每个方案的清单提供实际计算几何、C 轨迹、D 分析及按需 D 聚合场。清单记录该方案的 input_hash、场景引用与模型哈希，不能用基准哈希标记候选。

`GET /api/workbench/runs/{run}/views/{view}/field` 使用保存轨迹和分析阈值按 D 的 cell 方法生成 derived-field 0.3.0，不在数据库里重复存大数组；读取不触发仿真。B 默认仍从轨迹生成显示热力，可显式加载 field 复核；显示平滑/降采样不替代 D 指标。加载器核对几何、轨迹、分析和可选 field 的 input_hash 与 derived_from。实时会话仍是持续入场模式，不套用固定人群推荐。

`GET /api/workbench/runs/{run}/views/{view}/diagnostics` 在对应保存布局和 STDDN 固定人群轨迹上复算区域与逐人诊断。响应见 [诊断 Schema](crowd-diagnostics.schema.json)。逐人受阻为低速（≤0.30 m/s）且 1 m 内有人、持续至少 2 秒的估计；排队估计要求出口或楼梯口沿可走网格 2 m 内有另一位同样低速、归于同一入口的人员。重叠入口按走格距离分配。等待积分按保存帧并在已知离场事件或观察结束截断。统计区域包括楼层、楼梯、楼梯口、外部出口和已声明通道。区域有重叠，各自独立统计。读取不会重新求解或修改分析、推荐。

## 评审分工

A 复核楼层 JSON 与参数语义，C 复核固定初始条件和实际几何消费，D 负责搜索/代价/比较，E 复核文件、任务与产物关联，B 复核显示与方案切换。PR 评审前均作为草案，不标记产品需求已验收。


## 固定离场执行资源（2026-12-10用户批准）

人数与观察时长保持原场景字段/单位及比较语义；取消120人/128秒硬门槛。`GET /api/health` 兼容增量增加 `execution_resources`，列出服务配置的实际耗时、人员交互/分析工作空间估算、轨迹记录及帧预算，供运行设置显示。资源预检拒绝/任务执行停止使用 `resource_budget_exceeded`，子进程墙钟超时使用 `preview_timeout`。观察结束仍有人员时任务可正常完成，并保留原轨迹/分析的残留人数；不修改任务/分析Schema及已有归档。完整稠密场请求过大时返回413及资源原因，其他已保存产物可继续读取。跨模块改动仍待非作者审阅；不声称已发生A/C/E联合评审。
