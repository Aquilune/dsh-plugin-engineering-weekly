import { type RawRow, asRow } from '../domain/experiments.js'
import { parse } from 'csv-parse/sync'

// JSON、CSV、逐行 JSON 日志共享数值判定，禁止将空值、布尔值等隐式转换为 0。
export function metricRows(source: string, raw: string): { row: RawRow; line: number }[] {
  if (/\.csv$/i.test(source)) {
    return parse<{ record: RawRow; info: { lines: number } }>(raw, {
      bom: true,
      skip_empty_lines: true,
      trim: true,
      info: true,
      columns: (names: string[]) => {
        if (new Set(names).size !== names.length) throw Error('CSV 列名重复')
        return names
      },
    }).map(({ record, info }: { record: RawRow; info: { lines: number } }) => ({
      row: record,
      line: info.lines,
    }))
  }
  if (/\.(?:jsonl|log)$/i.test(source)) {
    return raw
      .split(/\r?\n/)
      .flatMap((s, i) => (s.trim() ? [{ row: asRow(JSON.parse(s)), line: i + 1 }] : []))
  }
  const data: unknown = JSON.parse(raw)
  const rows = Array.isArray(data) ? data : (asRow(data).experiments ?? [data])
  if (!Array.isArray(rows)) throw Error('实验记录应为数组')
  return rows.map((row, i) => ({ row: asRow(row), line: i + 1 }))
}
