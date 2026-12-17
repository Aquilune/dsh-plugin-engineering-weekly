import path from 'node:path'
import { ensureActive, readCommits, WeeklyError } from './git.js'
import { readPeriod, readWeeklyInputs } from './inputs.js'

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
  const { plans, notes } = await readWeeklyInputs(git.repository, options, git.commits, git.warnings)
  ensureActive(signal)
  return { ...git, gitRef, period, plans, notes }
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

function plain(text) {
  return text.replace(/[\\`*_[\]<>|~&#]/g, '\\$&')
}

function noteLocation(note) {
  return plain(note.source) + ' 第 ' + note.line + ' 行'
}

export function renderWeeklyMarkdown(report) {
  const { period, commits, plans, notes, repository, gitRef, revision, warnings } = report
  const lines = [
    '# 软件工程周报草稿',
    '',
    '- 项目：' + plain(path.basename(repository)),
    '- 周期：' + period.start + ' 至 ' + period.end + '（北京时间，含首尾日期）',
    '- Git 范围：' + plain(gitRef) + (revision ? '（' + revision.slice(0, 12) + '）' : '') + ' 中的非合并提交，按提交时间纳入',
    '',
    '## 本周代码进展',
    '',
  ]
  if (!commits.length) lines.push('本周期没有收录 Git 提交。', '')
  for (const [category, title] of Object.entries(categories)) {
    const items = commits.filter(commit => commit.category === category)
    if (!items.length) continue
    lines.push('### ' + title, '')
    const subjects = new Map()
    for (const item of items) {
      const subject = item.subject || '（无提交说明）'
      if (!subjects.has(subject)) subjects.set(subject, [])
      subjects.get(subject).push('`' + item.id.slice(0, 12) + '`')
    }
    for (const [subject, evidence] of subjects) {
      lines.push('- ' + plain(subject) + '（Git ' + evidence.join('、') + '）')
    }
    lines.push('')
  }

  lines.push('## 上周计划对照', '')
  if (!plans.length) lines.push('本次没有可对照的上周计划。', '')
  for (const plan of plans) {
    lines.push('- **' + plan.id + ' · ' + planLabels[plan.status] + '** ' + plain(plan.title)
      + '（上周计划来源：' + noteLocation(plan) + '）')
    for (const note of plan.noteEvidence) {
      lines.push('  - 本周依据：' + plain(note.text) + '（' + noteLocation(note) + '）')
    }
    if (plan.relatedCommits.length) {
      lines.push('  - 相关提交：' + plan.relatedCommits.map(id => '`' + id.slice(0, 12) + '`').join('、') + '，请核对完成情况。')
    }
  }
  if (plans.length) lines.push('')

  lines.push('## 本周补充记录', '')
  if (!notes.length) lines.push('可补充测试结果、联调进展、受阻原因或未提交的工作。', '')
  for (const note of notes) lines.push('- ' + plain(note.text.replace(/^[-*+]\s+/, '')) + '（' + noteLocation(note) + '）')
  if (notes.length) lines.push('')

  lines.push('## 下周计划', '')
  const unfinished = plans.filter(plan => plan.status !== 'done')
  if (unfinished.length) {
    lines.push('以下从上一份周报带入，请在定稿时确认是否继续及其优先级。', '')
    for (const plan of unfinished) lines.push('- ' + plain(plan.title))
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
