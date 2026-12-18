/**
 * 旧版 DSH 安装包冒烟验证。将脚本复制到安装了三个 tgz 与 0.2.1-rc.3 依赖的隔离目录运行。
 * 这里按包名导入已发布结构，能发现打包遗漏；源码测试直接导入 dist，检查的是另一层。
 */

import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolsService, { defineTool } from '@deepseek-ai/dsh-tools'
import * as weekly from 'dsh-plugin-engineering-weekly'
import * as guard from 'dsh-plugin-git-guardian'
import * as review from 'dsh-plugin-code-review-assistant'
// 把测试仓库和记忆放入本次创建的临时目录，退出时一起清理。
const root = await mkdtemp(path.join(tmpdir(), 'weekly-smoke-'))
process.env.DSH_ENGINEERING_HOME = path.join(root, 'memory')
const ctx = new Context()
const fibers = []
try {
  // 依赖服务先加载，再挂载三个插件。等待每个 fiber 就绪后才开始工具调用。
  for (const part of [SystemPrompt, ToolsService, weekly, guard, review]) {
    const fiber = ctx.plugin(part)
    fibers.push(fiber)
    await fiber
  }
  // 显式断言工具服务版本，防止把新版运行结果当作旧版兼容性证据。
  const version = JSON.parse(
    await readFile('node_modules/@deepseek-ai/dsh-tools/package.json', 'utf8'),
  ).version
  assert.equal(version, '0.2.1-rc.3')
  const git = args =>
    execFileSync(
      'git',
      [
        '-C',
        root,
        '-c',
        'user.name=Demo',
        '-c',
        'user.email=a@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=' + path.join(root, 'none'),
        ...args,
      ],
      {
        env: {
          ...process.env,
          GIT_COMMITTER_DATE: '2026-12-10T12:00:00Z',
          GIT_AUTHOR_DATE: '2026-12-10T12:00:00Z',
        },
      },
    )
  git(['init', '-q', '-b', 'main'])
  const file = path.join(root, 'price.ts')
  await writeFile(file, 'export function price(n:number){return n > 99}')
  git(['add', 'price.ts'])
  git(['commit', '-qm', 'feat: shipping #12'])
  let counter = 0,
    pushes = 0
  // 旧版 DSH 直接接收一条调用及参数对象，对照 test/integration/weekly.test.js 中新版的批量接口。
  const run = (name, args) =>
    ctx.tools.execute({
      name,
      arguments: args,
      callId: 'c' + ++counter,
      signal: new AbortController().signal,
    })
  const result = await run('engineering_weekly_report', {
    repository: root,
    start_date: '2026-12-07',
    end_date: '2026-12-13',
  })
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.deepEqual(result.value.changedFunctions, ['price.ts::price'])
  console.log('weekly rc3:', result.value.modifiedFiles)
  // 保留真实工具分派机制，只替换编辑、命令和评审的执行体。模拟评审只返回编号，不调用模型。
  for (const name of ['edit', 'pwsh', 'subagent']) {
    ctx.tools.register(
      defineTool({
        name,
        description: 'smoke',
        parameters: Object.fromEntries(
          ['file_path', 'workdir', 'command', 'prompt', 'description', 'cwd'].map(k => [
            k,
            { type: 'string' },
          ]),
        ),
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: { subagentId: { type: 'string' } },
          },
          render: () => [{ type: 'text', text: 'original' }],
        },
        async execute() {
          if (name === 'edit') await writeFile(file, 'export function price(n:number){return n >= 99}')
          // 受保护操作若到达命令体，计数就会增加。测试据此验证拦截发生在执行之前。
          if (name === 'pwsh') pushes++
          return { subagentId: 'fixture' }
        },
        isConcurrencySafe: () => false,
      }),
    )
  }
  // 真实改变 price.ts 的判断条件，检查编辑结果是否追加了模拟评审接收端返回的编号。
  const r = await run('edit', { file_path: file })
  console.log('review rc3:', r.content)
  assert.match(r.content.map(b => b.text).join(' '), /fixture/)
  for (const command of ['git push', 'git commit -m demo']) {
    const gate = await run('pwsh', { command, workdir: root })
    assert.equal(gate.isError, true)
  }
  assert.equal(pushes, 0)
  console.log('guardian rc3: protected and no-approval calls stopped')
} finally {
  for (const f of fibers.reverse()) await f.dispose()
  // 按相反顺序释放插件后再清理测试目录，避免测试结束后留下监听器和数据。
  await rm(root, { recursive: true, force: true, maxRetries: 3 })
}
