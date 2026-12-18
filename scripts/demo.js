/**
 * 单周验收演示：运行 npm.cmd run demo。构造可复现的 Git 记录和人工笔记，
 * 验证“有功能提交和测试提交，但验收仍可能失败”。生成的仓库保留在 output 供 DSH 复用。
 */

import { execFileSync } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { collectWeeklyProgress, renderWeeklyMarkdown } from '../dist/report.js'

// 相对当前脚本文件定位工程根目录，避免以启动命令时所在的目录作为样例来源。
const root = fileURLToPath(new URL('../', import.meta.url))
const output = path.join(root, 'output')
await mkdir(output, { recursive: true })
// 每次运行使用新的仓库，防止上次的提交或本地记忆影响本次结果。
const repository = await mkdtemp(path.join(output, 'acceptance-demo-'))
const runGit = (args, env = process.env) =>
  execFileSync('git', ['-C', repository, ...args], { env, windowsHide: true })
runGit(['init', '-q', '-b', 'main'])
// 同时覆盖标题工单、Refs/Fixes 尾注和多工单共享提交。用空提交即可验证归组，无须编写业务代码。
const commits = [
  'feat(export): add basic CSV export (#42)',
  'test: cover normal CSV export\n\nRefs: #42',
  'fix: reject blank input\n\nFixes: #65',
  'refactor: share request normalization (#42, #65)',
]
for (const [index, message] of commits.entries()) {
  // 固定作者与提交者时间，确保无论哪天运行，所有样例都落在同一周。
  const date = '2026-12-' + (10 + index) + 'T12:00:00+08:00'
  runGit(
    [
      '-c',
      'user.name=Engineering Weekly Demo',
      '-c',
      'user.email=demo@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=' + path.join(repository, 'no-hooks'),
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      message,
    ],
    { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  )
}

// 输入示例来自 examples。将它们复制到演示仓库后，DSH 和本脚本可以使用相同的相对路径。
const previousReport = 'acceptance-plan.md'
const notesFile = 'acceptance-notes.md'
await Promise.all(
  [previousReport, notesFile].map(file =>
    copyFile(path.join(root, 'examples', file), path.join(repository, file)),
  ),
)
const start = '2026-12-07'
const end = '2026-12-13'
// 直接调用业务函数，跳过对话模型；这里验证报告内容，无法据此判断模型是否会选择该工具。
const report = await collectWeeklyProgress({ repository, start, end, previousReport, notesFile })
const preview = path.join(output, 'acceptance-demo.md')
const record = path.join(output, 'acceptance-demo-run.md')
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
const fixture = path.basename(repository)
// 把每次随机生成的仓库绝对路径写入试用消息，复制到 DSH 时无须再找目录。
const prompt =
  '请调用 engineering_weekly_report，整理 ' +
  repository +
  ' 在 ' +
  start +
  ' 至 ' +
  end +
  ' 的周报。上周计划在 ' +
  previousReport +
  '，本周验收笔记在 ' +
  notesFile +
  '，请列出组会待讨论事项。'
const recordMarkdown = [
  '# 科研周报演示记录',
  '',
  '- 源码版本：' + version,
  '- 演示周期：' + start + ' 至 ' + end + '（北京时间）',
  '- Git 仓库：' + fixture + '（HEAD: ' + report.revision.slice(0, 12) + '）',
  '- 输入： [上周计划](' +
    fixture +
    '/' +
    previousReport +
    ')、[本周验收笔记](' +
    fixture +
    '/' +
    notesFile +
    ')',
  '- 本地结果：收录 ' +
    report.commits.length +
    ' 条提交，核对 ' +
    report.plans.length +
    ' 项上周计划。见[周报预览](acceptance-demo.md)。',
  '',
  '## DSH 试用消息',
  '',
  '> ' + prompt,
  '',
  '本次由源码在本地生成预览。DSH 对话中的模型选择和工具调用需另行验证。',
  '',
].join('\n')
// 一个文件供阅读周报，另一个文件记录样例输入、版本和复现方法。
await Promise.all([writeFile(preview, renderWeeklyMarkdown(report)), writeFile(record, recordMarkdown)])
console.log('周报预览：' + preview)
console.log('演示记录：' + record)
console.log('在 DSH 中试用：')
console.log(prompt)
