# 双层工作台运行归档

2026-12-15 · 格式 `crowdturb-run-archive-1` · [Issue #22](https://github.com/Yueban-gzh/CrowdTurb/issues/22) · 本地实现，待 A/B/C/D/E 评审

## 在 Studio 导出

打开「项目与运行记录」的「计算记录」，选择一次成功计算。再打开「项目与运行记录」或「数据与版本」，核对运行编号，点击「导出运行归档」。一个 ZIP 包含该次运行的基准和全部已计算方案。浏览器只在结果状态提供此操作。进入布局草稿后，「导出场景」仍只导出当前布局。

`GET /api/workbench/runs/{run_id}/archive` 返回 `application/zip` 附件 `crowdturb-{run_id}.zip`，禁止缓存。下载不发起求解、应用候选或写入数据库。服务在响应前完成检查和压缩，压缩包超过 4 MiB 时转用临时文件。错误沿用 `error.code` 和 `error.message`。

| HTTP | 含义 |
|---|---|
| 404 / 410 | 运行不存在，或来自已移除的单层流程 |
| 409 | 运行未成功或来源不符合 STDDN 归档要求 |
| 422 | 产物缺失、版本不受支持、记录身份或人数不一致 |
| 503 | 数据库或打包文件暂时不可用 |

## 在 Studio 只读打开 ZIP

从「打开项目」或已有结果的「数据与版本」选择「打开运行归档」。支持本页的标准 ZIP 和下面的 Building 910 专项包。校验由浏览器当前连接的工作台 API 执行。默认地址为本机，使用外部 API 时请先确认该服务可接收项目资料。

`POST /api/workbench/archives/inspect` 请求体为 ZIP 原始字节，类型为 `application/zip`。成功返回 HTTP 200 JSON，含 `manifest`、按方案键索引的 `views`、可为空的 `comparison` 和 `recommendation`。每个可回放视图含 `layout`、`scene`（计算网格）、`trajectory`、`analysis`。清单中 `native_scene=false` 的历史候选仍列出，禁用其回放。此接口不创建运行、不应用候选、不写入项目库，不调用模型。关闭窗口后再次打开需重新选包。

新导出的 `comparison.json` 使用双层比较 v2，记录与 Studio 相同的 [结构化建议](building-recommendation.schema.json)。重新导出旧运行时，沿用原轨迹和指标并按当前规则写入建议，清单标明此次复核。校验时核对保存建议、单项领先者和各方案的全员离场时间。打开已有 v1 ZIP 时，先核对历史比较和排名，再按当前规则另算只读建议。专项包适配工具继续保留可复现的历史输出。

两种包共用下文的几何与分析复核。专项包按原始轨迹重建分析和比较，保留原编号，复核编号不能用于查询本机运行。响应一次包含已验证的可回放方案，数据库历史记录另走按需读取。校验超过当前模块能力时保留原文件，按当时的版本复核。

| HTTP | 处置 |
|---|---|
| 400 / 413 | 请求不完整或超过 32 MiB。大包可使用下方命令行校验 |
| 422 | `invalid_archive` 表示文件、内容或版本校验失败，亦适用于展开后超过 128 MiB 或 512 个条目。若为 `resource_budget_exceeded`，根据返回的工作空间估算核对服务配置 |
| 503 | 同一后端同时只校验一份归档，繁忙时稍后重试。临时文件读写失败时检查可用空间 |

## 从持有原始运行的电脑导出

在项目根目录使用已安装工作台依赖的 Python。命令以只读方式连接 SQLite，能读取已提交的 WAL 记录。无需启动服务、加载 ONNX 或发送整个数据库。输出目录应支持硬链接，如本机 NTFS。重跑请选择新的输出目录，工具不会覆盖已有文件。

Building 910 专项包清单列出了两个不同的源库。以下路径相对于原持有人的项目目录，本机无需具备这两份库即可使用下一节的专项包。若另需从原库导出每次运行的所有视图，请分别执行。

```powershell
python tools/run_archive.py export --db output/studio-navigation-review.sqlite3 --out-dir output/issue22 preview-4ae23a6650ec40ed9139a5b90940725a
python tools/run_archive.py export --db output/D-building-910-P1-c161db60/runs.sqlite3 --out-dir output/issue22 preview-5758e6e76cce46ef835532ce17708472
python tools/run_archive.py verify output/issue22/crowdturb-preview-4ae23a6650ec40ed9139a5b90940725a.zip
python tools/run_archive.py verify output/issue22/crowdturb-preview-5758e6e76cce46ef835532ce17708472.zip
```

`verify` 在内存中读取各方案，核对条目、文件长度、SHA-256 和方案身份。有原生布局时，调用 A 的栅格化和 E 的组合网格逻辑复核可行走掩码、初始密度、出口及输入摘要。随后调用 D 的轨迹校验、分析和比较代码，按归档的预算、代价与阈值重算已有轨迹的指标、差值、状态、排名和推荐。没有轨迹的方案只核对状态与产物是否相符。

这个命令不重新推理。若几何规则或分析版本已改变，请用记录中的代码与依赖复核差异。校验通过只代表包内一致性，不能证明外部来源、模型精度或真实场馆安全。

## 已有 Building 910 专项 ZIP

专项包平铺保存 V6 的 `baseline`、V11 的 `V0001`、两份诊断摘录和清单。它来自两次运行，各提供一个视图。没有原始分析、比较、完整数据库或执行环境。使用已安装工作台依赖的 Python，在项目根目录执行下列命令。首行路径替换为收到的 ZIP。直接验证和转换均不加载 ONNX，不修改原文件。

```powershell
$env:CROWDTURB_ISSUE22_ZIP = 'D:\path\building-910-issue-22-json.zip'
python tools/run_archive.py verify $env:CROWDTURB_ISSUE22_ZIP
python tools/run_archive.py adapt-issue22 $env:CROWDTURB_ISSUE22_ZIP --out-dir output/issue22-review --studio-db
```

- 工具核对六个文件的长度和 SHA-256、视图与运行编号、输入哈希、楼层、网格、初始人员和离场收支。复用 A/E 重建计算输入，使用原轨迹调用 D 的分析与布局比较。诊断摘录只做文件校验，逐人复核由[专项回归](../tests/system/test_issue22_data.py)执行。
- 输出一份双视图标准 ZIP。独立编号 `issue22-<专项包 SHA-256 前 16 位>` 及创建时间属于复核记录。`run.reconstruction.source_runs` 保存两条原编号，`package_sha256` 关联原包，`rebuilt` 列出本地重建的网格、分析、比较。两个原始执行环境为空。底图预览和上传任务按常规导出规则省略，原始诊断摘录继续保留在原包。
- `--studio-db` 可额外创建只含这一条记录的独立 SQLite 回放库。没有原库的版本历史，不提供直接应用候选。重跑请换一个新目录。用 Studio 打开该库需要本地模型。已生成的复核库可直接使用，无需再次转换。

```powershell
python tools/start_workbench.py --db output/issue22-review/crowdturb-issue22-3d478ed4cb6bfcf6.sqlite3
```

打开[本机复核记录](http://127.0.0.1:8873/?run=issue22-3d478ed4cb6bfcf6)，核对「对比」与「数据与版本」。以上编号对应[本轮实测](../docs/evidence/2026-12-15-E-building-910.md)的原始 ZIP。重新压缩后请以新输出的编号为准。

## 包内文件

| 相对路径 | 内容 |
|---|---|
| `manifest.json` | [清单 Schema](run-archive.schema.json) 和 [4 人小场示例](../examples/run-archive.manifest.json)。记录运行、执行环境、每个方案的身份及各 JSON 文件摘要。清单不计算自身摘要 |
| `views/{key}/scene.json` | 当时送入求解的双层原生布局，保留几何、人群、参数与标定。排除图纸上传任务和内嵌底图预览 |
| `views/{key}/grid-scene.json` | 实际计算网格、可行走掩码、楼层与楼梯行区间、出口格、初始密度和输入摘要 |
| `views/{key}/trajectory.json` | 完整 [0.2.0 轨迹](trajectory.schema.json)，包括逐帧人员、位置、速度和独立的退出事件 |
| `views/{key}/analysis.json` | D 保存的 [0.3.0 分析](analysis.schema.json)，包括阈值、时间序列和热点 |
| `comparison.json` | 有比较时保存工作台原始比较结果，含候选状态、预算、评价依据及未评价原因。未计算方案没有虚构轨迹 |

`key` 取自清单的 `views`。基准为 `baseline`。已保存布局的比较优先取该视图自己的 `layout`，参数候选取同键的 `editable_scenes`。确认两者一致后才导出。不能把比较任务顶层的基准场景当成候选。旧记录缺少候选原生布局时，清单中 `native_scene=false`，省略相应的 `scene.json` 并说明原因。不会从当前编辑器补齐历史输入。

`execution` 记录新任务执行时的 Git 提交、工作目录中求解相关源码摘要、系统与 Python 版本、依赖、CPU 架构和数量、资源预算及工作进程耗时。摘要按排序后的模块相对路径和文件 SHA-256 计算，覆盖 E 服务、A 场景代码及 Schema、C 求解器、D 分析和契约 JSON。Git 提交不包含未提交的本地修改。工作进程耗时含启动与结果传输，不等于单次模型推理时间。

复用原结果时，`run.baseline_run_id` 指向直接来源，`baseline_execution` 独立保留最初求解的环境。旧库缺失的环境、版本和行为摘要保留为空。每个方案单独记录输入、初始人员、行为与模型哈希、网格、种子、步长、规划和碰撞版本。ZIP 不含权重、原图、截图、数据库或按需生成的稠密场。场景名称、文件名、标定与几何仍可能含项目资料，分享前请检查。

## A、B、C、D 联调核对

- **A** 在一层 `floors[0].geometry.passages` 查找 P1，先核对中心、方向、长度、包络、净宽及 E1。分别用两份 `grid-scene.json` 中一楼对应的行段计算可走格数。实体隔挡内的逐人坐标要按连续几何另行检查。
- **B** 用同一视图同一时刻对照 `frames[].time_s`、`exit_events[].time_s` 与热力取样时刻。二维数组按 `[iy][ix]` 排列，坐标为组合网格上的米制坐标，转楼层坐标时须使用实际行偏移。
- **C** 核对模型、步长、随机种子、初始人员及行为配置。相同条件下重跑时保留模型与代码版本差异。
- **D** 对照显式退出事件和末帧人数。按[已有离线诊断](../docs/evidence/2026-12-11-D-stationary-audit.md)核对持续停留的位置、时长和阈值。只改 P1 与同时改 E1、P1 的方案要分开记录。分析结论由 D 复核。

上述字段和检查方法尚待成员共同评审。原有场景、轨迹和分析契约的单位与语义保持不变。
