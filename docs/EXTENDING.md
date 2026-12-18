# 多语言分析与实验接入

## 选用已有能力

| 目标项目 | 自动分析范围 | 复测线索 |
| --- | --- | --- |
| JavaScript、TypeScript | 函数、具名方法和部分箭头函数 | 相对导入、再导出和部分 require |
| Python | 函数、类方法 | 仓库根、src 布局及相对导入的 .py 模块 |
| Go | 函数和带接收者类型的方法 | 根 go.mod 声明的本地包、同包测试 |
| Java、C、C++、C#、Ruby、Rust | 具名函数或方法 | 保留变更文件，暂不推断依赖 |
| 其他格式 | 文件变更及提交 | 可以独立使用实验与计划验收 |

语言按扩展名选择。头文件 .h 默认按 C 解析。动态导入、生成代码、嵌套 Go 模块和跨服务调用可能遗漏。Go 的包级关联可能多列候选。同一文件同名重载拼接比较，改动格式也可能算一次函数变更。推荐复测文件不代表测试已执行。

## 通用实验

将 [CSV 样例](../examples/weekly-experiments.csv) 作为本周变更提交到仓库任意目录，或把路径通过 `experiment_files` 数组传给工具。只有明确需要时才提供本地路径。默认发现本期有变动的 `weekly-experiments.csv`、`.json`、`.jsonl`、`.log`。JSON 接受单个对象、对象数组或带 experiments 数组的对象。JSONL 和 log 每行一个 JSON 对象。

~~~json
{"case":"tokenize","run_id":"r2","started_at":"2026-12-15T12:00:00+08:00","metric":"吞吐量","unit":"条/秒","value":100,"op":">=","threshold":90,"conditions":"4 核, 1K 语料","scope":"分词接口","revision":"demo-2"}
~~~

- 每个 case 和 run_id 组合表示一个指标的一轮实验。多个指标可分别命名为 tokenize-speed 和 tokenize-latency。名称可用字母、数字、下划线、点和短横线。
- 时间戳需带时区。插件换算为北京时间，过期或缺失时标为待核对。记录序号在 JSON 中从 1 开始，CSV 和逐行日志保留行号。
- 数值比较支持 `>=`、`<=`、`>`、`<`、`==`。可提供布尔字段 success，与核算相反时为冲突。op 和 threshold 由实验提供者声明，绑定前应确认与计划一致。插件不会把自然语言标准自动翻译为阈值。
- conditions 填写可复现实验的配置标识或条件字符串，包含负载、数据集、环境和窗口。只有场景、指标、单位、非空范围、非空条件都一致，才与最近一次可比的历史观测比较。基线为零时只列原值。比较依赖填写的条件，不会自动核查实验设备。
- revision 用来描述被测版本。缺省时显示未注明。Git 快照仅说明文件归档位置。显式提供的本地文件不受 Git 版本约束，同期重跑时需再次提供。
- 额外文件最多 8 份，每份 64 KiB。Git 自动发现最多 12 份汇总或指标文件，单个 blob 上限 192 KiB。合计最多读取 60 条实验候选，达到上限会提示。实验格式解析失败会在报告中说明，显式传入的不可读文件会报错。

### 计划绑定

假设上周计划为

~~~markdown
## 下周计划

- #81 分词服务
  - 验收 speed：每秒至少 90 条
~~~

在本周笔记中填入 `绑定实验 #81/speed：tokenize@r2`。同一工单有多个同名验收项时可指定 `P1/speed`。同一项同时出现通过和失败记录时保留冲突。缺少绑定的批次时不能用另一条通过记录代替。无绑定的实验只作为独立观测展示。计划有其他未达标条件时不会自动结项。

### 交付实验

另一种适配器读取含 cases 的 verification.json 和同目录的各场景明细。以汇总的 case 找到同名 JSON，用 run_id 对齐，检查时间、发布确认、分段计数、云端和船端的序号全集与重复数。暂停恢复还要核对同批次的 during_stop。保留 test_scope 和实际文件路径以便追查。此适配器按资料结构识别，项目名和语言均不参与选择。

## 接入新的解析器

在 [语言注册表](../src/infrastructure/languages/registry.ts) 增加描述项，或从自己的 JS 调用方为单次报告传入适配器。以下是教学语言的最小样例，每行声明一条规则。

~~~js
import { collectWeeklyProgress } from 'dsh-plugin-engineering-weekly/report'
const lab = {
  name: 'Lab',
  extensions: ['lab'],
  parse(file, source) {
    const functions = new Map()
    for (const line of source.split(/\r?\n/)) {
      const match = /^rule\s+(\w+)/.exec(line)
      if (match) functions.set(match[1], line)
    }
    return { functions, imports: new Set() }
  }
}
const report = await collectWeeklyProgress({
  repository: process.cwd(), start: '2026-12-07', end: '2026-12-13',
  memoryMode: 'preview', languageAdapters: [lab]
})
console.log(report.changedFunctions)
~~~

真实语言建议使用语法树。若导入语义不同，在 [依赖图](../src/infrastructure/languages/dependencies.ts) 为新语言族增加解析规则，再声明 graph。扩展名重复会报错。桌面版使用随包内置的适配器，不会自动加载被分析仓库中的脚本。新增实验格式则在 [实验收集流程](../src/application/experiments.ts) 接入读取器，将结果传入 [实验判定](../src/domain/experiments.ts) 的领域规则，复用计划、历史和报告模块。

## 单次报告采用项目自己的验收规则

以下代码在调用插件的 Node.js 程序中运行。假设当前 Git 仓库有一份 `extra.json`，含场景 `s`、指标 `rate`、单位 `qps`、比较符 `>=` 和数值型阈值。实验室约定该场景最低为 20 qps，原始门槛更高时仍以原值为准。

~~~js
import { collectWeeklyProgress, metricResult } from 'dsh-plugin-engineering-weekly/report'

const report = await collectWeeklyProgress({
  repository: process.cwd(),
  start: '2026-12-07', end: '2026-12-13',
  memoryMode: 'preview',
  experimentFiles: ['extra.json'],
  experimentStrategies: {
    metric(row, source, line, period) {
      const target = row.case === 's' && row.metric === 'rate' &&
        row.unit === 'qps' && row.op === '>=' && typeof row.threshold === 'number'
      const input = target ? { ...row, threshold: Math.max(20, row.threshold) } : row
      return metricResult(input, source, line, period)
    }
  }
})
console.log(report.experiments)
~~~

这里复用原有的时间、批次与数值校验。`metric` 处理通用指标，`delivery` 处理消息交付；只覆盖前者时后者照常生效。若源文件声明的 `success` 和复核结果相反，仍报告冲突。规则只影响本次调用；已有归档不会自动重算。DSH 对话参数不接受函数。对照[集成测试](../test/integration/weekly.test.js)的 `strict` 用例，观察 15 qps 如何从达标变成失败，以及绑定该实验的计划为何转为待确认。

## 替换历史存储

这是源码级扩展点。实现 [MemoryRepository](../src/application/contracts.ts) 的 `load` 与 `save`，将返回该实例的异步工厂作为第二个参数传给 `buildWeeklyReport` 和 `lookupEvidence`。默认 [JSON 仓储](../src/infrastructure/memory/history.ts) 按项目和引用分区；测试时可按同一分区复用一个 [内存仓储](../src/infrastructure/memory/in-memory.ts)。两者都复用 [selectHistory](../src/domain/history.ts)，避免截止日和重叠周期处理出现差异。新实现应通过[仓储合约测试](../test/integration/memory.test.js)中相同的读写场景。

## 组会追问

`engineering_weekly_evidence` 需要 repository、query、as_of，可传 git_ref。按非重叠周报的结束日筛选，关键词匹配已保存的实验、计划、笔记、提交和来源，最多返回 20 条。预览及关闭记忆时的新结果不会进入历史。历史命中不能证明当前版本通过。
