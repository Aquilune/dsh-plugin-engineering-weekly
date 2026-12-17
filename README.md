# 科研周报 · 软件工程

独立的 DeepSeek Harness（DSH）插件。汇报软件工程项目每周推进了什么：新增功能、解决的问题、重构、测试和文档变更。把上周计划和本周记录一起交给它，还能整理完成情况、卡点和待确认事项。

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

## 取材范围

- 一次汇报一个 Git 工作区。默认检查当前 `HEAD` 可达的非合并提交，按 Git 提交者时间和北京时间取 1 至 7 天，包含起止日期。可用 `git_ref` 指定本地分支、标签或提交。
- 按提交标题分类，识别 `feat:`、`fix:` 等常见约定和部分中文前缀。未识别项保留在「其他提交」。相同标题在草稿里合并展示并保留提交号。代码变更不等于已上线，测试提交也不代表测试已通过。
- 工具读取 Git 元数据和明确给出的 UTF-8 Markdown/TXT 文件，不执行项目的测试或构建。DSH 将提取的提交标题、计划和笔记提供给对话模型。未提交的工作可添加到笔记。

## 安装与验证

需要 Git 和 DSH。来自源码时，在此目录运行：

```powershell
npm.cmd ci --ignore-scripts
npm.cmd test
New-Item -ItemType Directory -Force release | Out-Null
npm.cmd run pack:release
$weeklyArchive = (Resolve-Path -LiteralPath '.\release\dsh-plugin-engineering-weekly-0.1.0.tgz').Path
dsh plugin --profile desktop add $weeklyArchive --registry=https://registry.npmjs.org/
```

已有安装包可从定义 `$weeklyArchive` 的一行开始，路径指向实际的 `.tgz` 文件。安装后在桌面插件页按提示刷新或重新加载，再开启新对话。使用 `dsh web` 时选择 `--profile web`。
