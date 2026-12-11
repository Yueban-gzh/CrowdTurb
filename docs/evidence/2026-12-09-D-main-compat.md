# D 接入最新主线与固定输入复测

日期：2026-12-09。关联 REQ-04/05、NFR-01/02，验证入口 VT-04/05/09/10。状态：本地实现与实跑完成，成员评审待完成，不标记 verified。

## 版本与修改范围

在独立工作目录 `D:\Code\CrowdTurb\artifacts\D-main-compat`，以主线 `9acc8d714019965e907de75585f14a1d905e2408` 为基底接入 D 未提交修改。保留原 D 目录、原实验和模型；AI 日志合并保留双方内容。未提交、推送或发送远端消息。

主线已合并运动停滞修复及商场场景，默认起点加入亚格扰动，规划与碰撞版本变为 `grid-four-neighbor-2-lane` / `local-separation-2`。不能将旧版本结果和新版候选放入同一排名。

本次新增调整仅涉及 D 测试与实验入口：

- 上层候选回归固定原 30×20 m 通道场景与每层 2 人，不依赖产品默认模板。
- 实验入口显式选择 `passage` 或 `mall`，按模板人数比例及最大余数法分配到全部人群区，精确保持总人数；不再只修改第一个区。
- `--frozen-from` 读取旧 STDDN 归档的初始 ID、位置、速度，在传给现有 C 求解器时替换初始状态。先核对场景完全相同、轨迹有效、人数、网格与候选可通行位置，记录旧归档和初始状态哈希。未修改 C 运动算法、权重或产品契约。

## 热点实现核对

增加手算回归，覆盖同一格的多个不连续热点、按行列及时间排列、非等间隔时间、严格阈值、峰值和末帧零持续时间；已有测试覆盖单快照与阈值相等。

另用 `ba74ee1` 逐帧实现与最新向量化实现，对旧实验每组第一次运行的全部视图逐一计算：36 份真实轨迹、787 个热点区间。除持续时间浮点累加外，完整分析字段完全相同；持续时间最大差 `7.105427357601002e-15 s`，低于预先使用的 `1e-9 s` 绝对容差。没有更改指标定义或方法版本。审计记录保存在外层 `artifacts/D-main-hotspot-equivalence.json`，并收入本页配套 JSON。

## 旧场景固定输入重放

原始结果保留在 `D:\Code\CrowdTurb\artifacts\D-experiments-20261209-v1`，新结果独立保存在 `D:\Code\CrowdTurb\artifacts\D-main-replay-20261209-v1`。

固定原 30×20 m 双层通道场景、0.5 m 网格、原初始人员、相同模型、seed 0、60 s、dt 0.08 s，分别运行总人数 32/64 与楼梯候选，每组重复两次。共 4 次评估、12 次真实 rollout。初始状态哈希与旧归档逐一相等；新运行内部各候选的初始状态、行为摘要、模型和运动版本相同。

- 32 人：旧基准 60 s 残留 14 人，新基准残留 0 人，最后退出事件为 28.00 s。新基准拥堵量 1.3 m²·s；3 m 楼梯为 1.1，1 m 为 1.0，当前规则推荐 1 m。
- 64 人：旧基准残留 55 人，新基准残留 0 人，最后退出事件为 31.20 s。新基准拥堵量 4.8 m²·s；3 m 楼梯为 3.9，1 m 为 4.0，当前规则推荐 3 m。
- 4 m 楼梯超出本批 1 m 拓宽预算，保留超预算状态；2 m 是基准重复。阈值仍严格大于 4 人/m²。

上述跨版本描述说明两个旧停滞案例在新运动逻辑下未重现，不证明全部场景均已解决，也不将变化归因于某一个运动子规则。当前指标推荐 1 m 不等于现实建筑应缩窄楼梯，仍需 C/D 解释模型行为与评价口径。

两组重复的指标、状态、排名、推荐和身份记录一致，规范化轨迹 SHA-256 也一致。此结论仅覆盖本机同环境、seed 0 的两次重复。

## 新商场受控实跑

结果目录：`D:\Code\CrowdTurb\artifacts\D-main-mall-20261209-v1`。采用主线合成商场模板，48×32 m、0.6 m 网格、每层 36 人，保留六个人群区比例；二楼移除外部出口，经楼梯撤离。实验时长明确改为 60 s，产品默认模板为 45 s，因此这不是默认 45 s 完全疏散的证明。

分别评估一楼 E1、二楼 P1 和楼梯，各重复两次，共 6 次评估、14 次真实 rollout。预算：出口拓宽 2 m、通道新增面积 8 m²、设施移动 14 m、设施旋转 0°、楼梯拓宽 1 m；每次至多实际执行两个候选。阈值严格大于 1.5 人/m²，不与旧通道阈值 4 的指标直接比较。

三组同条件基准均 72 人离场、残留 0，最后退出事件为 55.20 s，拥堵量 648.0 m²·s。

- 出口：基准 7 m；5 m 候选拥堵量 665.28，变差；9 m 为 647.712，当前指标小幅改善并推荐，差值仅 -0.288 m²·s。
- 二楼通道：基准 7 m；6 m 候选指标相同，保留基准；8.5 m 需新增 10.5 m²，超出 8 m² 预算，未执行。
- 楼梯：基准 2 m；1 m 候选为 646.272，当前指标改善；自动生成的 3.2 m 与 4 m 分别需拓宽 1.2 m 与 2 m，均超预算，未执行。不能据此声称已比较加宽楼梯与缩窄楼梯的效果。

三个组的两次重复指标、状态、排名、推荐、身份及规范化轨迹 SHA-256 均一致。减少执行预算或改变修改预算后的审计使用已保存结果，不追加仿真，不改变保留候选的指标。

## 实际验证

- `python tools/check_repository.py`：通过。
- 契约 8、A 48、D 45、求解器 9、系统 28，共 138 项 Python 测试通过，无跳过；真实 ONNX 已配置。
- `node apps/web/scene-config/tests/test_floorplan.js`：9 项通过。
- `tests/e2e/workbench.mjs`：Chrome + 真实 ONNX 通过，覆盖场景导入导出/拒绝、楼层编辑、预算、评估、比较、实时、历史；未出现 pageerror。
- 两批新归档通过 `--verify`：分别从 4 份与 6 份完整预览重建分析、复核摘要、预算与重复结果。另核对每份轨迹的实际初始人数、候选内部身份及旧输入重放哈希。
- 使用 `tools/start_workbench.py --onnx-model <本地权重>` 的实际启动器运行扩展浏览器检查，通过可见按钮应用已求解候选，刷新核对确认版本，逐字段核对历史运行不变；全部通过，日志在外层 `D-main-launcher-e2e.log`。启动器子进程需设置 `PYTHONUNBUFFERED=1` 才能让本地测试脚本即时读取启动地址；测试脚本在同屏比较后先返回候选列表再点击应用，未为测试修改产品代码。

环境为 Windows、Python 3.12.4、NumPy 1.26.4、jsonschema 4.26.0、onnxruntime 1.32.0。模型 SHA-256 为 `b3e5faa7e0e8846da3b05f905f4a42da653d9d4e03014cacea12aa29418b5272`。模型及原始 INFERENCE 继续存放在被忽略的 `data/models/`。

## 复现和交付边界

使用本机有效的 `D:\anaconda3\python.exe`。在本 worktree 设置 `CROWDTURB_TEAM_FIXTURES` 为当前目录，`CROWDTURB_ONNX_MODEL` / `CROWDTURB_STDDN_MODEL` 为 `data/models/eth-hotel-joint.onnx` 后执行上述测试。实验命令如下，输出目录必须是新目录：

```powershell
python tools/run_building_experiments.py --scene passage --people 32 64 --parameters stair --frozen-from D:/Code/CrowdTurb/artifacts/D-experiments-20261209-v1 --out-dir artifacts/replay-new
python tools/run_building_experiments.py --scene mall --people 72 --out-dir artifacts/mall-new
python tools/run_building_experiments.py --verify artifacts/replay-new
python tools/run_building_experiments.py --verify artifacts/mall-new
```

配套 [实测数据与源文件摘要](2026-12-09-D-main-compat-results.json) 保留两批原 summary 内容、源代码及补丁哈希、环境、协议、每次指标、候选状态、预算复核、完成事件时间和旧归档身份。原 summary SHA-256：重放 `2e5613069f785cf4633ec17f055b5a1c5976ddec09a510cc5d75e5ce62aa8ebd`；商场 `3ebea6c59c2e4e605f03d09a6d470998cb0034554a7dfaf3adb89432f0096a1f`。

下一步由 A/C/D/E 复核几何约束、运动适用性、阈值与“1 m 楼梯指标更低”的含义，再确定正式场景、预算及是否需要多种子/实测校准。这里只形成可复现的本地评审材料，不构成安全工程结论或团队验收。
