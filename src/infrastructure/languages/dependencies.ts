import { posix as path } from 'node:path'
import type { LanguageResolver } from '../../application/contracts.js'

/**
 * 静态依赖索引只记录可能的使用者。Go 以包为单位，Python 按模块解析，
 * JS/TS 按文件解析。一次读取建立逆向边，多个变更起点可以复用。
 */

export const isTest = (file: string) =>
  /(?:^|\/)(?:__tests__|tests?|specs?)\/|(?:^|\/)test_[^/]+$|[._-](?:test|spec)\.[^.]+$|(?:Test|Tests)\.(?:java|cs)$/i.test(
    file,
  )
const stem = (file: string) => file.replace(/\.[^./]+$/, '')

export function dependencyGraph(files: Set<string>, language: LanguageResolver, goModule?: string) {
  const reverse = new Map<string, Set<string>>(),
    scripts = new Map<string, string>(),
    packages = new Map<string, string[]>()
  function link(from: string | undefined, to: string) {
    if (!from || from === to) return
    if (!reverse.has(from)) reverse.set(from, new Set())
    reverse.get(from)!.add(to)
  }
  for (const file of files) {
    const family = language(file)?.graph
    if (family === 'script') scripts.set(stem(file), file)
    if (family === 'go') {
      const dir = path.dirname(file)
      if (!packages.has(dir)) packages.set(dir, [])
      if (!isTest(file)) packages.get(dir)!.push(file)
    }
  }
  // Go 同包的测试可能直接调用未导出的函数，只能推荐复测，无法推断实际覆盖率。
  function add(file: string, imports: Iterable<string>) {
    const family = language(file)?.graph
    const dir = path.dirname(file)
    if (family === 'go' && isTest(file)) {
      for (const dep of packages.get(dir) ?? []) link(dep, file)
    }
    for (const ref of imports) {
      if (family === 'script') {
        const base = path.join(dir, ref).replace(/\.[cm]?[jt]sx?$/i, '')
        link(scripts.get(base) ?? scripts.get(base + '/index'), file)
      } else if (family === 'go' && goModule && (ref === goModule || ref.startsWith(goModule + '/'))) {
        for (const dep of packages.get(ref.slice(goModule.length + 1) || '.') ?? []) link(dep, file)
      } else if (family === 'python') {
        const dots = ref.match(/^\.+/)?.[0].length ?? 0
        const mod = ref.slice(dots).replaceAll('.', '/')
        const roots = dots ? [path.join(dir, '../'.repeat(dots - 1))] : ['.', 'src']
        for (const root of roots) {
          const base = path.join(root, mod)
          for (const dep of [base + '.py', path.join(base, '__init__.py')]) {
            if (files.has(dep)) link(dep, file)
          }
        }
      }
    }
  }
  // Set 同时作为队列和去重表，循环依赖也可以终止。测试节点不再向下传播。
  function trace(target: string) {
    const seen = new Set([target]),
      tests = new Set<string>()
    for (const file of seen) {
      for (const consumer of reverse.get(file) ?? []) {
        if (isTest(consumer)) tests.add(consumer)
        else seen.add(consumer)
      }
    }
    seen.delete(target)
    return { modules: [...seen].sort(), tests: [...tests].sort() }
  }
  return { add, trace }
}
