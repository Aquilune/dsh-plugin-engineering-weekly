import type { Commit, Plan, Change, Experiment, Task } from './models.js'
import { classify, ticketIds } from './commits.js'

/**
 * 一条提交可能同时修复问题和新增功能。保留原始提交分类，再生成独立的候选工作项视图。
 * 只在连接词之后存在明确的动作动词时拆分，不把普通名词列表切碎。
 */
const splitAt =
  /(?:并且|同时|并|以及|[，,；;、]|\s+and\s+|\s+&\s+)\s*(?=新增|修复|修正|添加|支持|实现|优化|重构|增加|补齐|补充|完善|验证|测试|(?:feat|fix|test|add|implement|refactor|docs)\b)/i

export function splitTasks(
  commits: Commit[],
  plans: Plan[],
  changes: Change[],
  experiments: Experiment[],
): Task[] {
  const groups = new Map<
    string,
    Omit<Task, 'commitIds' | 'runCandidates'> & { commitIds: Set<string>; runCandidates: Set<string> }
  >()
  for (const commit of commits) {
    const fragments = commit.subject
      .split(splitAt)
      .map(s => s.trim())
      .filter(Boolean)
    if (!fragments.length) fragments.push('（无提交说明）')
    const files = new Set(changes.find(c => c.commit === commit.id)?.files ?? [])
    const runs = experiments.filter(
      e => e.origin !== 'local' && (files.has(e.source) || files.has(e.detail)),
    )
    for (const title of fragments) {
      const category = classify(title)
      const tickets = commit.tickets.length <= 1 ? commit.tickets : ticketIds(title)
      const key = JSON.stringify([category, title, tickets])
      if (!groups.has(key))
        groups.set(key, {
          title,
          category,
          tickets,
          commitIds: new Set(),
          runCandidates: new Set(),
          planIds: plans.filter(p => p.tickets.some(id => tickets.includes(id))).map(p => p.id),
        })
      const item = groups.get(key)!
      item.commitIds.add(commit.id)
      for (const run of runs) item.runCandidates.add(run.scenario + '@' + run.runId)
    }
  }
  return [...groups.values()].map(item => ({
    ...item,
    commitIds: [...item.commitIds],
    runCandidates: [...item.runCandidates],
  }))
}
