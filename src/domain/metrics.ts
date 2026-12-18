import type { Experiment, HistoryTimeline } from './models.js'

const same = (a: Experiment, b: Experiment) =>
  (
    [
      'status',
      'reason',
      'startedAt',
      'scope',
      'conditions',
      'revision',
      'metric',
      'value',
      'unit',
      'threshold',
      'op',
    ] as const
  ).every(k => a[k] === b[k])

// 同一场景、同一批次只能计一次。重复申报若内容矛盾，保留出处，禁止按读取顺序覆盖。
export function combine(list: Experiment[]) {
  const unique = new Map<string, Experiment>()
  for (const entry of list) {
    const key = entry.scenario + '@' + entry.runId
    const prior = unique.get(key)
    if (!prior) unique.set(key, { ...entry })
    else if (!same(prior, entry)) {
      prior.status = 'conflicting'
      prior.reason = '同场景同批次的记录不一致，另见 ' + entry.source + ' 记录 ' + entry.line
    }
  }
  return [...unique.values()]
}

// 比较同一场景最近一次可用的测量。条件指纹来自实验方，包括数据集、环境、负载和采样窗口。
export function compareMetrics(current: Experiment[], history: Pick<HistoryTimeline, 'prior'>) {
  for (const item of current) {
    if (item.value === undefined || !item.metric || !['passed', 'failed'].includes(item.status)) continue
    const previous = history.prior
      .slice()
      .reverse()
      .flatMap(p => p.experiments ?? [])
      .filter(
        x =>
          x.scenario === item.scenario &&
          x.metric === item.metric &&
          ['passed', 'failed'].includes(x.status),
      )
    if (!previous.length) continue
    const matching = previous
      .filter(
        x =>
          x.unit === item.unit &&
          item.conditions &&
          x.conditions === item.conditions &&
          item.scope &&
          x.scope === item.scope,
      )
      .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0]
    if (matching?.value === undefined) {
      item.comparison = '条件、范围或单位缺失或不同，暂不比较'
      continue
    }
    const diff = item.value - matching.value
    const delta =
      matching.value === 0
        ? '基线为零，仅列原值'
        : ((diff / Math.abs(matching.value)) * 100).toFixed(2) + '%'
    item.comparison =
      '对照 ' +
      matching.runId +
      '，' +
      matching.value +
      ' → ' +
      item.value +
      ' ' +
      item.unit +
      '（' +
      delta +
      '）'
  }
}
