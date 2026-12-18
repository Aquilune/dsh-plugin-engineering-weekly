import { WeeklyError } from '../shared/errors.js'
import type { Outcome, Period, Experiment } from './models.js'

export type RawRow = Record<string, unknown>
type Observation = Omit<Experiment, 'origin'>
export function asRow(value: unknown): RawRow {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as RawRow
  return {}
}
const isSequence = (a: unknown): a is number[] => Array.isArray(a) && a.every(Number.isSafeInteger)
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[\p{L}\p{N}_.-]{1,100}$/u.test(value)
const text = (value: unknown) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 240) : ''
const check = (status: Outcome, reason: string) => ({ status, reason })
const unknown = (reason: string) => check('unverified', reason)
const conflict = (reason: string) => check('conflicting', reason)

// 必须明确时区。Date.parse 会自动把 2 月 30 日滚到 3 月，所以还要检查原日历日期。
function inPeriod(at: unknown, period: Period) {
  if (
    typeof at !== 'string' ||
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(at)
  )
    return false
  const time = Date.parse(at)
  if (!Number.isFinite(time)) return false
  const day = at.slice(0, 10)
  const parsed = Date.parse(day + 'T00:00:00Z')
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== day) return false
  const local = new Date(time + 8 * 3600000).toISOString().slice(0, 10)
  return local >= period.start && local <= period.end
}

function observation(row: RawRow, source: string, line: number, scope = row.scope) {
  if (!id(row.case) || !id(row.run_id)) throw new WeeklyError('EXPERIMENT_FAILED', '场景或批次编号无效')
  return {
    scenario: row.case,
    runId: row.run_id,
    source,
    line,
    scope: text(scope),
    startedAt: text(row.started_at),
    revision: text(row.revision),
    detail: '',
    ...unknown('待核对'),
  }
}

const comparisons = new Map<string, (a: number, b: number) => boolean>([
  ['>=', (a, b) => a >= b],
  ['<=', (a, b) => a <= b],
  ['>', (a, b) => a > b],
  ['<', (a, b) => a < b],
  ['==', (a, b) => a === b],
])
function decimal(value: unknown) {
  if (typeof value === 'number') return value
  return typeof value === 'string' && /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)
    ? Number(value)
    : NaN
}

export function metricResult(row: RawRow, source: string, line: number, period: Period): Observation {
  const result = observation(row, source, line)
  const value = decimal(row.value),
    limit = decimal(row.threshold)
  const compare = typeof row.op === 'string' ? comparisons.get(row.op) : undefined
  if (!inPeriod(row.started_at, period)) return { ...result, ...unknown('时间无效或不在本报告周期内') }
  if (
    typeof row.op !== 'string' ||
    !compare ||
    !Number.isFinite(value) ||
    !Number.isFinite(limit) ||
    !text(row.metric) ||
    !text(row.unit) ||
    [row.metric, row.unit, row.conditions, row.scope].some(
      v => v != null && (typeof v !== 'string' || v.length > 240),
    )
  ) {
    return { ...result, ...unknown('缺少有效指标、单位、数值或阈值规则') }
  }
  const ok = compare(value, limit)
  const reason = text(row.metric) + ' ' + value + ' ' + text(row.unit) + '，要求 ' + row.op + ' ' + limit
  const declared = row.success
  const decision =
    declared != null && declared !== '' && declared !== ok && declared !== String(ok)
      ? conflict(reason + '，与记录的结论不符')
      : check(ok ? 'passed' : 'failed', reason)
  return {
    ...result,
    ...decision,
    metric: text(row.metric),
    unit: text(row.unit),
    value,
    op: row.op,
    threshold: limit,
    conditions: text(row.conditions),
  }
}

// 校验序号集合及独立重复计数。不可只比较长度，也不可把多个轮次的计数相加。
function sequenceProblem(values: number[], count: number, duplicates: number, label: string) {
  const unique = new Set(values)
  const missing = []
  for (let i = 1; i <= count && missing.length < 5; i++) if (!unique.has(i)) missing.push(i)
  const problems = []
  if (missing.length) problems.push('缺少序号 ' + missing.join('、'))
  if (values.some(n => n < 1 || n > count)) problems.push('存在范围外的序号')
  if (unique.size !== values.length || duplicates > 0) problems.push('存在重复消息')
  return problems.length ? label + problems.join('，') : ''
}

export function deliveryResult(
  row: RawRow,
  summary: RawRow,
  data: RawRow | undefined,
  source: string,
  detail: string,
  line: number,
  period: Period,
): Observation {
  const result = { ...observation(row, source, line, summary.test_scope), detail }
  if (!data || data.run_id !== row.run_id) return { ...result, ...unknown('明细缺失或 run_id 不匹配') }
  result.startedAt = text(data.started_at)
  result.revision = text(data.revision)
  if (!inPeriod(data.started_at, period)) return { ...result, ...unknown('时间无效或不在本报告周期内') }
  const count = data.count
  const validCount = (n: unknown): n is number =>
    typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
  const lists = [data.cloud_unique_sequences, data.ship_unique_sequences]
  if (
    !validCount(count) ||
    !count ||
    count > 100000 ||
    !lists.every(isSequence) ||
    !validCount(data.cloud_duplicates) ||
    !validCount(data.ship_duplicates) ||
    ![
      data.ship_duplicates,
      data.cloud_duplicates,
      data.shore_pubacks,
      row.shore_pubacks,
      row.ship_unique_messages,
      row.ship_duplicates_observed,
    ].every(validCount)
  ) {
    return { ...result, ...unknown('消息序号、数量或重复计数不完整') }
  }
  if (
    row.ship_unique_messages !== new Set(lists[1]).size ||
    row.ship_duplicates_observed !== data.ship_duplicates ||
    row.shore_pubacks !== data.shore_pubacks ||
    row.success !== data.success
  ) {
    return { ...result, ...conflict('汇总与同批次明细的数量或结论不一致') }
  }
  const problems = [
    sequenceProblem(lists[0], count, data.cloud_duplicates, '云端'),
    sequenceProblem(lists[1], count, data.ship_duplicates, '船端'),
  ].filter(Boolean)
  if (data.shore_pubacks !== count) problems.push('发布确认数不符')
  const counts = asRow(row.stream_counts)
  const totals = ['shore_out', 'cloud_in', 'cloud_out', 'ship_in'].map(k => counts[k])
  if (typeof data.success !== 'boolean' || !totals.every(validCount))
    return { ...result, ...unknown('缺少结论或分段计数') }
  if (totals.some(n => n !== count)) problems.push('分段计数不符')
  const stop = asRow(summary.during_stop)
  let pause = ''
  if (result.scenario.includes('pause-recovery') || stop?.run_id === row.run_id) {
    if (
      stop?.run_id !== row.run_id ||
      ![stop.cloud_in, stop.cloud_out].every(validCount) ||
      typeof stop.bypass_observed !== 'boolean'
    ) {
      return { ...result, ...unknown('缺少同批次的暂停期证据') }
    }
    if (stop.cloud_in !== count || stop.cloud_out !== 0 || stop.bypass_observed)
      problems.push('暂停期输入、输出或旁路异常')
    pause = '，暂停时云端输入 ' + stop.cloud_in + '、输出 ' + stop.cloud_out
  }
  if (problems.length)
    return { ...result, ...check(data.success ? 'conflicting' : 'failed', problems.join('，')) }
  if (!data.success) return { ...result, ...check('failed', '原记录判定失败，需检查其他验收条件') }
  return { ...result, ...check('passed', '云端和船端均收齐 1–' + count + '，重复 0 条' + pause) }
}
