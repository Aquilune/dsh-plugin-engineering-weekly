import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { JsonMemoryRepository } from '../../dist/infrastructure/memory/history.js'
import { InMemoryRepository } from '../../dist/infrastructure/memory/in-memory.js'

async function folder(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'weekly-memory-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
const snapshot = (start, end) => ({
  start,
  end,
  version: 2,
  revision: 'first',
  modifiedFiles: [],
  plans: [],
  notes: [],
  fixes: [],
  events: [],
  commits: [],
  experiments: [],
})
const week = snapshot('2026-12-07', '2026-12-13')
for (const backend of ['json', 'memory']) {
  test(backend + '：同周期替换，排除未来与重叠周期，返回值与归档隔离', async t => {
    const store =
      backend === 'json' ? new JsonMemoryRepository(await folder(t)) : new InMemoryRepository()
    for (const record of [
      week,
      snapshot('2026-12-14', '2026-12-20'),
      snapshot('2026-11-29', '2026-12-05'),
      snapshot('2026-11-30', '2026-12-06'),
      { ...week, revision: 'last' },
    ])
      await store.save(record)
    const result = await store.load(week, [])
    assert.equal(result.same.revision, 'last')
    assert.deepEqual(
      result.prior.map(r => r.end),
      ['2026-12-06'],
    )
    result.same.revision = 'changed'
    assert.equal((await store.load(week, [])).same.revision, 'last')
    assert.equal((await store.load(week, [], undefined, true)).same, undefined)
  })
}
test('可读取 v1；跳过损坏旧期，同期文件损坏则阻止覆盖', async t => {
  const dir = await folder(t)
  const store = new JsonMemoryRepository(dir)
  const old = { ...snapshot('2026-11-30', '2026-12-06'), version: 1 }
  delete old.experiments
  await store.save(old)
  const broken = path.join(dir, '2026-12-07_2026-12-13.json')
  await writeFile(broken, '{')
  await assert.rejects(store.load(week, []), { code: 'MEMORY_FAILED' })
  assert.equal(await readFile(broken, 'utf8'), '{')
  const warnings = []
  const { prior } = await store.load(snapshot('2026-12-14', '2026-12-20'), warnings)
  assert.deepEqual(prior, [old])
  assert.match(warnings[0], /已跳过不可读的记忆/)
})
