# E · Studio 集成与合并前验收清单

2026-12-16 · `feat/E-workbench-integration`，基于 `d8e2af937c1e423b604e93bee0b15569fe8e09de` 的本地改动。关联 REQ-06、NFR-02 和 VT-06、08、10。E 负责检查各模块的集成结果和组织合并。本记录未执行远程操作，也未确认联合验收。

**当前可以做本地演示和接口复验。Issue #22 仍有四个场景需要核对。** 两套起点、四个布局和五个小场的结果见[实测矩阵](2026-12-16-E-issue22-matrix.md)。原起点的原布局中，63 人的中心在 125 条采样记录里落入 P1 隔挡，100 秒末仍有 192 人。P1 加宽到包络宽度后两侧隔挡消失，不能用这组清空结果证明碰撞问题已经解决。

## 本机部署和演示

1. 按[仓库启动说明](../../README.md)准备 Python、Node.js、前端依赖和获准使用的本地模型。运行 `.\Start-Studio.cmd --check`，确认模型加载与 8873、8775 端口。默认前端为 [Studio](http://127.0.0.1:8873/)，默认工作库为 `data/studio-review.sqlite3`。首次运行没有历史数据时可以用模板开始。重装前先[备份并校验](2026-12-16-E-run-control.md)当前工作库。
2. 演示时可将[专项复核库](../../contracts/run-archive.md)复制到新库，避免后续操作写入原库。示例命令如下，目标名已存在时请选择新名字。若只看收到的 ZIP，直接双击 [Start-Studio.cmd](../../Start-Studio.cmd) 并使用「打开项目 → 打开运行归档」即可。

```powershell
.\Start-Studio.cmd --seed-db output/issue22-review/crowdturb-issue22-3d478ed4cb6bfcf6.sqlite3 --db output/demo-910-01.sqlite3 --open-browser
```

3. 核对记录 `issue22-3d478ed4cb6bfcf6` 的基准、P1 方案以及数据来源。切换到一层，查看 E1 离场统计，在分析页点选热力热点。暂停在 66 秒再切换方案，核对时间、楼层与 P1 的 1.2 → 2 米标注。在 75.20 秒核对候选已经清空，100 秒时原布局仍有 192 人。
4. 另用有已保存布局的受控小场演示真实计算。修改人数或时长并应用，在「运行仿真」确认输入，开始后刷新。进入分析，基于本次结果发起一次楼梯比较，核对候选只改目标参数，原轨迹仍可打开。比较时同时展示拥堵量和剩余人数，保留持平或变差的结果。
5. 测试库中取消一次较长计算，按编号和「已取消」找回任务。确认旧编号保留，按原输入重试后新编号关联旧编号。已保存布局比较应检查候选版本，参数比较检查基准和目标值。断线时先重连，停止跟踪不会取消后台计算。
6. 导出成功运行的标准 ZIP，在「打开运行归档」选择该文件或原始专项包。核对运行编号、离场事件与保存帧，专项包还应显示两条原始编号。关闭窗口后确认当前项目和记录未变。用 Ctrl+C 停服，再用同一 `--db` 重启，检查原结果。

按[任务与备份说明](2026-12-16-E-run-control.md)从快照恢复到新文件，核对运行数、布局版本和抽样归档后再切换。服务占用同一数据库时停止第二次启动，原服务继续工作。上述步骤限本机部署，未开放公网服务。导出运行 ZIP 不包含权重和图纸原件，完整数据库备份可能含原图，二者请分开保管。

## 回归记录

Windows 11、Python 3.12.14、Node.js 26.9.0、Chrome 142，使用本地 ONNX、Building 910 专项 ZIP 和隔离测试库。结果保存在本机 `output/e-delivery/` 和其 `final/` 子目录。测试使用独立虚拟环境，前端在带有本轮改动的隔离副本按锁文件安装依赖。人工操作按上面的演示步骤另行复核。

| 检查 | 本机结果 |
|---|---|
| Python | 契约 10、求解器 18、场景 48、分析 47、系统 94，合计 217 项通过。系统完整执行 90 项后扩充报告检查，再执行该文件全部 12 项，其中 8 项重复，合计按用例去重 |
| 前端 | Studio 83 项、Node 回放和时间轴 15 项通过。TypeScript 检查与 Vite 生产构建通过。把 Three.js 拆为独立静态资源，构建的主脚本 545.65 kB、Three.js 557.36 kB，均低于原 850 kB 单文件提示值。两者均需加载，未据此推断首屏提速 |
| 历史复算 | [原轨迹复算](../../tests/system/test_issue22_replay.py) 300 人、100 秒，两条各 251 帧，最后一轮分别耗时 185.82 秒和 51.93 秒，逐值匹配。另有 13 案复跑与[修复前后对照基线](2026-12-16-E-issue22-matrix.json) |
| 原工作台 | [完整用户流程](https://github.com/Yueban-gzh/CrowdTurb/blob/ca1ed3e78ea2504b1283fbdc53720297d6d68e25/tests/e2e/workbench.mjs)实跑 ONNX、比较、实时及归档。[PR #23 回放](https://github.com/Yueban-gzh/CrowdTurb/blob/ca1ed3e78ea2504b1283fbdc53720297d6d68e25/tests/e2e/legacy-pr23-viewer.mjs)复核了 P1 双向比较、坐标、出口、楼梯和热点 |
| 默认 Studio | [逐帧复核](../../tests/e2e/studio-issue22-replay.mjs)、[按需加载与故障恢复](../../tests/e2e/studio-view-loading.mjs)、[性能观测](../../tests/e2e/studio-performance.mjs)通过。隔离库重启前后记录相同，两次逐帧复核均通过。生产构建另用 Vite preview 实测两方案回放通过。[测试方法与局限](2026-12-16-E-studio.md) |
| 归档 | [标准下载](../../tests/e2e/studio-run-archive.mjs)和[两类 ZIP 只读回放](../../tests/e2e/studio-archive-review.mjs)通过。核对 390 像素宽屏幕、损坏包、旧编号、事件时刻和原记录不变。后端另测无效数值及资源预算不足 |
| 任务 | [真实取消、重试和历史过滤](../../tests/e2e/studio-task-control.mjs)、[真实小场计算、刷新与单候选对比](../../tests/e2e/studio-run-flow.mjs)通过。用模拟 HTTP 响应检查断连、失败、候选版本缺失及恢复。模拟响应仅用于界面检查 |
| 仓库检查 | 日常工作区原有的 `docs/references/originals/ArchFlow_AI_项目概念说明书_V0.1.docx` 缺失，`check_repository.py` 仍报错。隔离副本用 HEAD 中的原件并叠加本轮改动，386 个文档链接、11 条需求追踪、3 份原件摘要和契约检查通过。未改动日常工作区原件状态 |

浏览器共 9 份脚本，单独列示，不计入上述 315 项测试。另在无权重和无专项包的隔离副本运行系统检查，94 项中 73 项通过、21 项按条件跳过。小场脚本初始与测试输入相同，未触发未应用修改的提示，改为显式切换时长。按需读取导致两幅画面晚于比较元数据到达，脚本改为等待并核对两个方案键，复跑通过。真实历史复算使用本次版本，后续算法变化请另跑差异报告。

## 复跑与合并前检查

按[本地检查](../../README.md#本地检查)运行仓库、契约、求解、场景、分析和系统检查。运行系统测试前提供 `CROWDTURB_TEAM_FIXTURES`、`CROWDTURB_ONNX_MODEL` 和 `CROWDTURB_ISSUE22_ZIP`。在独立复核库启动期间，可在另一个 PowerShell 中执行以下只读检查。浏览器脚本需项目根目录能解析 Playwright，本机需安装 Chrome。

```powershell
npm --prefix apps/web/studio test
npm --prefix apps/web/studio run build
node --test tests/system/test_trajectory_timing.mjs tests/system/test_pr23_viewer.mjs
$env:CROWDTURB_STUDIO_URL = 'http://127.0.0.1:8873'
$env:CROWDTURB_STUDIO_RUN = 'issue22-3d478ed4cb6bfcf6'
$env:STUDIO_REVIEW_ZIP = (Resolve-Path output/issue22-review/crowdturb-issue22-3d478ed4cb6bfcf6.zip).Path
node tests/e2e/studio-issue22-replay.mjs
node tests/e2e/studio-view-loading.mjs
node tests/e2e/studio-archive-review.mjs
```

取消和重试会创建任务，只在临时复核库上为 `studio-task-control.mjs` 设置 `CROWDTURB_DISPOSABLE_DB=1`。真实小场用另一份有已保存布局和成功运行的临时库，更新运行编号后为 `studio-run-flow.mjs` 设置 `CROWDTURB_STUDIO_ALLOW_WRITES=1`。两者都不要指向日常工作库。

- [ ] 确认待合并代码版本、对应的评审和远端检查结果。核对差异中没有原件删除、权重、打包数据、图纸、数据库和本地路径。[CI](../../.github/workflows/repository-check.yml) 已增加独立 Studio 任务，本轮未触发 GitHub Actions。
- [ ] A/C 提供修复版本后按[矩阵命令](2026-12-16-E-issue22-matrix.md)用相同起点重跑，对比隔挡命中、末段静止、间距、收支、离场和累计拥堵量。若输入或口径改变，单独说明。历史包逐值复现仍保留在对应版本。
- [ ] B/D 复核回放映射、热点、推荐和无改善结果。A/B/C/D/E 复核[归档契约](../../contracts/run-archive.md)和接口。E 汇总目标分支复测、实际演示和人工评审意见后再决定合并与 Issue 状态。

以上记录没有覆盖其他操作系统的真实部署、长时间负载、真实场馆模型适用性或专业安全验收。
