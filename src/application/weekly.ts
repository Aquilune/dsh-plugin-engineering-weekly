import path from 'node:path'
import { memoryModes, type Report, type HistoryTimeline } from '../domain/models.js'
import { WeeklyError, ensureActive } from '../shared/errors.js'
import { readCommits } from '../infrastructure/git/commits.js'
import { readPeriod } from '../domain/period.js'
import { readWeeklyInputs } from './inputs.js'
import { groupWorkItems } from '../domain/commits.js'
import { codeContext, snapshotTree } from '../infrastructure/git/changes.js'
import { collectExperiments } from './experiments.js'
import { compareMetrics } from '../domain/metrics.js'
import { splitTasks } from '../domain/tasks.js'
import { buildBriefing } from '../domain/briefing.js'
import { carriedPlans } from '../domain/snapshot.js'
import { openMemory } from '../infrastructure/memory/history.js'
import type { WeeklyOptions, OpenMemory } from './contracts.js'

/**
 * DSH、演示脚本和测试共用的入口。repository、start、end 确定取材范围。
 * 读取本地 Git 和可选资料，auto 模式还会保存本期快照。
 * 返回的 report 保留提交号、计划来源和证据，便于追溯每项结论。
 */
export async function buildWeeklyReport(
  options: WeeklyOptions,
  open: OpenMemory = openMemory,
): Promise<Report> {
  const { repository: directory, gitRef = 'HEAD', signal } = options
  if (typeof directory !== 'string' || !path.isAbsolute(directory) || directory.includes('\0')) {
    throw new WeeklyError('INVALID_ARGUMENT', 'repository 必须是本地 Git 工作区的绝对路径。')
  }
  if (typeof gitRef !== 'string' || !gitRef || gitRef.length > 256 || /[\r\n\0]/.test(gitRef)) {
    throw new WeeklyError('INVALID_ARGUMENT', 'git_ref 请填写有效的 Git 分支名、标签或提交号。')
  }
  // ① 校验周期，把用户传入的子目录和分支解析成仓库根目录及具体提交。
  const period = readPeriod(options.start, options.end)
  const git = await readCommits(directory, gitRef, period, signal)
  // ② off 完全跳过周报记忆；preview 允许参考历史；auto 还会写回。
  // 用 Git 返回的根目录作隔离依据，同一仓库的不同子目录可以共享进度。
  const mode = options.memoryMode ?? 'auto'
  if (!memoryModes.includes(mode)) throw new WeeklyError('INVALID_ARGUMENT', '无效的记忆模式。')
  const memory = mode === 'off' ? null : await open(git.repository, gitRef, signal, options.memoryRoot)
  const history: HistoryTimeline = memory
    ? await memory.load(period, git.warnings, signal)
    : { prior: [], recent: [], reviews: [] }
  // ③ 源码和实验共用同一提交快照。报告列出所有实验，只有笔记绑定的批次参与验收。
  const snapshotFiles = await snapshotTree(git, signal)
  const context = await codeContext(git, signal, snapshotFiles, options.languageAdapters)
  const experiments = await collectExperiments({ ...git, ...context }, snapshotFiles, period, options)
  compareMetrics(experiments, history)
  // ④ 优先使用本次明确提供的资料。carried 为回退计划，savedNotes 只复用同一期笔记。
  // 计划状态在 plans.ts 中重新计算，不直接沿用上周的通过结论。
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
  if (mode === 'auto' && memory) {
    try {
      await memory.save(snapshot)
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
