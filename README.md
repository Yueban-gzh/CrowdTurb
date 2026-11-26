# CrowdTurb

智能软件工程课程项目。用户在双层 3D 场景中编辑布局、出入口和楼梯，观察双向跨层通行及各层人流热点。STDDN 在 CPU 上逐步预测行人加速度，仿真引擎处理路径、占地、避碰与楼梯交接。

## 启动双层实时仿真

从仓库根目录使用 Python 3.11 运行。将最后一条命令的模型路径指向已有的 `eth-hotel-joint.onnx`。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-api.txt -r requirements-stddn.txt
.\.venv\Scripts\python.exe -m apps.api.crowdturb --stddn-model "D:\人流仿真\STDDN-live\weights\eth-hotel-joint.onnx" --port 8000
```

打开 [CrowdTurb](http://127.0.0.1:8000/)。可分层布置物件、移动出入口和楼梯端点，调节两个入口的流量和楼梯通行速度，再查看实时热力、排队和跨层计数。场景保存为 JSON，支持资源内嵌的 GLB。

模型路径也可用 `CROWDTURB_STDDN_MODEL` 配置。详细字段见 [实时仿真接口](contracts/live-simulation.md)。

## 新成员从这里开始

1. 阅读 [范围与需求](docs/requirements.md)，确认四周的必做项。
2. 阅读 [分工与四周计划](docs/plan.md)，在组会上将 A–E 对应到实际成员。
3. 阅读 [数据契约](contracts/README.md)，用 [示例数据](examples/README.md) 并行开发。
4. 从 [首周任务](docs/backlog.md) 认领任务，按 [协作约定](CONTRIBUTING.md) 提交 PR。
5. 启动双层实时仿真，并运行下方检查。

## 启动 W1 Mock 系统底座

跨模块产品原型的启动和复现方式见 [合并原型](docs/evidence/2026-11-26-integrated-prototype.md)。它复用 A 场景编辑、D 的分析与 B 的回放。

当前只用 Python 标准库 HTTP 服务、SQLite 和原生 HTML / CSS / JavaScript，避免在 BOOT-08 技术评审前锁定产品框架。完整边界见 [W1 系统底座 ADR](docs/decisions/0002-w1-system-bootstrap.md)。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-api.txt
.\.venv\Scripts\python.exe -m apps.api.crowdturb --port 8000
```

打开 `http://127.0.0.1:8000`。默认数据库为 `data/crowdturb.sqlite3`，首次启动会创建一个 Mock 示例项目。选择 PDE 或 FNO 可以检查“尚未接入”的失败反馈；两者不会伪造结果。

## 本地检查

需要 Python 3.11 或更新版本。以下命令在仓库根目录执行。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe tools/check_repository.py
.\.venv\Scripts\python.exe -m unittest discover -s tests/contracts -v
.\.venv\Scripts\python.exe -m unittest discover -s tests/system -v
```

macOS / Linux 使用 `.venv/bin/python` 替代 `.\.venv\Scripts\python.exe`。检查覆盖契约、示例一致性、需求追踪条目、文档链接和原始资料校验值，不能证明求解算法或产品已经正确。

## 目录

```text
apps/web/             E：统一入口；A/B 的场景、3D 与指标插槽
apps/api/             E：项目保存、场景版本、任务调度与结果 API
packages/solver/      C：STDDN 推理、楼层路径与楼梯通行
packages/analysis/    D：指标与候选搜索的预留位置
contracts/            版本化 JSON Schema 与接口约定
examples/             可共享的合成场馆和 Mock 场结果
tests/                契约检查；产品测试随实现补充
tools/                仓库检查工具
docs/                 需求、计划、设计决策、验证与过程记录
.github/              Issue / PR 模板和自动检查
```

React / TypeScript、Python / FastAPI 等仍为候选，尚未安装或锁定。当前 W1 底座采用临时、可替换的 Python 标准库 HTTP 边界，业务服务与适配器接口不依赖该边界。见 [技术选型草案](docs/decisions/0001-architecture.md) 和 [W1 启动决策](docs/decisions/0002-w1-system-bootstrap.md)。

## 如何体现软件工程

- 需求工程：为必做能力编号，写清可观察的验收条件，并区分需求来源与团队新增设计。
- 迭代与风险管理：每周交付可演示增量，优先验证双层编辑、推理和跨层通行。
- 模块化与契约设计：五人按模块负责，先对齐输入输出；跨模块变化共同评审。
- 配置与变更管理：Issue → 分支 → PR → 评审 → 检查 → 合并；保留需求与设计变更记录。
- 验证与确认：将需求关联到测试、实验及实际结果；未执行和 Mock 证据始终明确标注。
- AI 辅助开发：用 [Agent 规则](AGENTS.md) 约束开发顺序与模块边界，在 [AI 使用记录](docs/ai/usage-log.md) 保留输入、输出、人工审查和验证；AI 输出不能代替实验证据。

具体流程见 [协作约定](CONTRIBUTING.md)、[测试计划](docs/verification.md) 和 [需求追踪](docs/traceability.json)。课程评分细则尚未提供，这些是项目采用的方法，不代表教师已认可。

## 范围与资料

项目现名 **CrowdTurb**。原始材料使用旧名 ArchFlow AI；当前基线采用 V5 四周 PRD 和 V5 五人计划，V0.1 概念说明保留作背景。版本差异、原件和校验值见 [资料索引](docs/references/README.md)。

原始 V5 材料记载单层 PDE/FNO 路线。当前产品采用双层 STDDN 需求，单层工作台继续用于团队联调。双层方案量化对比有待接入。

## GitHub

本地默认分支为 `main`，远程仓库为 [Yueban-gzh/CrowdTurb](https://github.com/Yueban-gzh/CrowdTurb)。源资料随仓库保存；许可证、分支保护和实际评审规则仍由团队决定，模板存在不代表远程规则已生效。
