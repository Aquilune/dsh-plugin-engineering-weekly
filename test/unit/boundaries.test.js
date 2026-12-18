import test from 'node:test'
import assert from 'node:assert/strict'
import { readWeeklyInputs } from '../../dist/application/inputs.js'
import { compareMetrics } from '../../dist/domain/metrics.js'

test('第 41 行复测失败仍须参与验收，不能因展示截断而结项', async () => {
  const carried = [
    {
      id: 'P1',
      title: '#42 导出',
      tickets: ['#42'],
      source: 'plan.md',
      line: 1,
      criteria: [{ id: 'empty', title: '空数据仍有表头', source: 'plan.md', line: 2 }],
    },
  ]
  const notes = [
    '验收通过 #42/empty：第一次成功',
    ...Array(39).fill('一般进展说明'),
    '验收失败 #42/empty：复测返回 500',
  ].join('\n')
  const result = await readWeeklyInputs(process.cwd(), { carried, notes }, [], [])
  assert.equal(result.plans[0].status, 'pending_confirmation')
  assert.equal(result.plans[0].acceptanceStatus, 'conflicting')
  assert.equal(result.plans[0].criteria[0].evidence.at(-1).line, 41)
})

test('实验范围必须明确；条件相同但范围缺失不能计算涨幅', () => {
  const row = { scenario: 'tokenize', metric: 'rate', conditions: '4cpu', status: 'passed', unit: 'qps' }
  for (const [before, after] of [
    ['', ''],
    ['接口', ''],
    ['接口', '全链路'],
    ['接口', '接口'],
  ]) {
    const current = [{ ...row, scope: after, value: 100 }]
    compareMetrics(current, {
      prior: [{ experiments: [{ ...row, scope: before, value: 80, runId: 'r1' }] }],
    })
    assert.match(current[0].comparison, before && before === after ? /25\.00%/ : /暂不比较/)
  }
})
