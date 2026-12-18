/**
 * 四周包邮案例：运行 npm.cmd run demo:history。建议同时打开 src/infrastructure/git/changes.js 和 src/infrastructure/memory/storage.js。
 * 同一组数据可以观察函数变动、依赖传播、验收失败、跨周受阻和最终结项。
 */

import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { collectWeeklyProgress, renderWeeklyMarkdown } from '../dist/report.js'

const output = fileURLToPath(new URL('../output/', import.meta.url))
await mkdir(output, { recursive: true })
// 独立 Git 仓库既能固定提交历史，也让本次演示拥有独立的项目记忆。
const repository = await mkdtemp(path.join(output, 'shipping-'))
const run = (args, env = process.env) =>
  execFileSync('git', ['-C', repository, ...args], { env, windowsHide: true })
run(['init', '-q', '-b', 'main'])
const put = (name, text) => writeFile(path.join(repository, name), text)
// 每次改变函数实现并实际提交。这里与单周 demo.js 的空提交不同，需要可比较的源码版本。
async function save(date, message, rule) {
  await put(
    'ShippingService.ts',
    'export function isFreeShipping(total: number) { return ' + rule + ' }\n',
  )
  run(['add', '--', '*.ts'])
  const at = date + 'T10:00:00+08:00'
  run(
    [
      '-c',
      'user.name=Demo',
      '-c',
      'user.email=demo@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=' + path.join(repository, 'no-hooks'),
      'commit',
      '-q',
      '-m',
      message,
    ],
    { ...process.env, GIT_COMMITTER_DATE: at, GIT_AUTHOR_DATE: at },
  )
}
// 构造两层依赖：会员订单再导出普通订单的功能，普通订单直接导入运费规则。
// 只改 ShippingService.ts 时，反向遍历应同时找到 NormalOrder.ts 和 MemberOrder.ts。
await put(
  'NormalOrder.ts',
  "import { isFreeShipping } from './ShippingService.js'\nexport const shipping = isFreeShipping\n",
)
await put('MemberOrder.ts', "export { shipping } from './NormalOrder.js'\n")
await put('plan.md', '## 下周计划\n\n- #42 修正包邮门槛\n  - 验收 edge：普通订单恰好 99 元免运费\n')
// 固定业务边界为 99 元：大于 100 → 大于 99 → 大于等于 99。第二版在恰好 99 元时仍失败。
await save('2026-11-19', 'feat: 实现订单运费 (#42)', 'total > 100')
await save('2026-11-26', 'fix: 调整包邮门槛 (#42)', 'total > 99')
await save('2026-12-08', 'fix: 包含恰好 99 元的订单 (#42)', 'total >= 99')
// 第三周故意没有提交，只有受阻说明。第四周的“已解决”关闭问题，
// “验收通过”才满足计划标准，两条记录分别服务于不同的规则。
const rows = [
  [
    '2026-11-16',
    '2026-11-22',
    '设计决策 #42：会员与普通订单共享运费规则\n未解决 BUG-42：99 元仍收运费\n验收失败 #42/edge：99 元收取运费',
  ],
  ['2026-11-23', '2026-11-29', '验收失败 #42/edge：调整后仍未包含等号'],
  ['2026-11-30', '2026-12-06', '受阻 P1：等待边界样例确认'],
  ['2026-12-07', '2026-12-13', '已解决 BUG-42：边界样例通过\n验收通过 #42/edge：99 元结果为免运费'],
]
const body = [
  '# 包邮规则 · 四周组会演示',
  '',
  '以下字符串和验收笔记均为合成数据；示例没有执行订单系统测试。',
  '',
  '仓库：' + repository,
  '',
]
// 按时间顺序 await，不可直接改为四周并行。每次调用要读到上一周已写入的快照。
for (const [i, [start, end, notes]] of rows.entries()) {
  await put('notes-' + (i + 1) + '.md', notes)
  // 仅第一周提供 plan.md，后续自动继承；这样才能验证跨周记忆实际参与了计算。
  const report = await collectWeeklyProgress({
    repository,
    start,
    end,
    notesFile: 'notes-' + (i + 1) + '.md',
    previousReport: i ? undefined : 'plan.md',
  })
  const file = 'shipping-week-' + (i + 1) + '.md'
  await writeFile(path.join(output, file), renderWeeklyMarkdown(report))
  body.push(
    '## [第 ' + (i + 1) + ' 周](' + file + ')',
    '',
    '> 请调用 engineering_weekly_report 整理 ' +
      repository +
      ' 在 ' +
      start +
      ' 至 ' +
      end +
      ' 的进展，' +
      (i ? '' : '上周计划用 plan.md，') +
      '本周笔记用 notes-' +
      (i + 1) +
      '.md，列出影响范围、任务轨迹和导师可能追问。',
    '',
    '实测：' +
      report.plans[0].status +
      ' / ' +
      report.plans[0].acceptanceStatus +
      '；' +
      report.briefing.alerts.join('；'),
    '',
  )
}
// 索引页保存每周的试用消息和本地结果。笔记是模拟输入，不能当作真实订单系统的测试记录。
await writeFile(path.join(output, 'history-demo.md'), body.join('\n'))
console.log(body.join('\n'))
