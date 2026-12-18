import path from 'node:path'
import type { LanguageAdapter, LanguageResolver } from '../../application/contracts.js'
import { parseScript } from './script.js'
import { treeAdapter } from './tree.js'

// 为新语言增加一个描述项即可。graph 省略时提供函数比较，不对依赖或测试覆盖作猜测。
type Builtin = [string, string, LanguageAdapter['parse'], LanguageAdapter['graph']?]
const definitions: Builtin[] = [
  ['JavaScript', 'js jsx mjs cjs', parseScript, 'script'],
  ['TypeScript', 'ts tsx mts cts', parseScript, 'script'],
  ['Go', 'go', treeAdapter('go', ['function_declaration', 'method_declaration']), 'go'],
  ['Python', 'py pyw pyi', treeAdapter('python', 'function_definition'), 'python'],
  ['Java', 'java', treeAdapter('java', ['method_declaration', 'constructor_declaration'])],
  ['Rust', 'rs', treeAdapter('rust', 'function_item')],
  ['C', 'c h', treeAdapter('c', 'function_definition')],
  ['C++', 'cpp cxx cc hpp hxx hh', treeAdapter('cpp', 'function_definition')],
  [
    'C#',
    'cs',
    treeAdapter('c_sharp', [
      'method_declaration',
      'constructor_declaration',
      'local_function_statement',
    ]),
  ],
  ['Ruby', 'rb', treeAdapter('ruby', ['method', 'singleton_method'])],
]
const builtins: LanguageAdapter[] = definitions.map(([name, extensions, parse, graph]) => ({
  name,
  extensions: extensions.split(' '),
  parse,
  graph,
}))

// 注册表仅在单次报告内有效。额外适配器来自调用方代码，DSH 不从目标仓库加载脚本。
export function languageRegistry(extra: LanguageAdapter[] = []): LanguageResolver {
  const byExtension = new Map<string, LanguageAdapter>()
  for (const adapter of [...builtins, ...extra]) {
    if (!adapter.name || typeof adapter.parse !== 'function')
      throw new TypeError('语言适配器缺少名称或解析函数。')
    for (const ext of adapter.extensions) {
      const key = '.' + ext.toLowerCase()
      if (byExtension.has(key)) throw new TypeError('扩展名重复注册：' + key)
      byExtension.set(key, adapter)
    }
  }
  return file => byExtension.get(path.posix.extname(file).toLowerCase())
}
