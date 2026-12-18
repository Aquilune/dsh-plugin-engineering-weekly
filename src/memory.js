/**
 * 本地记忆分两层：每期一份 JSON 快照用于复盘，事件列表用于还原问题和决策。
 * 顺着 projectDir → loadTimeline → carriedPlans → buildBriefing → storeJSON 阅读。
 * 前四步决定本期可以参考什么；是否写回文件则由 report.js 的 memoryMode 决定。
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, writeFile, unlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { git, WeeklyError, ensureActive } from './git.js'

const hash = value => createHash('sha256').update(value).digest('hex')
const day = 86400000
// 日期以 YYYY-MM-DD 存储，按 UTC 日历天偏移。计算连续周和 28 天窗口时都使用这个函数。
const offset = (date, delta) => new Date(Date.parse(date) + day * delta).toISOString().slice(0, 10)

/**
 * 周报、自动评审和 Git 约束共用这套目录规则。将工作区根路径与引用一起散列，
 * 避免两个项目都有 main 分支时混淆。散列只用于目录命名，目录内 JSON 仍是明文。
 */
export async function projectDir(
  repository,
  ref = 'HEAD',
  signal,
  base = process.env.DSH_ENGINEERING_HOME || path.join(os.homedir(), '.dsh-engineering'),
) {
  // 尽量把 HEAD 和显式分支名解析为同一个完整引用，例如 refs/heads/main。
  const branch = (
    await git(
      repository,
      ['rev-parse', '--symbolic-full-name', '--verify', '--end-of-options', ref],
      signal,
    ).catch(error => {
      if (error.code !== 'GIT_FAILED') throw error
      return ''
    })
  ).trim()
  // 新仓库尚无提交时仍可用符号分支名；分离 HEAD 时则回退到具体提交号。
  const key =
    branch && branch !== 'HEAD'
      ? branch
      : ref === 'HEAD'
        ? (await git(repository, ['symbolic-ref', '-q', 'HEAD'], signal).catch(() => '')).trim() ||
          (await git(repository, ['rev-parse', 'HEAD'], signal)).trim()
        : ref
  const normalized = path.normalize(repository)
  return path.join(
    base,
    hash((process.platform === 'win32' ? normalized.toLowerCase() : normalized) + '\0' + key),
  )
}

/**
 * 先在目标目录写完唯一的临时文件，再重命名到正式路径，减少读到半份 JSON 的可能。
 * 这不能合并并发写入：同时保存同一期时，最后一次成功写入的内容生效。
 */
export async function storeJSON(file, data) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } finally {
    // 重命名成功后原临时路径通常已不存在；失败时尽力清理，不覆盖最初的写入异常。
    await unlink(temp).catch(() => {})
  }
}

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

// 跨周只带入计划定义、来源和验收标准。故意移除 status 与旧证据，由本期笔记重新判定。
function stripPlan({ title, tickets, source, line, criteria }) {
  return {
    title,
    tickets,
    source,
    line,
    criteria: criteria.map(({ id, title, source, line }) => ({ id, title, source, line })),
  }
}

// 同一期重跑要保留当期所有计划，包括已完成项；跨周时只继承最近一期未完成项。
export function carriedPlans(history) {
  const plans = history.same?.plans ?? history.prior.at(-1)?.plans.filter(p => p.status !== 'done')
  return plans?.map(stripPlan)
}

// 例：“未解决 BUG-42：99 元仍收运费”。三个捕获组是类别、关联键和说明。
// 普通笔记仍会保留，但只有符合格式的行会成为可跨期追踪的事件。
const fact = /^(?:[-*+]\s+)?(设计决策|未解决|已解决|历史缺陷|AI修改|已审查)\s+(\S+?)\s*[:：]\s*(.+)$/
// P1 会因重排而改变。仅在两期都唯一时按单工单号追踪改名，其他情况按完整标题。
const byTitle = plan => plan.title.normalize().trim().replace(/\s+/g, ' ')
function samePlan(plan, other) {
  if (plan.tickets.length === 1 && other.tickets.length === 1)
    return plan.tickets[0] === other.tickets[0]
  return byTitle(plan) === byTitle(other)
}

/**
 * 从完整周报提取 v2 快照。保留实验结论和定位信息，不保存源码和原始日志。
 * 同一期多个 fix 提交改了同一文件，也只在 fixes 中出现一次。
 */
function currentRecord(report) {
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
    experiments: report.experiments.map(experiment => {
      const record = { ...experiment }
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

/**
 * 根据历史和本期快照生成组会材料。长期备忘看全部 prior；近期成果和修复频率只看 records。
 * report.js 决定是否持久化，这里仅构造 snapshot 和 briefing 两个对象。
 */
export function buildBriefing(report, history) {
  const snapshot = currentRecord(report)
  const records = [...history.recent, snapshot]
  // 按时间重放事件。同一类别与编号更新为最新说明；“已解决”会移除对应“未解决”提醒。
  // 旧快照仍保留当时的事实。Map 更新已有键的值时不会改变其原有插入顺序。
  const memory = new Map()
  for (const entry of [...history.prior, snapshot]) {
    for (const event of entry.events) {
      const key = event.kind + ':' + event.key
      if (event.kind === '已解决') memory.delete('未解决:' + event.key)
      memory.set(key, event)
    }
  }
  const alerts = [],
    questions = []
  // 已结项的计划不会自动带入新的一周。相关文件再次改动时只建议复测，保留原验收结论。
  const changed = new Set(report.modifiedFiles)
  const completed = []
  for (const record of history.recent.slice().reverse()) {
    for (const plan of record.plans) {
      if (completed.some(p => samePlan(p, plan)) || report.plans.some(p => samePlan(p, plan))) continue
      completed.push(plan)
      if (plan.acceptanceStatus !== 'passed' || plan.status !== 'done') continue
      const touched = plan.files?.filter(file => changed.has(file)) ?? []
      if (touched.length)
        alerts.push(
          plan.title +
            ' 在 ' +
            record.end +
            ' 验收通过，相关文件再次变更，建议复测 ' +
            touched.slice(0, 3).join('、'),
        )
    }
  }
  for (const e of report.experiments) {
    if (e.status !== 'passed') alerts.push(e.scenario + '@' + e.runId + ' 需复核，' + e.reason)
    if (e.status === 'conflicting') questions.push(e.scenario + ' 的原始记录和汇总结论为什么不一致？')
    if (e.status === 'failed') questions.push(e.scenario + ' 在哪一步未达标，下一次验证怎样复现？')
    if (e.comparison) questions.push(e.scenario + ' 与历史实验的负载和环境是否一致？')
    if (e.status === 'passed' && !e.revision)
      questions.push('哪些实验能对应到具体被测版本？还需要补充哪些版本信息？')
  }
  if (report.experiments.some(e => e.detail))
    questions.push('交付实验从哪个入口开始，到哪个订阅结束？是否包含上游应用？')
  // 从本期计划反查历史。timeline 展示匹配到的轨迹，count 只统计截至本期连续未结的完整周数。
  const tasks = report.plans.map(plan => {
    const timeline = []
    let count = 0,
      last
    for (const entry of [...history.prior, snapshot]) {
      const matches = entry.plans.filter(p => samePlan(p, plan))
      // 没有记录或同名计划不唯一时，无法断定是同一个任务连续未结，因此重新计数。
      if (matches.length !== 1 || report.plans.filter(p => samePlan(p, plan)).length !== 1) {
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
      timeline.push(entry.end + ' ' + item.status + '/' + item.acceptanceStatus)
    }
    // 连续未结只说明值得追问；没有承诺截止日，不能据此给出实际逾期天数。
    if (count >= 2) {
      alerts.push(plan.title + '：连续 ' + count + ' 周未结项')
      questions.push(plan.title + ' 连续未结，卡在哪个环节？最早何时能提供验收证据？')
    }
    if (plan.acceptanceStatus === 'failed')
      questions.push(plan.title + ' 的失败项如何复现，修复后用什么回归验证？')
    return { title: plan.title, openWeeks: count, timeline: timeline.slice(-12) }
  })
  // 统计各文件出现在多少期修复记录中。多次触及同一个文件，不足以证明同一缺陷再次出现。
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
  for (const item of facts.filter(f => f.kind === '未解决'))
    alerts.push(item.key + ' 尚未解决：' + item.text)
  if (report.missingTests.length) questions.push('本周变更的边界情况由哪些现有测试或人工验证覆盖？')
  if (!questions.length) questions.push('哪些成果已有可展示的验证结果，哪些还需要补证据？')
  // 本期没有计划时，完成数为 0 只代表没有已确认完成的计划。实际代码进展看提交摘要。
  const summary = records.map(r => {
    const items = r.commits.filter(c => ['feature', 'fix'].includes(c.category))
    const outcomes = r.plans.filter(p => p.status === 'done').map(p => p.title)
    return (
      r.start +
      ' 至 ' +
      r.end +
      '：' +
      r.commits.length +
      ' 条提交，' +
      (r.plans.length ? '完成 ' + outcomes.length + ' 项' : '无计划可对照') +
      (outcomes.length ? '（' + outcomes.slice(0, 3).join('；') + '）' : '') +
      (items.length
        ? '；' +
          items
            .slice(0, 3)
            .map(c => c.subject + ' [' + c.id.slice(0, 8) + ']')
            .join('；')
        : '')
    )
  })
  // 对外限制备忘和追问的数量，避免组会材料过长；本期原始快照单独返回，供后续追溯。
  return {
    snapshot,
    briefing: {
      tasks,
      facts: facts.slice(-100),
      reviews: history.reviews ?? [],
      alerts,
      questions: [...new Set(questions)].slice(0, 6),
      summary,
    },
  }
}
