import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import type { Period, Snapshot } from '../../domain/models.js'
import type { MemoryRepository, OpenMemory } from '../../application/contracts.js'
import { selectHistory } from '../../domain/history.js'
import { ensureActive, hasCode, WeeklyError } from '../../shared/errors.js'
import { projectDir, storeJSON } from './storage.js'

async function list(dir: string) {
  try {
    return await readdir(dir)
  } catch (cause) {
    if (hasCode(cause, 'ENOENT')) return []
    throw new WeeklyError('MEMORY_FAILED', '无法读取周报记忆，请检查本地目录。', { cause })
  }
}

const fileName = ({ start, end }: Period) => start + '_' + end + '.json'

// 文件名和内容必须属于同一周期，损坏的本期文件禁止被 auto 覆盖。
async function readSnapshot(dir: string, period: Period): Promise<Snapshot> {
  const raw = await readFile(path.join(dir, fileName(period)), 'utf8')
  const data: Snapshot = JSON.parse(raw)
  if (
    ![1, 2].includes(data.version) ||
    data.start !== period.start ||
    data.end !== period.end ||
    ![data.plans, data.events, data.fixes, data.commits, data.notes].every(Array.isArray) ||
    (data.version === 2 && !Array.isArray(data.experiments)) ||
    !data.plans.every(
      p => typeof p.title === 'string' && Array.isArray(p.tickets) && Array.isArray(p.criteria),
    )
  )
    throw Error('无效的周报快照')
  return data
}

async function readReviews(dir: string, period: Period, warnings: string[], signal?: AbortSignal) {
  // 评审插件将每次编辑单独落盘。按编辑发生的北京时间筛选，与 Git 提交日期相互独立。
  const reviewDir = path.join(dir, 'reviews')
  const names = await list(reviewDir)
  const reviews = []
  for (const name of names
    .filter(f => /^\d+-[\da-f-]+\.json$/.test(f))
    .sort()
    .reverse()) {
    ensureActive(signal)
    try {
      const date = new Date(Number(name.split('-')[0]) + 8 * 3600000).toISOString().slice(0, 10)
      if (date < period.start || date > period.end) continue
      const { file, status, tool, after } = JSON.parse(
        await readFile(path.join(reviewDir, name), 'utf8'),
      )
      reviews.push(date + ' ' + tool + ' ' + file + ' [' + after.slice(0, 10) + ']：' + status)
    } catch {
      warnings.push('一条编辑记录无法读取。')
    }
    if (reviews.length === 40) {
      warnings.push('编辑记录仅展示最近 40 条。')
      break
    }
  }

  return reviews
}

export class JsonMemoryRepository implements MemoryRepository {
  constructor(private readonly dir: string) {}
  async load(period: Period, warnings: string[], signal?: AbortSignal, priorOnly = false) {
    const periods = (await list(this.dir)).flatMap(name => {
      const m = /^(\d{4}-\d\d-\d\d)_(\d{4}-\d\d-\d\d)\.json$/.exec(name)
      return m ? [{ start: m[1], end: m[2] }] : []
    })
    const history = await selectHistory(
      periods,
      p => readSnapshot(this.dir, p),
      period,
      warnings,
      signal,
      priorOnly,
    )
    if (!priorOnly) history.reviews = await readReviews(this.dir, period, warnings, signal)
    return history
  }
  async save(snapshot: Snapshot) {
    await storeJSON(path.join(this.dir, fileName(snapshot)), snapshot)
  }
}
export const openMemory: OpenMemory = async (repository, ref, signal, base) =>
  new JsonMemoryRepository(await projectDir(repository, ref, signal, base))
