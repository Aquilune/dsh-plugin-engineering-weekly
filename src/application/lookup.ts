import path from 'node:path'
import { git } from '../infrastructure/git/client.js'
import { WeeklyError } from '../shared/errors.js'
import { readPeriod } from '../domain/period.js'
import type { LookupOptions, OpenMemory } from './contracts.js'
import { openMemory } from '../infrastructure/memory/history.js'

/**
 * 独立的组会追问入口。只搜索已有快照，既不执行实验也不覆盖用户之前保存的计划。
 * 与周报共用根目录、分支隔离和时间窗口，避免引用未来的记录。
 */

export async function lookupEvidence(
  { repository, gitRef = 'HEAD', asOf, query, memoryRoot, signal }: LookupOptions,
  open: OpenMemory = openMemory,
) {
  if (
    typeof repository !== 'string' ||
    !path.isAbsolute(repository) ||
    repository.includes('\0') ||
    typeof gitRef !== 'string' ||
    !gitRef ||
    gitRef.length > 256 ||
    /[\0\r\n]/.test(gitRef) ||
    typeof query !== 'string' ||
    !query.trim() ||
    query.length > 120
  ) {
    throw new WeeklyError('INVALID_ARGUMENT', '需要仓库绝对路径、有效引用和 1–120 字符关键词。')
  }
  readPeriod(asOf, asOf)
  const root = (await git(repository, ['rev-parse', '--show-toplevel'], signal)).trimEnd()
  const memory = await open(root, gitRef, signal, memoryRoot)
  // 目标日当天结束的周报也需纳入，所以使用下一天的起点作为排他上界。
  const until = new Date(Date.parse(asOf) + 86400000).toISOString().slice(0, 10)
  const warnings: string[] = []
  const { prior } = await memory.load({ start: until, end: until }, warnings, signal, true)
  const hits: { date: string; kind: string; description: string; source: string }[] = []
  const term = query.trim().toLowerCase()
  for (const record of prior.reverse()) {
    const add = (kind: string, description: string, source: string) => {
      if ((description + ' ' + source).toLowerCase().includes(term))
        hits.push({ date: record.end, kind, description, source })
    }
    for (const row of record.experiments ?? []) {
      add(
        '实验',
        row.scenario +
          '@' +
          row.runId +
          ' ' +
          row.status +
          ' · ' +
          row.reason +
          ' · ' +
          row.startedAt +
          ' · 被测版本 ' +
          (row.revision || '未注明') +
          ' · 范围 ' +
          (row.scope || '未注明') +
          ' · 条件 ' +
          (row.conditions || '未注明'),
        row.source +
          ' 记录 ' +
          row.line +
          (row.detail ? ' · ' + row.detail : '') +
          (row.origin !== 'local' ? ' · 归档 ' + row.origin.slice(0, 12) : ''),
      )
    }
    for (const p of record.plans) {
      add(
        '计划',
        p.title +
          ' · ' +
          p.status +
          ' / ' +
          p.acceptanceStatus +
          ' · ' +
          (p.outcomes ?? []).map(o => o.id + ' ' + o.status).join('、'),
        p.source + ' 第 ' + p.line + ' 行',
      )
    }
    for (const n of record.notes) add('笔记', n.text, n.source + ' 第 ' + n.line + ' 行')
    for (const c of record.commits) add('提交', c.subject, c.id)
    if (hits.length > 20) break
  }
  if (hits.length > 20) warnings.push('只显示最近 20 条匹配记录，请缩小关键词范围。')
  return { hits: hits.slice(0, 20), warnings }
}
