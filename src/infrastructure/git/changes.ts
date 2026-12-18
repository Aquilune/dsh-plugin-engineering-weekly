import type { FileTree, LanguageAdapter, SourceAnalysis } from '../../application/contracts.js'
import type { GitHistory, Change, LanguageSummary, CodeContext } from '../../domain/models.js'
import { git } from './client.js'
import { ensureActive } from '../../shared/errors.js'
import { languageRegistry } from '../languages/registry.js'
import { isTest, dependencyGraph } from '../languages/dependencies.js'

/**
 * 代码分析分三步：逐提交找文件 → 比较变更前后的函数 → 沿反向依赖图找使用方。
 * 例如 MemberOrder 引用 NormalOrder，后者引用 ShippingService。修改运费函数后，
 * 从 ShippingService 反向查找会得到两类订单，但静态关联不能证明运行时一定受影响。
 */

const excluded = /(?:^|\/)(?:node_modules|dist|vendor|build|coverage|\.git)\//

// 代码和自动发现的实验共享同一棵历史树。只读取普通文件，跳过符号链接和子模块。
export async function snapshotTree(
  { repository, commits, warnings }: GitHistory,
  signal?: AbortSignal,
): Promise<FileTree> {
  const tip = [...commits].sort((a, b) => Date.parse(b.committedAt) - Date.parse(a.committedAt))[0]?.id
  const tree = new Map<string, string>()
  if (!tip) return { tip: '', tree }
  try {
    const raw = await git(repository, ['ls-tree', '-r', '-z', tip], signal, undefined, 4 * 1024 * 1024)
    for (const record of raw.split('\0')) {
      const match = /^100\d+ blob ([\da-f]+)\t(.+)$/s.exec(record)
      if (match && !excluded.test(match[2])) tree.set(match[2], match[1])
    }
  } catch {
    ensureActive(signal)
    warnings.push('无法读取本期文件树，依赖和实验材料可能缺失。')
  }
  return { tip, tree }
}

/**
 * 五个异步任务共享一个迭代器。每次取走一个元素，等待处理完成后再取下一个。
 * 限制同时启动的 Git 子进程数量；完成顺序不固定，所以对外返回的若干列表会再排序。
 */
async function pool<T>(items: T[], fn: (item: T) => Promise<void>) {
  const queue = items.values()
  await Promise.all(
    Array.from({ length: 5 }, async () => {
      for (const item of queue) await fn(item)
    }),
  )
}

type RevisionChange = { file: string; before: string; after: string }
type Warn = (message: string) => void
type Resolve = ReturnType<typeof languageRegistry>

async function readChanges(
  { repository, commits }: GitHistory,
  signal: AbortSignal | undefined,
  warn: Warn,
) {
  const files = new Set<string>()
  const changes: RevisionChange[] = []
  const details: Change[] = []
  // ① 只分析给定的提交，不沿父链再次遍历。--raw 返回文件模式、前后对象号和状态。
  // 关闭重命名识别后，改名按删除和新增处理，每条记录只跟一个文件名。
  const raw = await git(
    repository,
    [
      'log',
      '--no-walk=unsorted',
      '--raw',
      '--no-abbrev',
      '-z',
      '--no-renames',
      '--no-ext-diff',
      '--no-textconv',
      '--no-show-signature',
      '--no-notes',
      '--format=%x00%H',
      ...commits.map(c => c.id),
      '--',
    ],
    signal,
    undefined,
    4 * 1024 * 1024,
  )
  // 以 NUL 分隔，文件名中的空格和换行不会被当作分隔符。遇到提交哈希就切换 current。
  const tokens = raw.split('\0')
  let current: Change | undefined
  for (let i = 0; i < tokens.length; i++) {
    const value = tokens[i].trim()
    if (!value) continue
    if (/^[a-f0-9]{40,64}$/.test(value)) {
      current = { commit: value, files: [] }
      details.push(current)
      continue
    }
    // 匹配原始差异头：两个文件模式、两个 blob 对象号及字母状态。blob 是 Git 保存的文件内容对象。
    const entry = /^:(\d+) (\d+) ([a-f0-9]+) ([a-f0-9]+) [A-Z]$/.exec(value)
    if (!entry || !current) throw new Error('unexpected git raw diff')
    // 路径在紧随差异头的下一个字段。路径本身不 trim，以免误删合法的首尾空格。
    const filename = tokens[++i]
    if (changes.length >= 500) {
      warn('变更超过 500 个文件次，后续明细未分析。')
      break
    }
    files.add(filename)
    current.files.push(filename)
    changes.push({
      file: filename,
      before: entry[1].startsWith('100') ? entry[3] : '0',
      after: entry[2].startsWith('100') ? entry[4] : '0',
    })
  }
  return { files, changes, details }
}

function summarizeLanguages(files: string[], language: Resolve) {
  // 文件统计覆盖所有语言。解析器的上限只影响函数明细，不能丢掉其他格式的文件。
  const counts = new Map<string, LanguageSummary>()
  for (const file of files) {
    const adapter = excluded.test(file) ? undefined : language(file)
    const name = adapter?.name ?? '其他文件'
    if (!counts.has(name))
      counts.set(name, {
        name,
        files: 0,
        level: adapter?.graph ? 'imports' : adapter ? 'functions' : 'files',
      })
    counts.get(name)!.files++
  }
  return [...counts.values()].sort((a, b) => b.files - a.files)
}

function sourceReader(repository: string, language: Resolve, warn: Warn, signal?: AbortSignal) {
  const empty = { functions: new Map<string, string>(), imports: [] }
  const cache = new Map<string, Promise<SourceAnalysis | null>>()
  // 全零哈希表示新增前或删除后没有文件，用空集合参与比较；读取失败则返回 null 并跳过。
  // 这两种情况必须区分，否则一次读取失败就可能误报“删除了全部函数”。
  return async (file: string, id: string) => {
    if (/^0+$/.test(id)) return empty
    // 同一内容在不同路径下可能采用不同语法。缓存正在执行的 Promise，避免并发重复读取。
    const adapter = language(file)
    if (!adapter) return null
    const key = id + file
    if (!cache.has(key))
      cache.set(
        key,
        (async () => {
          try {
            const source = await git(repository, ['cat-file', 'blob', id], signal, undefined, 192 * 1024)
            const result = await adapter.parse(file, source)
            if (result.invalid) warn(adapter.name + ' 部分源码有语法诊断，结果可能不全。')
            return result
          } catch {
            ensureActive(signal)
            warn(adapter.name + ' 部分文件无法解析或超过 192 KiB，已保留文件级记录。')
            return null
          }
        })(),
      )
    return cache.get(key)
  }
}

type Analyze = ReturnType<typeof sourceReader>
async function changedFunctions(sources: RevisionChange[], analyze: Analyze, warn: Warn) {
  const changed = new Set<string>()
  if (sources.length > 80) warn('只比较前 80 个源代码文件次的函数。')
  await pool(sources.slice(0, 80), async ({ file, before, after }) => {
    const a = await analyze(file, before),
      b = await analyze(file, after)
    if (!a || !b) return
    // 取新旧函数名的并集：旧版独有是删除，新版独有是新增，两边都有就比较文本。
    // 结果用 Set 去重，因此一周内改了又改回的函数仍会列为“曾变更”。
    for (const name of new Set([...a.functions.keys(), ...b.functions.keys()])) {
      if (a.functions.get(name) !== b.functions.get(name)) changed.add(file + '::' + name)
    }
  })

  if (changed.size > 150) warn('函数列表截取前 150 项。')

  return [...changed].sort().slice(0, 150)
}

/**
 * report 提供已筛选的提交和仓库。返回文件、函数、潜在影响、待核对测试及每次提交的文件明细。
 * 部分读取受限时尽量保留已经得到的结果，并向 report.warnings 追加说明。
 */
export async function codeContext(
  report: GitHistory,
  signal: AbortSignal | undefined,
  { tree }: FileTree,
  extra?: LanguageAdapter[],
): Promise<CodeContext> {
  const { repository, commits, warnings } = report
  const language = languageRegistry(extra)

  const warn = (msg: string) => {
    if (!warnings.includes(msg)) warnings.push(msg)
  }
  const context: CodeContext = {
    modifiedFiles: [],
    changedFunctions: [],
    affectedModules: [],
    missingTests: [],
    changes: [],
    languages: [],
    impacts: [],
  }
  if (!commits.length) return context
  try {
    const { files, changes, details } = await readChanges(report, signal, warn)
    context.changes = details
    context.modifiedFiles = [...files].sort()
    context.languages = summarizeLanguages(context.modifiedFiles, language)
    const sources = changes.filter(c => language(c.file) && !excluded.test(c.file))
    if (!sources.length) return context

    const analyze = sourceReader(repository, language, warn, signal)
    context.changedFunctions = await changedFunctions(sources, analyze, warn)
    // ③ 只扫描本轮发生变更且支持依赖追踪的语言族，优先读取变更文件和测试。
    const targets = [...new Set(sources.map(c => c.file).filter(f => !isTest(f) && language(f)?.graph))]
    if (!targets.length) return context
    const families = new Set(targets.map(f => language(f)?.graph))
    const scripts = [...tree.keys()].filter(f => families.has(language(f)?.graph))
    const priority = (file: string) => (files.has(file) ? 0 : isTest(file) ? 1 : 2)
    scripts.sort((a, b) => priority(a) - priority(b))
    let moduleName
    if (families.has('go') && tree.has('go.mod')) {
      const mod = await git(
        repository,
        ['cat-file', 'blob', tree.get('go.mod')!],
        signal,
        undefined,
        65536,
      ).catch(() => {
        ensureActive(signal)
        return ''
      })
      moduleName = /^module\s+["]?([^\s"]+)/m.exec(mod)?.[1]
    }
    const graph = dependencyGraph(new Set([...targets, ...scripts]), language, moduleName)
    if (scripts.length > 180) warn('依赖扫描仅取前 180 份源码，结果可能不全。')
    await pool(scripts.slice(0, 180), async file => {
      const data = await analyze(file, tree.get(file)!)
      if (data) graph.add(file, data.imports ?? [])
    })
    const affected = new Set<string>()
    for (const target of targets) {
      const { modules, tests } = graph.trace(target)
      for (const file of modules) affected.add(file)
      if (context.impacts.length < 80)
        context.impacts.push({ file: target, modules: modules.slice(0, 20), tests: tests.slice(0, 12) })
      if (tree.has(target) && !tests.some(f => files.has(f)))
        context.missingTests.push(target + '：未定位到同期改动的关联测试，请核对边界用例')
    }
    if (targets.length > 80) warn('仅展示前 80 个变更起点的依赖和复测建议。')
    context.affectedModules = [...affected].sort()
  } catch {
    ensureActive(signal)
    // 外层发生异常时允许周报继续生成。上面的 ensureActive 会先重新抛出用户取消信号。
    warn('代码分析未完整执行，可能超出 Git 限制。未列出的变更、影响和测试均不能视为不存在。')
  }
  return context
}
