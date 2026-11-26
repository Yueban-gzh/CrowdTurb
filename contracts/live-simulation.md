# 双层实时仿真接口 1.0.0

## 场景与坐标

[场景 Schema](building-scene.schema.json) 描述服务返回的规范化场景。`floors[0]` 是一楼，`floors[1]` 是二楼，每层有一个入口、一个出口和一组占地物件。平面使用 `[x, z]`，三维位置使用 `[x, y, z]`，`y` 为高度。长度为米，时间为秒，速度为米/秒，`yaw` 为角度。该坐标与旧工作台栅格坐标各自独立。

当前楼板范围由 `meta.bounds` 给出，层间高度由 `meta.height` 给出。楼梯为单段轴向直梯，`lower` 和 `upper` 的水平距离为 4–18 米。上下行使用独立行走侧，楼梯速度按斜面距离计算。服务额外检查唯一物件编号、边界、出入口净距、平台可用性和通路连通。GLB 的几何与纹理留在浏览器，服务只接收物件的占地和模型编号。

## 运行配置

`GET /api/simulation/meta` 返回 `schema_version`、`source=stddn`、`model_sha256`、`runtime`、`device`、`dt`、`bounds`、`height`、`capacity`、默认 `rates` 和 `scene`。`opening` 是供渲染使用的楼梯开洞矩形 `[xmin, zmin, xmax, zmax]`，`routes` 按楼层给出 `[入口到楼梯, 楼梯到出口]` 两条参考路径。

## 帧请求

`POST /api/simulation/frame` 接收 `application/json`，上限 64 KiB。首次请求省略 `session`，后续带回服务返回的会话编号。每个会话独立推进，闲置超过 30 分钟或达到服务的 16 会话容量时可能被清理。

| 字段 | 含义 |
| --- | --- |
| `session` | 省略时创建会话。已有会话传回不透明的编号。 |
| `rates` | `[一楼入口, 二楼入口]`，每项 0–6 人/秒。省略时使用默认流量。 |
| `running` | `true` 推进一步。省略或 `false` 获取当前状态。 |
| `scene` | 可选的完整布局。有效编辑保留在场行人和时间。 |
| `reset` | `true` 将时间和行人计数置零，保留当前布局或使用同次请求提交的有效布局。 |

无效布局返回布局拒绝原因 `warning` 及先前有效布局。重置请求中的无效布局会同时拒绝重置。楼梯有人时限制端点或宽度编辑，覆盖在场行人的占地也会被拒绝。未配置模型返回 `503 stddn_model_not_configured`，无效命令返回 `400`，失效会话返回 `409 simulation_session_expired`。

## 帧响应

每帧含 `schema_version`、`source`、`model_sha256` 和 `session`。`i` 是步号，仿真时间为 `i × dt`。`p` 每项为 `[id, x, y, z, zone, direction]`。`zone` 为 `0` 一楼、`1` 二楼或 `2` 楼梯，`direction` 为 `1` 上行或 `-1` 下行。ID 在会话重置前贯穿楼层转移。

`counts` 为 `[一楼在场, 二楼在场, 楼梯在场]`。`waiting` 按入口楼层统计靠近楼梯且低速的在场行人，`crossed` 按出发楼层统计累计跨层人数。`spawned` 和 `exited` 是累计入场和离场人数。`reset` 表示本帧执行了重置，`ms` 是最近一次步进耗时或 `null`。新会话及布局提交响应另含 `scene`、`routes` 和 `opening`。

## 场景文件与协作

浏览器保存 `{version: 1, scene, rates, assets}` 的 JSON。`assets` 包含布局引用的 GLB 资源，单个 GLB 上限 5 MiB，最多 8 个，资源必须内嵌。打开文件会开始新的仿真。场景文件可离线共享，实时会话保存在进程内。

旧工作台和单层轨迹接口仍服务团队联调。双层帧允许动态入场，不能作为 D 的固定人口轨迹输入。后续双层布局对比需约定采样、进出事件、起止时间和可比条件。
