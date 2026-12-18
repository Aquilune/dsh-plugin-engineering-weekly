import { offset } from '../../domain/period.js'
import { WeeklyError, ensureActive } from '../../shared/errors.js'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

/**
 * same 是同一周期的旧快照；prior 是严格早于本期且互不重叠的历史；recent 是其中的近期记录。
 * 回看旧周报时不能引用未来的结论，重跑同一周也不能把本周算两次。
 */
export async function loadTimeline(dir, period, warnings, signal, priorOnly = false) {
  if (!dir) return { prior: [], recent: [] }
  const prior = []
  const files = await readdir(dir).catch(e => {
    if (e.code !== 'ENOENT') throw e
    return []
  })
  const name = period.start + '_' + period.end + '.json'
  const file = path.join(dir, name)
  let same
  // 文件名中的起止日期固定宽度，可以按字符串排序比较。从晚往早选，
  // 每选中一份就把边界移到其起始日；用 unshift 恢复从早到晚的顺序。
  let boundary = period.start
  for (const item of files
    .filter(f => /^\d{4}-\d\d-\d\d_\d{4}-\d\d-\d\d\.json$/.test(f))
    .sort()
    .reverse()) {
    ensureActive(signal)
    if ((priorOnly || item !== name) && item.slice(11, 21) >= boundary) continue
    try {
      const data = JSON.parse(await readFile(path.join(dir, item), 'utf8'))
      if (
        ![1, 2].includes(data.version) ||
        !['plans', 'events', 'fixes', 'commits'].every(k => Array.isArray(data[k]))
      )
        throw Error()
      if (data.version === 2 && !Array.isArray(data.experiments)) throw Error()
      if (item === name) same = data
      else {
        prior.unshift(data)
        boundary = data.start
      }
    } catch {
      // 旧期损坏可以给出警告并继续；同一期损坏则停止，避免自动保存时覆盖待恢复的数据。
      if (item === name)
        throw new WeeklyError('MEMORY_FAILED', '本期记忆损坏，已停止覆盖。可用 memory_mode=off 预览。')
      warnings.push('已跳过不可读的记忆：' + item)
    }
  }
  if (priorOnly) return { prior }
  // 评审插件将每次编辑单独落盘。按编辑发生的北京时间筛选，与 Git 提交日期相互独立。
  const reviewDir = path.join(dir, 'reviews')
  const names = await readdir(reviewDir).catch(e => {
    if (e.code !== 'ENOENT') throw e
    return []
  })
  const reviews = []
  for (const name of names
    .filter(f => /^\d+-[\da-f-]+\.json$/.test(f))
    .sort()
    .reverse()) {
    const date = new Date(Number(name.split('-')[0]) + 8 * 3600000).toISOString().slice(0, 10)
    if (date < period.start || date > period.end) continue
    try {
      const { file, status, tool, after } = JSON.parse(
        await readFile(path.join(reviewDir, name), 'utf8'),
      )
      reviews.push(date + ' ' + tool + ' ' + file + ' [' + after.slice(0, 10) + ']：' + status)
    } catch {
      warnings.push('一条编辑记录无法读取。')
    }
    if (reviews.length === 40) {
      warnings.push('编辑记录仅展示最近 40 条。')
      break
    }
  }
  return { prior, file, same, reviews, recent: prior.filter(s => s.start >= offset(period.end, -27)) }
}
