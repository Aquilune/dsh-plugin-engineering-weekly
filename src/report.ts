import { argumentError } from './shared/errors.js'
import { planStates, acceptanceStates } from './domain/models.js'
import type { WeeklyOptions } from './application/contracts.js'
import type { Report, TimelineEntry } from './domain/models.js'
import { buildWeeklyReport } from './application/weekly.js'
import { renderMarkdown } from './presentation/markdown.js'

export { metricResult, deliveryResult } from './domain/experiments.js'
export type { WeeklyOptions, LanguageAdapter, ExperimentStrategies } from './application/contracts.js'
export type { Report } from './domain/models.js'
export { WeeklyError } from './shared/errors.js'
// 仅公开接口沿用 v0.4 的字符串轨迹。领域层和 Markdown 渲染器始终使用结构化节点。
function mapTimeline<A, B>(report: Report<A>, convert: (entry: A) => B): Report<B> {
  const tasks = report.briefing.tasks.map(task => ({ ...task, timeline: task.timeline.map(convert) }))
  return { ...report, briefing: { ...report.briefing, tasks } }
}
export async function collectWeeklyProgress(options: WeeklyOptions): Promise<Report<string>> {
  const report = await buildWeeklyReport(options)
  return mapTimeline(report, step => step.date + ' ' + step.status + '/' + step.acceptanceStatus)
}
export function renderWeeklyMarkdown(report: Report<string>) {
  return renderMarkdown(
    mapTimeline(report, (step): TimelineEntry => {
      const [date, pair] = step.split(' ')
      const [state, check] = (pair ?? '').split('/')
      const status = planStates.find(s => s === state)
      const acceptanceStatus = acceptanceStates.find(s => s === check)
      if (!status || !acceptanceStatus) throw argumentError('无效的任务轨迹：' + step)
      return { date, status, acceptanceStatus }
    }),
  )
}
