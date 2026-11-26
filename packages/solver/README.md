# C 仿真模块

`stddn.py` 管理 ONNX CPU 推理。`pedestrian.py` 实现楼层避障路径与行人状态更新。`building.py` 实现双层入场、楼梯交接及计数。实际运行使用 [双层实时帧接口](../../contracts/live-simulation.md)。

在仓库根目录安装 `requirements-stddn.txt` 后，可以独立检查指定模型。环境变量用于包含真实权重的本地测试。

```powershell
$env:CROWDTURB_STDDN_MODEL = 'D:\人流仿真\STDDN-live\weights\eth-hotel-joint.onnx'
python -m packages.solver.stddn --model $env:CROWDTURB_STDDN_MODEL
python -m unittest discover -s tests/solver -v
```

模型文件和训练数据通过算法目录提供。推理输入为状态 `[x, z, vx, vz, ax, az]`、最近八帧、目标、期望速度和六个邻居槽。楼梯上的模型坐标使用斜面纵向距离和横向位置。输出为两维加速度，控制步长 0.08 秒。场馆适用性、拥挤工况与精度需要实测。现有记录见 [本地验证](../../docs/evidence/2026-11-26-two-floor-stddn.md)。
