import type { WeeklyOptions } from './contracts.js'
import type { Commit, PlanDefinition, Note, Experiment } from '../domain/models.js'
import { maxFileBytes, readText } from '../infrastructure/text.js'
import { argumentError } from '../shared/errors.js'
import { collectPlans, collectNotes } from '../infrastructure/markdown-input.js'
import { comparePlans } from '../domain/plans.js'
import { assessAcceptance } from '../domain/acceptance.js'

type InputOptions = Pick<WeeklyOptions, 'previousReport' | 'notesFile' | 'notes' | 'signal'> & {
  carried?: PlanDefinition[]
  savedNotes?: Note[]
  experiments?: Experiment[]
}
/**
 * 读取、解析、核对的汇合点。先把计划和笔记整理成数组，再逐项验收，最后确定计划状态。
 * 返回的计划同时携带验收证据、进度笔记和关联提交，便于解释结果。
 */
export async function readWeeklyInputs(
  repository: string,
  options: InputOptions,
  commits: Commit[],
  warnings: string[],
) {
  if (options.notes && Buffer.byteLength(options.notes, 'utf8') > maxFileBytes) {
    throw argumentError('本周补充笔记不能超过 64 KiB。')
  }
  // 两个文件互不依赖，可以并行读取。Promise.all 的结果仍按传入顺序排列。
  const [previous, fileNotes] = await Promise.all([
    options.previousReport ? readText(repository, options.previousReport, options.signal) : null,
    options.notesFile ? readText(repository, options.notesFile, options.signal) : null,
  ])
  // 显式上期文件优先。只有没传文件时才从本地记忆带入计划，并按当前顺序重新编号。
  const plans =
    !previous && options.carried?.length
      ? options.carried.map((plan, i) => ({ ...plan, id: 'P' + (i + 1) }))
      : collectPlans(previous, warnings)
  const inlineNotes = options.notes ? { source: '会话笔记', text: options.notes } : null
  // 同周期原样重跑才复用已存笔记。传入新笔记或计划时重新计算，避免将旧证据套在新编号上。
  const notes =
    !inlineNotes && !fileNotes && !previous && options.savedNotes
      ? options.savedNotes
      : collectNotes([inlineNotes, fileNotes])
  return {
    plans: comparePlans(
      assessAcceptance(plans, notes, warnings, options.experiments),
      commits,
      notes,
      warnings,
    ),
    notes,
  }
}
