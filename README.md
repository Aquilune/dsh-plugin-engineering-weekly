# 工程科研周报

**DeepSeek Harness（DSH）插件 · `dsh-plugin-engineering-weekly` · v0.5.0**

每周组会前，把本地 Git 提交、上周计划、本周笔记和实验记录整理成一份有出处的 Markdown 周报。组会上需要解释某个结论时，可以再按工单、提交号或实验批次查找已归档的依据。

[演示提示词模板](docs/DEMO-PROMPTS.md) · [与智能体合作的心得](docs/AGENT-COLLABORATION.md) · [架构与开发模式](docs/ARCHITECTURE.md) · [多语言与实验接入](docs/EXTENDING.md)

## 从一条周报看插件的作用

假设上周计划是给 `#42` 增加 CSV 导出。Git 里已有功能提交和测试提交，笔记第一行也写了「完成 P1」。组会上有人问，查询结果为空时还能下载表头吗？

把[原计划](examples/acceptance-plan.md)和[验收记录](examples/acceptance-notes.md)交给插件，周报会给出这样的判断。

| 计划 | 本周依据 | 周报结论 |
| --- | --- | --- |
| #42 增加 CSV 导出 | 列名核对通过，空数据下载返回 HTTP 500 | 待确认，空数据验收失败，带入下周 |
| #65 修复空输入校验 | 空请求和合法请求两条回归记录均通过 | 已完成 |
| #71 验证并发导入 | 测试库无法连接，十路并发尚未运行 | 受阻，组会上需要协调环境 |

插件按固定规则核对计划、记录来源和验收结果。DeepSeek 可以据此撰写书面周报、压缩成口头汇报，或解释还缺哪些证据。项目负责人决定验收标准，以及哪一轮实验能用于哪项验收。

## 已安装时，先试一次预览

在 DSH 打开本地 Git 项目，新建对话。把日期换成仓库有提交的一周，发送下面这段话。

~~~text
请调用 engineering_weekly_report，repository 使用当前工作区的绝对路径。
start_date=2026-12-07，end_date=2026-12-13，memory_mode=preview。
按新增功能、问题修复、验证情况和下周计划整理周报，每项附提交号或记录出处。
把可能受影响的模块和建议复测的文件单列。缺少依据时写明待核实的内容。
请只预览，不执行项目测试，不修改项目文件。工具不可用时请明确告诉我。
~~~

查看 DSH 是否出现「整理软件工程周报」工具调用及其返回结果。先核对仓库、分支、周期和一条熟悉的提交，再决定是否保存。预览不写入周报历史。

## 安装与本地演示

本版 `package.json` 声明 Node.js ≥ 24.9.0，DSH 兼容版本为 `0.2.1-rc.3` 或 `0.2.2-rc.5`。本机需要 Git。以下命令用于 Windows PowerShell，请在插件源码根目录运行。

**已有安装包**时，按实际位置调整第一行路径。命令把插件添加到桌面配置，安装后按 DSH 提示重新加载，并新开对话。Web 配置可将 `desktop` 改为 `web`。

~~~powershell
$weeklyArchive = (Resolve-Path -LiteralPath '.\release\dsh-plugin-engineering-weekly-0.5.0.tgz').Path
dsh plugin --profile desktop add $weeklyArchive --registry=https://registry.npmjs.org/
~~~

**从源码开始**时，先安装依赖并运行测试。可以直接用演示脚本查看报告，演示不依赖真实科研数据。

~~~powershell
npm.cmd ci --ignore-scripts
npm.cmd test
npm.cmd run demo
~~~

| 在源码根目录执行 | 生成的演示入口 | 可以核对的结果 |
| --- | --- | --- |
| `npm.cmd run demo` | `output/acceptance-demo-run.md` | 4 条提交、3 项计划，区分失败、通过、受阻 |
| `npm.cmd run demo:mixed` | `output/mixed-demo.md` | 分词吞吐量从每秒 80 条增至 100 条，两周相同条件下提升 25% |
| `npm.cmd run demo:history` | `output/history-demo.md` | 99 元包邮边界问题连续三周未结，第四周复测通过 |

脚本会在 `output/` 新建独立的演示仓库。跨周演示会为示例仓库保存本地历史。需要自行构建安装包时运行 `npm.cmd run pack:release`，再按上面的安装步骤选择 `release/` 中的周报包。源码还可打包[编辑评审与 Git 操作约束](docs/WORKFLOW.md)，这两个插件单独安装。

## 阅读与开发源码

源码采用严格 TypeScript。看一次调用，从 [DSH 工具注册](src/index.ts) 到 [参数转换](src/presentation/tools.ts)，再看 [周报主流程](src/application/weekly.ts)。要解释 #42 为什么没结项，直接比较 [逐项验收](src/domain/acceptance.ts) 和 [计划状态](src/domain/plans.ts) 的输入。完整路径见[架构导读](docs/ARCHITECTURE.md)。

安装依赖后可在根目录逐项检查：

~~~powershell
npm.cmd run typecheck
npm.cmd run lint
npm.cmd run format:check
npm.cmd test
npm.cmd run pack:release
~~~

`npm.cmd run build` 将 `src/` 编译为 `dist/` 下的 JavaScript 和类型声明。测试、演示及打包命令都会先构建。需要统一格式时执行 `npm.cmd run format`。程序调用保留 `dsh-plugin-engineering-weekly/report` 入口，可按项目[替换语言适配器或实验规则](docs/EXTENDING.md)。

## 每周如何使用

### 1. 确定统计范围

`engineering_weekly_report` 返回结构化结果和 Markdown 草稿。前三个参数必填。

| 参数 | 用法 |
| --- | --- |
| `repository` | 本地 Git 工作区绝对路径，也可指定仓库内子目录。一次分析一个仓库。 |
| `start_date`、`end_date` | `YYYY-MM-DD`，按北京时间计算，含起止日，共 1 至 7 天。 |
| `git_ref` | 本地分支、标签或提交号。默认 `HEAD`，不切换分支、不拉取远端。 |
| `previous_report` | 上周周报路径，读取「下周计划」列表。 |
| `notes_file`、`notes` | 本周笔记文件路径和对话中的笔记文本，可同时提供。 |
| `experiment_files` | 额外的本地指标文件路径数组，最多 8 个文件，每个不超过 64 KiB。 |
| `memory_mode` | `preview` 读取历史但不保存，`auto` 读取并保存，`off` 跳过历史读写。默认 `auto`。 |

周报与笔记使用 UTF-8 Markdown 或 TXT。相对路径从目标 Git 仓库根目录计算。插件按提交者时间筛选指定引用可达的非合并提交，从标题和 `Refs:`、`Fixes:`、`Closes:` 等尾注提取工单号。一条提交可以拆成多项候选工作，多张工单共用的提交会单列。未提交的联调进度可以写进笔记。

### 2. 用计划和记录判断完成情况

上周周报用 `## 下周计划` 和列表，插件按顺序分配 `P1`、`P2` 等编号。工单号也可以用 `PROJ-42` 这样的格式。

~~~markdown
## 下周计划

- #81 分词服务
  - 验收 speed：固定语料下每秒至少处理 90 条
- #82 补充边界测试
~~~

本周笔记可以直接写在对话里。下例假设负责人已确认 `tokenize@r2` 这轮实验适用于 `#81` 的速度验收。

~~~text
绑定实验 #81/speed：tokenize@r2
进行中 P2：已补充空字符串样例，换行样例仍待核对。
~~~

绑定格式为 `绑定实验 计划编号/验收项：场景@批次`。同一工单有多个同名验收项时用 `P1/speed` 消除歧义。也可以按[验收笔记样例](examples/acceptance-notes.md)逐行填写「验收通过」「验收失败」「验收受阻」。没有单独验收项的计划可用「完成 P1」「进行中 P2」「受阻 P3」加冒号和说明更新。

只有相关提交时，计划仍待确认。设有验收项时，须全部通过且没有明确的未完成状态才能结项。缺失记录和相互矛盾的记录会分别标出。下周默认带入最近一期未结计划及其标准，重新核对当期证据。显式提供的上周计划优先。

### 3. 读懂实验和代码分析

- **实验数据**来自本期 Git 变更中的 `weekly-experiments.csv`、`weekly-experiments.json`、`weekly-experiments.jsonl` 或逐行 JSON 的 `weekly-experiments.log`。插件也能核对特定格式的 `verification.json` 消息交付汇总和场景明细。跨周比较要求场景、指标、单位、范围和实验条件一致，且范围和条件均须填写。数据格式见 [CSV 样例](examples/weekly-experiments.csv)和[接入指南](docs/EXTENDING.md)。
- **代码分析的深度取决于语言。** JavaScript、TypeScript、Python、Go 支持函数变更分析、静态依赖推断及复测推荐。Java、C、C++、C#、Ruby、Rust 支持函数或方法识别。其他格式保留文件级变更，仍可核对实验与计划。动态调用、跨服务请求和生成代码可能遗漏。
- **结论限于已有资料。** 插件不运行项目的构建、测试或实验。复测建议不能证明实际覆盖率。归档实验文件的 Git 提交与实验实际测试的版本分开记录，缺失被测版本时应在汇报中说明。

### 4. 保存后再追问

确认资料齐全后，用相同的输入将 `memory_mode` 改为 `auto` 再生成一次。插件按仓库根目录和 Git 引用在本机保存 JSON 快照，默认目录为 `~/.dsh-engineering`，可通过 `DSH_ENGINEERING_HOME` 指定。DSH 会把周报内容提供给对话模型，包括提交标题、文件名、函数名、实验摘要、计划和笔记。

普通笔记列表最多显示 40 条，全部解析出的笔记都参与验收和归档。`auto` 模式下，同一周期再次生成会更新原快照。没有提供新计划或笔记时可复用已存笔记。重新传入计划或笔记时，请同时提供完整的本期记录。额外指定的本地实验文件也需要再次传入。

`engineering_weekly_evidence` 只检索已归档的实验、计划、笔记和提交。传入相同的 `repository` 和 `git_ref`、截止日期 `as_of` 和单个关键词 `query`。只查截止日及之前已结束的周期，最多返回 20 条匹配结果。例如在完成分词演示后，可以查询 `tokenize@`。

笔记还可以保留有依据的工程事实。关闭问题时沿用原编号，便于跨周追踪。

~~~text
设计决策 #42：两类订单共享包邮规则，避免门槛不一致。
未解决 BUG-42：普通订单刚好 99 元仍收运费。
已解决 BUG-42：复测 98.99、99 和 99.01 元三组样例通过。
已审查 abc1234：已完成同行复核，仍需验收。
历史缺陷 abc1234：包邮条件遗漏相等边界。
AI修改 ShippingService.ts：DSH 协助补充边界判断。
~~~

以上为格式示例。设计理由、修改归属和缺陷原因由项目成员据实提供。项目各版的需求、演示和验证记录见[开发记录](docs/DEVELOPMENT-LOG.md)。
