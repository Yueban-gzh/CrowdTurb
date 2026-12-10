# D 双层候选与场景版本集成检查

日期：2026-12-09。关联 Issue #2、REQ-05、NFR-02；模块负责人 D，A 提供几何和参数约束，E 提供双层校验、执行和持久化。工作分支 `feat/D-candidate-integration` 基于 main `ba74ee1`，在独立 worktree 开发，原工作目录的未提交文档保持原样。本次未提交、推送或合并。

## 发现与修复

主线允许二楼没有外部出口，经楼梯到一楼离场。但是 D 的双层候选调用了单层 `auto_candidates`，它先按二楼自己的出口验证基准；于是合法双层布局在生成二楼通道候选时抛出 `Baseline scene is infeasible`。新建的 D 单元回归和 D/E 集成回归在修改前实际复现了失败。

修复将 D 已有的范围采样与参数转修改对象拆为公共内部帮助函数；单层入口仍调用原来的 A 单层评价。双层入口复用 A 的修改与代价计算，再由现有工作台双层校验使用真实楼梯和一楼出口检查完整通路。不增设虚假出口，不修改 A 的几何规则或 C 的运动算法，不修改 JSON 契约、指标公式或推荐规则。

仅参数原值可提前标记重复；其他候选经过完整几何检查后，再按实际双层输入去重。求解开始前的几何错误保留为 `invalid`，不消耗实际执行预算；执行尝试后的异常保留为 `failed` 并计入预算。超过执行次数的候选保持 `pending`，没有数值指标或可应用场景。

## 本次新增回归

- D 单元：无外部出口的二楼仍保留通道宽度上下界和原值，绑定正确楼层，并沿用 A 的修改代价。
- 完整 A/D 输入与比较：基准及两个二楼候选保持相同人员、种子、步长和时长，实际掩码及输入摘要不同；分析和几何引用各自正确的轨迹。
- 执行预算：一次候选执行失败消耗一次预算，后续未执行候选保持待评价，不产生伪造指标。
- 几何过滤：用隔墙截断二楼人群到楼梯的通路，A 的真实可达性检查拒绝候选，不消耗求解次数，后续合法候选仍可执行。
- 输入去重：亚网格通道修改得到相同计算输入时，不重复执行，不产生可应用候选。
- 仿真版本：候选与基准的 `collision_version` 不同，结果为 `incomparable`，不推荐、不提供可应用场景。
- HTTP 与 SQLite：确认基准版本 → 异步评估 → 按需聚合场 → 应用可比较候选 → 新版本 → 服务重启。核对来源运行/候选、原楼层不变、原运行快照不变、原确认版本不变、产物清单和新版本重读一致；重复候选应用返回 409。

这些测试的求解边界明确使用 `source: mock` 的静止轨迹。A 几何、D 采样/分析/比较、E HTTP/SQLite 均实际执行；未调用 STDDN，没有任何疏散改善或模型适用性结论。Mock 只存在于测试文件，不增加产品 Mock 入口。

## 首轮验证（尚未配置权重）

Windows、Python 3.12.4（系统 Anaconda）、NumPy 1.26.4、jsonschema 4.26.0、ONNX Runtime 1.32.0、Node 24.16.0。未安装或修改环境依赖。

- `python tools/check_repository.py`：通过；包含文档/契约/原件与追踪检查，不代表产品验收。
- `python -m unittest discover -s tests/contracts -v`：8 项通过。
- `python -m unittest discover -s apps/web/scene-config/tests -v`：48 项通过。
- `node --test apps/web/scene-config/tests/test_floorplan.js`：9 项通过。
- `python -m unittest discover -s packages/analysis/tests -v`：44 项通过。
- `python -m unittest discover -s tests/solver -v`：3 项通过，1 项因缺少真实 ONNX 跳过。
- `python -m unittest discover -s tests/system -v`：17 项通过，4 项因缺少真实 ONNX 跳过。
- `python tools/start_workbench.py --prepare-only`：通过。
- `tests/e2e/workbench.mjs` 无权重分支：本机 Chrome 通过工作台入口、双层文件往返/非法拒绝、参数列表和无结果比较外壳检查。临时副本仅替换 Playwright import 路径，设置 Chrome channel，断言保持不变。
- `git diff --check`：通过。

首轮合计 Python 125 项，120 项通过、5 项跳过；另有 9 项 JS 通过。根目录被忽略的 `artifacts/D-20261209-*.log` 保存实际日志。

## 未完成与复现条件

首轮尚未定位并配置 `eth-hotel-joint.onnx`，当时未执行真实二楼候选推理及完整浏览器优化/应用流程。随后用户提供了仓库外文件的完整路径，已完成下面的真实补充验证。REQ-05、NFR-02 仍保持 `in_progress`，等待成员评审。

PR #17 在本次检查时仍未合并且无正式 Review。保持主线的运动版本，不自行采用未评审的停滞修复。待 C 确认后，所有基准与候选必须使用同一提交、模型哈希及完整 `simulation_settings`；不能把碰撞版本 1 与 2 的结果混排。

拿到权重后，在本 worktree 设置 `CROWDTURB_TEAM_FIXTURES` 为当前目录，`CROWDTURB_ONNX_MODEL` 和 `CROWDTURB_STDDN_MODEL` 为真实文件路径，执行求解器和系统测试；再启动 `python tools/start_workbench.py --onnx-model "<真实路径>"`，通过浏览器对无外部出口的二楼选择通道参数，实际运行、比较、应用并重启核对历史。服务变更前先停止，变更后重启。记录真实模型哈希、输入与初始状态摘要、候选预算、版本、指标和无改善/失败结果。

A/E 仍需复核双层几何过滤和持久化边界；测试不替代成员评审。

## 同日真实 ONNX 补充验证

用户提供了模型的本机路径，补充验证时直接通过环境变量和启动器参数读取原文件，未提交权重。ONNX Runtime 输入为 state/history/target/desired_speed/neighbor_index/neighbor_mask，输出 acceleration，与适配器一致。文件大小 876898 字节，SHA-256 为 `b3e5faa7e0e8846da3b05f905f4a42da653d9d4e03014cacea12aa29418b5272`，与历史模型记录相同。两人独立推理实际返回有限加速度。

随后按用户要求，在主工作目录和当前 D worktree 的 `data/models/` 本地保存模型及原始 `INFERENCE.md`，原文件保留。模型哈希不变；说明 SHA-256 为 `113596bd4d6685bbf913c6c0009bb46d8c0d49052d212e1affc2f822acaf1df3`。两个目录均确认由 `.gitignore` 的 `data/` 规则排除、未被 Git 跟踪。无需指定外部路径的启动准备和本地副本推理通过，权重及原始说明均未上传远端。

设置真实的 `CROWDTURB_ONNX_MODEL`、`CROWDTURB_STDDN_MODEL` 和当前 worktree 的 `CROWDTURB_TEAM_FIXTURES` 后：

- `python -m unittest discover -s tests/solver -v`：4 项全部通过。
- `python -m unittest discover -s tests/system -v`：22 项全部通过，包括新增的真实无外部出口二楼候选用例；该用例对 60 秒基准和两个候选核对模型/仿真设置/初始状态/行为哈希一致，实际掩码和输入摘要不同，应用后原历史不变。
- 与已通过的契约 8、A 48、D 44 合计 Python 126 项，全部通过，无跳过；JS 9 项通过。
- 原 `tests/e2e/workbench.mjs` 在真实权重下通过，覆盖双层文件、楼梯/出口参数、预算、同屏比较、实时 Stage 和历史记录。

另由 `python -u tools/start_workbench.py --onnx-model "<用户提供的本地路径>" --port 8778 --db "<独立实验 SQLite>"` 实际启动服务，用 Chrome 操作无外部出口二楼的完整工作流：导入 → 确认版本 → 选择二楼 P1 净宽 → 执行基准及两个候选 → 同屏比较 → 应用候选 → 刷新。无未捕获页面错误。停止后用同一数据库重新启动，核对最新版本、原版本、原运行和全部方案清单完全一致，再停止测试服务。

该次运行编号 `preview-e3f1f9f0610d49069188b0af0e61dd26`。固定初始 4 人、观测 60 秒，使用主线 `local-separation-1`。二楼 P1 原宽 4 m，实际运行 2 m 和 6 m 候选；原值为重复项。基准及两候选在期末均剩余 0 人、显式离场 4 人、拥堵面积时间为 0 m²·s。因此两候选均为 `unchanged`，推荐保留 `baseline`；没有声称改善。应用测试将场景版本 1 保存为 2，原版本与原运行未被覆盖。这是默认小场的功能回归，不外推到已知的 64 人停滞场景。

本地原始证据在主工作目录被忽略的 `artifacts/`：`D-20261209-real-system.log`、`D-20261209-real-solver.log`、`D-20261209-real-browser.log`、`D-20261209-real-upper-browser.log`、`D-20261209-real-restart.log`、`D-20261209-real-upper-artifacts.json`、`D-20261209-real-workbench.sqlite3` 及同屏截图。原始轨迹、分析、模型/输入/初始状态摘要及仿真设置均保留在 JSON 和数据库中。实现仍为 main `ba74ee1` 上的未提交 D 修复，成员评审待完成。
