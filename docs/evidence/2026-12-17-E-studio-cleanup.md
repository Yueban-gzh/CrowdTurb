# Studio 入口清理回归

2026-12-17，Windows 独立工作区，基于 90ada49。Python 3.12.14、Node 26.9.0、Chrome、独立 SQLite，前端 8874、API 8776。STDDN 权重 SHA-256 为 b3e5faa7e0e8846da3b05f905f4a42da653d9d4e03014cacea12aa29418b5272。

## 结果

- 仓库检查、Studio 生产构建通过。契约 10、场景 72、分析 47、求解器 30、Studio 90、Node 时间与展示 14 项通过。系统 107 项中 100 通过，7 项缺原始 Issue #22 专项 JSON ZIP 跳过。旧页面及资源路由返回 404，场景和健康接口可用。
- Chrome 执行 studio-shell、studio-live-heat、studio-openings。首页、布局、空结果导航使用场景样例，实时与楼梯使用真实模型。25 人全部离场，两种视图楼板面积均为 85 平方米，无效导入后保留当前运行。
- studio-issue22-replay、studio-view-loading、studio-archive-review 使用 Building 910 评审库副本与标准 ZIP。原方案和候选各核对 251 帧，出口、楼梯、热点、候选失败重试、时间与楼层保持、归档只读隔离通过。未用标准包替代原始专项包测试。
- studio-run-archive 验证下载、失败重试、两个入口、窄屏与原运行保持。旧城市转场及旧查看器专有操作随页面退役。历史记录可在 ca1ed3e 查阅。
- 本机日志在忽略目录 output/clean-*.log。未执行远程 CI、跨机安装或团队最终验收。
