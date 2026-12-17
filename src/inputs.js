import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import path from 'node:path'
import { Parser } from 'commonmark'
import { ensureActive, WeeklyError } from './git.js'
import { assessAcceptance, ticketIds } from './acceptance.js'

const maxFileBytes = 64 * 1024
const maxNoteLines = 40
const maxLineLength = 400
const maxPlans = 24
const textDecoder = new TextDecoder('utf-8', { fatal: true })

function argumentError(message) {
  return new WeeklyError('INVALID_ARGUMENT', message)
}

export function readPeriod(start, end) {
  function isoDay(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw argumentError('日期格式为 YYYY-MM-DD。')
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

async function readText(repository, requested, signal) {
  ensureActive(signal)
  const file = path.resolve(repository, requested)
  if (!/\.(md|markdown|txt)$/i.test(file)) throw argumentError('周报和笔记文件请使用 .md、.markdown 或 .txt。')
  const source = path.relative(repository, file)
  const relative = source && !path.isAbsolute(source) && source !== '..' && !source.startsWith('..' + path.sep)
  let handle
  try {
    handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxFileBytes) {
      throw new WeeklyError('TEXT_LIMIT', '周报和笔记须为普通 UTF-8 文件，每个不超过 64 KiB。')
    }
    const buffer = Buffer.alloc(maxFileBytes + 1)
    let offset = 0
    while (offset < buffer.length) {
      ensureActive(signal)
      const result = await handle.read(buffer, offset, buffer.length - offset, null)
      if (!result.bytesRead) break
      offset += result.bytesRead
    }
    if (offset > maxFileBytes) throw new WeeklyError('TEXT_LIMIT', '周报和笔记文件不能超过 64 KiB。')
    return { source: relative ? source.split(path.sep).join('/') : file, text: textDecoder.decode(buffer.subarray(0, offset)) }
  } catch (error) {
    if (error instanceof WeeklyError) throw error
    throw new WeeklyError('TEXT_READ', '无法读取“' + requested + '”。请检查文件路径、读取权限和 UTF-8 编码。', { cause: error })
  } finally {
    await handle?.close()
  }
}

function inlineText(node) {
  const walker = node.walker()
  let output = ''
  let event
  while ((event = walker.next())) {
    if (!event.entering) continue
    if (event.node.type === 'text' || event.node.type === 'code') output += event.node.literal
    if (event.node.type === 'softbreak' || event.node.type === 'linebreak') output += ' '
  }
  return output.trim()
}

function isPlanHeading(heading) {
  const title = inlineText(heading).replace(/^[\d一二三四五六七八九十]+[.、．)）]\s*/, '').replace(/[:：]$/, '').trim()
  return /^(下周(?:计划|安排|目标|工作计划|工作安排|工作)|next week(?: plans?)?)$/i.test(title)
}

function collectCriteria(item, source) {
  const criteria = new Map()
  for (let block = item.firstChild.next; block; block = block.next) {
    if (block.type !== 'list') continue
    for (let bullet = block.firstChild; bullet; bullet = bullet.next) {
      if (bullet.firstChild?.type !== 'paragraph') continue
      const text = inlineText(bullet.firstChild)
      if (!/^验收(?:\s|[:：]|$)/.test(text)) continue
      const line = bullet.sourcepos[0][0]
      const criterion = /^验收\s+([a-z0-9][a-z0-9_-]{0,31})\s*[:：]\s*(\S.*)$/.exec(text)
      const location = source + ' 第 ' + line + ' 行'
      if (!criterion) throw argumentError(location + ' 的验收项请写成“验收 csv-header：检查列名”。')
      const [, id, title] = criterion
      if (criteria.has(id)) throw argumentError(location + ' 的验收项编号重复：' + id + '。')
      if (criteria.size === 8 || title.length > maxLineLength) {
        throw argumentError(location + ' 超出限制：每项计划最多 8 个验收项，每项最多 400 字符。')
      }
      criteria.set(id, { id, title, source, line })
    }
  }
  return [...criteria.values()]
}

function collectPlans(previous, warnings) {
  if (!previous) {
    warnings.push('未提供上周周报，本次草稿没有上周计划可对照。')
    return []
  }
  const document = new Parser().parse(previous.text)
  const items = []
  let headingLevel = 0
  for (let block = document.firstChild; block; block = block.next) {
    if (block.type === 'heading') {
      if (headingLevel && block.level <= headingLevel) break
      if (!headingLevel && isPlanHeading(block)) headingLevel = block.level
    }
    if (!headingLevel || block.type !== 'list') continue
    for (let item = block.firstChild; item; item = item.next) {
      const paragraph = item.firstChild
      if (paragraph?.type !== 'paragraph') continue
      const title = inlineText(paragraph).replace(/^\[[ xX]\]\s+/, '').trim()
      if (title) items.push({ title, line: item.sourcepos[0][0], node: item })
    }
  }
  if (!items.length) warnings.push('上周周报中没有找到可对照的计划项。请使用“## 下周计划”和 Markdown 列表。')
  if (items.length > maxPlans) warnings.push('上周计划超过 24 项，只收录前 24 项。')
  if (items.slice(0, maxPlans).some(item => item.title.length > maxLineLength)) {
    warnings.push('部分较长的上周计划已截短。')
  }
  return items.slice(0, maxPlans).map((item, index) => ({
    id: 'P' + (index + 1), title: shorten(item.title), source: previous.source, line: item.line,
    tickets: ticketIds(item.title),
    criteria: collectCriteria(item.node, previous.source),
  }))
}

function shorten(text) {
  return text.length > maxLineLength ? text.slice(0, maxLineLength - 1) + '…' : text
}

function collectNotes(sources, warnings) {
  const rows = sources.filter(Boolean).flatMap(({ source, text }) => text.split(/\r?\n/).flatMap((line, index) => {
    const content = line.trim()
    return content ? [{ source, line: index + 1, text: content }] : []
  }))
  if (rows.length > maxNoteLines) warnings.push('本周笔记超过 40 行，只收录前 40 个非空行，会话补充优先。')
  const visible = rows.slice(0, maxNoteLines)
  if (visible.some(row => row.text.length > maxLineLength)) warnings.push('部分较长的笔记已截短。')
  return visible.map(row => ({ ...row, text: shorten(row.text) }))
}

const planStatuses = { 完成: 'done', 已完成: 'done', 进行中: 'in_progress', 受阻: 'blocked', 待确认: 'pending_confirmation' }

function planStatus(plan, statuses, warnings) {
  if (statuses.size > 1) {
    warnings.push(plan.id + ' 的笔记给出了不同状态，已标为待确认。')
    return 'pending_confirmation'
  }
  const [explicit] = statuses
  if (plan.acceptanceStatus === 'not_defined') return explicit ?? 'pending_confirmation'
  if (explicit && explicit !== 'done') return explicit
  if (plan.acceptanceStatus === 'passed') return 'done'
  if (explicit === 'done') warnings.push(plan.id + ' 记录为完成，但验收项尚未全部通过，已标为待确认。')
  return 'pending_confirmation'
}

function comparePlans(plans, commits, notes, warnings) {
  const planIds = new Set(plans.map(plan => plan.id))
  const signals = notes.flatMap(note => {
    const marker = /^(?:[-*+]\s+)?(已完成|完成|进行中|受阻|待确认)\s+(P[1-9]\d*)\s*[:：]\s*\S/.exec(note.text)
    return marker ? [{ note, status: planStatuses[marker[1]], id: marker[2] }] : []
  })
  for (const id of new Set(signals.map(signal => signal.id))) {
    if (!planIds.has(id)) warnings.push('笔记提到 ' + id + '，但本次没有找到对应的上周计划。')
  }
  return plans.map(plan => {
    const linkedNotes = signals.filter(signal => signal.id === plan.id)
    const statuses = new Set(linkedNotes.map(signal => signal.status))
    const title = plan.title.toLowerCase()
    const candidates = commits.filter(commit =>
      commit.tickets.some(id => plan.tickets.includes(id))
      || (!plan.tickets.length && title.length >= 4 && commit.subject.toLowerCase().includes(title)))
    return {
      ...plan,
      status: planStatus(plan, statuses, warnings),
      noteEvidence: linkedNotes.map(({ note }) => note),
      relatedCommits: candidates.slice(0, 8).map(commit => commit.id),
    }
  })
}

export async function readWeeklyInputs(repository, options, commits, warnings) {
  if (options.notes && Buffer.byteLength(options.notes, 'utf8') > maxFileBytes) {
    throw argumentError('本周补充笔记不能超过 64 KiB。')
  }
  const [previous, fileNotes] = await Promise.all([
    options.previousReport ? readText(repository, options.previousReport, options.signal) : null,
    options.notesFile ? readText(repository, options.notesFile, options.signal) : null,
  ])
  const plans = !previous && options.carried?.length
    ? options.carried.map((plan, i) => ({ ...plan, id: 'P' + (i + 1) }))
    : collectPlans(previous, warnings)
  const inlineNotes = options.notes ? { source: '会话笔记', text: options.notes } : null
  const notes = !inlineNotes && !fileNotes && !previous && options.savedNotes
    ? options.savedNotes : collectNotes([inlineNotes, fileNotes], warnings)
  return { plans: comparePlans(assessAcceptance(plans, notes, warnings), commits, notes, warnings), notes }
}
