/**
 * 周报测试导读：先看每个 test 准备了什么提交和笔记，再看断言分别检查结构化结果和展示文本。
 * boot 路径经过 DSH 工具服务；直接调用 collectWeeklyProgress 的用例只验证业务层。
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolsService from '@deepseek-ai/dsh-tools'
import * as NativeExecutor from '@deepseek-ai/dsh-tool-executor-native'
import * as plugin from '../../dist/index.js'
import { collectWeeklyProgress, renderWeeklyMarkdown, metricResult } from '../../dist/report.js'
import { before, after } from 'node:test'

// 将测试记忆隔离到临时目录。测试进程不会读取用户的真实周报历史。
const state = await mkdtemp(path.join(os.tmpdir(), 'weekly-state-'))
before(() => {
  process.env.DSH_ENGINEERING_HOME = state
})
after(() => rm(state, { recursive: true, force: true, maxRetries: 3 }))

const times = { start: '2026-12-07', end: '2026-12-13' }
const example = name => fileURLToPath(new URL('../../examples/' + name, import.meta.url))

function git(root, args, env = process.env) {
  return execFileSync('git', ['-C', root, ...args], {
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

// 每项测试用新的 Git 仓库。t.after 注册清理动作，即使中途断言失败也会执行。
async function createRepo(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'engineering-weekly-test-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  git(root, ['init', '-q', '-b', 'main'])
  return root
}

// 作者时间和提交者时间可以不同。周报使用后者，因此这里允许单独设置 authorDate。
function commit(root, message, date, authorDate = date) {
  git(
    root,
    [
      '-c',
      'user.name=Engineering Weekly Fixture',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=' + path.join(root, 'no-hooks'),
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      message,
    ],
    { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: authorDate },
  )
  return git(root, ['rev-parse', 'HEAD'])
}

// 按依赖顺序搭建 DSH 服务，加载周报插件，并提供一个模拟模型发出工具请求的 invoke 函数。
async function boot(t) {
  const ctx = new Context()
  const fibers = []
  t.after(async () => {
    for (const fiber of fibers.reverse()) await fiber.dispose()
  })
  for (const part of [SystemPrompt, ToolsService, NativeExecutor, plugin]) {
    const fiber = ctx.plugin(part)
    fibers.push(fiber)
    await fiber
  }
  return {
    ctx,
    fiber: fibers.at(-1),
    async invoke(args, signal = new AbortController().signal, name = 'engineering_weekly_report') {
      // 新版 NativeExecutor 接受调用数组，参数先序列化。这里只有一次调用，因此取第一条结果。
      const response = await ctx.tools.execute({
        calls: [{ type: 'tool-call', id: 'weekly-integration', name, arguments: JSON.stringify(args) }],
        signal,
      })
      return response.results[0].result
    },
  }
}

// 案例一：北京时间周一 00:00 对应前一天 16:00 UTC。用相差一秒的提交检查首尾边界，
// 同时检查同标题提交是否保留多个哈希却只显示一行。
test('DSH executes a weekly report with inclusive China time, source links, and plan status', async t => {
  const root = await createRepo(t)
  commit(root, 'feat: start boundary outside', '2026-12-06T15:59:59Z')
  const feature = commit(
    root,
    'feat(export): 增加 CSV 导出 (#42)',
    '2026-12-06T16:00:00Z',
    '2026-12-01T00:00:00Z',
  )
  const duplicate = commit(root, 'feat(export): 增加 CSV 导出 (#42)', '2026-12-07T16:00:00Z')
  const fix = commit(root, '修复空输入校验 (#65)', '2026-12-13T15:59:59Z')
  commit(root, 'fix: end boundary outside', '2026-12-13T16:00:00Z')
  const { ctx, fiber, invoke } = await boot(t)
  assert.ok(ctx.tools.schemas().some(schema => schema.name === 'engineering_weekly_report'))

  const result = await invoke({
    repository: root,
    start_date: times.start,
    end_date: times.end,
    previous_report: example('previous-week.md'),
    notes_file: example('current-notes.md'),
  })
  assert.equal(result.isError, false, JSON.stringify(result))
  const { commits, plans } = result.value
  assert.deepEqual(
    commits.map(({ id, category }) => [id, category]),
    [
      [fix, 'fix'],
      [duplicate, 'feature'],
      [feature, 'feature'],
    ],
  )
  assert.deepEqual(
    plans.map(({ status }) => status),
    ['done', 'pending_confirmation', 'blocked'],
  )
  assert.deepEqual(plans[1].relatedCommits, [fix])
  assert.equal(plans[0].line, 5)
  assert.equal(plans[2].noteEvidence[0].line, 4)
  const markdown = result.content.find(block => block.type === 'text').text
  assert.match(markdown, /新增功能/)
  assert.match(markdown, /解决的问题/)
  assert.equal(markdown.match(/^- feat\(export\)/gm).length, 1)
  assert.match(markdown, /## 下周计划\n[\s\S]*补齐并发测试/)
  // 插件卸载后工具也应消失，避免下一轮加载时出现重复注册。
  await fiber.dispose()
  assert.equal(
    ctx.tools.schemas().some(schema => schema.name === 'engineering_weekly_report'),
    false,
  )
})

// 案例二：把输出的 Markdown 再作为上期输入。验证未结项保留、已完成项不重复进入下周。
test('a draft can be reused for the next week and conflicting plan notes stay unconfirmed', async t => {
  const root = await createRepo(t)
  const result = await collectWeeklyProgress({
    repository: root,
    ...times,
    previousReport: example('previous-week.md'),
    notes: '完成 P1：已核对导出结果\n进行中 P2：修复待验证\n完成 P2：已合并\n受阻 P3：环境未就绪',
  })
  assert.equal(result.revision, '')
  assert.deepEqual(
    result.plans.map(plan => plan.status),
    ['done', 'pending_confirmation', 'blocked'],
  )
  assert.ok(result.warnings.some(warning => warning.includes('P2') && warning.includes('不同状态')))
  await writeFile(path.join(root, 'weekly.md'), renderWeeklyMarkdown(result))
  const next = await collectWeeklyProgress({ repository: root, ...times, previousReport: 'weekly.md' })
  assert.deepEqual(
    next.plans.map(plan => plan.title),
    ['#65 完善空输入校验', '补齐并发测试'],
  )
  assert.ok(next.plans.every(plan => plan.status === 'pending_confirmation'))
})

// 案例三：工单归组和验收是两个维度。#42 即使有测试提交，empty 失败仍阻止结项。
test('DSH consolidates issues from trailers and requires all acceptance criteria to pass', async t => {
  const root = await createRepo(t)
  const date = '2026-12-08T08:00:00+08:00'
  const feature = commit(root, 'feat: 导出 CSV (#42)', date)
  const testCommit = commit(root, 'test: export nonempty data\n\nRefs: #42', date)
  const fix = commit(root, 'fix: blank inputs\n\nFixes: #65', date)
  // 共享重构不归入单个工单的独占提交，但相关计划仍可以引用这个哈希。
  const shared = commit(root, 'refactor: shared code (#42, #65)', date)
  const { invoke } = await boot(t)
  const result = await invoke({
    repository: root,
    start_date: times.start,
    end_date: times.end,
    previous_report: example('acceptance-plan.md'),
    notes_file: example('acceptance-notes.md'),
  })
  assert.equal(result.isError, false, JSON.stringify(result))
  const { plans, workItems, warnings } = result.value
  assert.deepEqual(result.value.briefing.tasks[0].timeline, [times.end + ' pending_confirmation/failed'])
  assert.match(renderWeeklyMarkdown(JSON.parse(JSON.stringify(result.value))), /待确认 · 验收失败/)
  const byTicket = Object.fromEntries(workItems.map(item => [item.id, item]))
  assert.deepEqual(byTicket['#42'].commitIds.slice().sort(), [feature, testCommit].sort())
  assert.deepEqual(byTicket['#42'].planIds, ['P1'])
  assert.deepEqual(byTicket['#65'].commitIds, [fix])
  assert.ok(plans[0].relatedCommits.includes(shared))
  assert.deepEqual(
    plans.map(plan => [plan.status, plan.acceptanceStatus]),
    [
      ['pending_confirmation', 'failed'],
      ['done', 'passed'],
      ['blocked', 'blocked'],
    ],
  )
  assert.deepEqual(
    plans[0].criteria.map(criterion => criterion.status),
    ['passed', 'failed'],
  )
  assert.equal(plans[0].criteria[1].evidence[0].line, 5)
  assert.ok(warnings.some(warning => warning.includes('P1 记录为完成')))

  const markdown = result.content.find(block => block.type === 'text').text
  assert.match(markdown, /## 组会待讨论\n\n- P1 · 验收失败/)
  await writeFile(path.join(root, 'next.md'), markdown)
  const next = await collectWeeklyProgress({ repository: root, ...times, previousReport: 'next.md' })
  assert.deepEqual(
    next.plans.map(plan => plan.criteria.map(criterion => criterion.id)),
    [['columns', 'empty'], ['load']],
  )
  assert.ok(next.plans.every(plan => plan.acceptanceStatus === 'unverified'))
})

// 案例四：同一编号对应两个计划时，工单号不足以定位证据。用 P1 明确归属，另验冲突与缺证据的区别。
test('unverified, partial, conflicting, and ambiguous evidence stay distinct', async t => {
  const root = await createRepo(t)
  const report = path.join(root, 'previous.md')
  await writeFile(
    report,
    [
      '## 下周计划',
      '',
      '- PROJ-42 导出 CSV',
      '  - 验收 columns：检查列名',
      '  - 验收 empty：检查空表',
      '- PROJ-42 导出 XLSX',
      '  - 验收 columns：检查列名',
      '- 联调',
      '  - 验收 api：复核响应',
    ].join('\n'),
  )
  const actual = await collectWeeklyProgress({
    repository: root,
    ...times,
    previousReport: report,
    notes: [
      '验收通过 PROJ-42/columns：无法看出是 CSV 还是 XLSX',
      '验收通过 P1/columns：CSV 已核对',
      '验收通过 P3/api：第一组响应符合预期',
      '验收失败 P3/api：另一组请求复现问题',
      '验收通过 P1/typo：未定义的验收项',
    ].join('\n'),
  })
  assert.deepEqual(
    actual.plans.map(plan => plan.acceptanceStatus),
    ['partial', 'unverified', 'conflicting'],
  )
  assert.ok(actual.plans.every(plan => plan.status === 'pending_confirmation'))
  assert.equal(actual.plans[1].criteria[0].evidence.length, 0)
  assert.ok(actual.warnings.some(warning => warning.includes('PROJ-42/columns 对应多项计划')))
  assert.ok(actual.warnings.some(warning => warning.includes('P1/typo 在上周计划中未找到')))
})

// 案例五：确认无效输入、缺失资料和主动取消都有可识别的错误，而非返回一份看似正常的空周报。
test('DSH returns explicit errors for invalid dates, absent refs/files, and cancellation', async t => {
  const root = await createRepo(t)
  const { invoke } = await boot(t)
  const valid = { repository: root, start_date: times.start, end_date: times.end }
  for (const changes of [
    { start_date: '2026-02-30' },
    { end_date: '2026-12-14' },
    { git_ref: 'missing' },
    { notes_file: 'missing.txt' },
  ]) {
    const result = await invoke({ ...valid, ...changes })
    assert.equal(result.isError, true, JSON.stringify(result))
    assert.ok(result.error.info?.code, JSON.stringify(result))
  }
  // 预先取消请求，验证调用链会报告 ABORTED 类错误。
  const controller = new AbortController()
  controller.abort()
  const result = await invoke(valid, controller.signal)
  assert.equal(result.isError, true, JSON.stringify(result))
  assert.match(result.error.info.code, /ABORTED/)
})

// 同一个 Git 快照用十门语言和一门无适配器的语言，避免新增语法时破坏其他解析路径。
test('混合语言、历史快照、显式实验绑定、跨周比较和 DSH 追问', async t => {
  const repository = await createRepo(t)
  const put = (file, data) => writeFile(path.join(repository, file), data)
  const examples = {
    'api.go': 'package api\n type Server struct{}\n func (s *Server) Send() {}',
    'lib.py': 'def compute(): return 1',
    'view.py': 'from lib import compute\ndef render(): return compute()',
    'test_view.py': 'import view\ndef test_view(): assert view.render() == 1',
    'A.java': 'class A {int run(){return 10;}}',
    'math.c': 'int plus(int a){return a+1;}',
    'app.cpp': 'int main(){return 0;}',
    'app.rb': 'def hello\nend',
    'App.cs': 'class App {public int Run(){return 0;}}',
    'app.rs': 'impl App {fn run(){}}',
    'app.js': 'export function start() {}',
    'lib.ts': 'export function typed(x:number){return x}',
    'other.lab': 'proc special',
  }
  for (const [file, source] of Object.entries(examples)) await put(file, source)
  await put(
    'weekly-experiments.csv',
    'case,run_id,started_at,metric,value,unit,op,threshold,conditions,scope\nload,r1,2026-12-10T05:30:00Z,rate,80,qps,>=,70,"4 cores, 1k",接口\n',
  )
  git(repository, ['add', '.'])
  commit(repository, '修复精度并新增计算接口 #81', '2026-12-10T06:00:00Z')
  await put('lib.py', 'def future(): return 0')
  await put('weekly-experiments.csv', 'changed after commit')
  await put('plan.md', '## 下周计划\n\n- #81 计算接口\n  - 验收 speed：达到 70 qps')
  const { invoke } = await boot(t)
  const args = { repository, start_date: times.start, end_date: times.end, previous_report: 'plan.md' }
  const first = await invoke({ ...args, notes: '绑定实验 #81/speed：load@r1' })
  assert.equal(first.isError, false, JSON.stringify(first))
  const report = first.value
  assert.equal(report.plans[0].status, 'done')
  assert.equal(report.commits.length, 1)
  assert.deepEqual(
    report.tasks.map(t => t.category),
    ['fix', 'feature'],
  )
  assert.equal(report.experiments.length, 1)
  assert.equal(report.experiments[0].value, 80)
  assert.ok(report.modifiedFiles.includes('other.lab'))
  assert.deepEqual(report.impacts.find(i => i.file === 'lib.py').tests, ['test_view.py'])
  for (const name of [
    'api.go::Server.Send',
    'A.java::A.run',
    'lib.py::compute',
    'math.c::plus',
    'app.cpp::main',
    'app.rb::hello',
    'App.cs::App.Run',
    'app.rs::App.run',
    'app.js::start',
    'lib.ts::typed',
  ]) {
    assert.ok(report.changedFunctions.includes(name), name + ' ' + JSON.stringify(report.warnings))
  }
  assert.ok(!report.changedFunctions.includes('lib.py::future'))
  const query = as_of =>
    invoke({ repository, query: 'load@r1', as_of }, undefined, 'engineering_weekly_evidence')
  assert.equal((await query('2026-12-12')).value.hits.length, 0)
  const saved = await query('2026-12-13')
  assert.equal(saved.value.hits[0].kind, '实验')
  const item = {
    case: 'load',
    run_id: 'r2',
    started_at: '2026-12-15T02:00:00Z',
    metric: 'rate',
    value: 100,
    unit: 'qps',
    op: '>=',
    threshold: 70,
    conditions: '4 cores, 1k',
    scope: '接口',
  }
  await put('result.log', JSON.stringify(item))
  const next = {
    repository,
    start_date: '2026-12-14',
    end_date: '2026-12-20',
    memory_mode: 'preview',
    experiment_files: ['result.log'],
  }
  const later = await invoke(next)
  assert.equal(later.isError, false, JSON.stringify(later))
  assert.match(later.value.experiments[0].comparison, /25\.00%/)
  await put('result.log', JSON.stringify({ ...item, conditions: '2 cores' }))
  assert.match((await invoke(next)).value.experiments[0].comparison, /暂不比较/)
  assert.equal(
    (
      await invoke(
        { repository, query: 'load@r2', as_of: next.end_date },
        undefined,
        'engineering_weekly_evidence',
      )
    ).value.hits.length,
    0,
  )
})

test('新语言可单独注入；笔记冲突、过期实验与重复批次不会误结项', async t => {
  const repository = await createRepo(t)
  await writeFile(path.join(repository, 'sample.lab'), 'hello')
  git(repository, ['add', 'sample.lab'])
  commit(repository, 'feat: 新语言', '2026-12-09T10:00:00Z')
  await writeFile(path.join(repository, 'plan.md'), '## 下周计划\n\n- 实验\n  - 验收 load：吞吐')
  const metric = {
    case: 's',
    run_id: 'sample',
    started_at: '2026-12-09T08:00:00+08:00',
    metric: 'rate',
    value: 15,
    unit: 'qps',
    op: '>=',
    threshold: 10,
  }
  const notes = '绑定实验 P1/load：s@sample'
  const run = async (rows, note = notes, experimentStrategies) => {
    await writeFile(path.join(repository, 'extra.json'), JSON.stringify(rows))
    return collectWeeklyProgress({
      repository,
      ...times,
      memoryMode: 'off',
      previousReport: 'plan.md',
      notes: note,
      experimentFiles: ['extra.json'],
      experimentStrategies,
      languageAdapters: [
        {
          name: 'Lab',
          extensions: ['lab'],
          parse: (_file, source) => ({ functions: new Map([['entry', source]]) }),
        },
      ],
    })
  }
  const ok = await run([metric, metric])
  assert.deepEqual(ok.changedFunctions, ['sample.lab::entry'])
  assert.equal(ok.experiments.length, 1)
  assert.equal(ok.plans[0].status, 'done')
  // 校内验收要求至少 20 qps，原始文件只要求 10。覆盖后既要改变实验结果，也要阻止结项。
  const strict = await run([metric], notes, {
    metric: (row, ...rest) => metricResult({ ...row, threshold: 20 }, ...rest),
  })
  assert.equal(strict.experiments[0].status, 'failed')
  assert.equal(strict.plans[0].acceptanceStatus, 'failed')
  assert.equal(strict.plans[0].status, 'pending_confirmation')
  assert.equal((await run([metric], '普通笔记')).plans[0].acceptanceStatus, 'unverified')
  assert.equal(
    (await run([metric], notes + '\n验收失败 P1/load：复核失败')).plans[0].acceptanceStatus,
    'conflicting',
  )
  assert.equal((await run([metric, { ...metric, value: 1 }])).plans[0].acceptanceStatus, 'conflicting')
  assert.equal(
    (await run([{ ...metric, started_at: '2026-12-01T08:00:00Z' }])).plans[0].acceptanceStatus,
    'unverified',
  )
})
