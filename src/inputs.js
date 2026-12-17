/**
 * 输入层：校验日期，解析上周 Markdown 和本周笔记，再把验收结论与计划状态合并。
 * 推荐从文件末尾的 readWeeklyInputs 往上读，分别跟踪 plans、notes、commits 三条输入。
 */

import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import path from 'node:path'
import { Parser } from 'commonmark'
import { ensureActive, WeeklyError } from './git.js'
import { assessAcceptance, ticketIds } from './acceptance.js'

// 字节数限制文件读取量，行数和字符数限制最终送进周报的资料量。中文的字节数与字符数不同。
const maxFileBytes = 64 * 1024
const maxNoteLines = 40
const maxLineLength = 400
const maxPlans = 24
// fatal 模式让无效 UTF-8 直接报错，避免工单编号或验收描述被悄悄替换成乱码。
const textDecoder = new TextDecoder('utf-8', { fatal: true })

function argumentError(message) {
  return new WeeklyError('INVALID_ARGUMENT', message)
}

/**
 * 这里只计算两个日历日期相差几天，所以统一使用 UTC 零点；查询 Git 时才拼接北京时间。
 * 例如周一到周日相差 6 天，按首尾都包含的口径正好是 7 天。
 */
export function readPeriod(start, end) {
  function isoDay(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw argumentError('日期格式为 YYYY-MM-DD。')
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

/**
 * 将指定的文本文件读成 { source, text }。相对路径从 Git 根目录开始解析。
 * 仓库内文件在报告中显示相对路径，仓库外文件保留绝对路径，方便核对证据。
 */
export async function readText(repository, requested, signal, experiment = false) {
  ensureActive(signal)
  const file = path.resolve(repository, requested)
  if (experiment) {
    if (!/\.(json|csv|jsonl|log)$/i.test(file)) throw argumentError('实验文件请使用 JSON、CSV、JSONL 或逐行 JSON 日志。')
  } else if (!/\.(md|markdown|txt)$/i.test(file)) throw argumentError('周报和笔记文件请使用 .md、.markdown 或 .txt。')
  const source = path.relative(repository, file)
  const relative = source && !path.isAbsolute(source) && source !== '..' && !source.startsWith('..' + path.sep)
  let handle
  try {
    handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxFileBytes) {
      throw new WeeklyError('TEXT_LIMIT', '输入须为普通 UTF-8 文件，每个不超过 64 KiB。')
    }
    // 多分配一个字节检查溢出。即使文件在 stat 后继续增长，也不会把超限内容当作完整输入。
    const buffer = Buffer.alloc(maxFileBytes + 1)
    let offset = 0
    while (offset < buffer.length) {
      ensureActive(signal)
      // 一次 read 可能只读到部分数据。offset 既是已读总数，也是下一段要写入缓冲区的位置。
      const result = await handle.read(buffer, offset, buffer.length - offset, null)
      if (!result.bytesRead) break
      offset += result.bytesRead
    }
    if (offset > maxFileBytes) throw new WeeklyError('TEXT_LIMIT', '输入文件不能超过 64 KiB。')
    return { source: relative ? source.split(path.sep).join('/') : file, text: textDecoder.decode(buffer.subarray(0, offset)) }
  } catch (error) {
    if (error instanceof WeeklyError) throw error
    throw new WeeklyError('TEXT_READ', '无法读取“' + requested + '”。请检查文件路径、读取权限和 UTF-8 编码。', { cause: error })
  } finally {
    // 正常返回、读取失败和中途取消都会经过 finally；打开失败时 handle 可能还不存在。
    await handle?.close()
  }
}

// 遍历 CommonMark 子树，将文字和行内代码拼成纯文本。只在进入节点时采集，避免重复。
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

// 消除章节编号和末尾冒号的差异，例如“二、下周计划：”也可作为计划区的开头。
function isPlanHeading(heading) {
  const title = inlineText(heading).replace(/^[\d一二三四五六七八九十]+[.、．)）]\s*/, '').replace(/[:：]$/, '').trim()
  return /^(下周(?:计划|安排|目标|工作计划|工作安排|工作)|next week(?: plans?)?)$/i.test(title)
}

/**
 * 顶层列表项是计划，嵌套列表中“验收 empty：空表可下载”才是验收项。
 * 每项计划独立维护编号索引，重复编号会让笔记无法唯一定位，所以在这里直接报错。
 */
function collectCriteria(item, source) {
  const criteria = new Map()
  for (let block = item.firstChild.next; block; block = block.next) {
    if (block.type !== 'list') continue
    for (let bullet = block.firstChild; bullet; bullet = bullet.next) {
      if (bullet.firstChild?.type !== 'paragraph') continue
      const text = inlineText(bullet.firstChild)
      if (!/^验收(?:\s|[:：]|$)/.test(text)) continue
      // CommonMark 的 sourcepos 是起止坐标对，取起点的行号用于报错和回溯。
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

/**
 * 读取首个匹配的计划章节，按出现顺序给计划分配 P1、P2……。
 * 这些编号只对这一份输入有效，下一周删除已完成项后，剩余计划的编号可能改变。
 */
function collectPlans(previous, warnings) {
  if (!previous) {
    warnings.push('未提供上周周报，本次草稿没有上周计划可对照。')
    return []
  }
  const document = new Parser().parse(previous.text)
  const items = []
  // 0 表示仍在找计划章节。进入后记录标题级别，遇到同级或更高层标题才停止。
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
      // 去掉任务列表的勾选框；是否完成仍由本期状态记录和验收证据决定。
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

// 按来源先后合并非空行。原始行号在过滤空行前确定，因此报告中的定位与文件一致。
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

/**
 * 显式进度和逐项验收先分别计算，再按以下顺序合并：
 * ① 状态互相矛盾时要求确认；② 没有标准时参考显式进度；
 * ③ 有标准时，明确的未完成状态优先，否则需要全部通过才结项。
 */
function planStatus(plan, statuses, warnings) {
  if (statuses.size > 1) {
    warnings.push(plan.id + ' 的笔记给出了不同状态，已标为待确认。')
    return 'pending_confirmation'
  }
  // 排除冲突后，Set 至多剩一项。解构取到 undefined 表示没有显式状态。
  const [explicit] = statuses
  if (plan.acceptanceStatus === 'not_defined') return explicit ?? 'pending_confirmation'
  if (explicit && explicit !== 'done') return explicit
  if (plan.acceptanceStatus === 'passed') return 'done'
  if (explicit === 'done') warnings.push(plan.id + ' 记录为完成，但验收项尚未全部通过，已标为待确认。')
  return 'pending_confirmation'
}

// 区分“进度笔记”和“验收笔记”：前者用 P1 等编号标记进度，后者已由 acceptance.js 核对。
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
    // 有工单时按编号关联；无工单时才尝试较长标题包含匹配。命中提交仅供查证。
    // 注意下方调用 planStatus 时没有传入提交数，这就是“有提交不等于已完成”的落实位置。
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

/**
 * 读取、解析、核对的汇合点。先把计划和笔记整理成数组，再逐项验收，最后确定计划状态。
 * 返回的计划同时携带验收证据、进度笔记和关联提交，便于解释结果。
 */
export async function readWeeklyInputs(repository, options, commits, warnings) {
  if (options.notes && Buffer.byteLength(options.notes, 'utf8') > maxFileBytes) {
    throw argumentError('本周补充笔记不能超过 64 KiB。')
  }
  // 两个文件互不依赖，可以并行读取。Promise.all 的结果仍按传入顺序排列。
  const [previous, fileNotes] = await Promise.all([
    options.previousReport ? readText(repository, options.previousReport, options.signal) : null,
    options.notesFile ? readText(repository, options.notesFile, options.signal) : null,
  ])
  // 显式上期文件优先。只有没传文件时才从本地记忆带入计划，并按当前顺序重新编号。
  const plans = !previous && options.carried?.length
    ? options.carried.map((plan, i) => ({ ...plan, id: 'P' + (i + 1) }))
    : collectPlans(previous, warnings)
  const inlineNotes = options.notes ? { source: '会话笔记', text: options.notes } : null
  // 同周期原样重跑才复用已存笔记。传入新笔记或计划时重新计算，避免将旧证据套在新编号上。
  const notes = !inlineNotes && !fileNotes && !previous && options.savedNotes
    ? options.savedNotes : collectNotes([inlineNotes, fileNotes], warnings)
  return { plans: comparePlans(assessAcceptance(plans, notes, warnings, options.experiments), commits, notes, warnings), notes }
}
