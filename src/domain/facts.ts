import type { Snapshot, Fact } from './models.js'

// 先应用关闭事件，再判断其自身是否需要展示。编辑提示和周报共用相同的关闭规则。
export function replayFacts(records: Snapshot[], include: (fact: Fact) => boolean = () => true) {
  // 按时间重放事件。同一类别与编号更新为最新说明；“已解决”会移除对应“未解决”提醒。
  // 旧快照仍保留当时的事实。Map 更新已有键的值时不会改变其原有插入顺序。
  const memory = new Map<string, Fact>()
  for (const entry of records) {
    for (const event of entry.events) {
      const key = event.kind + ':' + event.key
      if (event.kind === '已解决') memory.delete('未解决:' + event.key)
      if (include(event)) memory.set(key, event)
    }
  }
  return [...memory.values()]
}
