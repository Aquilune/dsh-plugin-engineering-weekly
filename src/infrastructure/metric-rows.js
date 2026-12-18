import { parse } from 'csv-parse/sync'

// JSON、CSV、逐行 JSON 日志共享数值判定，禁止将空值、布尔值等隐式转换为 0。
export function metricRows(source, raw) {
  if (/\.csv$/i.test(source)) {
    return parse(raw, {
      bom: true,
      skip_empty_lines: true,
      trim: true,
      info: true,
      columns: names => {
        if (new Set(names).size !== names.length) throw Error('CSV 列名重复')
        return names
      },
    }).map(({ record, info }) => ({ row: record, line: info.lines }))
  }
  if (/\.(?:jsonl|log)$/i.test(source)) {
    return raw.split(/\r?\n/).flatMap((s, i) => (s.trim() ? [{ row: JSON.parse(s), line: i + 1 }] : []))
  }
  const data = JSON.parse(raw)
  const rows = Array.isArray(data) ? data : (data.experiments ?? [data])
  return rows.map((row, i) => ({ row, line: i + 1 }))
}
