# C 仿真模块

## STDDN 双层与实时

`stddn.py` 管理独立 ONNX CPU 推理，`trajectory.py` 消费 A 的双层通行栅格、楼梯连接和出口，输出 D 契约要求的版本化轨迹与退出事件，`live.py` 管理实时人流状态。E 在双层异步评估或实时会话中调用；两条路径共用同一份 `StddnModel`。实时人员在本层展台、人群区和一楼出口之间随机选择目的地，到达后换点，避免所有人只追一个出口。

单层产品流程已移除。工作台只接受 `crowdturb-building-1` 双层场景，评估上限为 120 人、128 秒；加速度只取模型输出（保留数值限幅），寻路、楼梯连接和碰撞作为仿真约束，尚未用真实人流数据校准。

C 的寻路不再把所有人压到同一条 BFS 中心线：每个 agent 由 id 得到稳定的右侧横向偏好，目标点在通道内平移；窄通道会回退到中心线。相邻行人有局部排斥，直接前进受阻时尝试小幅侧步。实时入场从实际出口/楼梯口附近进入，初始位置在栅格内抖动，个人期望速度在场景步速上下浮动。默认商场演示场景是 `apps/web/scene-config/scenes/mall_demo.json`，属于合成几何，不是实测建筑。

## 使用

初始人员使用 `population.py` 的 `weighted-lattice-1`：按输入密度权重从确定性三角点阵选点，满足原模型数值间距并避开 A 连续几何和不可走格。E 的预检/预览/基准调用同一生成器；失败不减人，不将结果解释为最大容量。求解入口再次检查真实起点的网格足迹、间距及可达性。候选使用基准原始点不重新分布。新策略改变历史初始条件，行为/输入摘要记录策略，不能沿用旧实验的改善结论。

当前点阵是有限搜索，不是最密摆放；模型半径随网格取值也不是实测人体尺寸或工程净空。适用性验证仍待 C。详细证据见[人员预检](../../docs/evidence/2026-12-10-D-initial-population.md)。

将产品运行所用的 ONNX 放入 `data/models/`，或启动时传入 `--onnx-model`。训练项目和 Demo 不参与产品运行。使用每步 0.08 秒的加速度模型，输入最近八帧、期望速度、目标及邻居。轨迹定期采样，抵达一楼指定出口后产生退出事件。

```powershell
$env:CROWDTURB_STDDN_MODEL = 'data/models/eth-hotel-joint.onnx'
python -m packages.solver.stddn --model $env:CROWDTURB_STDDN_MODEL
python -m unittest discover -s tests/solver -v
```
