# 双层场景与优化接入草案

Issue #12，状态：由 D 主导恢复实现，待 A/B/C/E 非作者评审。原轨迹 0.2.0、分析/聚合场 0.3.0、单层比较 0.1.0 的字段与含义不变。

## 场景文件

完整 JSON 使用现有 `crowdturb-building-1`：`meta`、两个 `floors`（A 场景 0.3）和 `stair`。各楼层的设施、通道、人群、参数声明/范围/权限原样保留。`POST /api/workbench/scene/validate` 接收 `{scene}`，通过 A 楼层校验与既有楼梯校验后返回 `{scene}`，补齐既有求解参数默认值；失败返回 422，不创建运行或更改已保存场景。客户端校验成功后才替换编辑状态。文件大小限制 2 MiB。

导出先从两个编辑器读取当前草稿，再整体校验。导入不覆盖历史运行，清理旧回放关联并回到编辑状态；新场景需重新评估。现有楼层按钮保存/加载的是单层模板，完整双层文件通过工作台按钮操作。图片识别不在本次范围。

## 优化请求

`POST /api/workbench/runs` 保持 `{scene}` 兼容，新增可选 `optimization`，见 [请求 Schema](building-optimization.schema.json)。不提供时沿用默认楼梯变量、最多一个实际候选。

`parameter` 为 `{type: "stair_width"}`，或 `{type, floor_index: 0|1, target_id}`。楼层变量支持已声明的 exit_width、passage_width、facility_center_x/y、facility_rotation；当前不扩展未定义尺寸代价的设施缩放。一次选择一个参数，复用 D 的端点/当前值采样和 A 几何评价，不宣称联合优化或全局最优。

`max_runs` 为 1–6，仅计基准之外的候选执行尝试。`limits` 必须完整提供五项非负有限预算：出口拓宽 m、通道新增面积 m²、设施移动 m、设施旋转度、楼梯拓宽 m。缺省分别为 1、8、14、0、1。楼梯范围沿用现有 1–4 m。缩窄不消耗“拓宽”预算，不能把该预算解释为完整施工造价。

候选保留 invalid/duplicate/over_budget/pending/failed/incomparable/improved/worsened/unchanged/tradeoff。几何重复、超过预算、超过实际执行次数均不伪装成求解结果。固定同一批初始人员、模型、种子、时长与算法设置，重新应用每个候选的完整双层几何。

双层工作台比较使用独立标记 `format: crowdturb-building-comparison-1`，不冒充现有单层 comparison 0.1.0：包含 baseline_metrics、candidates、recommendation、policy、threshold、density_estimator、time_range_s；候选包含编号、带 floor_index 的修改或 stair_width_m、五类 costs、状态、原因及已求解指标。至少一项效果改善且另一不变差才进入推荐，按残留人数、拥堵量、ID 排序；未评价不等于无改善。

## 产物与显示

### 运行进度

轮询 `GET /api/workbench/runs/{run}` 时，评估运行可以返回可选的 `run.progress`。阶段依次为 `preparing`、`baseline`、`planning`、`candidates`、`comparing` 和 `complete`。候选阶段提供当前候选 ID、实际已开始的求解次数、求解次数上限，以及每个候选的状态和原因。基准求解不占候选次数。求解完成的候选仍需通过可比性检查，最终结果以 `run.comparison` 为准。刷新后可以读取已持久化的最新进度。旧记录可以没有 `progress`。

编辑场景保存在运行快照；每个方案的清单提供实际计算几何、C 轨迹、D 分析及按需 D 聚合场。清单记录该方案的 input_hash、场景引用与模型哈希，不能用基准哈希标记候选。

`GET /api/workbench/runs/{run}/views/{view}/field` 使用保存轨迹和分析阈值按 D 的 cell 方法生成 derived-field 0.3.0，不在数据库里重复存大数组；读取不触发仿真。B 默认仍从轨迹生成显示热力，可显式加载 field 复核；显示平滑/降采样不替代 D 指标。加载器核对几何、轨迹、分析和可选 field 的 input_hash 与 derived_from。实时会话仍是持续入场模式，不套用固定人群推荐。

## 评审分工

A 复核楼层 JSON 与参数语义，C 复核固定初始条件和实际几何消费，D 负责搜索/代价/比较，E 复核文件、任务与产物关联，B 复核显示与方案切换。PR 评审前均作为草案，不标记产品需求已验收。
