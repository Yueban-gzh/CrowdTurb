# 双层工作台 API（E）

状态：W1 边界改造为双层工作台，待评审。该服务负责双层场景、评估运行、实时会话和产物读取；不实现仿真算法、3D、指标或候选优化。工作台必须提供本地 STDDN ONNX 权重。

## 启动

推荐从仓库根目录使用启动器：

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-stddn.txt
.\.venv\Scripts\python.exe tools/start_legacy_workbench.py --onnx-model "<本地 ONNX 路径>"
```

也可以直接启动 API：

```powershell
.\.venv\Scripts\python.exe -m apps.api.crowdturb --port 8000 `
    --team-fixtures "<仓库根目录>" --viewer-root "<B 页面根目录>" `
    --onnx-model "<本地 ONNX 路径>"
```

`--onnx-model` 必填；缺少文件时拒绝启动。默认数据库为 `data/workbench.sqlite3`，`--db` 可指定。

## HTTP 接口

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| GET | `/api/health` | 服务状态、来源和权重配置 |
| GET | `/api/workbench/scene` | 默认双层场景 `{building, source}` |
| GET / POST | `/api/workbench/runs` | 列出 / 创建双层评估运行 |
| GET | `/api/workbench/runs/{id}` | 运行状态和场景快照 |
| GET | `/api/workbench/runs/{id}/views/{view}` | 回放清单或指定产物 |
| POST | `/api/workbench/live` | 创建实时会话 |
| GET | `/api/workbench/live/{id}` | 读取最新实时帧 |
| POST | `/api/workbench/live/{id}/step` | 推进一帧 |
| POST | `/api/workbench/live/{id}/controls` | 暂停、继续、流量、重置 |
| POST | `/api/workbench/live/{id}/layout` | 热更新双层布局 |

`POST /api/workbench/runs` 只接受 `{"scene": ...}`，场景版本必须是 `crowdturb-building-1`。单层场景、项目/任务/结果接口和 `/api/review-runs` 已移除。错误统一为 `{"error":{"code":"...","message":"..."}}`。

## 运行与存储

- 运行状态按 `queued → running → succeeded / failed` 更新；成功必须有基准轨迹和比较结果，失败必须有可读错误。
- 每次双层评估生成基准和一个楼梯宽度候选；实际 ONNX 每次最多求解一个预算内候选。
- SQLite 保存运行记录、场景快照和产物 JSON。服务重启时，遗留的 `queued / running` 运行标记为 `failed`，错误码 `task_interrupted`。
- 场景/结果以 JSON 保存，适合当前课程样例；真实大数组格式待 C/E 契约评审。

## 当前限制

- 标准库 HTTP 服务是临时 W1 边界，未实现认证、权限、分布式队列或并发配额。
- 没有单层、Mock、PDE/FNO 或项目版本入口；没有权重时不能评估。
- 尚无正式部署、日志聚合、数据迁移或大结果文件存储。

## 检查

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests/contracts -v
.\.venv\Scripts\python.exe -m unittest discover -s tests/system -v
```

系统测试在设置 `CROWDTURB_TEAM_FIXTURES` 和 `CROWDTURB_ONNX_MODEL` 后覆盖真实双层评估与实时会话；未设置权重时只执行外壳检查。
