import { buildWeeklyReport } from './application/weekly.js'
import { renderMarkdown } from './presentation/markdown.js'
export { WeeklyError } from './shared/errors.js'
// 仅公开接口沿用 v0.4 的字符串轨迹。领域层和 Markdown 渲染器始终使用结构化节点。
function mapTimeline(report, convert) {
  const tasks = report.briefing.tasks.map(task => ({ ...task, timeline: task.timeline.map(convert) }))
  return { ...report, briefing: { ...report.briefing, tasks } }
}
export async function collectWeeklyProgress(options) {
  const report = await buildWeeklyReport(options)
  return mapTimeline(report, step => step.date + ' ' + step.status + '/' + step.acceptanceStatus)
}
export function renderWeeklyMarkdown(report) {
  return renderMarkdown(
    mapTimeline(report, step => {
      const [date, pair] = step.split(' ')
      const [status, acceptanceStatus] = pair.split('/')
      return { date, status, acceptanceStatus }
    }),
  )
}
