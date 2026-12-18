import type { PlanStatus, AssessedPlan, Commit, Note, ReportPlan } from './models.js'

const planStatuses: Record<string, PlanStatus> = {
  完成: 'done',
  已完成: 'done',
  进行中: 'in_progress',
  受阻: 'blocked',
  待确认: 'pending_confirmation',
}

/**
 * 显式进度和逐项验收先分别计算，再按以下顺序合并：
 * ① 状态互相矛盾时要求确认；② 没有标准时参考显式进度；
 * ③ 有标准时，明确的未完成状态优先，否则需要全部通过才结项。
 */
function planStatus(plan: AssessedPlan, statuses: Set<PlanStatus>, warnings: string[]): PlanStatus {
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

// 区分“进度笔记”和“验收笔记”：前者用 P1 等编号标记进度，后者已由 acceptance.ts 核对。
export function comparePlans(
  plans: AssessedPlan[],
  commits: Commit[],
  notes: Note[],
  warnings: string[],
): ReportPlan[] {
  const planIds = new Set(plans.map(plan => plan.id))
  const signals = notes.flatMap(note => {
    const marker = /^(?:[-*+]\s+)?(已完成|完成|进行中|受阻|待确认)\s+(P[1-9]\d*)\s*[:：]\s*\S/.exec(
      note.text,
    )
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
    const candidates = commits.filter(
      commit =>
        commit.tickets.some(id => plan.tickets.includes(id)) ||
        (!plan.tickets.length && title.length >= 4 && commit.subject.toLowerCase().includes(title)),
    )
    return {
      ...plan,
      status: planStatus(plan, statuses, warnings),
      noteEvidence: linkedNotes.map(({ note }) => note),
      relatedCommits: candidates.slice(0, 8).map(commit => commit.id),
    }
  })
}
