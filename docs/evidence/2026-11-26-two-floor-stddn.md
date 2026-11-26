# 双层 STDDN 本地验证

使用 Windows、Python 3.11.9、NumPy 1.26.4、ONNX Runtime 1.20.1 的 CPU 后端。在仓库内的 `.venv` 安装 [API 依赖](../../requirements-api.txt) 和 [STDDN 依赖](../../requirements-stddn.txt)。开发使用 ETH + HOTEL 联合训练的 `eth-hotel-joint.onnx`，模型 SHA-256 为 `b3e5faa7e0e8846da3b05f905f4a42da653d9d4e03014cacea12aa29418b5272`。

## 推理与通行

```powershell
$env:CROWDTURB_STDDN_MODEL = 'D:\人流仿真\STDDN-live\weights\eth-hotel-joint.onnx'
.\.venv\Scripts\python.exe -m packages.solver.stddn --model $env:CROWDTURB_STDDN_MODEL
.\.venv\Scripts\python.exe -m unittest discover -s tests/solver -v
```

在真实权重上检查了 0、1、3、8 人输入。在双层示例中各放行一名上行和下行行人，随后将两个入口流量设为零。每步为 0.08 秒，两人均经过楼梯并从各自的对侧楼层离场。在整个检查中累计入场减去累计离场等于在场人数，且活动 ID 唯一。另检查了无效楼梯、障碍覆盖在场行人、有效编辑和重置。

默认流量 1.4 和 1.05 人/秒下连续推进 1,125 步，合计 90 秒仿真时间。累计入场 123 人，离场 74 人，剩余 49 人。完成跨层的上行、下行各为 51 和 38 人。逐帧核对人数收支和活动 ID。这一轮只代表默认几何和输入流量。

## HTTP 与浏览器

HTTP 用例覆盖模型 SHA-256、两套独立会话、暂停、失效会话、错误命令与未配置模型。用 Edge 无头浏览器及软件 WebGL 启动配置模型后的首页，确认获得实际帧并依次操作暂停、继续、分层、俯视、热力和楼梯限速。导入内嵌 GLB 后验证包含该资源的 JSON 场景可重开并重新导出。无效楼梯的场景文件未替换当前布局或流量。

仓库检查、11 项契约测试、8 项引擎与模型测试、15 项系统测试通过。系统检查使用指定 ONNX 加 [固定团队快照](2026-11-26-integrated-prototype.md)。浏览器另完成旧工作台的场景编辑、评估、刷新、比较与候选回放。

更复杂几何、高密度通行场景、性能、真实场馆精度与双层同条件比较待后续联测。
