// 识别 #42 或 PROJ-42。边界条件减少从路径和长标识符中误取编号的机会。
const issuePattern = /(?<![\w/])#\d{1,16}(?!\w)|\b[A-Z][A-Z0-9]{1,23}-\d{1,16}\b/g

// 同一标题和尾注可能都包含 #42。Set 按首次出现顺序去重，避免误当作共享提交。
export function ticketIds(text) {
  return [...new Set(text.match(issuePattern) ?? [])]
}

// 单工单提交按编号放入 Map。无编号的保留在原始提交列表，多工单的由报告单列展示。
// 计划本身也可能引用多个工单，因此通过 includes 查找所有关联计划。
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
// 例：“验收失败 #42/empty：返回 500”。三个捕获组为结论、目标计划或工单、验收项编号。
// 冒号后必须有实际说明，只有标签的笔记不能作为证据。
const evidencePattern =
  /^(?:[-*+]\s+)?(验收通过|验收失败|验收受阻)\s+([^\s/:：]+)\/([^\s/:：]+)\s*[:：]\s*\S/

/**
 * 先取风险更高的状态，再看是否仍缺证据。
 * 例如 [passed, unverified] 得到 partial，[passed, failed] 仍是 failed。
 * 没有声明验收标准与声明了但未验证是两种状态，交给 inputs.js 分别处理。
 */
function summarize(criteria) {
  if (!criteria.length) return 'not_defined'
  const statuses = new Set(criteria.map(criterion => criterion.status))
  for (const status of ['failed', 'conflicting', 'blocked']) {
    if (statuses.has(status)) return status
  }
  if (statuses.has('unverified')) return statuses.has('passed') ? 'partial' : 'unverified'
  return 'passed'
}

/**
 * 把笔记映射为逐项证据。计划编号 P1 在本次报告内唯一，工单号则可能对应多个计划。
 * 同一项出现矛盾结果时全部保留，避免只按笔记顺序采用最后一条结论。
 */
export function assessAcceptance(plans, notes, warnings, experiments = []) {
  // 两级索引：计划编号 → 验收项编号 → 笔记数组。不同计划可以各有一个名为 empty 的验收项。
  const evidence = new Map(plans.map(plan => [plan.id, new Map()]))
  for (const note of notes) {
    // 绑定由用户在本期笔记明确给出。仓库内一个自称成功的 JSON 不能自行决定哪个计划结项。
    const binding =
      /^(?:[-*+]\s+)?绑定实验\s+([^\s/:：]+)\/([^\s/:：]+)\s*[:：]\s*([^@\s]+)@([^@\s]+)$/.exec(
        note.text,
      )
    const marker = binding ? [binding[0], null, binding[1], binding[2]] : evidencePattern.exec(note.text)
    if (!marker) {
      if (/^(?:[-*+]\s+)?绑定实验/.test(note.text))
        warnings.push('请按“绑定实验 P1/load：场景@批次”填写。')
      if (/^(?:[-*+]\s+)?验收(?:通过|失败|受阻)(?:\s|[:：]|$)/.test(note.text)) {
        warnings.push(note.source + ' 第 ' + note.line + ' 行的验收记录缺少计划、验收项或结果说明。')
      }
      continue
    }
    const [, outcome, target, criterionId] = marker
    // 同时匹配目标和验收项，只有唯一候选才能入账。若两项计划都含 #42/empty，需改用 P1/empty。
    const candidates = plans.filter(
      plan =>
        (plan.id === target || plan.tickets.includes(target)) &&
        plan.criteria.some(criterion => criterion.id === criterionId),
    )
    if (candidates.length !== 1) {
      warnings.push(
        target +
          '/' +
          criterionId +
          (candidates.length
            ? ' 对应多项计划，请用 P1 等计划编号明确归属。'
            : ' 在上周计划中未找到对应验收项。'),
      )
      continue
    }
    const criteria = evidence.get(candidates[0].id)
    if (!criteria.has(criterionId)) criteria.set(criterionId, [])
    if (binding) {
      const result = experiments.find(e => e.scenario === binding[3] && e.runId === binding[4])
      const key = binding[3] + '@' + binding[4]
      if (!result) warnings.push('本期未找到实验 ' + key + '，不能作为通过依据。')
      criteria
        .get(criterionId)
        .push({
          ...note,
          outcome: result?.status ?? 'unverified',
          text:
            note.text +
            ' · ' +
            (result
              ? result.reason + '（' + result.source + ' 记录 ' + result.line + '）'
              : '缺少本轮证据'),
        })
    } else criteria.get(criterionId).push({ ...note, outcome: outcomes[outcome] })
  }
  return plans.map(plan => {
    const criteria = plan.criteria.map(criterion => {
      const records = evidence.get(plan.id).get(criterion.id) ?? []
      // 重复的“通过”只算一种结论；若同时出现“通过”和“失败”，应标为冲突，不能按票数决定。
      const recorded = new Set(records.map(record => record.outcome))
      const pending = recorded.delete('unverified')
      const status =
        recorded.size > 1
          ? 'conflicting'
          : pending && recorded.has('passed')
            ? 'unverified'
            : ([...recorded][0] ?? 'unverified')
      return { ...criterion, status, evidence: records }
    })
    return { ...plan, criteria, acceptanceStatus: summarize(criteria) }
  })
}
