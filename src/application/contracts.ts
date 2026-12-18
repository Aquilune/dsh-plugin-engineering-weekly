import type { metricResult, deliveryResult } from '../domain/experiments.js'
import type { MemoryMode, HistoryTimeline, Snapshot, Period } from '../domain/models.js'

// 解析器按扩展名注册；没有导入图的语言仍然能给出函数变化。
export interface SourceAnalysis {
  functions: Map<string, string>
  imports?: Iterable<string>
  invalid?: boolean
}
export interface LanguageAdapter {
  name: string
  extensions: readonly string[]
  graph?: 'script' | 'go' | 'python'
  parse(file: string, source: string): SourceAnalysis | Promise<SourceAnalysis>
}
export type LanguageResolver = (file: string) => LanguageAdapter | undefined
export interface FileTree {
  tip: string
  tree: Map<string, string>
}
export interface ProjectOptions {
  repository: string
  gitRef?: string
  memoryRoot?: string
  signal?: AbortSignal
}
export interface LookupOptions extends ProjectOptions {
  asOf: string
  query: string
}
// 策略只接受已读取的数据，来源标记和去重仍由收集流程统一处理。
export interface ExperimentStrategies {
  metric: typeof metricResult
  delivery: typeof deliveryResult
}

export interface WeeklyOptions extends ProjectOptions, Period {
  previousReport?: string
  notesFile?: string
  notes?: string
  experimentFiles?: string[]
  memoryMode?: MemoryMode
  languageAdapters?: LanguageAdapter[]
  experimentStrategies?: Partial<ExperimentStrategies>
}
// 每个实例绑定一个仓库和一个 Git 引用；业务层不知道文件路径、命名约定和写入方式。
export interface MemoryRepository {
  load(
    period: Period,
    warnings: string[],
    signal?: AbortSignal,
    priorOnly?: boolean,
  ): Promise<HistoryTimeline>
  save(snapshot: Snapshot): Promise<void>
}
export type OpenMemory = (
  repository: string,
  ref: string,
  signal?: AbortSignal,
  base?: string,
) => Promise<MemoryRepository>
