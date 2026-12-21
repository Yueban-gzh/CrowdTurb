# 契约测试样例

本目录用合成场景检查契约。`*.mock.json` 使用手工构造或派生的样例，输入预览独立标识。运行归档清单来自本地 ONNX 联调。所有样例都不能作为模型精度、优化效果或安全结论的依据。

- [run-archive.manifest.json](run-archive.manifest.json) 来自[4 人双层联调](../docs/evidence/2026-12-15-E-issue22.md)，只保留成功运行的清单。完整 ZIP 保存在本机，格式见[运行归档说明](../contracts/run-archive.md)。

- [initial-population.preview.json](initial-population.preview.json)：两层本地坐标的起点预览契约样例，手工构造；不是仿真或实测轨迹。

- [trajectory.mock.json](trajectory.mock.json)：3 人、3 个不等间隔快照、2 个退出事件，手工构造，非物理仿真。
- [analysis.mock.json](analysis.mock.json)：生成的指标/热点，阈值 1.5 为手算假设，不是安全标准。
- [field-from-trajectory.mock.json](field-from-trajectory.mock.json)：D 聚合场，0.3.0。
- [layout-samples.mock.json](layout-samples.mock.json)：D 候选测试的出口、通道、展台组合，对应 [通道基准](../apps/web/scene-config/scenes/passage_optimization_example.json)，没有真实评价。
- [building-recommendation.mock.json](building-recommendation.mock.json)：双层单批比较的手算响应。保留综合建议与清空最快分别落在不同方案的例子。
- [comparison.mock.json](comparison.mock.json)：自动范围采样的 27 个候选，使用手工编排轨迹/失败记录演示排名与各类状态；并未执行物理仿真。示例预算、阈值和改善均不代表真实场馆建议。

单层产品契约（`scene`、`field-result`、`task`）和工作台单层示例已移除；双层工作台使用 `crowdturb-building-1` 场景和实时会话契约。
