import test from 'node:test'
import assert from 'node:assert/strict'
import { taskTimeline } from '../../dist/domain/timeline.js'
import { carriedPlans } from '../../dist/domain/snapshot.js'
import { replayFacts } from '../../dist/domain/facts.js'

const plan = {
  title: '#42 导出',
  tickets: ['#42'],
  status: 'blocked',
  acceptanceStatus: 'failed',
  criteria: [{ id: 'empty', title: '空表头', source: 'plan.md', line: 8 }],
  outcomes: [{ id: 'empty', status: 'failed' }],
}
const week = (start, end, ...plans) => ({ start, end, plans })
const first = week('2026-11-30', '2026-12-06', plan)
const renamed = { ...plan, title: '#42 修复空数据下载' }
const second = week('2026-12-07', '2026-12-13', renamed)
test('工单改名后仍能连续跟踪；短周期、空档、重复工单均打断连续计数', () => {
  const trace = prior => taskTimeline(renamed, [renamed], [prior, second])
  assert.equal(trace(first).openWeeks, 2)
  assert.deepEqual(trace(first).timeline[0], {
    date: first.end,
    status: 'blocked',
    acceptanceStatus: 'failed',
  })
  for (const prior of [
    week('2026-12-01', first.end, plan),
    week('2026-11-23', '2026-11-29', plan),
    week(first.start, first.end, plan, renamed),
    week(first.start, first.end, { ...plan, status: 'done' }),
  ])
    assert.equal(trace(prior).openWeeks, 1)
})
test('同一期可重算已结束任务，跨周仅带入未结项的定义和标准', () => {
  const record = { ...first, plans: [plan, { ...plan, status: 'done', tickets: ['#65'] }] }
  const inherited = carriedPlans({ prior: [record] })
  assert.equal(inherited.length, 1)
  assert.deepEqual(inherited[0].criteria, plan.criteria)
  for (const key of ['status', 'outcomes', 'acceptanceStatus']) assert.ok(!(key in inherited[0]))
  assert.equal(carriedPlans({ prior: [], same: record }).length, 2)
})
test('已解决事件被编辑提示过滤时，仍会关闭同编号的历史提醒', () => {
  const records = [
    {
      events: [
        { kind: '未解决', key: 'BUG-1' },
        { kind: '未解决', key: 'BUG-2' },
      ],
    },
    { events: [{ kind: '已解决', key: 'BUG-1' }] },
  ]
  assert.deepEqual(
    replayFacts(records, e => e.kind === '未解决').map(e => e.key),
    ['BUG-2'],
  )
})
