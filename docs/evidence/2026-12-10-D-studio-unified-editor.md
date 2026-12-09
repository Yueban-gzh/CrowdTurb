# Studio 主工作台统一编辑：实现与开发验证

日期：2026-12-10。用户 D 在编辑器/导入讨论后授权继续，前端和流程由 D 主导。本轮针对 REQ-01、REQ-03、REQ-05、REQ-06 相关交互，复用 A 校验、B 渲染、C 求解与 E 服务；不修改共享契约、算法、研究门槛或正式排名。状态为本地实现与开发检查通过，待用户实际使用和非作者评审，不转 verified。

## 实际交付

- 建筑和人群直接进入主工作台编辑，保留项目栏、对象树、属性与保存/运行。二维、三维和分屏共享同一份布局、楼层和选择，去掉独立全屏编辑器及两层“应用”操作。
- 三维使用现有 TransformControls，在当前楼层平面移动设施/墙/人群等构件，旋转吸附 15°；出口沿其边界移动，楼梯仍用端点/宽度数值控制。操作期间禁用视角拖动，释放时写回原始米制几何，不允许自由跨层或悬空摆放。
- 二维绘墙、拖墙端点、对象点及网格吸附；复制先显示半透明预览，点击确认位置。属性回车/失焦进入草稿，全局撤销重做最多 50 步。
- 无效文本保留并可切换对象或楼层，保存/运行前要求修正或放弃。有限数值但不合法的几何保留为可修复草稿，延迟调用现有权威检查，忽略过期响应；错误能匹配到对象时显示定位。
- 新建场馆先核对名称、宽深、单位、网格、固定两层及 3.5 m 层高；人群区绘制与逐区人数归入“人群”，全场人数和时长继续使用实际输入。
- 查看旧回放、分析和比较时暂存草稿并展示原归档，返回建筑恢复草稿；刷新可恢复布局和未完成字段。旧版独立编辑器备份保留迁移入口，不把旧结果套到新几何。
- 保留原 A 允许区域、比较范围与 D 参数声明；新建/复制不自动创建比较变量。新增设施仍是通用“设施 F1”等名称，可改名，构件分类目录尚未实现。

## 实际执行与结果

环境为 Windows、Python `D:\anaconda3\python.exe`、Node `D:\nodejs\node.exe`、Chrome / Playwright；使用本地忽略的 `data/models/eth-hotel-joint.onnx`，求解测试显式配置 `CROWDTURB_STDDN_MODEL`。

```powershell
# apps/web/studio 中
npm test
npm run build
npx tsc --noEmit --noUnusedLocals

# 仓库根目录；求解器与系统检查使用本地模型
python -m unittest discover -s tests/contracts -v
python -m unittest discover -s tests/solver -v
python -m unittest discover -s tests/system -v
```

41 项前端测试全部通过。类型检查、额外未用局部变量检查与 Vite 构建通过；主包 960.30 kB / gzip 270.54 kB，仍有大包提示，不据此宣称加载或帧率性能达标。契约 8 项、求解器 9 项、系统 35 项，共 52 项全部通过，无跳过；系统检查 93.350 秒。

七套浏览器检查最终全部通过：`studio-unified-editor`、`studio`、`studio-visuals`、`studio-editing`、`studio-versions`、`studio-run-flow`、`studio-analysis`。使用本地运行器替换 Playwright 包路径，不改变断言。最终回归包含草稿文案修正，以及空的未完成属性字段在刷新/恢复布局后仍保留的检查。

新用例通过真实指针事件拖动三维方向箭头和旋转圈，核对源坐标、角度、楼层隔离及撤销；也核对分屏数据一致、墙端点、复制放置、人群、无效楼梯保留/修正、原约束、归档/草稿隔离、刷新和窄屏。默认分支没有持久化 API 写入，前后核对保存场景与运行列表未变。部分任务异常/断线检查使用显式响应样例，不作为真实求解证据。

独立真实写入分支使用全新 `output/studio-unified-editor-check.sqlite3`、8874 / 8776。从运行列表为空开始，新建具名双层模板、绘制并调整构件、真实三维旋转、修改墙终点 X=15、设置人群、保存版本、刷新重开，然后执行 4 人 / 8 秒 STDDN。运行 **`preview-8c7418aec901420099d857ed67adb64a`** 成功，归档保留修改的墙、设施和实际输入。此为功能运行，不是优化效果、精度或模型适用性实验。

已实际检查 `output/unified-editor-initial.png`、`unified-editor-3d.png`、`unified-editor-split.png`、`unified-editor-1024.png` 和 `unified-editor-390.png`。截图核对显示，交互与数值由自动断言验证；尚未开展真人可用性研究。

日志位于工作副本外层 `artifacts/D-unified-{contracts,solver,system}.log`、`D-unified-editor-{unit,build,real-e2e}.log` 及 `D-unified-<suite>-e2e.log`。本地模型、数据库、截图与运行器均不加入版本管理。本轮收尾实际执行 `python tools/check_repository.py` 通过（174 条本地链接、11 条需求追踪、3 份原件摘要及契约/再生成检查），`git diff --check HEAD` 通过；结果不替代交互验收。

## 服务与交付边界

修改前停止 Studio，修改后重启再验证。日常 8873 / 8775 使用原独立评审库继续运行；真实写入测试服务已停止。原 8770 进程与记录保留，日常库不加入本轮测试版本和运行。

本轮组织聚焦的本地阶段提交，不推送。其他算法、实验与既有暂存内容保留，AI/追踪/研究文档的共享补充单独留待整理。设施预设目录、更多楼层、任意三维建模、新版图片/PDF 与专业格式导入均未完成；命名设施不会新增排队、服务或就座行为。导入阶段将在这轮编辑讨论完成后继续。
