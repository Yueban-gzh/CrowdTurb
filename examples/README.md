# 契约测试样例

此目录保留 STDDN 轨迹、聚合场、分析、比较及输入预检的合成样例，用于自动检查，不是产品运行结果。轨迹/分析样例为 `source: mock`；输入预览独立标识且不含模型结果，不代表模型精度、优化效果或安全结论。

- [initial-population.preview.json](initial-population.preview.json)：两层本地坐标的起点预览契约样例，手工构造；不是仿真或实测轨迹。

- [trajectory.mock.json](trajectory.mock.json)：3 人、3 个不等间隔快照、2 个退出事件，手工构造，非物理仿真。
- [analysis.mock.json](analysis.mock.json)：生成的指标/热点，阈值 1.5 为手算假设，不是安全标准。
- [field-from-trajectory.mock.json](field-from-trajectory.mock.json)：D 聚合场，0.3.0。
- [layout-samples.mock.json](layout-samples.mock.json)：D 候选测试的出口、通道、展台组合，对应 [通道基准](../apps/web/scene-config/scenes/passage_optimization_example.json)，没有真实评价。
- [comparison.mock.json](comparison.mock.json)：自动范围采样的 27 个候选，使用手工编排轨迹/失败记录演示排名与各类状态；并未执行物理仿真。示例预算、阈值和改善均不代表真实场馆建议。

单层产品契约（`scene`、`field-result`、`task`）和工作台单层示例已移除；双层工作台使用 `crowdturb-building-1` 场景和实时会话契约。
