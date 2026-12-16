# E · 工作台数据库保护与计算任务控制

2026-12-16 · 关联 REQ-06、NFR-02、NFR-03 和 VT-06、VT-08、VT-10、VT-11。测试使用临时数据库，未改日常库，待团队复核。

## 使用要点

- 同一个本地数据库同时由一个工作台后端负责写入、执行任务和重启恢复。切换后端前先停止原服务，或使用 `--db` 指定另一个数据库。多个浏览器窗口可共用运行中的服务。Studio 也可使用 `--api-url` 连接已有的兼容 API，数据进入该 API 的数据库。
- 后端在数据库旁保留 `<库文件名>.service.sqlite3`。它只用于持有 SQLite 排他事务，不记录业务数据。进程异常退出后操作系统会释放锁，文件可以保留。服务运行时不要删除、移动锁文件或替换原库。只读备份、导出仍可读取原库。
- 抢占时新 API 以退出码 73 拒绝启动，原工作台转发该退出码。默认 Studio 显示数据库占用提示后退出。新进程在持有锁前不会将原任务误判为中断。仅覆盖采用本实现且使用同一本地规范路径的服务，不保证外部数据库编辑器、旧版服务、硬链接别名或网络文件系统具有相同互斥行为。

## 接口

在 `/api/workbench/runs/{run_id}` 后添加下列路径。请求为 JSON 空对象 `{}`，响应沿用 `{run}` 结构。外部参数变更返回 400。未找到原运行时返回 404。

| 方法及路径 | 接受条件与返回值 |
|---|---|
| `POST /cancel` | 本服务中的排队或进行中任务。HTTP 200，保留原始输入，结束状态沿用 `failed`，通过 `error.code=task_cancelled` 区分用户取消。再次取消同一任务幂等。已完成或其他终态返回 409 |
| `POST /retry` | 失败或取消的 STDDN 任务。HTTP 202，创建新的 `run_id` 并记录 `retry_of`，原记录保持不变。已有关联重试在执行、来源缺失、对比方案版本不可用或历史配置不完整时返回 409 |

排队任务取消后不启动求解。正在计算的独立工作进程在轮询时检查取消请求，接受取消后拒绝迟到的进度、产物或错误覆盖原状态。取消状态若无法保存则返回 503，任务继续运行。取消适用于异步评估，不中断其他任务、实时会话或图纸解析。

运行详情和列表按可用时间戳返回 `elapsed_s`。排队时表示已等待秒数，启动后表示自 `started_at` 起的秒数，终态后不再增长。时间反映服务端阶段耗时，不能当作单次模型推理时间。重试按现有环境重新预检和执行，已保存方案对比按原基准和候选修订重建，对比仍受模型一致性与原有可比性规则约束。

## 备份与恢复

[工作台备份工具](../../tools/workbench_backup.py)使用 Python 3.11 或更新版本的标准库。下例从默认 Studio 工作库在线备份，校验，恢复到新库并启动。实际使用其他 `--db` 时，请替换第一条命令的源路径。启动前确认默认端口空闲。

```powershell
python tools/workbench_backup.py backup --db data/studio-review.sqlite3 --out output/backups/studio-01.sqlite3
python tools/workbench_backup.py verify output/backups/studio-01.sqlite3
python tools/workbench_backup.py restore output/backups/studio-01.sqlite3 --db data/restored-01.sqlite3
python tools/start_workbench.py --db data/restored-01.sqlite3
```

- 完整备份包括原图、识别草稿、版本、运行记录和已保存的产物，可能包含私人项目资料。保管好备份和同名 `.sha256` 文件，避免提交仓库。与组员核对单次运行可使用[运行归档 ZIP](../../contracts/run-archive.md)。
- 在线备份按已提交的 SQLite 快照复制，包含预写日志 WAL 中尚未回写主文件的记录。未提交的事务及正在执行的进程状态不进入备份。原服务会继续运行。若恢复的快照中有排队或执行中的记录，首次启动恢复库会按中断处理，用户可检查输入后重试。
- 校验检查 SHA-256、SQLite 完整性、外键、工作台表结构、JSON 有效性和运行编号。摘要只用于发现文件变化，无法证明来源或模型正确性。恢复前应确认备份来源可信。不要直接用 `--db` 启动封存的备份，避免更改备份本身。
- 备份和恢复只发布新的完整文件。已有数据库、摘要或同名 WAL、SHM、回滚日志均不会被覆盖。目标文件系统须支持硬链接，如 NTFS。恢复库与备份是独立文件。重复执行请更换输出路径。
- `tools/start_workbench.py --seed-db <源库> --db <新库>` 也能在线复制并直接启动。已有目标库时沿用原库，首次复制不保存独立摘要。长期留存请用 `backup`。

## 实测与复核

使用本机 Windows、Python 3.12.14 和本地 STDDN 权重，在仓库根目录执行以下检查。未提供模型时，真实重试用例明确跳过。

```powershell
$env:CROWDTURB_TEAM_FIXTURES = (Get-Location).Path
$env:CROWDTURB_ONNX_MODEL = (Resolve-Path data/models/eth-hotel-joint.onnx).Path
python -m unittest discover -s tests/system -p test_run_control.py -v
python -m unittest discover -s tests/system -p test_workbench_backup.py -v
```

[六项检查](../../tests/system/test_run_control.py)全部通过，覆盖同库跨进程互斥、独立库启动、只读查询、异常退出和重启恢复、未发送进度的独立子进程取消、写入失败、迟到错误、重复提交及缺失来源。真实模型用例先用不可用的权重文件产生失败记录，重启并配置本地权重后在新编号上重试成功，同时检查保存版本的比较重试。

另用[Building 910 复核包](2026-12-15-E-building-910.md)中 `views/baseline/scene.json` 的 300 人、100 秒配置，在独立库提交 `baseline_only=true`。运行 `preview-14f0d8fd74c24433b9e5fbef9ae4b95c` 计算中，分别从不同端口将 `tools/start_workbench.py` 与 `tools/start_legacy_workbench.py` 的 `--db` 指向同一测试库，两者均显示数据库冲突，原任务仍为 `running`、`progress.stage=baseline`。本次从请求取消到同一执行器可接下个空任务为 0.078 秒。重启后查询仍为 `task_cancelled`，保留同一输入且无结果视图。此值来自一次本机检查，不构成延迟承诺。临时库已释放，复核时提交同一场景会生成新的运行编号。

[四项备份检查](../../tests/system/test_workbench_backup.py)通过。测试用 `python -S` 从独立目录运行脚本，覆盖已提交 WAL、未提交事务、原图字节、草稿、布局版本、运行快照、摘要损坏、错误库及并发创建同名文件。另对本机 Building 910 复核库执行备份、校验与恢复。恢复后两份视图共 502 帧，产物与原库逐值一致。再次导出的 2,495,946 字节 ZIP 与原包逐字节相同，SHA-256 为 `3a5cfd8b861b2defa61e123a388803a6869b1dd2815a6dd4a5cba97900549bb7`。默认启动器使用 `--seed-db` 和新临时库启动，经过 Studio 读取到 `issue22-3d478ed4cb6bfcf6`，服务已停止。
