import { posix as path } from 'node:path'
import type { FileTree, WeeklyOptions } from './contracts.js'
import type { Experiment, Period, GitHistory, CodeContext } from '../domain/models.js'
import { git } from '../infrastructure/git/client.js'
import { ensureActive, WeeklyError } from '../shared/errors.js'
import { readText } from '../infrastructure/text.js'
import { metricRows } from '../infrastructure/metric-rows.js'
import { asRow, type RawRow, metricResult, deliveryResult } from '../domain/experiments.js'
import { combine } from '../domain/metrics.js'

const summaryName = /(?:^|\/)verification\.json$/i
const metricsName = /(?:^|\/)weekly-experiments\.(csv|json|jsonl|log)$/i
const maxRows = 60
export async function collectExperiments(
  report: GitHistory & CodeContext,
  snapshot: FileTree,
  period: Period,
  options: WeeklyOptions,
) {
  // 只替换调用方指定的判定器。DSH 参数没有此选项，文件内容也不能注册规则。
  const { metric = metricResult, delivery = deliveryResult } = options.experimentStrategies ?? {}
  const { signal, experimentFiles = [] } = options
  const { repository, warnings, modifiedFiles } = report
  if (
    !Array.isArray(experimentFiles) ||
    experimentFiles.length > 8 ||
    experimentFiles.some(f => typeof f !== 'string' || !f.trim() || f.includes('\0'))
  ) {
    throw new WeeklyError('INVALID_ARGUMENT', 'experiment_files 最多接受 8 个有效文件路径。')
  }
  const result: Experiment[] = []
  const { tree, tip } = snapshot
  const read = async (file: string) => {
    const hash = tree.get(file)
    if (!hash) return null
    const raw = await git(repository, ['cat-file', 'blob', hash], signal, undefined, 192 * 1024)
    return raw.replace(/^\uFEFF/, '')
  }
  const changed = new Set(modifiedFiles)
  const candidates = new Set<string>()
  for (const file of modifiedFiles) {
    if ((summaryName.test(file) || metricsName.test(file)) && tree.has(file)) candidates.add(file)
    // 汇总可能早已提交，本周只增加了对应的明细。
    if (file.endsWith('.json')) {
      const summary = path.join(path.dirname(file), 'verification.json')
      if (tree.has(summary)) candidates.add(summary)
    }
  }
  if (candidates.size > 12) warnings.push('仅扫描前 12 份实验汇总或指标文件。')
  function metrics(file: string, raw: string, origin: string) {
    const rows = metricRows(file, raw)
    for (const { row, line } of rows) {
      if (result.length >= maxRows) break
      try {
        result.push({ ...metric(row, file, line, period), origin })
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
      if (raw === null) continue
      if (metricsName.test(file)) {
        metrics(file, raw, tip)
        continue
      }
      const summary = asRow(JSON.parse(raw))
      if (
        !Array.isArray(summary?.cases) ||
        !summary.cases.some(r => r && 'ship_unique_messages' in Object(r))
      )
        continue
      for (const [index, row] of summary.cases.map(asRow).entries()) {
        if (result.length >= maxRows) break
        if (typeof row?.case !== 'string' || !/^[\w.-]{1,100}$/.test(row.case)) {
          warnings.push(file + ' 有无效的场景名，已跳过。')
          continue
        }
        const detail = path.join(path.dirname(file), row.case + '.json')
        if (!changed.has(file) && !changed.has(detail)) continue
        let data: RawRow | undefined
        try {
          const content = await read(detail)
          if (content !== null) data = asRow(JSON.parse(content))
        } catch {
          ensureActive(signal)
          warnings.push(detail + ' 无法解析，按待核对处理。')
        }
        try {
          result.push({
            ...delivery(row, summary, data, file, detail, index + 1, period),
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
