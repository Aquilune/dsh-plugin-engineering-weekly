import type { Language, Node } from 'web-tree-sitter'
import { WeeklyError } from '../../shared/errors.js'
import { fileURLToPath } from 'node:url'

// 每门语言只加载一次语法表。每次解析创建独立解析器，提取文本后及时释放原生树。
const grammars = new Map<string, Promise<Language>>()
let runtime: Promise<typeof import('web-tree-sitter')> | undefined
async function parserFor(grammar: string) {
  runtime ??= import('web-tree-sitter').then(async api => {
    await api.Parser.init()
    return api
  })
  const { Parser, Language } = await runtime
  if (!grammars.has(grammar)) {
    const wasm = import.meta.resolve('tree-sitter-wasms/out/tree-sitter-' + grammar + '.wasm')
    grammars.set(grammar, Language.load(fileURLToPath(wasm)))
  }
  const language = await grammars.get(grammar)!
  return new Parser().setLanguage(language)
}

const field = (node: Node, key: string) => node.childForFieldName(key)
function symbol(node: Node) {
  // C 和 C++ 的名字可能包在多层指针声明符里，Go 的接收者用类型而非变量名限定。
  let declaration = node
  let child
  while ((child = field(declaration, 'declarator'))) declaration = child
  const name = field(node, 'name')?.text ?? (declaration !== node ? declaration.text : '')
  if (!name) return ''
  const owner = field(node, 'receiver')?.descendantsOfType('type_identifier')[0]?.text
  const parts = owner ? [owner, name] : [name]
  for (let p = node.parent; p; p = p.parent) {
    if (
      /^(class_definition|class_declaration|class_specifier|struct_specifier|struct_declaration|impl_item|class|module|interface_declaration|function_definition)$/.test(
        p.type,
      )
    ) {
      const parent = field(p, p.type === 'impl_item' ? 'type' : 'name')
      if (parent) parts.unshift(parent.text)
    }
  }
  return parts.join('.')
}

export function treeAdapter(grammar: string, types: string | string[]) {
  return async (_file: string, text: string) => {
    const parser = await parserFor(grammar)
    let tree
    try {
      tree = parser.parse(text)
      if (!tree) throw new WeeklyError('ANALYSIS_FAILED', '解析器未返回语法树。')
      const functions = new Map<string, string>(),
        imports = new Set<string>()
      for (const node of tree.rootNode.descendantsOfType(types)) {
        if (!node) continue
        const name = symbol(node)
        if (name) functions.set(name, (functions.get(name) ?? '') + node.text)
      }
      if (grammar === 'go') {
        for (const node of tree.rootNode.descendantsOfType('import_spec')) {
          if (!node) continue
          const ref = field(node, 'path')?.text
          if (ref) imports.add(ref.slice(1, -1))
        }
      }
      if (grammar === 'python') {
        for (const node of tree.rootNode.descendantsOfType([
          'import_statement',
          'import_from_statement',
        ])) {
          if (!node) continue
          const base = field(node, 'module_name')?.text ?? ''
          if (base) imports.add(base)
          for (const item of node.childrenForFieldName('name')) {
            if (!item) continue
            const part = (field(item, 'name') ?? item).text
            imports.add(base + (base && !base.endsWith('.') ? '.' : '') + part)
          }
        }
      }
      return { functions, imports, invalid: tree.rootNode.hasError }
    } finally {
      tree?.delete()
      parser.delete()
    }
  }
}
