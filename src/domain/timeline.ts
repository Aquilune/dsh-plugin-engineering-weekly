import { offset } from './period.js'
import type { Snapshot, PlanDefinition, TimelineEntry } from './models.js'

// P1 会因重排而改变。仅在两期都唯一时按单工单号追踪改名，其他情况按完整标题。
const byTitle = (plan: PlanDefinition) => plan.title.normalize().trim().replace(/\s+/g, ' ')
export function samePlan(plan: PlanDefinition, other: PlanDefinition) {
  if (plan.tickets.length === 1 && other.tickets.length === 1)
    return plan.tickets[0] === other.tickets[0]
  return byTitle(plan) === byTitle(other)
}

// 跨周持续时间只计算连续的整周；找不到唯一对应项的那一期不能用于推断。
export function taskTimeline(plan: PlanDefinition, current: PlanDefinition[], records: Snapshot[]) {
  const unique = current.filter(p => samePlan(p, plan)).length === 1
  const timeline: TimelineEntry[] = []
  let count = 0,
    last
  for (const entry of records) {
    const matches = entry.plans.filter(p => samePlan(p, plan))
    // 没有记录或同名计划不唯一时，无法断定是同一个任务连续未结，因此重新计数。
    if (matches.length !== 1 || !unique) {
      count = 0
      last = undefined
      continue
    }
    const [item] = matches
    if (!last || offset(last, 1) !== entry.start) count = 0
    // 起始日加 6 天等于结束日才算完整的一周。间隔、短周期和完成都会中断连续计数。
    const full = offset(entry.start, 6) === entry.end
    count = item.status === 'done' || !full ? 0 : count + 1
    last = entry.end
    timeline.push({ date: entry.end, status: item.status, acceptanceStatus: item.acceptanceStatus })
  }
  return { timeline: timeline.slice(-12), openWeeks: count }
}
