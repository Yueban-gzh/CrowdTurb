# STDDN 数据契约

2026-11-30：用户确认只保留双层工作台。单层 `scene`、`field-result`、`task` 契约和 W1 项目/任务接口已移除；A 的单层场景文件只作为双层每层的输入模板，不再构成单层产品流程。

## 轨迹、聚合场与分析

- [运行归档](run-archive.md) 与[清单 Schema](run-archive.schema.json) 定义 `crowdturb-run-archive-1`，供 Issue #22 逐方案复核双层场景、网格、轨迹、分析和运行环境。格式待相关成员评审。

- [双层恢复接入草案](building-restoration.md)：Issue #12，完整双层 JSON、参数/预算请求、D 比较与按需聚合场，待相关成员评审。
- [初始人员预览](initial-population.schema.json)：`crowdturb-initial-population-1`，校验成功响应中的可选初始点预览；各层本地米制坐标、生成版本、模型间距及有效栅格面积，语义见双层接入草案。

- [trajectory.schema.json](trajectory.schema.json)：`0.2.0`，固定初始人群的逐人轨迹、退出事件、网格、模型哈希与运行设置。
- [derived-field.schema.json](derived-field.schema.json)：`0.3.0`，从轨迹聚合的密度 / 速度场；D CLI 可输出，工作台 viewer 直接从轨迹生成显示热力。
- [analysis.schema.json](analysis.schema.json)：`0.3.0`，指标、时间序列和热点。
- [comparison.schema.json](comparison.schema.json)：`0.1.0`，候选状态、可比性检查和比较结果。
- [building-recommendation.schema.json](building-recommendation.schema.json)：双层工作台单批比较建议，以及对应的离场时间和单项优势。
- [crowd-diagnostics.schema.json](crowd-diagnostics.schema.json)：工作台保存轨迹的逐人受阻、排队估计和区域统计响应。
- [trajectory-analysis.md](trajectory-analysis.md)：轨迹、聚合与分析的语义约定。
- [workbench-live.md](workbench-live.md)：双层实时会话的帧、出入场和跨层计数。

工作台运行使用 `crowdturb-building-1` 场景（两份 A 楼层场景 + 一段楼梯）；单层场景不再由产品接口接收。

例子见 [examples](../examples/README.md)。`tools/check_repository.py` 同时执行 JSON Schema、轨迹语义和聚合结果重建检查。

## 坐标与单位

计算平面为 x/y，长度米、时间秒、密度人/平方米、速度米/秒。网格原点是左下角单元的左下角，单元中心为 `origin + ((ix+0.5)*dx, (iy+0.5)*dy)`。

数组采用 `[iy][ix]`，每行从 x 小到大，行从 y 小到大；每个速度元素是 `[vx, vy]`。双层把两层和楼梯映射到同一平面栅格的不同区段，轨迹坐标仍按该平面栅格记录；渲染层自行投影到楼层和楼梯。不能改变传输中的轴含义。

`walkable=false` 的单元密度与速度为零。出口引用边界上的可通行单元；双层当前使用一楼外部出口。

## 来源与复现

`source` 为 `mock` 或 `stddn`。`mock` 样例只用于契约测试，不代表模型输出；`stddn` 结果必须记录实际提交、模型 SHA-256、运行设置和复现记录。没有实验不能宣称精度、人数规模或速度。

`mock` 与 `stddn` 不共享验收资格。正式运行不能用 `mock` 样例改标签获得真实身份；元数据校验也无法证明算法已真实执行。工作台评估必须提供本地 ONNX 权重。

## 实时会话

[workbench-live.md](workbench-live.md) 定义双层实时会话的版本、暂停/继续、各层入场流量、布局热更新和跨层计数。实时会话与异步评估共用同一份 ONNX 模型，但分别使用 `live.py` 和 `trajectory.py` 的推进路径。
