/**
 * 跨模块测试：用真实临时 Git 仓库验证周报记忆，使用真实 DSH 分派管线验证事件插件。
 * 编辑器、评审与 Shell 的执行体由测试提供，能准确统计调用次数，无须使用真实远程仓库。
 */

import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { mkdtemp, readFile, readdir, writeFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { Context } from '@deepseek-ai/cordis'
import ToolsService, { defineTool } from '@deepseek-ai/dsh-tools'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import * as guardian from '../../dist/plugins/guardian.js'
import * as review from '../../dist/plugins/review.js'
import { projectDir } from '../../dist/infrastructure/memory/storage.js'
import { collectWeeklyProgress } from '../../dist/report.js'

// 一个临时根目录容纳独立仓库和隔离记忆。测试结束统一清除，避免污染实际项目。
const temp = await mkdtemp(path.join(tmpdir(), 'dsh-workflows-'))
process.env.DSH_ENGINEERING_HOME = path.join(temp, 'records')
after(() => rm(temp, { recursive: true, force: true, maxRetries: 3 }))
// 固定测试作者与时间来源，并关闭自动换行转换，避免仅换行差异干扰函数比较。
const git = (cwd, args, at) =>
  execFileSync(
    'git',
    [
      '-c',
      'core.hooksPath=' + path.join(temp, 'none'),
      '-c',
      'user.name=Demo',
      '-c',
      'user.email=a@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.autocrlf=false',
      ...args,
    ],
    {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, ...(at ? { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } : {}) },
    },
  )
async function repo() {
  const root = await mkdtemp(path.join(temp, 'repo-'))
  git(root, ['init', '-q', '-b', 'main'])
  return root
}

// 第一条路径：制作两周数据，依次观察验收失败、连续未结、补充测试和验收通过。
test('跨周验收、文件/函数/间接依赖、关联测试、重复运行与分支隔离', async () => {
  const repository = await repo()
  const put = (file, data) => writeFile(path.join(repository, file), data)
  const run = options => collectWeeklyProgress({ repository, ...options })
  const first = { start: '2026-11-16', end: '2026-11-22' }
  const second = { start: '2026-11-23', end: '2026-11-29' }
  await put('plan.md', '## 下周计划\n\n- #19 门槛\n  - 验收 edge：边界通过')
  await put('service.ts', 'export const shipping = (n:number) => n > 99\nexport function stable(){}')
  // 建立 vip → orders → service 依赖链。第二周只改 shipping，未改的 stable 函数不应被报告。
  await put('orders.ts', "export {shipping} from './service.js'")
  await put('vip.ts', "import {shipping} from './orders'")
  git(repository, ['add', '--', '*.ts'])
  git(repository, ['commit', '-qm', 'fix: 初始运费 #19'], '2026-11-17T12:00:00Z')
  const a = await run({
    ...first,
    previousReport: 'plan.md',
    notes: '验收失败 #19/edge：99 元错误\n未解决 F1：边界\n设计决策 F1：会员复用\n已审查 abc123：待修复',
  })
  assert.equal(a.plans[0].acceptanceStatus, 'failed')
  await put('service.ts', 'export const shipping = (n:number) => n >= 99\nexport function stable(){}')
  git(repository, ['commit', '-qam', 'fix: 包含等号 #19'], '2026-11-24T12:00:00Z')
  // 首次用 HEAD 保存，此处显式用 main 读取。两者应共享同一分支的历史，旧验收却不能自动复用。
  const b = await run({ ...second, gitRef: 'main' })
  assert.deepEqual(b.modifiedFiles, ['service.ts'])
  assert.deepEqual(b.changedFunctions, ['service.ts::shipping'])
  assert.deepEqual(b.affectedModules, ['orders.ts', 'vip.ts'])
  assert.equal(b.missingTests.length, 1)
  assert.equal(b.briefing.tasks[0].openWeeks, 2)
  assert.equal(b.plans[0].acceptanceStatus, 'unverified')
  assert.ok(b.briefing.alerts.some(l => l.includes('2 期修复')))
  assert.equal(b.briefing.facts.length, 3)
  // 测试文件通过 orders 间接依赖 service，因此应消除“未见同期测试变更”提示。
  // 让任务完成的依据仍是下一次调用提供的通过笔记。
  await put('orders.test.ts', "import {shipping} from './orders'")
  git(repository, ['add', '--', 'orders.test.ts'])
  git(repository, ['commit', '-qm', 'test: 添加测试 #19'], '2026-11-25T12:00:00Z')
  const c = await run({ ...second, notes: '验收通过 #19/edge：已测\n已解决 F1：复查通过' })
  assert.deepEqual(c.missingTests, [])
  assert.equal(c.plans[0].status, 'done')
  assert.equal(
    c.briefing.facts.some(f => f.kind === '未解决'),
    false,
  )
  assert.equal((await run(second)).plans[0].status, 'done')
  assert.equal((await run(first)).briefing.summary.length, 1)
  assert.equal((await run({ ...second, memoryMode: 'off' })).plans.length, 0)
  git(repository, ['switch', '-q', '-c', 'feature'])
  // 切换分支后使用 preview，应看不到 main 上的计划，也不应新建该分支的记忆目录。
  const d = await run({ ...second, memoryMode: 'preview' })
  assert.equal(d.plans.length, 0)
  await assert.rejects(readdir(await projectDir(repository)), { code: 'ENOENT' })
})

// 注册可替换的工具体，保留真实的 DSH 参数校验、生命周期监听与结果处理。
async function boot(t, bodies) {
  const ctx = new Context()
  const fibers = []
  t.after(async () => {
    for (const fiber of fibers.reverse()) await fiber.dispose()
  })
  for (const part of [SystemPrompt, ToolsService, NativeExecutor, guardian, review]) {
    const fiber = ctx.plugin(part)
    fibers.push(fiber)
    await fiber
  }
  // 由测试传入具体行为，公共 Schema 让这些模拟工具能通过 DSH 的注册和结果校验。
  for (const [name, execute] of Object.entries(bodies)) {
    ctx.tools.register(
      defineTool({
        name,
        description: 'test fixture',
        parameters: Object.fromEntries(
          ['file_path', 'command', 'workdir', 'description', 'cwd', 'prompt'].map(key => [
            key,
            { type: 'string' },
          ]),
        ),
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: { subagentId: { type: 'string' }, exitCode: { type: 'integer' } },
          },
          render: () => [{ type: 'text', text: 'original' }],
        },
        execute,
        isConcurrencySafe: () => false,
      }),
    )
  }
  let i = 0
  return async (name, args) => {
    const batch = await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: 'check' + i++, name, arguments: JSON.stringify(args) }],
      signal: new AbortController().signal,
    })
    return batch.results[0].result
  }
}

// 第二条路径：失败 → 写入新文件 → 再次写入相同内容。只允许中间那次派发评审。
test('真实 DSH 编辑事件：只复核实际改动，保留原结果，派发评审，记录修改前状态和变更摘要', async t => {
  const root = await repo()
  const file = path.join(root, 'fee.ts')
  let count = 0
  const invoke = await boot(t, {
    edit: async ({ command }) => {
      if (command === 'fail') throw Error('write failed')
      await writeFile(file, 'export const free = n => n >= 99')
      return { exitCode: 0 }
    },
    subagent: async ({ prompt }) => {
      assert.match(prompt, /fee\.ts/)
      count++
      return { subagentId: 'demo-reviewer' }
    },
  })
  const call = command => invoke('edit', { file_path: file, command })
  assert.ok((await call('fail')).isError)
  const result = await call('ok')
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.match(result.content.map(c => c.text).join(' '), /original.*代码复核[\s\S]*demo-reviewer/)
  assert.equal((await call('no-op')).content.length, 1)
  assert.equal(count, 1)
  const dir = await projectDir(root)
  const snapshots = path.join(dir, 'snapshots')
  // 三次操作各在执行前取样。第二次写入前没有 fee.ts，第三次前应能看见该文件。
  const names = (await readdir(snapshots)).sort()
  assert.doesNotMatch(
    JSON.parse(await readFile(path.join(snapshots, names[1]), 'utf8')).status,
    /fee.ts/,
  )
  assert.match(JSON.parse(await readFile(path.join(snapshots, names[2]), 'utf8')).status, /fee.ts/)
  // 编辑记录按实际发生日统计，不使用前面测试的固定提交日期。此处与 memory.js 一样换算北京时间。
  const date = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
  const report = await collectWeeklyProgress({
    repository: root,
    start: date,
    end: date,
    memoryMode: 'preview',
  })
  assert.equal(report.briefing.reviews.length, 1)
  assert.match(report.briefing.reviews[0], /demo-reviewer/)
})

// 第三条路径：既验证拒绝的调用没有到达工具体，又验证开发分支的正常操作能继续执行。
test('真实 DSH 审批链：拒绝主分支提交、无审批推送和合并，允许开发分支，测试失败附提示', async t => {
  const root = await repo()
  // 只在模拟工具体内追加命令。若只是执行后才报错，这个数组会暴露已经发生过的执行。
  const executed = []
  const invoke = await boot(t, {
    pwsh: async ({ command }) => {
      executed.push(command)
      return { exitCode: command === 'npm test' ? 1 : 0 }
    },
  })
  const call = command => invoke('pwsh', { workdir: root, command })
  for (const command of [
    'git commit -m demo',
    'git push origin main',
    'git merge dev',
    'git -C other commit -m dev',
  ]) {
    const result = await call(command)
    assert.equal(result.isError, true, JSON.stringify(result))
  }
  assert.deepEqual(executed, [])
  git(root, ['switch', '-q', '-c', 'work'])
  assert.equal((await call('git commit -m demo')).isError, false)
  assert.match((await call('npm test')).content.map(c => c.text).join(' '), /暂缓合并/)
  assert.deepEqual(executed, ['git commit -m demo', 'npm test'])
})
