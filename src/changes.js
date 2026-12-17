import path from 'node:path'
import { git, ensureActive } from './git.js'

const script = /\.(?:[cm]?[jt]sx?)$/i
export const isTest = file => /(?:^|\/)(?:__tests__|tests?|specs?)\/|[._-](?:test|spec)\.[^.]+$/i.test(file)
const excluded = /(?:^|\/)(?:node_modules|dist|vendor|build|coverage|\.git)\//
const stem = file => file.replace(script, '')
const relativePath = path.posix

// A per-blob cache lets identical files and consecutive commits share one parse.
function parse(ts, file, text) {
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const functions = new Map()
  const imports = new Set()
  function walk(node, scope) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier?.text
      if (specifier?.startsWith('.')) imports.add(specifier)
    }
    if (ts.isCallExpression(node) && ['require', 'import'].includes(node.expression.getText(tree))) {
      const arg = node.arguments[0]
      if (arg && ts.isStringLiteral(arg) && arg.text.startsWith('.')) imports.add(arg.text)
    }
    if (ts.isClassLike(node)) scope += (node.name?.text || 'default') + '.'
    if (ts.isFunctionLike(node) && node.body) {
      const name = node.name?.getText(tree) || (ts.isConstructorDeclaration(node) ? 'constructor'
        : node.parent?.name?.getText(tree))
      if (name) {
        scope += name
        functions.set(scope, (functions.get(scope) ?? '') + node.getText(tree))
        scope += '.'
      }
    }
    ts.forEachChild(node, child => walk(child, scope))
  }
  walk(tree, '')
  return { functions, imports, invalid: !!tree.parseDiagnostics.length }
}

async function pool(items, fn) {
  const queue = items.values()
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (const item of queue) await fn(item)
  }))
}

export async function codeContext(report, signal) {
  const { repository, commits, warnings } = report
  const files = new Set(), changes = [], details = [], changed = new Set()
  const empty = { functions: new Map(), imports: [] }
  const cache = new Map()
  const warn = msg => { if (!warnings.includes(msg)) warnings.push(msg) }
  const context = { modifiedFiles: [], changedFunctions: [], affectedModules: [], missingTests: [], changes: details }
  if (!commits.length) return context
  try {
    const raw = await git(repository, ['log', '--no-walk=unsorted', '--raw', '--no-abbrev', '-z',
      '--no-renames', '--no-ext-diff', '--no-textconv', '--no-show-signature', '--no-notes',
      '--format=%x00%H', ...commits.map(c => c.id), '--'], signal, undefined, 4 * 1024 * 1024)
    const tokens = raw.split('\0')
    let current
    for (let i = 0; i < tokens.length; i++) {
      const value = tokens[i].trim()
      if (!value) continue
      if (/^[a-f0-9]{40,64}$/.test(value)) {
        current = { commit: value, files: [] }
        details.push(current)
        continue
      }
      const entry = /^:(\d+) (\d+) ([a-f0-9]+) ([a-f0-9]+) [A-Z]$/.exec(value)
      if (!entry || !current) throw new Error('unexpected git raw diff')
      const filename = tokens[++i]
      if (changes.length >= 500) { warn('变更超过 500 个文件次，后续明细未分析。'); break }
      files.add(filename)
      current.files.push(filename)
      changes.push({ file: filename, before: entry[3], after: entry[4] })
    }
    context.modifiedFiles = [...files].sort()
    const sources = changes.filter(c => script.test(c.file) && !excluded.test(c.file))
    if (!sources.length) return context
    const { default: ts } = await import('typescript')
    const analyze = async (file, id) => {
      if (/^0+$/.test(id)) return empty
      const key = id + path.extname(file)
      if (!cache.has(key)) cache.set(key, (async () => {
        try {
          const source = await git(repository, ['cat-file', 'blob', id], signal, undefined, 192 * 1024)
          const result = parse(ts, file, source)
          if (result.invalid) warn('部分脚本有语法诊断，函数或依赖提取可能不全。')
          return result
        } catch {
          ensureActive(signal)
          warn('部分文件不可读或超过 192 KiB，已跳过相应分析。')
          return null
        }
      })())
      return cache.get(key)
    }
    if (sources.length > 80) warn('只比较前 80 个脚本文件次的函数。')
    await pool(sources.slice(0, 80), async ({ file, before, after }) => {
      const a = await analyze(file, before), b = await analyze(file, after)
      if (!a || !b) return
      for (const name of new Set([...a.functions.keys(), ...b.functions.keys()])) {
        if (a.functions.get(name) !== b.functions.get(name)) changed.add(file + '::' + name)
      }
    })
    context.changedFunctions = [...changed].sort().slice(0, 150)
    if (changed.size > 150) warn('函数列表截取前 150 项。')
    // Do not use today's working tree or future commits to explain a historical week.
    const tip = [...commits].sort((a,b) => Date.parse(b.committedAt) - Date.parse(a.committedAt))[0].id
    const tree = await git(repository, ['ls-tree', '-r', '-z', tip], signal, undefined, 4 * 1024 * 1024)
    const scripts = new Map()
    for (const record of tree.split('\0')) {
      const match = /^100\d+ blob ([\da-f]+)\t(.+)$/s.exec(record)
      if (match && script.test(match[2]) && !excluded.test(match[2])) scripts.set(match[2], match[1])
    }
    const targets = [...new Set(sources.map(c => c.file).filter(f => !isTest(f)))]
    if (!targets.length) return context
    const lookup = new Map([...targets, ...scripts.keys()].map(f => [stem(f), f]))
    const dependents = new Map()
    if (scripts.size > 180) warn('依赖扫描仅取前 180 份脚本，结果可能不全。')
    await pool([...scripts].slice(0, 180), async ([file, id]) => {
      const data = await analyze(file, id)
      for (const ref of data?.imports ?? []) {
        const base = stem(relativePath.join(relativePath.dirname(file), ref))
        const dep = lookup.get(base) || lookup.get(base + '/index')
        if (!dep) continue
        if (!dependents.has(dep)) dependents.set(dep, new Set())
        dependents.get(dep).add(file)
      }
    })
    const affected = new Set()
    for (const target of targets) {
      const visited = new Set([target])
      let tested = false
      for (const file of visited) {
        for (const consumer of dependents.get(file) ?? []) {
          if (isTest(consumer)) { if (files.has(consumer)) tested = true; continue }
          if (visited.has(consumer)) continue
          visited.add(consumer)
          affected.add(consumer)
        }
      }
      if (!tested && scripts.has(target)) context.missingTests.push(target + '：未定位到同期改动的关联测试，请核对边界用例')
    }
    context.affectedModules = [...affected].sort()
  } catch {
    ensureActive(signal)
    warn('代码分析未完整执行，可能超出 Git 限制。未列出的变更、影响和测试均不能视为不存在。')
  }
  return context
}
