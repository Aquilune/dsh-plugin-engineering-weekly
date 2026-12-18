# 工程科研周报 v0.5.0 · 架构与源码导读

**从一个问题看分层：为什么 CSV 导出有提交，也写了“完成 P1”，周报却写“待确认”？** 先找验收依据，再看计划状态如何合成，最后看展示。这样能判断问题出在输入、业务规则还是渲染。

## 课堂演示：跟踪一条结论

安装依赖后运行 `npm.cmd run demo`，打开 `output/acceptance-demo.md` 中的“P1 · 待确认”。脚本构造四条提交，使用事先准备好的验收笔记，没有运行 CSV 服务。

| 观察位置 | 本次输入或结果 |
| --- | --- |
| [上周计划](../examples/acceptance-plan.md)第 5–7 行、[验收笔记](../examples/acceptance-notes.md)第 3–5 行 | 负责人定义 `columns` 和 `empty` 两项标准。进度说已完成，但空数据下载返回 500。 |
| [输入编排](../src/application/inputs.ts) `readWeeklyInputs` | 由 [Markdown 解析器](../src/infrastructure/markdown-input.ts) 展开列表、编号 P1，保留文件名和行号。 |
| [逐项验收](../src/domain/acceptance.ts) `assessAcceptance` | 按计划或工单和验收项联合定位。两项分别为 `passed`、`failed`，汇总 `acceptanceStatus = failed`。 |
| [计划判定](../src/domain/plans.ts) `planStatus` | `完成 P1` 没有覆盖失败项，得到 `status = pending_confirmation`。关联提交放在 `relatedCommits`，不参与这个函数的判定。 |
| [快照](../src/domain/snapshot.ts) 与 [Markdown](../src/presentation/markdown.ts) | `currentRecord` 保留本期结论；`renderPlans` 展示失败来源，`renderNextWeek` 保留未结计划的原标准。预览只计算快照，`auto` 才保存。 |

现场可对照 #65：回归记录满足所有标准，即使没有「完成 P2」也可结项。#71 则有明确的受阻说明，并发测试尚未执行。三种结论使用相同流程。

## DSH 如何调用 TypeScript

`npm.cmd run build` 按 [tsconfig.json](../tsconfig.json) 将 `src/` 编译为 ESM JavaScript 和类型声明。DSH 根据[配置补丁](../cordis.patch.yml)及 [package.json](../package.json) 加载 `dist/index.js`，执行 [apply](../src/index.ts) 注册两个工具。模型选择工具、提供参数，实际的 Git 读取、验收和存储由本机插件执行。

~~~mermaid
flowchart TD
    A["DSH 工具服务"] --> B["index.ts 注册 / tools.ts 转换参数"]
    B -->|engineering_weekly_report| C["report.ts 公开接口"]
    B -->|engineering_weekly_evidence| D["lookup.ts 只查归档"]
    C --> E["weekly.ts 组织一次报告"]
    E --> F["Git 提交、历史文件树、语言适配器"]
    F -->|同一文件树| G["experiments.ts 读取、核对和比较"]
    G -->|本期观测| H["inputs.ts 计划、笔记与绑定"]
    H --> I["acceptance.ts 逐项验收 → plans.ts 计划状态"]
    I --> J["briefing.ts 简报与快照"]
    D -->|截止日查询| K[("MemoryRepository")]
    E -->|auto / preview 读取| K
    J -->|auto 保存| K
    J --> L["结构化报告 → markdown.ts → 模型"]
~~~

[工具契约](../src/presentation/schema.ts) 描述输入、输出和可选值。[工具适配](../src/presentation/tools.ts) 把 `start_date`、`git_ref` 等转换成 `start`、`gitRef`，传递取消信号，将 [WeeklyError](../src/shared/errors.ts) 转成参数错误或带错误码的运行错误。调用样例与参数表见 [README](../README.md)。

[程序入口](../src/report.ts) 保留 `collectWeeklyProgress` 和 `renderWeeklyMarkdown`。内部轨迹是包含日期、计划状态、验收结果的 `TimelineEntry`；对外仍返回 `2026-12-13 done/passed` 这样的字符串，兼容旧调用方。渲染时只在这里还原节点。工具结果经 JSON 序列化再读回也能渲染。

## 模块导航与设计取舍

| 位置 | 职责和改动入口 |
| --- | --- |
| [application/weekly.ts](../src/application/weekly.ts) | 应用服务控制先后顺序：校验周期、读提交和历史、准备代码与实验材料、核对计划、构造简报、按模式保存。写入失败时不返回已保存的报告。 |
| [application/lookup.ts](../src/application/lookup.ts) | 按项目和引用打开归档，用 `as_of` 和 `query` 查询实验、笔记、计划或提交。最多返回 20 条命中，不重新分析源码。 |
| [domain/models.ts](../src/domain/models.ts) | 共享枚举与类型。`Plan → AssessedPlan → ReportPlan` 表达计划定义、逐项结果、最终进度三个阶段。`Report` 用于展示，`Snapshot` 用于跨周保存。 |
| [period.ts](../src/domain/period.ts)、[commits.ts](../src/domain/commits.ts)、[tasks.ts](../src/domain/tasks.ts) | 北京时间周期、提交分类与工单归组、从一个标题拆分候选工作。`runCandidates` 仅提示可能相关的实验，不能代替负责人在笔记中的绑定。 |
| [实验收集](../src/application/experiments.ts)、[实验判定](../src/domain/experiments.ts)、[指标比较](../src/domain/metrics.ts) | 收集 Git 或外部资料，按格式选择通用指标或消息交付规则，按场景与批次去重，再比较历史。同批次矛盾时保留冲突。 |
| [Git 客户端](../src/infrastructure/git/client.ts)、[提交读取](../src/infrastructure/git/commits.ts)、[变更分析](../src/infrastructure/git/changes.ts) | 执行只读 Git 查询，固定引用，比较前后版本并反查依赖。源码与自动发现的实验共用同一棵历史文件树。 |
| [本地文件](../src/infrastructure/text.ts)、[指标解析](../src/infrastructure/metric-rows.ts) | 限制本地材料大小，读取 UTF-8，解析 CSV、JSON 和逐行 JSON，保留行号或记录序号。 |
| [presentation/markdown.ts](../src/presentation/markdown.ts) | 按简报、实验、影响范围、工作进度、计划和下周安排分节输出。展示上限不参与业务判定。 |

**分层与依赖方向。** 应用层调用领域规则和默认基础设施。[ESLint](../eslint.config.js) 限制领域层导入 Node 内置模块的 `node:` 路径、DSH 服务和外层实现。Git 读取保留直接函数调用；容易变化的语言、实验和存储通过[接口](../src/application/contracts.ts)替换。这样改动一个门槛无需创建一整套工具和存储实现。

**策略与适配器。** [注册表](../src/infrastructure/languages/registry.ts) 按扩展名选择 [TypeScript 解析器](../src/infrastructure/languages/script.ts) 或 [Tree-sitter](../src/infrastructure/languages/tree.ts)。两者返回统一的函数表和可选导入关系，由[逆向依赖图](../src/infrastructure/languages/dependencies.ts)找复测线索。`experimentStrategies` 则允许程序只替换某一种判定器。具体代码见[扩展指南](EXTENDING.md)。不从目标仓库加载可执行规则。

**仓储与依赖注入。** 周报和查询都接受 `OpenMemory` 工厂，默认 [JSON 实现](../src/infrastructure/memory/history.ts) 和[内存实现](../src/infrastructure/memory/in-memory.ts)共用 [selectHistory](../src/domain/history.ts)。[文件存储](../src/infrastructure/memory/storage.ts)按仓库根路径和引用散列隔离，文件仍是明文。保存时先写唯一的临时文件再重命名；并发写同一期时最后一次成功写入生效。旧期损坏会警告并跳过，同期损坏则阻止覆盖。

**事件监听与中间件。** [Git Guardian](../src/plugins/guardian.ts) 在工具执行前处理分支保护和审批，由[工作区模块](../src/plugins/workspace.ts)记录状态；[评审助手](../src/plugins/review.ts) 在编辑前后对比内容，只复核成功且发生变化的操作。[宿主契约](../src/plugins/host.ts) 区分单次与批量调用。[打包脚本](../scripts/pack.js) 从两个事件入口分别收集静态依赖。只安装周报包不会监听编辑或干预 Git 命令，详细边界见[工作流说明](WORKFLOW.md)。

## 四周示例：任务进度与问题关闭

运行 `npm.cmd run demo:history`。第一周提供 `plan.md`，后续三周只提供当期笔记。前两周 99 元包邮验收都失败；第三周没有提交，仍有阻塞记录；第四周修改比较符并提供两条记录：

- `已解决 BUG-42：边界样例通过` 由[事件重放](../src/domain/facts.ts)消除对应的未解决提醒。周报和编辑评审共用这一规则。
- `验收通过 #42/edge：99 元结果为免运费` 满足计划验收。[任务轨迹](../src/domain/timeline.ts) 将连续未结周数从 3 重置为 0，[组会简报](../src/domain/briefing.ts) 保留历史轨迹和文件复测建议。

这两条记录分别回答“问题是否关闭”和“计划是否满足标准”。只有第一条时，缺少验收证据的计划仍无法结项。

## 数据口径

- 取北京时间 1–7 天、最多 80 个非合并提交。逐提交读取原始差异和前后 blob，记录增删改，重命名按删加处理。历史影响图用本期提交者时间最新的已选提交构建，避免借用未提交文件或未来工作区。跨分支并行历史不能合成为完整发布树。
- 在分析上限内，各语言和未识别格式都保留文件级变更。内置十种语言的函数比较，JS/TS、Go、Python 有静态导入分析。提取的是具名函数和方法，格式变化也可能命中。最多 500 个文件次、80 个源文件次、单个源码 192 KiB、依赖扫描 180 份、函数 150 项。单个变更起点最多展示 20 个模块与 12 个相关测试文件。
- 周报记录 v2 兼容读取 v1，在原有字段外保存实验观测和计划关联文件。旧快照没有实验时不提供比较基线。原有字段包括日期、项目版本、提交摘要、计划和验收状态、结构化备忘、笔记、修复涉及文件。按历史日期逆序选不重叠的报告，排除未来记录。若无显式上周计划，继承最近未结计划并重新编号。单工单优先按唯一编号关联，其余按规范化标题，歧义不强行关联。连续完整七天周期才累加未结周数。已有报告不自动回算，修订早期数据后应顺序重跑后续各期。
- 近四周汇总使用最近 28 天内的已存周期，不把缺失周算成零进度。两期修复触及同文件只表明值得检查。历史审查、问题与设计意图来自笔记；自动派发绝不充当通过证据。
- 计划状态由证据决定。缺项、冲突、受阻和失败不自动完成，只有未完成项延续到下一期。没有明确定义验收标准的计划仍需明确完成记录。旧验收结果保留为历史，不替代当期证据。

## 测试与开发方式

`npm.cmd test` 先编译，再由 Node 测试运行器加载 `dist/`。按要回答的问题选择证据：

| 关注点 | 对应测试 |
| --- | --- |
| 41 条笔记、缺失实验范围、消息序号、跨周连续性 | [输入边界](../test/unit/boundaries.test.js)、[实验](../test/unit/experiments.test.js)、[轨迹与备忘](../test/unit/history.test.js) |
| 两种存储是否遵守相同的日期窗口，v1 和损坏文件怎么办 | [仓储合约](../test/integration/memory.test.js) |
| 真实 Git 历史、工具参数、序列化、策略替换、归档追问 | [周报集成测试](../test/integration/weekly.test.js) |
| DSH 事件链是否保留工具结果、拦截受保护操作 | [工作流测试](../test/e2e/workflow.test.js)，在临时仓库使用模拟编辑、命令和评审工具 |
| 三个 tgz 安装后能否由旧宿主加载 | [旧版隔离验证](../scripts/verify-rc3.mjs)，与桌面加载、模型选择工具分别记录 |

## 迭代方法

1. 先在 DEVELOPMENT-LOG.md 记录用户目标、输入、反例、验收判据及需要人工判断的情形。
2. 用临时 Git 仓库写出固定日期、工单和具体验收证据。先覆盖能区分预期与错误行为的例子，如“有测试提交但验收失败”。
3. 修改业务规则，再更新工具 Schema 和 Markdown。变更持久化结构时提升记录版本并提供兼容读取或迁移。新增监听器必须保留原始结果、支持卸载并验证失败路径。
4. 运行 npm.cmd test、npm.cmd run demo、npm.cmd run demo:mixed、npm.cmd run demo:history、npm.cmd run pack:release。分开记录本地预览、真实 DSH 运行时、打包安装、桌面加载、模型对话五类证据。
5. 根据问题修正并补齐演示、协作经验和架构。工具自动化的边界由用户工作习惯决定，不能把插件能检查的内容扩大解释为测试、交付或审查结论。
