/**
 * 取材边界：默认从本周发生变更的 Git 资料读取。显式提供的通用实验文件可在工作区外，
 * 它们单独标记为本地材料，不用今天的文件替换历史提交的内容。
 */
import { posix as path } from 'node:path'
import { ensureActive, git, WeeklyError } from './git.js'
import { readText } from './inputs.js'
import { metricRows, metricResult, deliveryResult } from './experiments.js'

const summaryName = /(?:^|\/)verification\.json$/i
const metricsName = /(?:^|\/)weekly-experiments\.(csv|json|jsonl|log)$/i
const maxRows = 60
const same = (a, b) =>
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
  ].every(k => a[k] === b[k])

// 同一场景、同一批次只能计一次。重复申报若内容矛盾，保留出处，禁止按读取顺序覆盖。
function combine(list) {
  const unique = new Map()
  for (const entry of list) {
    const key = entry.scenario + '@' + entry.runId
    const prior = unique.get(key)
    if (!prior) unique.set(key, entry)
    else if (!same(prior, entry)) {
      prior.status = 'conflicting'
      prior.reason = '同场景同批次的记录不一致，另见 ' + entry.source + ' 记录 ' + entry.line
    }
  }
  return [...unique.values()]
}

export async function collectExperiments(report, snapshot, period, options) {
  const { signal, experimentFiles = [] } = options
  const { repository, warnings, modifiedFiles } = report
  if (
    !Array.isArray(experimentFiles) ||
    experimentFiles.length > 8 ||
    experimentFiles.some(f => typeof f !== 'string' || !f.trim() || f.includes('\0'))
  ) {
    throw new WeeklyError('INVALID_ARGUMENT', 'experiment_files 最多接受 8 个有效文件路径。')
  }
  const result = []
  const { tree, tip } = snapshot
  const read = async file => {
    const hash = tree.get(file)
    if (!hash) return null
    const raw = await git(repository, ['cat-file', 'blob', hash], signal, undefined, 192 * 1024)
    return raw.replace(/^\uFEFF/, '')
  }
  const changed = new Set(modifiedFiles)
  const candidates = new Set()
  for (const file of modifiedFiles) {
    if ((summaryName.test(file) || metricsName.test(file)) && tree.has(file)) candidates.add(file)
    // 汇总可能早已提交，本周只增加了对应的明细。
    if (file.endsWith('.json')) {
      const summary = path.join(path.dirname(file), 'verification.json')
      if (tree.has(summary)) candidates.add(summary)
    }
  }
  if (candidates.size > 12) warnings.push('仅扫描前 12 份实验汇总或指标文件。')
  function metrics(file, raw, origin) {
    const rows = metricRows(file, raw)
    for (const { row, line } of rows) {
      if (result.length >= maxRows) break
      try {
        result.push({ ...metricResult(row, file, line, period), origin })
      } catch {
        warnings.push(file + ' 记录 ' + line + ' 的场景或批次无效。')
      }
    }
  }
  // 显式指定的文件先读。路径填错应让用户修正，不能静默切换到别的文件。
  for (const requested of experimentFiles) {
    const { source, text } = await readText(repository, requested, signal, true)
    try {
      metrics(source, text, 'local')
    } catch {
      throw new WeeklyError(
        'INVALID_ARGUMENT',
        source + ' 的实验记录格式有误，请核对 JSON、CSV 或逐行 JSON 格式。',
      )
    }
  }
  for (const file of [...candidates].slice(0, 12)) {
    ensureActive(signal)
    if (result.length >= maxRows) break
    try {
      const raw = await read(file)
      if (metricsName.test(file)) {
        metrics(file, raw, tip)
        continue
      }
      const summary = JSON.parse(raw)
      if (
        !Array.isArray(summary?.cases) ||
        !summary.cases.some(r => r && 'ship_unique_messages' in Object(r))
      )
        continue
      for (const [index, row] of summary.cases.entries()) {
        if (result.length >= maxRows) break
        if (typeof row?.case !== 'string' || !/^[\w.-]{1,100}$/.test(row.case)) {
          warnings.push(file + ' 有无效的场景名，已跳过。')
          continue
        }
        const detail = path.join(path.dirname(file), row.case + '.json')
        if (!changed.has(file) && !changed.has(detail)) continue
        let data
        try {
          data = JSON.parse(await read(detail))
        } catch {
          ensureActive(signal)
          warnings.push(detail + ' 无法解析，按待核对处理。')
        }
        try {
          result.push({
            ...deliveryResult(row, summary, data, file, detail, index + 1, period),
            origin: tip,
          })
        } catch {
          warnings.push(file + ' 记录 ' + (index + 1) + ' 的批次无效。')
        }
      }
    } catch {
      ensureActive(signal)
      warnings.push('无法读取或解析实验材料 ' + file + '，请核对格式和大小。')
    }
  }
  if (result.length >= maxRows) warnings.push('实验记录达到 60 条上限，可能有资料未纳入，请分批核对。')
  return combine(result)
}

// 比较同一场景最近一次可用的测量。条件指纹来自实验方，包括数据集、环境、负载和采样窗口。
export function compareMetrics(current, history) {
  for (const item of current) {
    if (!item.metric || !['passed', 'failed'].includes(item.status)) continue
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
    if (!matching) {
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
