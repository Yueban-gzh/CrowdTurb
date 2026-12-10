# 调研来源与核实范围

调研日期：2026 年 12 月 9 日。用于[指标方案](01-metrics-options.md)与[整套产品改版建议](02-product-redesign.md)。

本次覆盖 8 个仿真产品或研究框架：Pathfinder、LEGION、PTV Viswalk/Vissim、AnyLogic、MassMotion、SimScale、Vadere、JuPedSim；另参考轨迹分析工具 PedPy、论文、NIST 资料和可用性设计指南。它们服务的人群和任务不同，不作没有依据的优劣排名。

**阅读资料不等于亲自试用。** Pathfinder、PTV、AnyLogic、SimScale、PedPy 等已核对相关官方说明或教程；MassMotion 主要依据 Arup 的介绍；LEGION 依据 Bentley 的详细产品页。未登录商业软件、未独立验证厂商性能主张。当前产品的问题判断结合用户反馈、已有实际页面截图与页面内容/代码检查，没有将这些当作完整的真人可用性测试。

以下均为公开资料；原始页面、提取文本、读取日期及 SHA-256 清单保存在本地被忽略的 `D:\Code\CrowdTurb\artifacts\D-broad-research-20261209`。本仓库不收录第三方产品图片或全文。论文及 NIST PDF 延用外层 `D-rule-research-20261209` 的原始副本。原始网页可能更新，引用时以本次记录的版本和阅读范围为准。

## S01 · NIST：疏散模型验证、过程和不确定性

Ronchi、Kuligowski、Reneke、Peacock、Nilsson，*The Process of Verification and Validation of Building Fire Evacuation Models*，NIST TN 1822，2013。

[官方全文](https://nvlpubs.nist.gov/nistpubs/TechnicalNotes/NIST.TN.1822.pdf) · [DOI](https://doi.org/10.6028/NIST.TN.1822)

核对摘要、行为不确定性讨论、第 5 节验证协议讨论。第 5 节印刷页码 70，对应 PDF 第 76 页。支持分部件验证、考虑完整离场曲线和不确定性的研究方向；不提供本项目可直接使用的危险阈值或合格结论。

## S02 · Steffen 与 Seyfried：密度测量的尺度与波动

*Methods for measuring pedestrian density, flow, speed and direction with minimal scatter*，Physica A 389，2010，1902–1910。

[DOI](https://doi.org/10.1016/j.physa.2009.12.015) · [作者预印本](https://arxiv.org/abs/0911.2165)

已核对作者、题名、DOI，阅读摘要及第 2–4 页测量方法。支持小区域计数会跳变、平滑尺度需取舍和研究空间划分方法等判断；不认定当前高斯实现等于该文的 Voronoi 方法，也不据此直接确定拥堵门槛。

## S03 · Pathfinder：总体、人员和门的输出

[Summary Report，2026.2](https://www.thunderheadeng.com/docs/2026-2/pathfinder/output/summary/)

[Door History，2026.2](https://www.thunderheadeng.com/docs/2026-2/pathfinder/output/doors/)

已读完成时间、未完成人员不纳入某些统计的限制、门通过人数/流量、排队统计的特定模式与范围。用于说明统计对象、完成与退出的区别，以及门口流量需要明确计算窗口。不同软件的“完成”可能指完成指定活动，不一定等于外部离场，不能直接与本项目退出事件混同。

## S04 · Pathfinder：测量区域与密度方法

[Measurement Regions 输出，2026.2](https://www.thunderheadeng.com/docs/2026-2/pathfinder/output/measurement-regions/)

[Measurement Regions 技术说明，2026.1](https://www.thunderheadeng.com/docs/2026-1/pathfinder/appendices/technical-reference/measurement-regions/)

已读密度、速度、期望方向速度和通过计数，以及密度—时间、速度—时间、速度—密度图的说明。技术页说明采用基于 Voronoi 的测量区域方法。两个页面分别来自明确版本，用于理解输出与方法，不声称我们已实现同等能力。

## S05 · Pathfinder：按人的受阻时间

[Occupant Summary，2026.2](https://www.thunderheadeng.com/docs/2026-2/pathfinder/output/occupant-summary/)

已读 exit time、active time、congestion time total、max continuous、楼梯/水平面分类和 queue time 等定义。支持研究低速受阻时间、区分主动等待/服务/行走的建议；不能直接抄用其阈值或将该产品的统计名称当作我们已验证的指标。

## S06 · LEGION：从场地建模到区域分析

[Bentley 官方 LEGION 产品说明](https://www.bentley.com/en/products/legion/)

已读技术能力、建模输入、Model Builder / Simulator 分工，以及 counts、flows、distances、densities、journey times、speeds、levels of service、热图与进一步图表分析的说明。官方能力介绍属于产品事实来源，不是对实际精度和易用性的独立测评。未核实具体桌面按钮与完整逐页操作。

## S07 · PTV Viswalk/Vissim：起终点明确的出行时间与延误

[Evaluating pedestrian travel time measurements，2025](https://cgi.ptvgroup.com/vision-help/VISSIM_2025_ENG/Content/11_Auswertungen/AuswertungFussg_Reisezeitmessungen.htm)

已读起点到终点、人员类别、距离、旅行时间、期望速度与延误定义。文档说明延误不包含绕路造成的延误，用于提醒同名“延误”也可能有不同口径。不把此定义直接转换为本项目的既有能力。

## S08 · PTV：基础方案、复制修改、运行与比较

[Quick start guide Scenario management，2025](https://cgi.ptvgroup.com/vision-help/VISSIM_2025_ENG/Content/13_Szenariomanagement/Sz_Schnellstart.htm)

已读十步快速指南，明确基础方案、复制、修改、各自运行、比较结果的过程。用于提出 CrowdTurb 的“保留原方案、复制后修改”建议，不照搬大型交通项目的全部管理功能。

## S09 · MassMotion：从空间与运营问题出发

[Arup 官方 MassMotion 介绍](https://www.arup.com/services/digital-solutions-and-tools/massmotion/)

已读空间设计、不同人数、运营安排、BIM 整合及人本设计的介绍。Oasys 部分页面返回了访问检查页，未将其作为实际内容引用。对具体结果图、按钮、配置项没有充分阅读证据，文档未作相应断言。

## S10 · AnyLogic：逐步建模和热图含义

[Pedestrian Library](https://anylogic.help/library-reference-guides/pedestrian-library/index.html)

[地铁入口教程总览](https://anylogic.help/tutorials/pedestrian/index.html)

[阶段 1：Simple pedestrian flow](https://anylogic.help/tutorials/pedestrian/1-simulating-simple-pedestrian-flow.html)

[阶段 3：Pedestrian density map](https://anylogic.help/tutorials/pedestrian/3-displaying-density-map.html)

已读简单行走、逐步增加服务环节、图例、颜色、透明度、历史高值/衰减等内容。教程提到默认红色对应 1.5 人/平方米且可修改；本次引用它是为了说明“软件显示默认值不等于我们的评价标准”，不是给 CrowdTurb 的阈值背书。

## S11 · Vadere：先用内置场景完成一次运行

[官方介绍](https://www.vadere.org/)

[Getting Started](https://www.vadere.org/getting-started/)

已读项目定位与“打开内置场景、选择输入、运行”的入门步骤。它是研究框架，用于借鉴示例与研究记录，不当作适合普通用户的界面范本。

## S12 · PedPy：轨迹与测量方法分开

[User Guide，1.5.1](https://pedpy.readthedocs.io/stable/user_guide.html)

[Getting started，1.5.1](https://pedpy.readthedocs.io/stable/getting_started.html)

[Fundamental diagram 示例，1.5.1](https://pedpy.readthedocs.io/stable/fundamental_diagram.html)

重点阅读测量区域、经典密度、Voronoi 密度及其复杂非凸区域限制、平均速度、通过人数曲线和流量计算。支持比较测量口径、说明分母/窗口和对复杂空间做核对的建议。PedPy 是分析工具，不把其示例代码当作 CrowdTurb 已有实现或实验证据。

## S13 · JuPedSim：模型比较与路线影响

[官方文档](https://www.jupedsim.org/stable/)

[Comparative Analysis of Pedestrian Dynamics Models](https://jupedsim.org/stable/notebooks/model-comparison.html)

[How Route Choice can Impact Evacuation Times](https://jupedsim.org/stable/notebooks/routing.html)

已读取模型比较和路线案例，理解其明确场景、记录条件、观察输出的研究方式。未用其中结果推断 STDDN 的精度或本项目最优方案。

## S14 · Helbing 等：危险人群现象不能靠单一颜色概括

Helbing、Johansson、Al-Abideen，*Dynamics of crowd disasters: An empirical study*，Physical Review E 75，046109，2007。

[DOI](https://doi.org/10.1103/PhysRevE.75.046109)

[Europe PMC 论文记录与摘要](https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=DOI:10.1103/PhysRevE.75.046109&format=json&resultType=core)

**本次仅核对题录和摘要，不声称阅读全文。** 摘要描述从顺畅到停走、湍动等复杂转换，支持“不能把一个密度阈值当作伤害概率”的边界说明；不引用本文具体数值，不将其事故条件迁移到当前合成商场。

## S15 · SimScale：准备、设置与结果处理的工作分工

[官方文档总览](https://www.simscale.com/docs/)

[Integrated Post-Processor](https://www.simscale.com/docs/post-processing/new-integrated-post-processor/)

已读几何准备、设置、结果处理的组织和结果查看功能。用于通用仿真工作区的参考，不将其当成人流统计标准，也不复制其全部专业设置和云端功能。

## S16 · NN/g：让界面说明状态、使用用户语言

[10 Usability Heuristics for User Interface Design](https://www.nngroup.com/articles/ten-usability-heuristics/)

重点阅读状态可见、使用用户语言、用户控制、识别而非记忆、错误预防和恢复、简洁设计。用于解释目前导航、状态、文案和恢复路径的问题；它是设计原则，不是本项目已经经过用户测试的证据。

## S17 · NN/g：普通功能先清楚，高级功能按需展开

[Progressive Disclosure](https://www.nngroup.com/articles/progressive-disclosure/)

已读将必要功能与高级功能分层呈现的建议。用于研究设置、模型版本与详细公式的安排，不把关键限制隐藏到用户看不到的位置。

## S18 · GOV.UK：任务状态与错误恢复

[Complete multiple tasks](https://design-system.service.gov.uk/patterns/complete-multiple-tasks/)

[Error summary](https://design-system.service.gov.uk/components/error-summary/)

已读用任务描述、状态和恢复入口帮助用户完成较长工作的说明，以及错误摘要和就地提示的做法。官方也建议先简化流程，因此我们不机械照搬长任务清单，只借鉴“下一步是什么、哪里还没完成、哪里出错”。

## S19 · W3C：颜色、可读控件与缩放

[Use of Color，1.4.1](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html)

[Non-text Contrast，1.4.11](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)

[Reflow，1.4.10](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html)

重点阅读颜色不能独自传递信息、控件可见性和缩放后的可读性说明。地图等确需二维操作的内容有相应考虑，但不能用它为按钮和说明不可用辩解。本次没有声称产品已达到完整 WCAG 合规。

## S20 · Pathfinder：建模基础与结果查看

[Getting Started，2025.1](https://www.thunderheadeng.com/docs/2025-1/pathfinder/getting-started/)

[3D Results，2026.2](https://www.thunderheadeng.com/docs/2026-2/pathfinder/output/3d-results/)

已读场景、楼梯、人员和目标的基本概念，以及运行后打开结果查看器的方式。用于阶段分工与示例引导的建议；未亲自试用其所有界面。

## 当前项目的证据

- 用户反馈：流程难以开始、指标不直观、标签重叠。本轮保留这些作为明确的问题输入，不用文档评审代替后续新用户验证。
- 实际页面：本项目此前已验证的[工作台比较局部](images/current-comparison-top.png)与[双方案回放](images/current-playback.png)。
- 实际数据：外层 `D-main-mall-20261209-v1/p072-stair/repeat-1.json.gz`，基准和 S0002 的原始退出事件。本次补算 90%/95% 时间和均值，绘制[累计离场曲线](images/exit-curves.png)，不修改原始轨迹。
- 页面内容/代码：`apps/web/workbench.html`、`workbench.js`、`workbench-city.js` 与已有截图。标签投影定位缺少明显避让机制属于风险检查，不代表已穷举重叠复现。

## 本轮没有做的事

未启动新的规则敏感性实验，未改变正式指标或推荐规则，未直接改造整个运行界面，未进行商业产品登录试用或新的真人可用性测试。浏览器控制因无法验证当前页面访问而停止后，使用公开资料读取与已有实测截图完成调研。后续可点击草图、可用性验证和实现均待用户选择方向。

## 2026-12-10 补充：人群设置的扩大调研

详见[八个相关产品/框架的逐项事实、来源链接和建议](08-crowd-zone-and-validation-prevention-review.md)。本轮读取 Pathfinder 2026.2 人员生成/持续源/属性/行为文档、PTV Vissim/Viswalk 2025 输入/组成/需求与路线文档、JuPedSim stable 教程/API/队列示例、SUMO 行人文档、Vadere 与 Menge 官方公开源码/示例，另读取 MassMotion 的 Arup 概览和 LEGION 的 Bentley 产品说明。概览未用于推断详细按钮或设施避让规则。

AnyLogic 帮助与中英文产品页受访问保护、Pedestrian Dynamics/InControl 返回403、Oasys 详细帮助需登录；这些不作为功能否定或操作细节证据。PTV 和 JuPedSim 的旧/猜测链接曾返回404，随后从官方目录找到成功正文；只引用成功正文。源码 master 与在线 stable 未锁定发行版，以读取日期和外层快照摘要说明来源。

原始请求与快照：仓库外层 `artifacts/D-editing-import-research-20261210/retrieval-batch13.json` 至 `retrieval-batch18.json`，记录 URL、HTTP 状态、最终URL、正文及 SHA-256。本轮未安装或试用上述产品，未启动仿真实验，不代表外部产品可用性或本项目仿真适用性验收。
