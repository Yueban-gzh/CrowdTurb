# C 仿真模块

## STDDN Workbench

`stddn.py` 管理独立 ONNX CPU 推理，`trajectory.py` 消费 A 的通行栅格和出口，输出 D 契约要求的版本化轨迹与退出事件。E 在工作台评估时调用，B 播放同一次任务。

将产品运行所用的 ONNX 放入 `data/models/`，或启动时传入 `--stddn-model`。训练项目和 Demo 不参与产品运行。使用每步 0.08 秒的加速度模型，输入最近八帧、期望速度、目标及邻居。轨迹定期采样，抵达指定出口单元格后产生退出事件。

```powershell
$env:CROWDTURB_STDDN_MODEL = 'data/models/eth-hotel-joint.onnx'
python -m packages.solver.stddn --model $env:CROWDTURB_STDDN_MODEL
python -m unittest discover -s tests/solver -v
```
