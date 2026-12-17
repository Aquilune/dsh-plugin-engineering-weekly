# 工程周报与开发工作流：架构和开发模式

## 组件与边界

第一次阅读源码，可以带着下面三个问题跟读。每个文件顶部都有中文说明，按函数名定位即可。

| 跟读问题 | 在源码里沿哪条路径看 | 断点处观察什么 |
|---|---|---|
| CSV 有提交，为什么仍未完成？ | [入口](../src/index.js) 的 execute → [周报编排](../src/report.js) 的 collectWeeklyProgress → [输入核对](../src/inputs.js) 的 readWeeklyInputs → [验收](../src/acceptance.js) 的 assessAcceptance → planStatus | #42 的 relatedCommits 有值，但 empty 的 status 是 failed，最终计划为 pending_confirmation。 |
| 只改了运费函数，为什么列出两类订单？ | [四周样例](../scripts/history-demo.js) → [代码分析](../src/changes.js) 的 codeContext → [历史汇总](../src/memory.js) 的 buildBriefing | 第四周看 dependents 和 visited 如何从 ShippingService 找到 NormalOrder、MemberOrder；再看 timeline 和 count 为什么能同时表示历史受阻和当前结项。 |
| 编辑后为什么有时没有评审？ | [事件测试](../test/workflow.test.js) → [操作约束](../src/guardian.js) 的 apply → [编辑监听](../src/review.js) 的 apply、review | 对比失败、首次写入、原样重写三次调用。观察 result.isError、前后哈希及 pending；只有成功且内容变化才进入检查。 |

采用一个源码目录、三个可单独安装的 DSH 包。共享代码只维护一份，发布脚本为每个包选取入口和依赖。只装周报时不监听编辑、不拦截命令；两个事件插件可独立运行。组件间通过同一个版本化本地记录格式协作，无服务器、无后台轮询。

~~~mermaid
flowchart TD
    A[DSH 会话] -->|engineering_weekly_report| B[index.js 参数与输出契约]
    A -->|engineering_weekly_evidence| X[lookup.js 归档检索]
    X --> H
    D --> T[tasks.js 工作项拆分]
    C --> R[evidence.js 快照与显式文件]
    R --> S[experiments.js 实验适配与规则]
    S --> F
    G --> U[languages.js 语言注册表]
    U --> V[dependencies.js 逆向依赖和复测候选]
    B --> C[report.js 编排与 Markdown]
    C --> D[git.js 提交与工单]
    C --> E[inputs.js 计划和笔记]
    E --> F[acceptance.js 验收规则]
    C --> G[changes.js 代码分析]
    C <--> H[memory.js 历史与简报]
    H <--> I[(本地 JSON)]
    A -->|执行前| J[guardian.js 审批和分支规则]
    J -->|允许| K[workspace.js 状态快照]
    K --> I
    K --> L[执行原工具]
    L -->|成功且内容变化| M[review.js 检查与派发]
    M <--> I
    M -->|可用时| N[DSH 评审工具]
    L -->|测试失败| O[暂缓合并提示]
~~~

图中快照路径只在安装 Guardian 时存在；评审插件直接订阅 DSH 的执行事件，不依赖 Guardian。

| 工程选择 | 代码落点 | 实际作用 |
|---|---|---|
| 工具适配器 | src/index.js | 隔离 DSH Schema、异常、卡片和参数命名；同一业务函数供脚本和对话调用。 |
| 流程编排与纯规则分离 | report.js、acceptance.js、memory.js | I/O 放在边缘，按工单归并、验收优先级、历史比较可单测。 |
| 解释器与依赖图 | inputs.js、changes.js | CommonMark 提取计划；TypeScript AST 比较命名函数，反向遍历相对导入关系。 |
| 中间件与观察者 | guardian.js、review.js | 通过 Cordis 执行前、执行中、执行后三个事件，在工具执行链上审批、取样、追加反馈，保留后续监听器的拒绝与替换结果。 |
| 本地快照存储 | memory.js、workspace.js | 仓库根目录和 Git 引用决定隔离目录。先写临时文件再重命名；同一周期只有一份结果。不同进程同时写同一期时最后写入者生效。 |
| 双版本适配 | review.js | 旧版工具服务按单次调用执行，新版以调用批次执行；两者均走 DSH 工具管线。 |

## 0.4.0 的扩展边界

- **语言策略和适配器**：一次报告创建一个扩展名注册表，按需加载 TypeScript 或 Tree-sitter。适配器输出函数表、导入和解析诊断。比较只依赖这一接口。解析失败时保留文件并在取材说明告知，脚本和二进制不作为项目程序执行。
- **两种关联的区别**：tasks.js 从标题识别多项候选工作。单工单可在多项工作间共享。实验文件与工作同时提交仅提供 runCandidates。只有用户笔记指定的场景与批次才由 acceptance.js 纳入计划验收。不从文件同名或同一提交推导因果。
- **证据与状态分开**：evidence.js 从 Git 快照或显式资料取材，experiments.js 核对时间、身份、范围和观测。相同场景与批次去重，冲突和缺失不能自动通过。inputs.js 合并当前验收与状态；后续代码改变后只在简报建议复测，不覆写以往结论。
- **查询路径**：lookup.js 按仓库和分支加载截止日内的归档，直接返回对应实验、计划、笔记和提交。此路径不建依赖图，不更新计划，也不保存新报告。样例和扩展接口见[接入手册](EXTENDING.md)。

## 数据口径

- 取北京时间 1–7 天、最多 80 个非合并提交。逐提交读取原始差异和前后 blob，记录增删改，重命名按删加处理。历史影响图用本期提交者时间最新的已选提交构建，避免借用未提交文件或未来工作区。跨分支并行历史不能合成为完整发布树。
- 所有文件进入变更列表。内置十种语言的函数比较，JS/TS、Go、Python 有静态导入分析。提取的是具名函数和方法，格式变化也可能命中。最多 500 个文件次、80 个源文件次、单个源码 192 KiB、依赖扫描 180 份、函数 150 项。单个变更起点最多展示 20 个模块与 12 个相关测试文件。
- 周报记录 v2 兼容读取 v1，在原有字段外保存实验观测和计划关联文件。旧快照没有实验时不提供比较基线。原有字段包括日期、项目版本、提交摘要、计划和验收状态、结构化备忘、笔记、修复涉及文件。按历史日期逆序选不重叠的报告，排除未来记录。若无显式上周计划，继承最近未结计划并重新编号。单工单优先按唯一编号关联，其余按规范化标题，歧义不强行关联。连续完整七天周期才累加未结周数。已有报告不自动回算，修订早期数据后应顺序重跑后续各期。
- 近四周汇总使用最近 28 天内的已存周期，不把缺失周算成零进度。两期修复触及同文件只表明值得检查。历史审查、问题与设计意图来自笔记；自动派发绝不充当通过证据。
- 计划状态由证据决定。缺项、冲突、受阻和失败不自动完成，只有未完成项延续到下一期。没有明确定义验收标准的计划仍需明确完成记录。旧验收结果保留为历史，不替代当期证据。

## 迭代方法

1. 先在 DEVELOPMENT-LOG.md 记录用户目标、输入、反例、验收判据及需要人工判断的情形。
2. 用临时 Git 仓库写出固定日期、工单和具体验收证据。先覆盖能区分预期与错误行为的例子，如“有测试提交但验收失败”。
3. 修改业务规则，再更新工具 Schema 和 Markdown。变更持久化结构时提升记录版本并提供兼容读取或迁移。新增监听器必须保留原始结果、支持卸载并验证失败路径。
4. 运行 npm.cmd test、npm.cmd run demo、npm.cmd run demo:history、npm.cmd run pack:release。分开记录本地预览、真实 DSH 运行时、打包安装、桌面加载、模型对话五类证据。
5. 根据问题修正并补齐演示、协作经验和架构。工具自动化的边界由用户工作习惯决定，不能把插件能检查的内容扩大解释为测试、交付或审查结论。
