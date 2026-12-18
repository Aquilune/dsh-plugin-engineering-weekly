import type { Category, Commit, Plan, WorkItem } from './models.js'

const commonTypes: Record<string, Category> = {
  feat: 'feature',
  fix: 'fix',
  perf: 'refactor',
  refactor: 'refactor',
  test: 'test',
  docs: 'docs',
}

// 优先识别 feat(scope):、fix!: 等约定，再匹配常见中文或英文开头。
// 分类只依据标题，无法证明修复有效；没有足够信号时保留为 other。
export function classify(subject: string): Category {
  const conventional =
    /^(feat|fix|perf|refactor|test|docs|build|ci|chore|style|revert)(\([^)]*\))?!?\s*[:：]/i.exec(
      subject,
    )
  if (conventional) return commonTypes[conventional[1].toLowerCase()] ?? 'other'
  if (/^(修复|修正|纠正|fix\b)/i.test(subject)) return 'fix'
  if (/^(新增|添加|引入|实现|支持|补齐|增加|完善|add\b|implement\b)/i.test(subject)) return 'feature'
  if (/^(重构|优化|refactor\b|optimi[sz]e\b)/i.test(subject)) return 'refactor'
  if (/^(测试|验证|test\b)/i.test(subject)) return 'test'
  if (/^(文档|docs?\b)/i.test(subject)) return 'docs'
  return 'other'
}

// 识别 #42 或 PROJ-42。边界条件减少从路径和长标识符中误取编号的机会。
const issuePattern = /(?<![\w/])#\d{1,16}(?!\w)|\b[A-Z][A-Z0-9]{1,23}-\d{1,16}\b/g

// 同一标题和尾注可能都包含 #42。Set 按首次出现顺序去重，避免误当作共享提交。
export function ticketIds(text: string) {
  return [...new Set(text.match(issuePattern) ?? [])]
}

// 单工单提交按编号放入 Map。无编号的保留在原始提交列表，多工单的由报告单列展示。
// 计划本身也可能引用多个工单，因此通过 includes 查找所有关联计划。
export function groupWorkItems(commits: Commit[], plans: Plan[]): WorkItem[] {
  const groups = new Map<string, Commit[]>()
  for (const commit of commits) {
    if (commit.tickets.length !== 1) continue
    const [id] = commit.tickets
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id)!.push(commit)
  }
  return [...groups].map(([id, changes]) => ({
    id,
    commitIds: changes.map(commit => commit.id),
    categories: [...new Set(changes.map(commit => commit.category))],
    planIds: plans.filter(plan => plan.tickets.includes(id)).map(plan => plan.id),
  }))
}
