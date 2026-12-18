// 模型记录可以核查的事实。计划定义、验收结论、负责人确认的状态是三个不同阶段。
export const categories = ['feature', 'fix', 'refactor', 'test', 'docs', 'other'] as const
export const planStates = ['done', 'in_progress', 'blocked', 'pending_confirmation'] as const
export const outcomes = ['passed', 'failed', 'blocked', 'unverified', 'conflicting'] as const
export const acceptanceStates = [...outcomes, 'not_defined', 'partial'] as const
export const memoryModes = ['auto', 'preview', 'off'] as const
export type Category = (typeof categories)[number]
export type PlanStatus = (typeof planStates)[number]
export type Outcome = (typeof outcomes)[number]
export type AcceptanceStatus = (typeof acceptanceStates)[number]
export type MemoryMode = (typeof memoryModes)[number]

export interface Period {
  start: string
  end: string
}
export interface Location {
  source: string
  line: number
}
export interface Note extends Location {
  text: string
}
export interface Evidence extends Note {
  outcome: Outcome
}
export interface Criterion extends Location {
  id: string
  title: string
}
export interface AssessedCriterion extends Criterion {
  status: Outcome
  evidence: Evidence[]
}
export interface PlanDefinition extends Location {
  title: string
  tickets: string[]
  criteria: Criterion[]
}
export interface Plan extends PlanDefinition {
  id: string
}
export interface AssessedPlan extends Plan {
  criteria: AssessedCriterion[]
  acceptanceStatus: AcceptanceStatus
}
export interface ReportPlan extends AssessedPlan {
  status: PlanStatus
  noteEvidence: Note[]
  relatedCommits: string[]
}

export interface Commit {
  id: string
  subject: string
  category: Category
  committedAt: string
  tickets: string[]
}
export interface GitHistory {
  repository: string
  revision: string
  commits: Commit[]
  warnings: string[]
}
export interface WorkItem {
  id: string
  commitIds: string[]
  categories: Category[]
  planIds: string[]
}
export interface Task {
  title: string
  category: Category
  tickets: string[]
  commitIds: string[]
  planIds: string[]
  runCandidates: string[]
}
export interface Change {
  commit: string
  files: string[]
}
export interface LanguageSummary {
  name: string
  files: number
  level: 'imports' | 'functions' | 'files'
}
export interface CodeContext {
  modifiedFiles: string[]
  changedFunctions: string[]
  affectedModules: string[]
  missingTests: string[]
  changes: Change[]
  languages: LanguageSummary[]
  impacts: { file: string; modules: string[]; tests: string[] }[]
}
// origin 是归档来源，revision 才是被测版本；阈值不完整的记录也要能展示原因。
export interface Experiment extends Location {
  scenario: string
  runId: string
  scope: string
  startedAt: string
  revision: string
  origin: string
  detail: string
  status: Outcome
  reason: string
  metric?: string
  unit?: string
  op?: string
  threshold?: number
  value?: number
  conditions?: string
  comparison?: string
}
export interface ReportData extends GitHistory, CodeContext {
  gitRef: string
  period: Period & { timeZone: string }
  plans: ReportPlan[]
  notes: Note[]
  tasks: Task[]
  experiments: Experiment[]
  workItems: WorkItem[]
}
export interface Fact extends Note {
  date: string
  kind: string
  key: string
}
export interface ArchivedPlan extends PlanDefinition {
  status: PlanStatus
  acceptanceStatus: AcceptanceStatus
  files?: string[]
  outcomes?: Pick<AssessedCriterion, 'id' | 'status'>[]
}
// 写入 v2，旧版缺少实验列表。保留验收标准，绝不把历史结果当作本周证据。
export interface Snapshot extends Period {
  version: 1 | 2
  revision: string
  plans: ArchivedPlan[]
  events: Fact[]
  notes: Note[]
  fixes: string[]
  commits: Pick<Commit, 'id' | 'category' | 'subject'>[]
  experiments?: Experiment[]
  modifiedFiles: string[]
}
export interface HistoryTimeline {
  same?: Snapshot
  prior: Snapshot[]
  recent: Snapshot[]
  reviews: string[]
}
export interface TimelineEntry {
  date: string
  status: PlanStatus
  acceptanceStatus: AcceptanceStatus
}
export interface Briefing<Entry = TimelineEntry> {
  tasks: { title: string; openWeeks: number; timeline: Entry[] }[]
  facts: Fact[]
  reviews: string[]
  alerts: string[]
  questions: string[]
  summary: string[]
}
export interface Report<Entry = TimelineEntry> extends ReportData {
  briefing: Briefing<Entry>
  memoryMode: MemoryMode
}
