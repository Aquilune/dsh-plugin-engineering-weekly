// 实验规则使用小样本，检查成功标志与原始观测互相矛盾时的行为。
import assert from 'node:assert/strict'
import test from 'node:test'
import { deliveryResult, metricResult } from '../../dist/domain/experiments.js'

const period = { start: '2026-12-07', end: '2026-12-13' }
test('消息总量相同仍可能漏收；错批次和缺失暂停期观测不可认定通过', () => {
  const item = {
    case: 'pause-recovery',
    run_id: 'r',
    ship_unique_messages: 3,
    ship_duplicates_observed: 0,
    shore_pubacks: 3,
    success: true,
    stream_counts: { shore_out: 3, cloud_in: 3, cloud_out: 3, ship_in: 3 },
  }
  const data = {
    run_id: 'r',
    count: 3,
    started_at: '2026-12-06T16:00:00Z',
    cloud_unique_sequences: [1, 2, 3],
    ship_unique_sequences: [3, 2, 1],
    ship_duplicates: 0,
    cloud_duplicates: 0,
    shore_pubacks: 3,
    success: true,
  }
  const stop = { run_id: 'r', cloud_in: 3, cloud_out: 0, bypass_observed: false }
  const check = (detail = {}, row = {}, pause = stop) =>
    deliveryResult(
      { ...item, ...row },
      { during_stop: pause },
      { ...data, ...detail },
      'verification.json',
      'case.json',
      1,
      period,
    )
  assert.equal(check().status, 'passed')
  assert.equal(check({ run_id: 'other' }).status, 'unverified')
  assert.equal(check({}, {}, null).status, 'unverified')
  assert.equal(check({}, {}, { ...stop, cloud_out: 1 }).status, 'conflicting')
  assert.equal(check({ ship_unique_sequences: [1, 1, 3] }).status, 'conflicting')
  const fail = check(
    { ship_unique_sequences: [1, 1, 3], success: false, ship_duplicates: 1 },
    { ship_unique_messages: 2, ship_duplicates_observed: 1, success: false },
  )
  assert.equal(fail.status, 'failed')
  assert.match(fail.reason, /缺少序号 2/)
})
test('无时区、跨北京时间边界、空值与伪造成功均不能自动通过', () => {
  const row = {
    case: 'latency',
    run_id: 'r',
    started_at: '2026-12-13T15:59:59Z',
    metric: 'p95',
    value: 0,
    unit: 'ms',
    op: '<=',
    threshold: 10,
  }
  const status = changes => metricResult({ ...row, ...changes }, 'sample.json', 1, period).status
  assert.equal(status({}), 'passed')
  assert.equal(status({ value: 11 }), 'failed')
  assert.equal(status({ value: 11, success: true }), 'conflicting')
  for (const value of ['', null, true, 'NaN']) assert.equal(status({ value }), 'unverified')
  for (const started_at of ['2026-12-13T16:00:00Z', '2026-12-13T00:00:00', '2026-12-31'])
    assert.equal(status({ started_at }), 'unverified')
})
