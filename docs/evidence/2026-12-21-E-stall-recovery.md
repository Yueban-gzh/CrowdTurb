# E · Building 910 转角持续受阻复验

2026-12-21，关联 [#22](https://github.com/Yueban-gzh/CrowdTurb/issues/22)。Windows、Python 3.12、真实 ONNX、种子 0。基于 46c5988 的 E 分支工作区，人工审核待完成。详见[本轮摘要](2026-12-21-E-stall-recovery.json)和[运动规则](../../packages/solver/README.md)。

## 同条件对照

Z1 东移 1.2 米，P1 净宽保持 1.2 米，E1 保持 2 米。原碰撞版本下 F1-0232 从约 28 秒起滞留在转角。38.32 秒后没有人离场。100 秒时剩 242 人，其中 239 人末段至少 20 秒位置不变。新旧组初始状态、输入、行为与权重哈希相同，首次保存帧差异在 30.4 秒。新版 90.40 秒全员离场，累计拥堵量由 3874.896 降至 3082.896 平方米·秒。

每组 300 人，观察 100 秒。表中为旧版与新版全员离场秒数。加宽 P1 至 2 米会移除两侧隔挡，E1 加宽到 3 米。

| 起点 | 原布局 | 仅 P1 | 仅 E1 | 联合 |
|---|---|---|---|---|
| 原起点 | 87.52 → 87.60 | 75.20 → 74.80 | 69.36 → 69.36 | 63.84 → 64.80 |
| 东移 | 未清空 → 90.40 | 77.92 → 77.28 | 69.84 → 69.84 | 67.04 → 67.36 |

直道、转角、门口、合流、楼梯分别在 7.44、16.72、10.08、12.56、9.68 秒清空，轨迹帧与改前一致。13 组新版两轮轨迹逐值相同，两轮之间增加了跨层清时和短等待快速返回。13 组均未检测到采样间距不足、隔挡内中心或末段静止。不能排除帧间接触，也不能据此推断所有高密度场景都可清空。正常排队若持续尝试移动且失败也可能触发，部分工况耗时略增。

## 复核方法与边界

使用标准回放 ZIP（摘要中的 package_sha256），取 views/baseline 和 views/V0001 的 scene.json 与 trajectory.json。核实两布局仅名称、版本和 P1 宽度不同。沿用 tools/issue22_matrix.py 的 variant、scenario、run_preview 与 tools/issue22_report.py 的统计，使用项目固定隔挡尺寸与 12 月 16 日已核验压缩记录重建掩码参照。标准包不能直接传给要求原始专项包的命令。适配脚本和原始记录本机保留在 E 工作树 output 下的 recheck.py、report22.py、compare.py、verified/，复算时使用新输出目录。以本轮运行哈希定位产物，旧版对照为同日 46c5988 的 13 组记录。

仓库测试包括转角四人快照、封闭包围、移动后清时、旧基准拒用。契约 10、求解器 35、场景 72、分析 54、系统 108、Studio 97、Node 14 项通过。系统 7 项因缺原始专项 ZIP 跳过。生产构建及独立工作台 Chrome 实时人流、热力、暂停继续、二维切换与重置通过。旧版与新版 HTTP 回放接口各返回 251 帧，末帧分别为 242 和 0 人。尚待人工核实转角动作、排队合理性和真实数据适用范围。

## E 交接与复跑

环境为 Windows、Python 3.12.14、ONNX Runtime 1.20.1、NumPy 1.26.4、Node 26.9.0、Chrome 142。以下命令从仓库根目录执行，使用已安装项目依赖的环境。模型和场馆包由团队本地保管。设置 CROWDTURB_STDDN_MODEL 为权重路径，STUDIO_REVIEW_ZIP 为与摘要中 SHA-256 匹配的标准 V6/V11 ZIP。未持有该包时可直接运行四人转角、等待触发、计时重置和封闭包围的求解器测试。

```powershell
python tools/check_repository.py
python -m unittest discover -s tests/contracts -v
python -m unittest discover -s tests/solver -v
python -m unittest discover -s apps/web/scene-config/tests -v
python -m unittest discover -s packages/analysis/tests -v
python -m unittest discover -s tests/system -v
npm --prefix apps/web/studio ci
npm --prefix apps/web/studio test
npm --prefix apps/web/studio run build
node --test tests/system/test_trajectory_timing.mjs tests/system/test_pr23_viewer.mjs
python tools/recheck_stall_recovery.py $env:STUDIO_REVIEW_ZIP --model $env:CROWDTURB_STDDN_MODEL
```

最后一条命令已实跑，重新生成东移原布局并对照版本、输入、模型、起点、帧数、离场、持续静止、间距、隔挡及拥堵量。版本或数值不一致会报告差异。完整矩阵使用原始专项包时可按[既有命令](2026-12-16-E-issue22-matrix.md)运行，勿把标准 ZIP 传给专项包入口。

### 工作台验收

通过 tools/start_workbench.py 使用两份独立 SQLite 副本和本地权重。Chrome 用例来自 tests/e2e，临时副本仅调整 Playwright 依赖位置和下述诊断运行编号，未改断言。每次操作写入均限测试副本。

- studio-issue22-replay、studio-archive-review、studio-performance 使用历史 V6/V11。两案各 251 帧，历史回放、只读隔离、无效包报错通过。65.68 秒按离场事件显示 192 / 22 人，保存帧 193 / 23 人，66 秒一致。单案与对比页就绪分别 859 / 725 ms，约五秒采样内帧间隔 P95 分别 24.3 / 36.3 ms。单机测量，仅作本次工作台观察。
- studio-task-control 验证取消确认、重试、历史筛选与原输入保留。studio-live-heat 验证实时热力、暂停、视图切换、继续和重置。
- 手工写入的回放演示记录缺归档清单，导出被拒。随后经正式运行 API 重新提交同一东移场景，studio-run-archive 验证导出、重试、两个入口、390 px 窄屏。导出轨迹与矩阵逐值相同，服务重启后再导出的 ZIP 哈希相同。
- studio-joint-layouts 使用上述新运行替换脚本中的历史诊断编号。已保存布局、三组起点复核、组合搜索、推荐与归档一致、逐人受阻定位和窄屏断言通过。未提供可选的额外排队样本。

本地日志与测试归档位于 output/handoff，未提交模型、数据库或用户场馆。请非作者核对 28～40 秒队首侧移、正常排队时的影响，以及旧结果可回放但不能直接混算的提示。关联 #22、#2、#4、#19，保留原 Issue 状态和人工验收环节。出现异常可回退本次提交并以旧版本重算整组，保留已有归档。
