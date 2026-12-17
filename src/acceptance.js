const issuePattern = /(?<![\w/])#\d{1,16}(?!\w)|\b[A-Z][A-Z0-9]{1,23}-\d{1,16}\b/g

export function ticketIds(text) {
  return [...new Set(text.match(issuePattern) ?? [])]
}

export function groupWorkItems(commits, plans) {
  const groups = new Map()
  for (const commit of commits) {
    if (commit.tickets.length !== 1) continue
    const [id] = commit.tickets
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id).push(commit)
  }
  return [...groups].map(([id, changes]) => ({
    id,
    commitIds: changes.map(commit => commit.id),
    categories: [...new Set(changes.map(commit => commit.category))],
    planIds: plans.filter(plan => plan.tickets.includes(id)).map(plan => plan.id),
  }))
}

const outcomes = { 验收通过: 'passed', 验收失败: 'failed', 验收受阻: 'blocked' }
const evidencePattern = /^(?:[-*+]\s+)?(验收通过|验收失败|验收受阻)\s+([^\s/:：]+)\/([^\s/:：]+)\s*[:：]\s*\S/

function summarize(criteria) {
  if (!criteria.length) return 'not_defined'
  const statuses = new Set(criteria.map(criterion => criterion.status))
  for (const status of ['failed', 'conflicting', 'blocked']) {
    if (statuses.has(status)) return status
  }
  if (statuses.has('unverified')) return statuses.has('passed') ? 'partial' : 'unverified'
  return 'passed'
}

export function assessAcceptance(plans, notes, warnings) {
  const evidence = new Map(plans.map(plan => [plan.id, new Map()]))
  for (const note of notes) {
    const marker = evidencePattern.exec(note.text)
    if (!marker) {
      if (/^(?:[-*+]\s+)?验收(?:通过|失败|受阻)(?:\s|[:：]|$)/.test(note.text)) {
        warnings.push(note.source + ' 第 ' + note.line + ' 行的验收记录缺少计划、验收项或结果说明。')
      }
      continue
    }
    const [, outcome, target, criterionId] = marker
    const candidates = plans.filter(plan =>
      (plan.id === target || plan.tickets.includes(target)) && plan.criteria.some(criterion => criterion.id === criterionId))
    if (candidates.length !== 1) {
      warnings.push(target + '/' + criterionId + (candidates.length
        ? ' 对应多项计划，请用 P1 等计划编号明确归属。'
        : ' 在上周计划中未找到对应验收项。'))
      continue
    }
    const criteria = evidence.get(candidates[0].id)
    if (!criteria.has(criterionId)) criteria.set(criterionId, [])
    criteria.get(criterionId).push({ ...note, outcome: outcomes[outcome] })
  }
  return plans.map(plan => {
    const criteria = plan.criteria.map(criterion => {
      const records = evidence.get(plan.id).get(criterion.id) ?? []
      const recorded = new Set(records.map(record => record.outcome))
      const status = recorded.size > 1 ? 'conflicting' : (records[0]?.outcome ?? 'unverified')
      return { ...criterion, status, evidence: records }
    })
    return { ...plan, criteria, acceptanceStatus: summarize(criteria) }
  })
}
