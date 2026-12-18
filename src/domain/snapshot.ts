import type { PlanDefinition, HistoryTimeline, ReportData, Snapshot } from './models.js'

// 跨周只带入计划定义、来源和验收标准。故意移除 status 与旧证据，由本期笔记重新判定。
function stripPlan({ title, tickets, source, line, criteria }: PlanDefinition): PlanDefinition {
  return {
    title,
    tickets,
    source,
    line,
    criteria: criteria.map(({ id, title, source, line }) => ({ id, title, source, line })),
  }
}

// 同一期重跑要保留当期所有计划，包括已完成项；跨周时只继承最近一期未完成项。
export function carriedPlans(history: HistoryTimeline) {
  const plans = history.same?.plans ?? history.prior.at(-1)?.plans.filter(p => p.status !== 'done')
  return plans?.map(stripPlan)
}

// 例：“未解决 BUG-42：99 元仍收运费”。三个捕获组是类别、关联键和说明。
// 普通笔记仍会保留，但只有符合格式的行会成为可跨期追踪的事件。
const fact = /^(?:[-*+]\s+)?(设计决策|未解决|已解决|历史缺陷|AI修改|已审查)\s+(\S+?)\s*[:：]\s*(.+)$/
/**
 * 从完整周报提取 v2 快照。保留实验结论和定位信息，不保存源码和原始日志。
 * 同一期多个 fix 提交改了同一文件，也只在 fixes 中出现一次。
 */
export function currentRecord(report: ReportData): Snapshot {
  const { period, notes, plans, commits, changes } = report
  const events = notes.flatMap(({ text, source, line }) => {
    const match = fact.exec(text)
    return match
      ? [{ kind: match[1], key: match[2], text: match[3], date: period.end, source, line }]
      : []
  })
  const fixes = new Set(report.tasks.filter(c => c.category === 'fix').flatMap(c => c.commitIds))
  return {
    version: 2,
    ...period,
    revision: report.revision,
    experiments: report.experiments.map(value => {
      const record = { ...value }
      delete record.comparison
      return record
    }),
    commits: commits.map(({ id, category, subject }) => ({ id, category, subject })),
    plans: plans.map(p => ({
      ...stripPlan(p),
      status: p.status,
      acceptanceStatus: p.acceptanceStatus,
      files: [
        ...new Set(changes.filter(c => p.relatedCommits.includes(c.commit)).flatMap(c => c.files)),
      ],
      outcomes: p.criteria.map(c => ({ id: c.id, status: c.status })),
    })),
    events,
    notes,
    fixes: [...new Set(changes.filter(c => fixes.has(c.commit)).flatMap(c => c.files))],
    modifiedFiles: report.modifiedFiles,
  }
}
