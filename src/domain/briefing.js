import { offset } from './period.js'
import { currentRecord } from './snapshot.js'
// P1 会因重排而改变。仅在两期都唯一时按单工单号追踪改名，其他情况按完整标题。
const byTitle = plan => plan.title.normalize().trim().replace(/\s+/g, ' ')
function samePlan(plan, other) {
  if (plan.tickets.length === 1 && other.tickets.length === 1)
    return plan.tickets[0] === other.tickets[0]
  return byTitle(plan) === byTitle(other)
}

/**
 * 根据历史和本期快照生成组会材料。长期备忘看全部 prior；近期成果和修复频率只看 records。
 * 应用层决定是否持久化，这里仅构造 snapshot 和 briefing 两个对象。
 */
export function buildBriefing(report, history) {
  const snapshot = currentRecord(report)
  const records = [...history.recent, snapshot]
  // 按时间重放事件。同一类别与编号更新为最新说明；“已解决”会移除对应“未解决”提醒。
  // 旧快照仍保留当时的事实。Map 更新已有键的值时不会改变其原有插入顺序。
  const memory = new Map()
  for (const entry of [...history.prior, snapshot]) {
    for (const event of entry.events) {
      const key = event.kind + ':' + event.key
      if (event.kind === '已解决') memory.delete('未解决:' + event.key)
      memory.set(key, event)
    }
  }
  const alerts = [],
    questions = []
  // 已结项的计划不会自动带入新的一周。相关文件再次改动时只建议复测，保留原验收结论。
  const changed = new Set(report.modifiedFiles)
  const completed = []
  for (const record of history.recent.slice().reverse()) {
    for (const plan of record.plans) {
      if (completed.some(p => samePlan(p, plan)) || report.plans.some(p => samePlan(p, plan))) continue
      completed.push(plan)
      if (plan.acceptanceStatus !== 'passed' || plan.status !== 'done') continue
      const touched = plan.files?.filter(file => changed.has(file)) ?? []
      if (touched.length)
        alerts.push(
          plan.title +
            ' 在 ' +
            record.end +
            ' 验收通过，相关文件再次变更，建议复测 ' +
            touched.slice(0, 3).join('、'),
        )
    }
  }
  for (const e of report.experiments) {
    if (e.status !== 'passed') alerts.push(e.scenario + '@' + e.runId + ' 需复核，' + e.reason)
    if (e.status === 'conflicting') questions.push(e.scenario + ' 的原始记录和汇总结论为什么不一致？')
    if (e.status === 'failed') questions.push(e.scenario + ' 在哪一步未达标，下一次验证怎样复现？')
    if (e.comparison) questions.push(e.scenario + ' 与历史实验的负载和环境是否一致？')
    if (e.status === 'passed' && !e.revision)
      questions.push('哪些实验能对应到具体被测版本？还需要补充哪些版本信息？')
  }
  if (report.experiments.some(e => e.detail))
    questions.push('交付实验从哪个入口开始，到哪个订阅结束？是否包含上游应用？')
  // 从本期计划反查历史。timeline 展示匹配到的轨迹，count 只统计截至本期连续未结的完整周数。
  const tasks = report.plans.map(plan => {
    const timeline = []
    let count = 0,
      last
    for (const entry of [...history.prior, snapshot]) {
      const matches = entry.plans.filter(p => samePlan(p, plan))
      // 没有记录或同名计划不唯一时，无法断定是同一个任务连续未结，因此重新计数。
      if (matches.length !== 1 || report.plans.filter(p => samePlan(p, plan)).length !== 1) {
        count = 0
        last = undefined
        continue
      }
      const [item] = matches
      if (!last || offset(last, 1) !== entry.start) count = 0
      // 起始日加 6 天等于结束日才算完整的一周。间隔、短周期和完成都会中断连续计数。
      const full = offset(entry.start, 6) === entry.end
      count = item.status === 'done' || !full ? 0 : count + 1
      last = entry.end
      timeline.push({ date: entry.end, status: item.status, acceptanceStatus: item.acceptanceStatus })
    }
    // 连续未结只说明值得追问；没有承诺截止日，不能据此给出实际逾期天数。
    if (count >= 2) {
      alerts.push(plan.title + '：连续 ' + count + ' 周未结项')
      questions.push(plan.title + ' 连续未结，卡在哪个环节？最早何时能提供验收证据？')
    }
    if (plan.acceptanceStatus === 'failed')
      questions.push(plan.title + ' 的失败项如何复现，修复后用什么回归验证？')
    return { title: plan.title, openWeeks: count, timeline: timeline.slice(-12) }
  })
  // 统计各文件出现在多少期修复记录中。多次触及同一个文件，不足以证明同一缺陷再次出现。
  const frequency = new Map()
  for (const entry of records) {
    for (const file of entry.fixes) frequency.set(file, (frequency.get(file) ?? 0) + 1)
  }
  for (const [file, n] of frequency) {
    if (n < 2) continue
    alerts.push(file + '：近四周有 ' + n + ' 期修复提交涉及此文件，建议核对是否反复回归')
    questions.push(file + ' 的多次修复是否同源？有哪些回归用例？')
  }
  const facts = [...memory.values()]
  for (const item of facts.filter(f => f.kind === '未解决'))
    alerts.push(item.key + ' 尚未解决：' + item.text)
  if (report.missingTests.length) questions.push('本周变更的边界情况由哪些现有测试或人工验证覆盖？')
  if (!questions.length) questions.push('哪些成果已有可展示的验证结果，哪些还需要补证据？')
  // 本期没有计划时，完成数为 0 只代表没有已确认完成的计划。实际代码进展看提交摘要。
  const summary = records.map(r => {
    const items = r.commits.filter(c => ['feature', 'fix'].includes(c.category))
    const outcomes = r.plans.filter(p => p.status === 'done').map(p => p.title)
    return (
      r.start +
      ' 至 ' +
      r.end +
      '：' +
      r.commits.length +
      ' 条提交，' +
      (r.plans.length ? '完成 ' + outcomes.length + ' 项' : '无计划可对照') +
      (outcomes.length ? '（' + outcomes.slice(0, 3).join('；') + '）' : '') +
      (items.length
        ? '；' +
          items
            .slice(0, 3)
            .map(c => c.subject + ' [' + c.id.slice(0, 8) + ']')
            .join('；')
        : '')
    )
  })
  // 对外限制备忘和追问的数量，避免组会材料过长；本期原始快照单独返回，供后续追溯。
  return {
    snapshot,
    briefing: {
      tasks,
      facts: facts.slice(-100),
      reviews: history.reviews ?? [],
      alerts,
      questions: [...new Set(questions)].slice(0, 6),
      summary,
    },
  }
}
