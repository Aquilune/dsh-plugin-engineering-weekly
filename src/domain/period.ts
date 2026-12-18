import { argumentError } from '../shared/errors.js'

/**
 * 这里只计算两个日历日期相差几天，所以统一使用 UTC 零点；查询 Git 时才拼接北京时间。
 * 例如周一到周日相差 6 天，按首尾都包含的口径正好是 7 天。
 */
export function readPeriod(start: string, end: string) {
  function isoDay(value: string) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
      throw argumentError('日期格式为 YYYY-MM-DD。')
    // 格式正确不一定是有效日期。转回字符串比对，可以识别被自动滚到三月的 2 月 30 日。
    const day = new Date(value + 'T00:00:00Z')
    if (value < '1970-01-01' || !Number.isFinite(+day) || day.toISOString().slice(0, 10) !== value) {
      throw argumentError('请填写有效的日期。')
    }
    return +day
  }
  const span = (isoDay(end) - isoDay(start)) / 86_400_000
  if (span < 0 || span >= 7) throw argumentError('日期范围必须是连续 1 到 7 天，包含起止日期。')
  return { start, end, timeZone: 'Asia/Shanghai' }
}

const day = 86400000
// 日期以 YYYY-MM-DD 存储，按 UTC 日历天偏移。计算连续周和 28 天窗口时都使用这个函数。
export const offset = (date: string, delta: number) =>
  new Date(Date.parse(date) + day * delta).toISOString().slice(0, 10)
