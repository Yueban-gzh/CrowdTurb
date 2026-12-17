# CrowdTurb

智能软件工程课程项目：面向展厅的双层人流仿真与建筑布局优化原型。

四周内跑通 **双层配置 → STDDN 个体仿真 → 聚合分析 → 3D / 俯视 → 楼梯候选 → 同条件对比**。五名成员各自负责一个模块，通过共同的数据契约集成。路线变更见 [ADR 0002](docs/decisions/0002-stddn-trajectory-and-passage.md)。

**当前状态：只保留双层工作台，待团队评审。** 单层产品流程、单层实时、W1 项目/任务、Mock/PDE/FNO 回退和 B 独立单层演示已移除；A 的单层场景文件只作为双层每层的输入模板。工作台必须提供本地 STDDN ONNX 权重，加载后默认进入双层楼梯布局，可以实时查看 3D / 2D 人流、调节每层入口流量并更新楼梯；异步评估可选择楼梯或楼层声明参数，按预算生成候选。完整双层 JSON 导入/导出、修改预算和按需聚合场见 [恢复接口草案](contracts/building-restoration.md)，待相关成员评审。已有受控小场验证，模型对真实场馆的适用性及课程整体验收仍待完成。B 回放包含 3D 人形、按场馆缩放的出口标签和随时间轴更新的指标标记。

## 新成员从这里开始

1. 阅读 [范围与需求](docs/requirements.md)，确认四周的必做项。
2. 阅读 [分工与四周计划](docs/plan.md)，在组会上将 A–E 对应到实际成员。
3. 阅读 [数据契约](contracts/README.md)，用 [样例数据](examples/README.md) 并行开发。
4. 从 [首周任务](docs/backlog.md) 认领任务，按 [协作约定](CONTRIBUTING.md) 提交 PR。
5. 按下方命令启动双层工作台，并运行检查。

## 启动默认工作台 ArchFlow Studio

Studio 支持编辑双层布局、导入建筑草稿、运行仿真和比较归档方案。Windows 首次准备推荐 Python 3.12 与 Node.js 22。将获准使用的 STDDN 模型放到 `data/models/eth-hotel-joint.onnx`，从仓库根目录执行以下命令。

```powershell
py -3.12 -m venv .venv-studio
.\.venv-studio\Scripts\python.exe -m pip install -r requirements-stddn.txt
npm --prefix apps/web/studio ci
.\Start-Studio.cmd --check
.\Start-Studio.cmd
```

日常双击 [Start-Studio.cmd](Start-Studio.cmd)，就绪后打开 [Studio](http://127.0.0.1:8873/)。优先用 `.venv-studio`，未创建时尝试 `.venv`。`--check` 只检查依赖、端口与模型加载。带参数启动时可加 `--open-browser`，用 Ctrl+C 停止。已有可用 Python 环境也可直接执行 `python tools/start_workbench.py`，通过 `--onnx-model` 指定其他模型。IFC 预览另装 `requirements-ifc.txt`。

首次创建 Studio 数据库时，可加 `--seed-db data/studio-review.sqlite3` 复制已有评审记录；已有 Studio 数据库时，可同时指定新目标，例如 `--db data/studio-copy.sqlite3`，以保留当前 Studio 记录。[Studio 启动说明](apps/web/studio/README.md)

实时观察、布局编辑、固定人群评估、回放与方案对比全部由 Studio 提供。

从「项目与运行记录」打开一次成功的计算，在「数据与版本」点击「导出运行归档」，可下载当时的双层布局、网格、轨迹、离场事件、分析和复现信息。支持从原库离线批量导出，也支持直接验证 Building 910 专项 ZIP 和生成独立回放库。详见[运行归档说明](contracts/run-archive.md)。

收到 ZIP 可用「打开项目 → 打开运行归档」只读回放，支持标准包与 Building 910 专项包。「计算记录」支持按编号、名称、版本和状态检索。取消计算后可按原输入重试，保留原记录。数据库备份与恢复、演示和合并前检查见 [E 集成验收清单](docs/evidence/2026-12-16-E-integration.md)。持续人流使用下方的原工作台入口。

## 启动原双层工作台

启动直接使用当前 checkout 的 A/B/D 模块，不下载其他分支快照。ONNX 接入、参数选择与产物 API 见 [工作台联调接口](docs/workbench-interfaces.md)。

当前只用 Python 标准库 HTTP 服务、SQLite 和原生 HTML / CSS / JavaScript，避免在 BOOT-08 技术评审前锁定产品框架。完整边界见 [W1 系统底座 ADR](docs/decisions/0002-w1-system-bootstrap.md)。

```powershell
.\.venv-studio\Scripts\python.exe tools/start_legacy_workbench.py
```

打开 `http://127.0.0.1:8770` 进入着陆页，必须点「进入工作台」后再进入城市首页；直接访问 `/workbench` 会自动返回着陆页。进入过的同标签页内，刷新或 `?run=` / `?live=` 深链仍可继续使用。默认数据库为 `data/workbench.sqlite3`。启动器默认读取 `data/models/eth-hotel-joint.onnx`；没有权重时必须用 `--onnx-model "<本地 ONNX 路径>"` 指定，否则拒绝启动。模型权重不入库。

## 本地检查

需要 Python 3.11 或更新版本。以下命令在仓库根目录执行。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe tools/check_repository.py
.\.venv\Scripts\python.exe -m unittest discover -s tests/contracts -v
$env:CROWDTURB_TEAM_FIXTURES = (Get-Location).Path
.\.venv\Scripts\python.exe -m unittest discover -s apps/web/scene-config/tests -v
.\.venv\Scripts\python.exe -m unittest discover -s packages/analysis/tests -v
.\.venv\Scripts\python.exe -m unittest discover -s tests/solver -v
.\.venv\Scripts\python.exe -m unittest discover -s tests/system -v
```

macOS / Linux 使用 `.venv/bin/python`，并设置 `export CROWDTURB_TEAM_FIXTURES="$PWD"`。真实双层系统和浏览器用例还需 `requirements-stddn.txt` 与 `CROWDTURB_ONNX_MODEL`；未设置时明确跳过真实推理，只执行外壳检查。CI 执行 Windows / Ubuntu 检查与 Studio 前端构建、单测，不包含模型权重或真实模型适用性实验。

如需检查轨迹时间与原工作台的回放、点选和方案对比，使用 Node.js 22 执行以下命令。Building 910 的浏览器实测步骤见 [PR #23 复验记录](docs/evidence/2026-12-15-E-pr23-review.md)。

```powershell
node --test tests/system/test_trajectory_timing.mjs tests/system/test_pr23_viewer.mjs
```

## 目录

```text
apps/web/             Studio 前端、A 场景配置与共享渲染辅助模块
apps/api/             E：双层场景、运行编排、实时会话与产物 API
packages/solver/      C：ONNX 推理、双层求解、实时状态
packages/analysis/    D：轨迹聚合、指标 / 热点、候选采样与公平比较
contracts/            版本化 JSON Schema 与接口约定
examples/             契约测试用的合成轨迹/场/分析/比较样例
tests/                契约、系统、求解器和浏览器检查
tools/                仓库检查与启动工具
docs/                 需求、计划、设计决策、验证与过程记录
.github/              Issue / PR 模板和自动检查
```

默认 Studio 使用 React、TypeScript 和 Vite。两个工作台共用 Python 标准库 HTTP 边界，业务服务与适配器接口不依赖该边界。历史取舍见 [技术选型草案](docs/decisions/0001-architecture.md) 和 [W1 启动决策](docs/decisions/0002-w1-system-bootstrap.md)。

## 如何体现软件工程

- 需求工程：为必做能力编号，写清可观察的验收条件，并区分需求来源与团队新增设计。
- 迭代与风险管理：每周交付可演示增量；先验证完整 STDDN 轨迹，再验证同条件楼梯候选，记录模型局限与失败。
- 模块化与契约设计：五人按模块负责，先对齐输入输出；跨模块变化共同评审。
- 配置与变更管理：Issue → 分支 → PR → 评审 → 检查 → 合并；保留需求与设计变更记录。
- 验证与确认：将需求关联到测试、实验及实际结果；未执行和契约 Mock 证据始终明确标注。
- AI 辅助开发：用 [Agent 规则](AGENTS.md) 约束开发顺序与模块边界，在 [AI 使用记录](docs/ai/usage-log.md) 保留输入、输出、人工审查和验证；AI 输出不能代替实验证据。

具体流程见 [协作约定](CONTRIBUTING.md)、[测试计划](docs/verification.md) 和 [需求追踪](docs/traceability.json)。课程评分细则尚未提供，这些是项目采用的方法，不代表教师已认可。

## 范围与资料

项目现名 **CrowdTurb**。原始材料使用旧名 ArchFlow AI；当前基线采用 V5 四周 PRD 和 V5 五人计划，V0.1 概念说明保留作背景。版本差异、原件和校验值见 [资料索引](docs/references/README.md)。

当前主线为双层 STDDN，PDE/FNO 为历史或独立对照，不再作为产品入口。模型轨迹、实测轨迹与契约 Mock 必须区分；两类运行共用权重；导航、碰撞与离场规则仍需用真实场地数据校准。结果用于课程方案比较。

## GitHub

本地默认分支为 `main`，远程仓库为 [Yueban-gzh/CrowdTurb](https://github.com/Yueban-gzh/CrowdTurb)。源资料随仓库保存；许可证、分支保护和实际评审规则仍由团队决定，模板存在不代表远程规则已生效。
