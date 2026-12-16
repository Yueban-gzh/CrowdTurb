# Web 模块

当前只保留一个产品前端入口 **ArchFlow Studio**（`apps/web/studio/`，React / TypeScript / Vite）。实时观察、布局建模、结果回放与方案对比都在 Studio 内完成，不再保留第二套旧工作台或旧查看器。

## 目录

| 路径 | 职责 |
| --- | --- |
| `studio/` | 默认且唯一工作台：首页、实时会话、布局编辑、结果、对比；启动与验证见 [Studio 说明](studio/README.md) |
| `scene-config/` | A 模块：双层场景 Schema、底图/图纸核心、Python 校验与测试；Studio 的图片导入与标定直接复用其中的 `editor/floorplan-core.js` |
| `workbench-api.js` | Studio 的数据与实时请求辅助：读取运行视图产物、创建/推进实时会话 |
| `workbench-building.js` | Studio 3D 视图的楼层/楼梯投影辅助 |
| `trajectory-timing.js` | 从明确离场事件计算完成时间展示，仅供 Studio 结果补充展示，不修改排名指标 |
| `flow-preview/` | 独立的数据流程研究预览页，不是产品入口 |

旧 8770 工作台、旧 B 查看器（`prototype/`、vendored Three.js）、着陆页、场景预览页与编辑器桥接文件已移除。Studio 的 3D/2D 场景统一由 `studio/src/SceneView.tsx` 渲染；旧查看器相关接口和脚本不再服务。

## 验证

```powershell
npm --prefix apps/web/studio test
npm --prefix apps/web/studio run build
python -m unittest discover -s apps/web/scene-config/tests -v
```

Studio 的完整启动、真实 ONNX 与浏览器检查见 [Studio 说明](studio/README.md)；API 只负责 `/api/*`，说明见 [API README](../api/README.md)。
