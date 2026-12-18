import { Parser, type Node } from 'commonmark'
import type { Criterion, Plan, Note } from '../domain/models.js'
import { argumentError } from '../shared/errors.js'
import { ticketIds } from '../domain/commits.js'

type TextInput = { source: string; text: string }
const maxLineLength = 400
const maxPlans = 24
// 遍历 CommonMark 子树，将文字和行内代码拼成纯文本。只在进入节点时采集，避免重复。
function inlineText(node: Node) {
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
function isPlanHeading(heading: Node) {
  const title = inlineText(heading)
    .replace(/^[\d一二三四五六七八九十]+[.、．)）]\s*/, '')
    .replace(/[:：]$/, '')
    .trim()
  return /^(下周(?:计划|安排|目标|工作计划|工作安排|工作)|next week(?: plans?)?)$/i.test(title)
}

/**
 * 顶层列表项是计划，嵌套列表中“验收 empty：空表可下载”才是验收项。
 * 每项计划独立维护编号索引，重复编号会让笔记无法唯一定位，所以在这里直接报错。
 */
export function collectCriteria(item: Node, source: string) {
  const criteria = new Map<string, Criterion>()
  for (let block = item.firstChild?.next; block; block = block.next) {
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
export function collectPlans(previous: TextInput | null, warnings: string[]): Plan[] {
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
      const title = inlineText(paragraph)
        .replace(/^\[[ xX]\]\s+/, '')
        .trim()
      if (title) items.push({ title, line: item.sourcepos[0][0], node: item })
    }
  }
  if (!items.length)
    warnings.push('上周周报中没有找到可对照的计划项。请使用“## 下周计划”和 Markdown 列表。')
  if (items.length > maxPlans) warnings.push('上周计划超过 24 项，只收录前 24 项。')
  if (items.slice(0, maxPlans).some(item => item.title.length > maxLineLength)) {
    warnings.push('部分较长的上周计划已截短。')
  }
  return items.slice(0, maxPlans).map((item, index) => ({
    id: 'P' + (index + 1),
    title: shorten(item.title),
    source: previous.source,
    line: item.line,
    tickets: ticketIds(item.title),
    criteria: collectCriteria(item.node, previous.source),
  }))
}

function shorten(text: string) {
  return text.length > maxLineLength ? text.slice(0, maxLineLength - 1) + '…' : text
}

// 按来源先后合并非空行。原始行号在过滤空行前确定，因此报告中的定位与文件一致。
export function collectNotes(sources: (TextInput | null)[]): Note[] {
  const rows = sources
    .filter(s => s !== null)
    .flatMap(({ source, text }) =>
      text.split(/\r?\n/).flatMap((line, index) => {
        const content = line.trim()
        return content ? [{ source, line: index + 1, text: content }] : []
      }),
    )
  // 只有展示可以截断；快照和本期验收都必须看到完整证据。
  return rows
}
