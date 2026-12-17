import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, writeFile, unlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { git, WeeklyError, ensureActive } from './git.js'

const hash = value => createHash('sha256').update(value).digest('hex')
const day = 86400000
const offset = (date, delta) => new Date(Date.parse(date) + day * delta).toISOString().slice(0, 10)

export async function projectDir(repository, ref = 'HEAD', signal, base = process.env.DSH_ENGINEERING_HOME || path.join(os.homedir(), '.dsh-engineering')) {
  const branch = (await git(repository, ['rev-parse', '--symbolic-full-name', '--verify', '--end-of-options', ref], signal)
    .catch(error => { if (error.code !== 'GIT_FAILED') throw error; return '' })).trim()
  const key = branch && branch !== 'HEAD' ? branch : ref === 'HEAD'
    ? (await git(repository, ['symbolic-ref', '-q', 'HEAD'], signal).catch(() => '')).trim()
      || (await git(repository, ['rev-parse', 'HEAD'], signal)).trim()
    : ref
  const normalized = path.normalize(repository)
  return path.join(base, hash((process.platform === 'win32' ? normalized.toLowerCase() : normalized) + '\0' + key))
}

export async function storeJSON(file, data) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } finally {
    await unlink(temp).catch(() => {})
  }
}

export async function loadTimeline(dir, period, warnings, signal) {
  if (!dir) return { prior: [], recent: [] }
  const prior = []
  const files = await readdir(dir).catch(e => { if (e.code !== 'ENOENT') throw e; return [] })
  const name = period.start + '_' + period.end + '.json'
  const file = path.join(dir, name)
  let same
  let boundary = period.start
  for (const item of files.filter(f => /^\d{4}-\d\d-\d\d_\d{4}-\d\d-\d\d\.json$/.test(f)).sort().reverse()) {
    ensureActive(signal)
    if (item !== name && item.slice(11, 21) >= boundary) continue
    try {
      const data = JSON.parse(await readFile(path.join(dir, item), 'utf8'))
      if (data.version !== 1 || !['plans','events','fixes','commits'].every(k => Array.isArray(data[k]))) throw Error()
      if (item === name) same = data
      else {
        prior.unshift(data)
        boundary = data.start
      }
    } catch {
      if (item === name) throw new WeeklyError('MEMORY_FAILED', '本期记忆损坏，已停止覆盖。可用 memory_mode=off 预览。')
      warnings.push('已跳过不可读的记忆：' + item)
    }
  }
  const reviewDir = path.join(dir, 'reviews')
  const names = await readdir(reviewDir).catch(e => { if (e.code !== 'ENOENT') throw e; return [] })
  const reviews = []
  for (const name of names.filter(f => /^\d+-[\da-f-]+\.json$/.test(f)).sort().reverse()) {
    const date = new Date(Number(name.split('-')[0]) + 8 * 3600000).toISOString().slice(0, 10)
    if (date < period.start || date > period.end) continue
    try {
      const { file, status, tool, after } = JSON.parse(await readFile(path.join(reviewDir, name), 'utf8'))
      reviews.push(date + ' ' + tool + ' ' + file + ' [' + after.slice(0, 10) + ']：' + status)
    } catch { warnings.push('一条编辑记录无法读取。') }
    if (reviews.length === 40) { warnings.push('编辑记录仅展示最近 40 条。'); break }
  }
  return { prior, file, same, reviews, recent: prior.filter(s => s.start >= offset(period.end, -27)) }
}

function stripPlan({ title, tickets, source, line, criteria }) {
  return { title, tickets, source, line, criteria: criteria.map(({ id, title, source, line }) => ({ id, title, source, line })) }
}

export function carriedPlans(history) {
  const plans = history.same?.plans ?? history.prior.at(-1)?.plans.filter(p => p.status !== 'done')
  return plans?.map(stripPlan)
}

const fact = /^(?:[-*+]\s+)?(设计决策|未解决|已解决|历史缺陷|AI修改|已审查)\s+(\S+?)\s*[:：]\s*(.+)$/
const byTitle = plan => plan.title.normalize().trim().replace(/\s+/g, ' ')

function currentRecord(report, history) {
  const { period, notes, plans, commits, changes } = report
  const events = notes.flatMap(({ text, source, line }) => {
    const match = fact.exec(text)
    return match ? [{ kind: match[1], key: match[2], text: match[3], date: period.end, source, line }] : []
  })
  const fixes = new Set(commits.filter(c => c.category === 'fix').map(c => c.id))
  return {
    version: 1, ...period, revision: report.revision,
    commits: commits.map(({ id, category, subject }) => ({ id, category, subject })),
    plans: plans.map(p => ({ ...stripPlan(p), status: p.status, acceptanceStatus: p.acceptanceStatus,
      outcomes: p.criteria.map(c => ({ id: c.id, status: c.status })) })),
    events, notes, fixes: [...new Set(changes.filter(c => fixes.has(c.commit)).flatMap(c => c.files))],
    modifiedFiles: report.modifiedFiles,
  }
}

export function buildBriefing(report, history) {
  const snapshot = currentRecord(report, history)
  const records = [...history.recent, snapshot]
  const memory = new Map()
  for (const entry of [...history.prior, snapshot]) {
    for (const event of entry.events) {
      const key = event.kind + ':' + event.key
      if (event.kind === '已解决') memory.delete('未解决:' + event.key)
      memory.set(key, event)
    }
  }
  const alerts = [], questions = []
  const tasks = report.plans.map(plan => {
    const timeline = []
    let count = 0, last
    for (const entry of [...history.prior, snapshot]) {
      const matches = entry.plans.filter(p => byTitle(p) === byTitle(plan))
      if (matches.length !== 1) { count = 0; last = undefined; continue }
      const [item] = matches
      if (!last || offset(last, 1) !== entry.start) count = 0
      const full = offset(entry.start, 6) === entry.end
      count = item.status === 'done' || !full ? 0 : count + 1
      last = entry.end
      timeline.push(entry.end + ' ' + item.status + '/' + item.acceptanceStatus)
    }
    if (count >= 2) {
      alerts.push(plan.title + '：连续 ' + count + ' 周未结项')
      questions.push(plan.title + ' 连续未结，卡在哪个环节？最早何时能提供验收证据？')
    }
    if (plan.acceptanceStatus === 'failed') questions.push(plan.title + ' 的失败项如何复现，修复后用什么回归验证？')
    return { title: plan.title, openWeeks: count, timeline: timeline.slice(-12) }
  })
  const frequency = new Map()
  for (const entry of records) {
    for (const file of entry.fixes) frequency.set(file, (frequency.get(file) ?? 0) + 1)
  }
  for (const [file, n] of frequency) {
    if (n < 2) continue
    alerts.push(file + '：近四周有 ' + n + ' 期修复提交涉及此文件，建议核对是否反复回归')
    questions.push(file + ' 的多次修复是否同源？有哪些回归用例？')
  }
  const facts = [...memory.values()]
  for (const item of facts.filter(f => f.kind === '未解决')) alerts.push(item.key + ' 尚未解决：' + item.text)
  if (report.missingTests.length) questions.push('本周变更的边界情况由哪些现有测试或人工验证覆盖？')
  if (!questions.length) questions.push('哪些成果已有可展示的验证结果，哪些还需要补证据？')
  const summary = records.map(r => {
    const items = r.commits.filter(c => ['feature','fix'].includes(c.category))
    const outcomes = r.plans.filter(p => p.status === 'done').map(p => p.title)
    return r.start + ' 至 ' + r.end + '：' + r.commits.length + ' 条提交，完成 ' + outcomes.length + ' 项'
      + (outcomes.length ? '（' + outcomes.slice(0, 3).join('；') + '）' : '')
      + (items.length ? '；' + items.slice(0, 3).map(c => c.subject + ' [' + c.id.slice(0, 8) + ']').join('；') : '')
  })
  return { snapshot, briefing: { tasks, facts: facts.slice(-100), reviews: history.reviews ?? [], alerts, questions: [...new Set(questions)].slice(0, 6), summary } }
}
