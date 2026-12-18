/**
 * 周报主流程：上半部分收集并核对证据，返回普通对象；下半部分把该对象排成 Markdown。
 * 跟读案例：#42 已有功能提交，但空数据下载返回 500。观察 commits、plans 和
 * briefing 如何分别表达“有代码变化”“验收失败”和“组会需要讨论什么”。
 */

import path from 'node:path'
import { ensureActive, readCommits, WeeklyError } from './git.js'
import { readPeriod, readWeeklyInputs } from './inputs.js'
import { groupWorkItems } from './acceptance.js'
import { codeContext, snapshotTree } from './changes.js'
import { collectExperiments, compareMetrics } from './evidence.js'
import { splitTasks } from './tasks.js'
import { buildBriefing, carriedPlans, loadTimeline, projectDir, storeJSON } from './memory.js'

export { WeeklyError } from './git.js'

/**
 * DSH、演示脚本和测试共用的入口。repository、start、end 确定取材范围。
 * 读取本地 Git 和可选资料，auto 模式还会保存本期快照。
 * 返回的 report 保留提交号、计划来源和证据，便于追溯每项结论。
 */
export async function collectWeeklyProgress(options) {
  const { repository: directory, gitRef = 'HEAD', signal } = options
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || directory.includes('\0')) {
    throw new WeeklyError('INVALID_ARGUMENT', 'repository 必须是本地 Git 工作区的绝对路径。')
  }
  if (!gitRef || gitRef.length > 256 || /[\r\n\0]/.test(gitRef)) {
    throw new WeeklyError('INVALID_ARGUMENT', 'git_ref 请填写有效的 Git 分支名、标签或提交号。')
  }
  // ① 校验周期，把用户传入的子目录和分支解析成仓库根目录及具体提交。
  const period = readPeriod(options.start, options.end)
  const git = await readCommits(directory, gitRef, period, signal)
  // ② off 完全跳过周报记忆；preview 允许参考历史；auto 还会写回。
  // 用 Git 返回的根目录作隔离依据，同一仓库的不同子目录可以共享进度。
  const mode = options.memoryMode ?? 'auto'
  if (!['auto', 'preview', 'off'].includes(mode))
    throw new WeeklyError('INVALID_ARGUMENT', '无效的记忆模式。')
  const dir =
    mode === 'off' ? null : await projectDir(git.repository, gitRef, signal, options.memoryRoot)
  const history = await loadTimeline(dir, period, git.warnings, signal)
  // ③ 源码和实验共用同一提交快照。报告列出所有实验，只有笔记绑定的批次参与验收。
  const snapshotFiles = await snapshotTree(git, signal)
  const context = await codeContext(git, signal, snapshotFiles, options.languageAdapters)
  const experiments = await collectExperiments({ ...git, ...context }, snapshotFiles, period, options)
  compareMetrics(experiments, history)
  // ④ 优先使用本次明确提供的资料。carried 为回退计划，savedNotes 只复用同一期笔记。
  // 计划状态在 inputs.js 中重新计算，不直接沿用上周的通过结论。
  const { plans, notes } = await readWeeklyInputs(
    git.repository,
    {
      ...options,
      experiments,
      carried: carriedPlans(history),
      savedNotes: history.same?.notes,
    },
    git.commits,
    git.warnings,
  )
  const tasks = splitTasks(git.commits, plans, context.changes, experiments)
  const report = {
    ...git,
    gitRef,
    period,
    plans,
    notes,
    tasks,
    experiments,
    workItems: groupWorkItems(git.commits, plans),
    ...context,
  }
  // ⑤ 一次计算产生两个视图：snapshot 留给未来的周报，briefing 用于当前组会简报。
  const { snapshot, briefing } = buildBriefing(report, history)
  ensureActive(signal)
  // 写完才返回报告，否则界面可能显示“已保存”，但下周却读不到此次数据。
  if (mode === 'auto') {
    try {
      await storeJSON(history.file, snapshot)
    } catch (cause) {
      throw new WeeklyError('MEMORY_FAILED', '无法保存周报记忆，请检查本地目录或选择 preview。', {
        cause,
      })
    }
  }
  const maxDisplayedNotes = 40
  if (notes.length > maxDisplayedNotes) {
    report.warnings.push('普通笔记只展示前 40 行，验收及历史记录使用全部笔记。')
  }
  return { ...report, notes: notes.slice(0, maxDisplayedNotes), briefing, memoryMode: mode }
}

const categories = {
  feature: '新增功能',
  fix: '解决的问题',
  refactor: '重构与优化',
  test: '测试相关变更',
  docs: '文档更新',
  other: '其他提交',
}

// 计划状态回答“工作推进到哪”，验收状态回答“证据是否达标”。两者分开显示。
const planLabels = {
  done: '已完成',
  in_progress: '进行中',
  blocked: '受阻',
  pending_confirmation: '待确认',
}
const acceptanceLabels = {
  passed: '验收通过',
  failed: '验收失败',
  blocked: '验收受阻',
  unverified: '待验证',
  conflicting: '证据冲突',
  partial: '部分通过',
}
const discussionPriority = ['failed', 'conflicting', 'blocked', 'partial', 'unverified']

// 转义来自提交、路径和笔记的 Markdown 特殊符号，尽量按原文显示。
function plain(text) {
  return text.replace(/[\\`*_[\]<>|~&#]/g, '\\$&')
}

// 把来源和行号变成用户可以直接核对的定位信息。
function noteLocation(note) {
  return plain(note.source) + ' 第 ' + note.line + ' 行'
}

// 去掉笔记自带的列表符号，避免嵌入周报后多出一层项目符号。
function renderNote(note) {
  return plain(note.text.replace(/^[-*+]\s+/, '')) + '（' + noteLocation(note) + '）'
}

// 来源和行号一起标识原始记录。用 NUL 分隔，避免路径尾部的数字与行号混淆。
function noteKey(note) {
  return note.source + '\0' + note.line
}

// 只在展示时缩短提交号，关联与查找仍使用完整哈希。
function commitLinks(ids) {
  return ids.map(id => '`' + id.slice(0, 12) + '`').join('、')
}

// 单工单进展和共享提交分开呈现。共享重构可作为多项计划的依据，但不重复计功。
function renderWorkItems(lines, workItems, commits) {
  const shared = commits.filter(commit => commit.tickets?.length > 1)
  if (!workItems.length && !shared.length) return
  lines.push('## 本周工单进展', '')
  for (const item of workItems) {
    const plans = item.planIds.length ? '，关联上周计划 ' + item.planIds.join('、') : ''
    lines.push(
      '- **' +
        plain(item.id) +
        '** · ' +
        item.categories.map(category => categories[category]).join('、') +
        '（Git ' +
        commitLinks(item.commitIds) +
        plans +
        '）',
    )
  }
  if (shared.length) {
    lines.push('', '涉及多个工单的提交单独列出，供核对各工单的实际进展。', '')
    for (const commit of shared) {
      lines.push('- ' + plain(commit.tickets.join('、')) + '（Git ' + commitLinks([commit.id]) + '）')
    }
  }
  lines.push('')
}

/**
 * 生成组会议题，优先显示验收失败、冲突和阻塞。
 * flatMap 用 [] 表示跳过，用单元素数组表示一条带优先级的议题。
 */
function renderDiscussion(lines, plans) {
  const topics = plans.flatMap(plan => {
    const reason = plan.acceptanceStatus
    // indexOf 返回 -1 表示状态不在讨论优先级表中，例如已经通过或未定义验收项。
    const rank = discussionPriority.indexOf(reason)
    const line = (label, status) => {
      const criteria = (plan.criteria ?? []).filter(criterion => criterion.status === status)
      const detail = criteria.length
        ? '（' + criteria.map(criterion => plain(criterion.title)).join('、') + '）'
        : ''
      return '- ' + plan.id + ' · ' + label + ' · ' + plain(plan.title) + detail
    }
    if (rank >= 0 && rank <= 2) return [{ rank, text: line(acceptanceLabels[reason], reason) }]
    if (plan.status === 'blocked') return [{ rank: 2, text: line('需协调阻塞') }]
    if (rank >= 3 && plan.relatedCommits.length)
      return [{ rank, text: line(acceptanceLabels[reason], 'unverified') }]
    return []
  })
  if (topics.length) {
    topics.sort((a, b) => a.rank - b.rank)
    lines.push('## 组会待讨论', '', ...topics.map(topic => topic.text), '')
  }
}

/**
 * 此处只消费报告对象。调试时可反复渲染同一份数据，不会重复查询 Git 或写文件。
 * “下周计划”也是 inputs.js 会解析的输入，修改标题或列表层级前要检查跨周回用测试。
 */
export function renderWeeklyMarkdown(report) {
  const {
    period,
    commits,
    plans,
    notes,
    repository,
    gitRef,
    revision,
    warnings,
    workItems = [],
  } = report
  const lines = [
    '# 软件工程周报草稿',
    '',
    '- 项目：' + plain(path.basename(repository)),
    '- 周期：' + period.start + ' 至 ' + period.end + '（北京时间，含首尾日期）',
    '- Git 范围：' +
      plain(gitRef) +
      (revision ? '（' + revision.slice(0, 12) + '）' : '') +
      ' 中的非合并提交，按提交时间纳入',
    '',
  ]
  if (report.briefing) {
    const { summary, alerts, questions, tasks, facts } = report.briefing
    // 限制各小节的展示长度；slice 不会删掉原报告数组中的其余条目。
    const section = (title, rows, limit = 15) => {
      if (!rows.length) return
      lines.push('### ' + title, '', ...rows.slice(0, limit).map(row => '- ' + plain(row)))
      if (rows.length > limit) lines.push('- 另有 ' + (rows.length - limit) + ' 项，详见结构化结果。')
      lines.push('')
    }
    lines.push(
      '## 组会简报',
      '',
      '项目记忆：' +
        { auto: '本期已保存到本机', off: '关闭', preview: '仅读取，不保存' }[report.memoryMode] +
        '。',
      '',
    )
    section('近四周已有记录', summary, 28)
    section('进度与风险', alerts)
    section('导师可能追问', questions)
    section('DSH 编辑记录（文件级，非整份代码归属）', report.briefing.reviews)
    section(
      '任务轨迹',
      tasks.map(
        task =>
          task.title +
          '：' +
          task.timeline
            .map(step => {
              const [date, pair] = step.split(' ')
              const [state, check] = pair.split('/')
              return (
                date +
                ' ' +
                planLabels[state] +
                (acceptanceLabels[check] ? ' · ' + acceptanceLabels[check] : '')
              )
            })
            .join(' → '),
      ),
    )
    section(
      '项目备忘（笔记来源）',
      facts
        .slice()
        .reverse()
        .map(f => f.date + ' ' + f.kind + ' ' + f.key + '：' + f.text),
    )
    if (report.experiments?.length) {
      lines.push('## 实验核验', '', '以记录中的范围、时间和阈值为准。归档提交与被测版本分别列出。', '')
      const grouped = Map.groupBy(report.experiments, e => e.origin + '\0' + e.source)
      for (const batch of grouped.values()) {
        const { origin, source } = batch[0]
        lines.push(
          '### ' +
            plain(source) +
            '（' +
            (origin === 'local' ? '本地文件' : '归档快照 ' + origin.slice(0, 12)) +
            '）',
          '',
        )
        for (const e of batch) {
          lines.push(
            '- **' +
              (e.status === 'passed' ? '本轮达标' : acceptanceLabels[e.status]) +
              '** ' +
              plain(e.scenario + '@' + e.runId) +
              ' · ' +
              plain(e.reason) +
              '（记录 ' +
              e.line +
              (e.detail ? '，明细 ' + plain(e.detail) : '') +
              '）',
          )
          lines.push(
            '  - ' +
              plain(e.startedAt || '时间待核对') +
              ' · 被测版本 ' +
              plain(e.revision || '未注明') +
              ' · 范围 ' +
              plain(e.scope || '未注明') +
              (e.conditions ? ' · 条件 ' + plain(e.conditions) : ''),
          )
          if (e.comparison) lines.push('  - ' + plain(e.comparison))
        }
        lines.push('')
      }
    }
    if (report.modifiedFiles.length) {
      lines.push(
        '## 变更与测试线索',
        '',
        '依赖按静态导入关系推断，候选复测文件不代表实际执行或覆盖。',
        '',
      )
      const levels = { imports: '函数和依赖', functions: '函数', files: '文件' }
      section(
        '语言与分析范围',
        (report.languages ?? []).map(l => l.name + ' · ' + l.files + ' 份 · ' + levels[l.level]),
      )
      section('变更文件', report.modifiedFiles)
      section('变更函数', report.changedFunctions)
      section('可能受影响的模块', report.affectedModules)
      section(
        '建议复测',
        (report.impacts ?? []).filter(i => i.tests.length).map(i => i.file + ' → ' + i.tests.join('、')),
      )
      section('待核对测试', report.missingTests)
    }
  }
  renderWorkItems(lines, workItems, commits)
  lines.push('## 本周代码进展', '')
  if (!commits.length) lines.push('本周期没有收录 Git 提交。', '')
  if (report.tasks?.length)
    lines.push(
      '按提交标题拆分的候选工作项，共涉及 ' + commits.length + ' 条提交。同一条提交可对应多项工作。',
      '',
    )
  for (const [category, title] of Object.entries(categories)) {
    const items = (report.tasks ?? commits).filter(item => item.category === category)
    if (!items.length) continue
    lines.push('### ' + title, '')
    // 相同标题合为一行，但保留每个提交号。标题相同并不代表只有一次提交。
    const subjects = new Map()
    for (const item of items) {
      const subject = item.title || item.subject || '（无提交说明）'
      if (!subjects.has(subject)) subjects.set(subject, new Set())
      for (const id of item.commitIds ?? [item.id]) subjects.get(subject).add(id)
    }
    for (const [subject, evidence] of subjects) {
      lines.push('- ' + plain(subject) + '（Git ' + commitLinks([...evidence]) + '）')
    }
    lines.push('')
  }

  lines.push('## 上周计划对照', '')
  if (!plans.length) lines.push('本次没有可对照的上周计划。', '')
  // 已经放在计划或验收项下的笔记，不在补充记录里重复显示。
  const seenNotes = new Set()
  for (const plan of plans) {
    const criteria = plan.criteria ?? []
    const acceptance = criteria.length ? ' · ' + acceptanceLabels[plan.acceptanceStatus] : ''
    lines.push(
      '- **' +
        plan.id +
        ' · ' +
        planLabels[plan.status] +
        '** ' +
        plain(plan.title) +
        acceptance +
        '（上周计划来源：' +
        noteLocation(plan) +
        '）',
    )
    for (const note of plan.noteEvidence) {
      lines.push('  - 本周依据：' + renderNote(note))
      seenNotes.add(noteKey(note))
    }
    if (plan.relatedCommits.length) {
      lines.push('  - 相关提交：' + commitLinks(plan.relatedCommits) + '。')
    }
    for (const criterion of criteria) {
      lines.push(
        '  - **' +
          acceptanceLabels[criterion.status] +
          '** ' +
          plain(criterion.id + ' · ' + criterion.title),
      )
      for (const note of criterion.evidence) {
        lines.push('    - ' + renderNote(note))
        seenNotes.add(noteKey(note))
      }
    }
  }
  if (plans.length) lines.push('')

  const additionalNotes = notes.filter(
    note => !seenNotes.has(noteKey(note)) && !/^#{1,6}(\s|$)/.test(note.text),
  )
  if (additionalNotes.length)
    lines.push('## 本周补充记录', '', ...additionalNotes.map(note => '- ' + renderNote(note)), '')

  renderDiscussion(lines, plans)
  lines.push('## 下周计划', '')
  // 只带入未完成计划和验收标准。下周要提交新的证据，因此不复制本次通过或失败记录。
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
  // 标明浅克隆、截断等取材缺口，帮助读者判断结论的适用范围。
  if (warnings.length) {
    lines.push('## 本次取材说明', '')
    for (const warning of warnings) lines.push('- ' + plain(warning))
    lines.push('')
  }
  return lines.join('\n')
}
