import type { ParameterSchemaSpec, ValueSchemaSpec } from '@deepseek-ai/dsh-tools'
import {
  outcomes,
  planStates,
  acceptanceStates,
  categories as categoryNames,
  memoryModes,
} from '../domain/models.js'

// 这些函数构造 DSH 的字段描述。展开运算符创建新对象，
// 所以 required(string) 不会把其他共用 string 的可选字段也改成必填。
const required = <const T extends ValueSchemaSpec>(schema: T) => ({ ...schema, required: true }) as const
const string = { type: 'string' } as const
const integer = { type: 'integer' } as const
const array = <const T extends ValueSchemaSpec>(items: T) => ({ type: 'array', items }) as const
const object = <const T extends ParameterSchemaSpec>(properties: T) =>
  ({ type: 'object', additionalProperties: false, properties }) as const
// 验收证据保留“来源 + 原文行号”，读者可以回到原始笔记核对。
const location = { source: required(string), line: required(integer) }
const record = object({ ...location, text: required(string) })
const categories = { ...string, enum: categoryNames } as const
/**
 * 工具返回值的结构契约。增减业务字段时，应同时核对这里和 Markdown 渲染器。
 * commits 是原始提交，workItems 按工单聚合，plans 来自上期计划，三者不是一一对应。
 * 例如一个提交可关联两个计划，而某个计划也可能只靠本周人工验收记录推进。
 */
export const outputSchema = object({
  languages: required(
    array(
      object({
        name: required(string),
        files: required(integer),
        level: required({ ...string, enum: ['files', 'functions', 'imports'] }),
      }),
    ),
  ),
  impacts: required(
    array(
      object({
        file: required(string),
        modules: required(array(string)),
        tests: required(array(string)),
      }),
    ),
  ),
  tasks: required(
    array(
      object({
        title: required(string),
        category: required(categories),
        tickets: required(array(string)),
        planIds: required(array(string)),
        commitIds: required(array(string)),
        runCandidates: required(array(string)),
      }),
    ),
  ),
  experiments: required(
    array(
      object({
        ...location,
        scenario: required(string),
        runId: required(string),
        scope: required(string),
        startedAt: required(string),
        revision: required(string),
        origin: required(string),
        detail: required(string),
        status: required({ ...string, enum: outcomes }),
        reason: required(string),
        metric: string,
        unit: string,
        op: string,
        threshold: { type: 'number' },
        value: { type: 'number' },
        conditions: string,
        comparison: string,
      }),
    ),
  ),
  memoryMode: required({ ...string, enum: memoryModes }),
  modifiedFiles: required(array(string)),
  changedFunctions: required(array(string)),
  affectedModules: required(array(string)),
  missingTests: required(array(string)),
  changes: required(array(object({ commit: required(string), files: required(array(string)) }))),
  briefing: required(
    object({
      reviews: required(array(string)),
      tasks: required(
        array(
          object({
            title: required(string),
            openWeeks: required(integer),
            timeline: required(array(string)),
          }),
        ),
      ),
      facts: required(
        array(
          object({
            kind: required(string),
            key: required(string),
            text: required(string),
            date: required(string),
            ...location,
          }),
        ),
      ),
      alerts: required(array(string)),
      questions: required(array(string)),
      summary: required(array(string)),
    }),
  ),
  repository: required(string),
  gitRef: required(string),
  revision: required(string),
  period: required(
    object({ start: required(string), end: required(string), timeZone: required(string) }),
  ),
  commits: required(
    array(
      object({
        id: required(string),
        committedAt: required(string),
        subject: required(string),
        category: required(categories),
        tickets: required(array(string)),
      }),
    ),
  ),
  workItems: required(
    array(
      object({
        id: required(string),
        commitIds: required(array(string)),
        categories: required(array(categories)),
        planIds: required(array(string)),
      }),
    ),
  ),
  plans: required(
    array(
      object({
        id: required(string),
        title: required(string),
        ...location,
        tickets: required(array(string)),
        status: required({
          type: 'string',
          enum: planStates,
        }),
        acceptanceStatus: required({
          type: 'string',
          enum: acceptanceStates,
        }),
        criteria: required(
          array(
            object({
              id: required(string),
              title: required(string),
              ...location,
              status: required({ type: 'string', enum: outcomes }),
              evidence: required(
                array(
                  object({
                    ...location,
                    text: required(string),
                    outcome: required({ type: 'string', enum: outcomes }),
                  }),
                ),
              ),
            }),
          ),
        ),
        noteEvidence: required(array(record)),
        relatedCommits: required(array(string)),
      }),
    ),
  ),
  notes: required(array(record)),
  warnings: required(array(string)),
})

export const weeklyParameters = {
  experiment_files: {
    ...array(string),
    description:
      '用户指定的额外本地指标文件，最多 8 份 UTF-8 JSON、CSV、JSONL 或逐行 JSON 日志，每份最多 64 KiB。字段 case、run_id、started_at（含时区）、metric、value、unit、op、threshold，可加 conditions、scope、revision。用户确认某批次用于验收时，在 notes 写“绑定实验 P1/load：场景@批次”。禁止自行绑定。',
  },
  memory_mode: {
    ...string,
    enum: memoryModes,
    description:
      'auto 自动读取和保存；preview 读取不保存；off 不读写记忆。同周期重新提供笔记会替换本期笔记，需给出完整记录。笔记可写“设计决策 #42：原因”“未解决 BUG-1：描述”“已解决 BUG-1：证据”“历史缺陷 提交号：原因”“AI修改 文件名：依据”“已审查 提交号：结论”。',
  },
  repository: required({
    ...string,
    description: '用户确认的本地 Git 工作区绝对路径，可指定仓库内的子目录。',
  }),
  start_date: required({
    ...string,
    description: '起始日期 YYYY-MM-DD，北京时间。根据用户指定的周期填写。',
  }),
  end_date: required({
    ...string,
    description: '结束日期 YYYY-MM-DD，北京时间。包含起止日期，连续 1 至 7 天。',
  }),
  git_ref: {
    ...string,
    description: '用户指定的本地 Git 分支、标签或提交号，默认 HEAD。不会自动切换或获取远端分支。',
  },
  previous_report: {
    ...string,
    description:
      '上周已有周报的 UTF-8 Markdown/TXT 路径，绝对路径或相对 Git 根目录。使用 Markdown 的“## 下周计划”标题及列表，可在计划条目下面写子项“验收 csv-header：列名符合约定”。没有时省略。',
  },
  notes_file: {
    ...string,
    description: '用户指定的本周 UTF-8 Markdown/TXT 笔记路径，绝对路径或相对 Git 根目录。没有时省略。',
  },
  notes: {
    ...string,
    description:
      '用户在对话中提供的进展、测试结果或阻塞，保留原意。状态可用“完成 P1：说明”“进行中 P2：说明”“受阻 P3：说明”。明确对应验收项时可用“验收通过 #42/csv-header：证据”“验收失败 P2/empty：证据”或“验收受阻 P3/load：原因”。计划编号按上周顺序，工单和验收项必须来自上周计划。不要推测状态或生成用户未提供的证据。',
  },
}
export const lookupParameters = {
  repository: required({ ...string, description: '本地 Git 仓库绝对路径' }),
  git_ref: { ...string, description: '保存周报时的分支，默认 HEAD' },
  as_of: required({ ...string, description: '检索截至该日已经结束的周期，YYYY-MM-DD' }),
  query: required({ ...string, description: '一个关键词，如网关、#42、实验批次号或提交号' }),
}
export const lookupSchema = object({
  hits: required(
    array(
      object({
        date: required(string),
        kind: required(string),
        description: required(string),
        source: required(string),
      }),
    ),
  ),
  warnings: required(array(string)),
})
