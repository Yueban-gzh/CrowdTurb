# 2026-12-08 实时仿真真实感修复

执行人：CrowdTurb 开发会话（AI 辅助草稿）。环境：Windows，Python 3.11，`.venv`，本地 `data/models/eth-hotel-joint.onnx`。本次只验证演示场景、运动约束和显示，不验证 STDDN 精度或真实建筑适用性。

## 改动范围

- 默认双层场景改为 `apps/web/scene-config/scenes/mall_demo.json`：48×32 m 合成中庭商场，南北商铺、入口街、侧向疏散门、服务台、咖啡亭、花艺台和休息凳；36 人/层、评估 45 s。
- `packages/solver/trajectory.py`：按 agent id 的稳定横向偏好、局部排斥、受阻侧步；`planner_version` 更新为 `grid-four-neighbor-2-lane`。
- `packages/solver/live.py`：个人步速差异、入口/楼梯口入场、生成点亚格抖动。
- `apps/web/prototype/main.js`：躯干/头/双臂/双腿实例人形，朝向、摆腿摆臂和起伏；中庭高度透视相机。
- `packages/analysis/crowdturb_analysis/core.py`：热点扫描按单元向量化，输出语义不变。
- `apps/web/workbench.js`：实时/比较入口只自动载入与当前楼层尺寸一致的最近运行；旧 30×20 m 历史运行保留在记录中，但不会替换新默认场景。

## 实际验证

```powershell
.\.venv\Scripts\python.exe tools/check_repository.py
.\.venv\Scripts\python.exe -m unittest discover -s tests/contracts -v
.\.venv\Scripts\python.exe -m unittest discover -s tests/solver -v
.\.venv\Scripts\python.exe -m unittest discover -s packages/analysis/tests -v
$env:CROWDTURB_TEAM_FIXTURES=(Get-Location).Path
$env:CROWDTURB_ONNX_MODEL=(Join-Path (Get-Location) 'data\models\eth-hotel-joint.onnx')
.\.venv\Scripts\python.exe -m unittest discover -s tests/system -v
node tests/e2e/workbench.mjs
```

结果：

- 仓库检查通过（契约、文档链接、追踪表、原始文档校验）。
- 契约 8 项通过；求解器 8 项通过（真实权重用例 1 项按环境跳过）；分析 43 项通过；系统 15 项在真实 ONNX 下通过。
- `tests/e2e/workbench.mjs` 在真实 ONNX 下通过，覆盖双层场景导入/拒绝、参数预算、评估、比较、实时和记录。
- 浏览器实测：实时会话初始为 36 人/层，入口持续补充；3D 视角能看清商铺门面、店招、楼梯和带步态的人形；无 `pageerror`。

## 未完成与边界

- 这是合成演示几何，不是实测商场；商铺尺寸、设施位置、人员密度均为演示值。
- 横向偏好、局部排斥、侧步和步速差异尚未用真实轨迹校准；默认 `walk_speed` 仍是场景参数，不代表特定人群。
- 未验证 120 人上限下的实时性能、移动端触控、长期运行稳定性或多楼层模型泛化。
- 未把 REQ 状态改为 verified；没有用本次结果生成模型精度、疏散时间或优化效果结论。
