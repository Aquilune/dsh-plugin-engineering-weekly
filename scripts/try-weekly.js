/**
 * 终端阅读入口：不用启动 DSH 就能看到周报。
 * 示例：node scripts/try-weekly.js ../lab 2026-10-26 2026-11-01
 */

import path from 'node:path'
import { collectWeeklyProgress, renderWeeklyMarkdown } from '../dist/report.js'

// 跳过 Node 可执行文件和脚本路径。前三项必填，后两项按顺序传上周计划和本周笔记。
const [location, start, end, previousReport, notesFile] = process.argv.slice(2)
if (!location || !start || !end) {
  console.log('用法：node scripts/try-weekly.js 仓库目录 起始日期 截止日期 [上周计划.md] [本周笔记.md]')
  process.exitCode = 1
} else {
  // 仓库路径相对当前终端解析。preview 会读取已有历史，但不写入新快照。
  const report = await collectWeeklyProgress({
    repository: path.resolve(location),
    start,
    end,
    previousReport,
    notesFile,
    memoryMode: 'preview',
  })
  // 在这里打断点可以先看结构化 report，再看同一份数据如何变成 Markdown。
  const markdown = renderWeeklyMarkdown(report)
  console.log(markdown)
}
