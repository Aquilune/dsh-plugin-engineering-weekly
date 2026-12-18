/**
 * 混合工程演示：一个模拟的分词服务，第一周吞吐未达标，第二周修改实现后达标。
 * 不接触真实服务，给 DSH 试用留一个可重复访问的 Git 仓库和一份独立归档。
 */
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { collectWeeklyProgress, renderWeeklyMarkdown } from '../dist/report.js'
import { lookupEvidence } from '../dist/application/lookup.js'

const out = fileURLToPath(new URL('../output/', import.meta.url))
await mkdir(out, { recursive: true })
const repository = await mkdtemp(path.join(out, 'mixed-'))
const put = (file, data) => writeFile(path.join(repository, file), data)
function git(args, date) {
  const env = { ...process.env }
  if (date) Object.assign(env, { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date })
  execFileSync(
    'git',
    [
      '-C',
      repository,
      '-c',
      'user.name=Demo',
      '-c',
      'user.email=demo@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=' + path.join(repository, 'no-hooks'),
      ...args,
    ],
    { env, windowsHide: true },
  )
}
git(['init', '-q', '-b', 'main'])
await put('plan.md', '## 下周计划\n\n- #81 分词服务\n  - 验收 speed：固定语料吞吐量达到每秒 90 条')
await put('api.py', 'from tokenizer import tokenize\ndef serve(s): return tokenize(s)\n')
await put('test_api.py', 'from api import serve\ndef test_words(): assert serve("a b")==["a","b"]\n')
await put('Client.java', 'class Client { String endpoint(){return "/tokenize";} }')
await put('view.ts', 'export function count(items:string[]){return items.length}')
await put('worker.rs', 'pub fn ready() -> bool {true}')
const docs = ['# 多语言分词服务演示', '', '示例仓库位于 ' + repository + '。数字均为合成实验数据。', '']
for (const [start, end, date, round, rate] of [
  ['2026-12-07', '2026-12-13', '2026-12-08', 'r1', 80],
  ['2026-12-14', '2026-12-20', '2026-12-15', 'r2', 100],
]) {
  const first = round === 'r1'
  await put(
    'tokenizer.py',
    first ? 'def tokenize(s): return s.split(" ")\n' : 'def tokenize(s): return s.split()\n',
  )
  await put(
    'weekly-experiments.csv',
    'case,run_id,started_at,metric,value,unit,op,threshold,conditions,scope\n' +
      'tokenize,' +
      round +
      ',' +
      date +
      'T12:00:00+08:00,吞吐量,' +
      rate +
      ',条/秒,>=,90,"4 核, 1K 语料",分词接口\n',
  )
  git(['add', '.'])
  git(
    ['commit', '-qm', first ? '新增分词接口并添加客户端 #81' : '修复空白切分并优化分词性能 #81'],
    date + 'T13:00:00+08:00',
  )
  const notes = '绑定实验 #81/speed：tokenize@' + round
  const report = await collectWeeklyProgress({
    repository,
    start,
    end,
    previousReport: first ? 'plan.md' : undefined,
    notes,
  })
  assert.equal(report.plans[0].status, first ? 'pending_confirmation' : 'done')
  if (!first) assert.match(report.experiments[0].comparison, /25\.00%/)
  const filename = 'mixed-' + round + '.md'
  await writeFile(path.join(out, filename), renderWeeklyMarkdown(report))
  docs.push(
    '## [' + start + ' 至 ' + end + '](' + filename + ')',
    '',
    '> 调用 engineering_weekly_report 预览 ' +
      repository +
      ' 在 ' +
      start +
      ' 至 ' +
      end +
      ' 的周报。使用 memory_mode=preview、previous_report=plan.md，传入笔记“' +
      notes +
      '”。解释哪些实验支持计划完成。',
    '',
  )
}
const result = await lookupEvidence({ repository, query: 'tokenize@', asOf: '2026-12-20' })
assert.equal(result.hits.filter(r => r.kind === '实验').length, 2)
docs.push(
  '## 组会追问',
  '',
  '> 调用 engineering_weekly_evidence，repository 使用 ' +
    repository +
    '，query 为 tokenize@，as_of 为 2026-12-20。列出两周的达标情况和数据来源。',
  '',
)
await writeFile(path.join(out, 'mixed-demo.md'), docs.join('\n'))
console.log('多语言周报、两轮实验和历史查询已核对。见 output/mixed-demo.md。')
