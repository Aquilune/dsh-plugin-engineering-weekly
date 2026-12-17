import path from 'node:path'
import { ensureActive, readCommits, WeeklyError } from './git.js'
import { readPeriod, readWeeklyInputs } from './inputs.js'
import { groupWorkItems } from './acceptance.js'
import { codeContext } from './changes.js'
import { buildBriefing, carriedPlans, loadTimeline, projectDir, storeJSON } from './memory.js'

export { WeeklyError } from './git.js'

export async function collectWeeklyProgress(options) {
  const { repository: directory, gitRef = 'HEAD', signal } = options
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || directory.includes('\0')) {
    throw new WeeklyError('INVALID_ARGUMENT', 'repository 必须是本地 Git 工作区的绝对路径。')
  }
  if (!gitRef || gitRef.length > 256 || /[\r\n\0]/.test(gitRef)) {
    throw new WeeklyError('INVALID_ARGUMENT', 'git_ref 请填写有效的 Git 分支名、标签或提交号。')
  }
  const period = readPeriod(options.start, options.end)
  const git = await readCommits(directory, gitRef, period, signal)
  const mode = options.memoryMode ?? 'auto'
  if (!['auto', 'preview', 'off'].includes(mode)) throw new WeeklyError('INVALID_ARGUMENT', '无效的记忆模式。')
  const dir = mode === 'off' ? null : await projectDir(git.repository, gitRef, signal, options.memoryRoot)
  const history = await loadTimeline(dir, period, git.warnings, signal)
  const { plans, notes } = await readWeeklyInputs(git.repository, {
    ...options, carried: carriedPlans(history), savedNotes: history.same?.notes,
  }, git.commits, git.warnings)
  const context = await codeContext(git, signal)
  const report = { ...git, gitRef, period, plans, notes, workItems: groupWorkItems(git.commits, plans), ...context }
  const { snapshot, briefing } = buildBriefing(report, history)
  ensureActive(signal)
  if (mode === 'auto') {
    try { await storeJSON(history.file, snapshot) }
    catch (cause) { throw new WeeklyError('MEMORY_FAILED', '无法保存周报记忆，请检查本地目录或选择 preview。', { cause }) }
  }
  return { ...report, briefing, memoryMode: mode }
}

const categories = {
  feature: '新增功能',
  fix: '解决的问题',
  refactor: '重构与优化',
  test: '测试相关变更',
  docs: '文档更新',
  other: '其他提交',
}

const planLabels = { done: '已完成', in_progress: '进行中', blocked: '受阻', pending_confirmation: '待确认' }
const acceptanceLabels = {
  passed: '验收通过', failed: '验收失败', blocked: '验收受阻',
  unverified: '待验证', conflicting: '证据冲突', partial: '部分通过',
}
const discussionPriority = ['failed', 'conflicting', 'blocked', 'partial', 'unverified']

function plain(text) {
  return text.replace(/[\\`*_[\]<>|~&#]/g, '\\$&')
}

function noteLocation(note) {
  return plain(note.source) + ' 第 ' + note.line + ' 行'
}

function renderNote(note) {
  return plain(note.text.replace(/^[-*+]\s+/, '')) + '（' + noteLocation(note) + '）'
}

function noteKey(note) {
  return note.source + '\0' + note.line
}

function commitLinks(ids) {
  return ids.map(id => '`' + id.slice(0, 12) + '`').join('、')
}

function renderWorkItems(lines, workItems, commits) {
  const shared = commits.filter(commit => commit.tickets?.length > 1)
  if (!workItems.length && !shared.length) return
  lines.push('## 本周工单进展', '')
  for (const item of workItems) {
    const plans = item.planIds.length ? '，关联上周计划 ' + item.planIds.join('、') : ''
    lines.push('- **' + plain(item.id) + '** · ' + item.categories.map(category => categories[category]).join('、')
      + '（Git ' + commitLinks(item.commitIds) + plans + '）')
  }
  if (shared.length) {
    lines.push('', '涉及多个工单的提交单独列出，供核对各工单的实际进展。', '')
    for (const commit of shared) {
      lines.push('- ' + plain(commit.tickets.join('、')) + '（Git ' + commitLinks([commit.id]) + '）')
    }
  }
  lines.push('')
}

function renderDiscussion(lines, plans) {
  const topics = plans.flatMap(plan => {
    const reason = plan.acceptanceStatus
    const rank = discussionPriority.indexOf(reason)
    const line = (label, status) => {
      const criteria = (plan.criteria ?? []).filter(criterion => criterion.status === status)
      const detail = criteria.length ? '（' + criteria.map(criterion => plain(criterion.title)).join('、') + '）' : ''
      return '- ' + plan.id + ' · ' + label + ' · ' + plain(plan.title) + detail
    }
    if (rank >= 0 && rank <= 2) return [{ rank, text: line(acceptanceLabels[reason], reason) }]
    if (plan.status === 'blocked') return [{ rank: 2, text: line('需协调阻塞') }]
    if (rank >= 3 && plan.relatedCommits.length) return [{ rank, text: line(acceptanceLabels[reason], 'unverified') }]
    return []
  })
  if (topics.length) {
    topics.sort((a, b) => a.rank - b.rank)
    lines.push('## 组会待讨论', '', ...topics.map(topic => topic.text), '')
  }
}

export function renderWeeklyMarkdown(report) {
  const { period, commits, plans, notes, repository, gitRef, revision, warnings, workItems = [] } = report
  const lines = [
    '# 软件工程周报草稿',
    '',
    '- 项目：' + plain(path.basename(repository)),
    '- 周期：' + period.start + ' 至 ' + period.end + '（北京时间，含首尾日期）',
    '- Git 范围：' + plain(gitRef) + (revision ? '（' + revision.slice(0, 12) + '）' : '') + ' 中的非合并提交，按提交时间纳入',
    '',
  ]
  if (report.briefing) {
    const { summary, alerts, questions, tasks, facts } = report.briefing
    const section = (title, rows, limit = 15) => {
      if (!rows.length) return
      lines.push('### ' + title, '', ...rows.slice(0, limit).map(row => '- ' + plain(row)))
      if (rows.length > limit) lines.push('- 另有 ' + (rows.length - limit) + ' 项，详见结构化结果。')
      lines.push('')
    }
    lines.push('## 组会简报', '', '项目记忆：' + ({ auto: '本期已保存到本机', off: '关闭', preview: '仅读取，不保存' })[report.memoryMode] + '。', '')
    section('近四周已有记录', summary, 28)
    section('进度与风险', alerts)
    section('导师可能追问', questions)
    section('DSH 编辑记录（文件级，非整份代码归属）', report.briefing.reviews)
    section('任务轨迹', tasks.map(task => task.title + '：' + task.timeline.map(step => {
      const [date, pair] = step.split(' ')
      const [state, check] = pair.split('/')
      return date + ' ' + planLabels[state] + (acceptanceLabels[check] ? ' · ' + acceptanceLabels[check] : '')
    }).join(' → ')))
    section('项目备忘（笔记来源）', facts.slice().reverse().map(f => f.date + ' ' + f.kind + ' ' + f.key + '：' + f.text))
    if (report.modifiedFiles.length) {
      lines.push('## 变更与测试线索', '', '影响范围按 JS/TS 相对导入推断；测试线索不代表实际覆盖率或运行结果。', '')
      section('变更文件', report.modifiedFiles)
      section('变更函数', report.changedFunctions)
      section('可能受影响的模块', report.affectedModules)
      section('待核对测试', report.missingTests)
    }
  }
  renderWorkItems(lines, workItems, commits)
  lines.push('## 本周代码进展', '')
  if (!commits.length) lines.push('本周期没有收录 Git 提交。', '')
  for (const [category, title] of Object.entries(categories)) {
    const items = commits.filter(commit => commit.category === category)
    if (!items.length) continue
    lines.push('### ' + title, '')
    const subjects = new Map()
    for (const item of items) {
      const subject = item.subject || '（无提交说明）'
      if (!subjects.has(subject)) subjects.set(subject, [])
      subjects.get(subject).push(item.id)
    }
    for (const [subject, evidence] of subjects) {
      lines.push('- ' + plain(subject) + '（Git ' + commitLinks(evidence) + '）')
    }
    lines.push('')
  }

  lines.push('## 上周计划对照', '')
  if (!plans.length) lines.push('本次没有可对照的上周计划。', '')
  const seenNotes = new Set()
  for (const plan of plans) {
    const criteria = plan.criteria ?? []
    const acceptance = criteria.length ? ' · ' + acceptanceLabels[plan.acceptanceStatus] : ''
    lines.push('- **' + plan.id + ' · ' + planLabels[plan.status] + '** ' + plain(plan.title)
      + acceptance + '（上周计划来源：' + noteLocation(plan) + '）')
    for (const note of plan.noteEvidence) {
      lines.push('  - 本周依据：' + renderNote(note))
      seenNotes.add(noteKey(note))
    }
    if (plan.relatedCommits.length) {
      lines.push('  - 相关提交：' + commitLinks(plan.relatedCommits) + '。')
    }
    for (const criterion of criteria) {
      lines.push('  - **' + acceptanceLabels[criterion.status] + '** ' + plain(criterion.id + ' · ' + criterion.title))
      for (const note of criterion.evidence) {
        lines.push('    - ' + renderNote(note))
        seenNotes.add(noteKey(note))
      }
    }
  }
  if (plans.length) lines.push('')

  const additionalNotes = notes.filter(note => !seenNotes.has(noteKey(note)) && !/^#{1,6}(\s|$)/.test(note.text))
  if (additionalNotes.length) lines.push('## 本周补充记录', '', ...additionalNotes.map(note => '- ' + renderNote(note)), '')

  renderDiscussion(lines, plans)
  lines.push('## 下周计划', '')
  const unfinished = plans.filter(plan => plan.status !== 'done')
  if (unfinished.length) {
    lines.push('以下从上一份周报带入，请在定稿时确认是否继续及其优先级。', '')
    for (const plan of unfinished) {
      lines.push('- ' + plain(plan.title))
      for (const criterion of plan.criteria ?? []) {
        lines.push('  - 验收 ' + plain(criterion.id) + '：' + plain(criterion.title))
      }
    }
    lines.push('')
  } else {
    lines.push('根据本周进展补充下一步安排。', '')
  }
  if (warnings.length) {
    lines.push('## 本次取材说明', '')
    for (const warning of warnings) lines.push('- ' + plain(warning))
    lines.push('')
  }
  return lines.join('\n')
}
