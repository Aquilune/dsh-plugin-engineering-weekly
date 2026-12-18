import type { MemoryRepository } from '../../application/contracts.js'
import type { Period, Snapshot } from '../../domain/models.js'
import { selectHistory } from '../../domain/history.js'

// 每个实例表示一个项目引用。读写都复制，调用方修改返回值不会污染已归档数据。
export class InMemoryRepository implements MemoryRepository {
  private readonly records = new Map<string, Snapshot>()
  async load(period: Period, warnings: string[], signal?: AbortSignal, priorOnly = false) {
    return selectHistory(
      [...this.records.values()],
      async p => structuredClone(this.records.get(p.start + '_' + p.end)!),
      period,
      warnings,
      signal,
      priorOnly,
    )
  }
  async save(snapshot: Snapshot) {
    this.records.set(snapshot.start + '_' + snapshot.end, structuredClone(snapshot))
  }
}
