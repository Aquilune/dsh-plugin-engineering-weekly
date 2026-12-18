import { offset } from './period.js'
import type { Period, Snapshot, HistoryTimeline } from './models.js'
import { WeeklyError, ensureActive } from '../shared/errors.js'

// 从新到旧选择不重叠的周期，先筛选再加载，避免读取未来或被覆盖的快照。
export async function selectHistory(
  periods: Period[],
  read: (period: Period) => Promise<Snapshot>,
  period: Period,
  warnings: string[],
  signal?: AbortSignal,
  priorOnly = false,
): Promise<HistoryTimeline> {
  const prior: Snapshot[] = []
  let same: Snapshot | undefined
  let boundary = period.start
  const sorted = [...periods].sort(
    (a, b) => b.start.localeCompare(a.start) || b.end.localeCompare(a.end),
  )
  for (const candidate of sorted) {
    ensureActive(signal)
    const exact = candidate.start === period.start && candidate.end === period.end
    if ((priorOnly || !exact) && candidate.end >= boundary) continue
    try {
      const data = await read(candidate)
      if (exact) same = data
      else {
        prior.push(data)
        boundary = candidate.start
      }
    } catch (cause) {
      ensureActive(signal)
      if (exact)
        throw new WeeklyError('MEMORY_FAILED', '本期记忆损坏，已停止覆盖。可用 memory_mode=off 预览。', {
          cause,
        })
      warnings.push('已跳过不可读的记忆：' + candidate.start + '_' + candidate.end + '.json')
    }
  }
  prior.reverse()
  return { prior, same, reviews: [], recent: prior.filter(s => s.start >= offset(period.end, -27)) }
}
