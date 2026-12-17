# 双层工作台 API

状态：Studio 的后端 HTTP API。服务双层场馆的场景校验、保存版本、评估任务、实时会话与结果产物；不实现生成算法、不提供前端页面或旧查看器静态资源。

## 启动

通常由 `tools/start_studio.py` / `tools/start_workbench.py` 自动启动（Studio 前端 8873，API 8775）。也可单独运行：

```powershell
.\.venv\Scripts\python.exe -m apps.api.crowdturb --port 8000 `
    --team-fixtures "<仓库目录>" `
    --onnx-model "<本地 ONNX 权重>"
```

`--onnx-model` 必填；缺少文件时拒绝启动。`--db` 默认 `data/workbench.sqlite3`。API 只响应 `/api/*`（以及 `favicon.ico` 204），不再提供 `/`、`/workbench`、`/viewer/` 或 `/editor/` 页面。

## HTTP 接口

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| GET | `/api/health` | 服务状态、数据源与权重配置 |
| GET | `/api/workbench/scene` | 默认双厅场景 `{building, source}` |
| GET / POST | `/api/workbench/scene/confirmed` | 读取最新保存布局 / 保存新布局版本 |
| GET | `/api/workbench/scene/confirmed/{revision}` | 读取指定保存版本 |
| POST | `/api/workbench/scene/validate` | 校验双层布局 |
| GET / POST | `/api/workbench/floorplans` | 楼层底图上传与列表 |
| GET / POST | `/api/workbench/runs` | 列出运行记录 / 创建双厅运行 |
| GET | `/api/workbench/runs/{id}` | 运行状态、输入场景与来源 |
| GET | `/api/workbench/runs/{id}/views/{view}` | 回放清单与指定产物 |
| POST | `/api/workbench/runs/{id}/compare` | 按可比较条件计算候选 |
| POST | `/api/workbench/runs/{id}/cancel`、`/api/workbench/runs/{id}/retry` | 取消或按原输入重试 |
| GET | `/api/workbench/runs/{id}/archive` | 下载已完成运行的 ZIP |
| POST | `/api/workbench/archives/inspect` | 校验上传的归档并只读查看 |
| POST | `/api/workbench/live` | 创建实时会话 |
| GET | `/api/workbench/live/{id}` | 获取最新实时帧 |
| POST | `/api/workbench/live/{id}/step` | 推进一步 |
| POST | `/api/workbench/live/{id}/controls` | 暂停/继续、调整入场率、重置 |
| POST | `/api/workbench/live/{id}/layout` | 在已有实时会话中替换布局 |

`POST /api/workbench/runs` 只接受 `crowdturb-building-1` 双层场景；`/api/review-runs` 等旧接口已移除。错误统一为 `{"error":{"code":"...","message":"..."}}`。

## 存储与验证

- SQLite 保存运行记录、场景与结果文件索引；服务重启时将未完成的 `queued/running` 任务标为 `failed`。
- 每次评估只产生当前布局基线以及所选楼梯/楼层参数的候选；需要提供 STDDN 权重才能执行真实推理。

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests/contracts -v
.\.venv\Scripts\python.exe -m unittest discover -s tests/system -v
```

本机有 ONNX 权重时测试会执行真实双层与实时会话检查；没有权重时明确跳过。根目录 `tools/start_workbench.py` 是完整产品的启动入口。
