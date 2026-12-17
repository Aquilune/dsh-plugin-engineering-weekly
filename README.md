# 科研周报 · 软件工程

独立的 DeepSeek Harness（DSH）插件。按工单整理新增功能、修复和测试相关提交，结合上周计划与本周记录核对验收进度，生成周报草稿和组会待讨论事项。

## 0.4.0 快速体验

运行 `npm.cmd run demo:mixed`，打开 `output/mixed-demo.md`。示例把 Python 分词服务、Java 客户端、TypeScript 和 Rust 放在同一仓库。首周实验每秒处理 80 条，未达到 90 条的目标。次周在相同条件下达到每秒 100 条。可以从周报追到测量文件，再用 `engineering_weekly_evidence` 查询归档。

直接试一个自己的项目时，可以发送下面这段话，按需替换日期。

> 调用 engineering_weekly_report，按当前 Git 仓库绝对路径预览 2026-12-07 至 2026-12-13 的周报，使用 memory_mode=preview。拆开同一次提交中的不同工作，按语言列出变更、影响模块和复测候选。列出每轮实验的批次、范围与依据。缺少被测版本时明确说明。

插件内置十种语言的函数分析，其他文件也保留在 Git 变更列表。依赖推断覆盖 JS/TS、Python 和 Go。规则、示例和接入新语言的方法见[多语言与实验接入](docs/EXTENDING.md)。

## 任务记忆与跨周演示

运行 `npm.cmd run demo:history`，打开 `output/history-demo.md`。示例用四周合成订单项目展示：普通订单刚好 99 元的边界错误 → 调整后仍失败 → 等待确认 → 复测通过。第四周仅修改 ShippingService.ts，报告定位 isFreeShipping、直接依赖 NormalOrder.ts 和间接依赖 MemberOrder.ts。没有同期关联测试变更时提示人工核对。

默认按 Git 根目录与引用在本机 `~/.dsh-engineering` 保存周报摘要、笔记和计划，目录可用环境变量 DSH_ENGINEERING_HOME 指定。只预览请传 `memory_mode: preview`；完全跳过周报记忆传 `memory_mode: off`。同周期不传新资料可复用已存笔记，传入新笔记或上周计划会重建本期记录，请给出完整资料。下一周期没有明确计划时，自动带入上一期未结任务。显式上周计划优先。旧证据只作历史，不能替代新一轮验收。

笔记中可按行记录以下事实，相同类别和编号以最新记录为准。问题关闭请用同一个编号。具体修改归属、导致缺陷的提交、人工评审结论均须提供真实依据。

~~~text
设计决策 #42：两类订单共享规则，避免门槛不一致
未解决 BUG-42：99 元仍收运费
已解决 BUG-42：手动核对边界样例通过
已审查 abc1234：完成同行复核，仍需验收
历史缺陷 abc1234：包邮条件遗漏相等边界
AI修改 ShippingService.ts：DSH 协助补充边界判断
~~~

查看[架构与开发模式](docs/ARCHITECTURE.md)、[需求、演示与协作记录](docs/DEVELOPMENT-LOG.md)、[独立评审和 Git 约束组件](docs/WORKFLOW.md)。自动评审和 Git 管理是两个独立安装包。

## 在 DSH 里使用

工具名称为 `engineering_weekly_report`。第一轮只需提供 Git 项目目录和日期。下面用本工作区的 `lab` 历史记录演示：

> 请调用 engineering_weekly_report，读取 Git 项目 C:\Users\aquilune\Desktop\高级软开文件\lab 的 2026-10-26 至 2026-11-01 周进展，分别列出新增功能、解决的问题、重构和其他变更。保留提交号，最后给我一份软件工程周报草稿。

日常汇报时，可在同一条消息加上「上周周报在 `reports/last-week.md`，本周笔记在 `reports/notes.md`」。相对路径以 Git 根目录为准，也支持明确给出的绝对路径。笔记可直接写在对话里，适合补充 Git 记录里没有的测试结果、联调进展和阻塞原因。

## 对照上周计划

在上周周报里用 Markdown 标题 `## 下周计划` 和列表。插件按列表顺序给计划编号 `P1`、`P2` 等。工单号如 `#42` 或 `PROJ-42` 可以把计划和提交对应起来。只有相关提交时，插件会列出提交号并保留「待确认」。也可以用明确的笔记更新状态，例如：

```text
完成 P1：已用两份样例核对导出结果。
进行中 P2：校验逻辑已提交，正在补回归用例。
受阻 P3：测试环境的数据库暂不可用。
```

草稿自动带入尚未确认完成的计划。定稿后可把这份 Markdown 作为下周输入。格式示例见 [上周周报](examples/previous-week.md) 和 [本周记录](examples/current-notes.md)。

## 核对验收进度

对有明确交付标准的工作，在计划条目下面嵌套验收项。每项用一个简短的英文或数字编号，同一计划内不重复。

```markdown
## 下周计划

- #42 增加 CSV 导出
  - 验收 columns：导出列名与约定一致
  - 验收 empty：没有数据时仍可下载表头
```

本周笔记可引用工单编号，也可引用计划顺序编号。例如：

```text
验收通过 #42/columns：对照三份样例，列名和字段顺序一致。
验收失败 #42/empty：空数据下载返回 500。
验收受阻 P3/load：测试库连不上，未运行并发测试。
```

为计划声明验收项后，只有各项都有明确的通过记录，且没有明确的未完成状态，才标为完成。没有证据的事项标为待验证，互相矛盾的记录列为证据冲突。同一个工单的多个计划使用相同验收编号时，改用 `P1` 等计划编号明确归属。也可在笔记中写 `绑定实验 P1/load：tokenize@r2`，把一轮实验用于指定验收项。未结项和验收标准带入下周，本周验收结果保留在当前周报供追溯。

可以运行 `npm.cmd run demo`，生成一套演示 Git 记录、周报预览和可在 DSH 发送的试用消息。演示输入见 [验收计划](examples/acceptance-plan.md) 和 [验收记录](examples/acceptance-notes.md)。

在源码目录中，`docs/DEVELOPMENT-LOG.md` 按迭代记录需求、演示结果和智能体协作经验。运行演示后可在 `output/acceptance-demo-run.md` 查看本次输入和试用消息。

## 取材范围

- 一次汇报一个 Git 工作区。默认检查当前 `HEAD` 可达的非合并提交，按 Git 提交者时间和北京时间取 1 至 7 天，包含起止日期。可用 `git_ref` 指定本地分支、标签或提交。
- 按提交标题分类，识别 `feat:`、`fix:` 等常见约定和部分中文前缀。未识别项保留在「其他提交」。相同标题在草稿里合并展示并保留提交号。代码变更不等于已上线，测试提交也不代表测试已通过。
- 从提交标题、`Refs:`、`Fixes:` 和 `Closes:` 等指定 Git 尾注提取工单号。单独列出涉及多个工单的提交，保留用于核对的提交号。
- 工具读取本地 Git 历史、变更源码、指定的周报与实验材料，不执行项目的测试或构建。DSH 将报告中的提交标题、文件名、函数名、实验摘要、历史摘要、计划和笔记提供给对话模型。未提交的工作可添加到笔记。近四周汇总只覆盖已有报告。静态依赖线索不等于运行时影响，测试提示不是覆盖率。

## 安装与验证

需要 Git 和 DSH。来自源码时，在此目录运行：

```powershell
npm.cmd ci --ignore-scripts
npm.cmd test
New-Item -ItemType Directory -Force release | Out-Null
npm.cmd run pack:release
$weeklyArchive = (Resolve-Path -LiteralPath '.\release\dsh-plugin-engineering-weekly-0.4.0.tgz').Path
dsh plugin --profile desktop add $weeklyArchive --registry=https://registry.npmjs.org/
```

已有安装包可从定义 `$weeklyArchive` 的一行开始，路径指向实际的 `.tgz` 文件。安装后在桌面插件页按提示刷新或重新加载，再开启新对话。使用 `dsh web` 时选择 `--profile web`。
