/**
 * 只注册插件自带的语法。解析 Git 中的文本不需要运行目标工程，也不需要安装各语言编译器。
 * 每个适配器产生相同的函数表和导入集合，后续比较逻辑不依赖语法树的具体表示。
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 把一份源码解析成抽象语法树（AST），提取“限定函数名 → 节点文本”和相对导入路径。
 * 不执行被分析的项目。这里不做类型推断或完整模块解析，别名与运行时拼接的路径可能遗漏。
 */
async function parseScript(file, text) {
  const { default: ts } = await import('typescript')
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const functions = new Map()
  const imports = new Set()
  // 递归遍历时用 scope 记录所在类和外层函数。字符串按值传递，子节点的前缀不影响兄弟节点。
  function walk(node, scope) {
    // 再导出也会产生依赖，例如 export { shipping } from "./orders"。
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const specifier = node.moduleSpecifier?.text
      if (specifier?.startsWith('.')) imports.add(specifier)
    }
    // require 和动态 import 仅在参数是字符串字面量时才有可直接解析的目标。
    if (ts.isCallExpression(node) && ['require', 'import'].includes(node.expression.getText(tree))) {
      const arg = node.arguments[0]
      if (arg && ts.isStringLiteral(arg) && arg.text.startsWith('.')) imports.add(arg.text)
    }
    if (ts.isClassLike(node)) scope += (node.name?.text || 'default') + '.'
    if (ts.isFunctionLike(node) && node.body) {
      // 具名函数取自身名字，构造函数用 constructor，箭头函数尝试取父节点的变量名。
      const name =
        node.name?.getText(tree) ||
        (ts.isConstructorDeclaration(node) ? 'constructor' : node.parent?.name?.getText(tree))
      if (name) {
        scope += name
        // 用完整节点文本比较同名函数，签名或格式变化也可能命中。同名节点拼接，避免后者覆盖前者。
        functions.set(scope, (functions.get(scope) ?? '') + node.getText(tree))
        scope += '.'
      }
    }
    ts.forEachChild(node, child => walk(child, scope))
  }
  walk(tree, '')
  return { functions, imports, invalid: !!tree.parseDiagnostics.length }
}

// 每门语言只加载一次语法表。每次解析创建独立解析器，提取文本后及时释放原生树。
const grammars = new Map()
let runtime
async function parserFor(grammar) {
  runtime ??= import('web-tree-sitter').then(async api => {
    await api.Parser.init()
    return api
  })
  const { Parser, Language } = await runtime
  if (!grammars.has(grammar)) {
    const wasm = import.meta.resolve('tree-sitter-wasms/out/tree-sitter-' + grammar + '.wasm')
    grammars.set(grammar, Language.load(fileURLToPath(wasm)))
  }
  const language = await grammars.get(grammar)
  return new Parser().setLanguage(language)
}

const field = (node, key) => node.childForFieldName(key)
function symbol(node) {
  // C 和 C++ 的名字可能包在多层指针声明符里，Go 的接收者用类型而非变量名限定。
  let declaration = node
  while (field(declaration, 'declarator')) declaration = field(declaration, 'declarator')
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

function treeAdapter(grammar, types) {
  return async (_file, text) => {
    const parser = await parserFor(grammar)
    let tree
    try {
      tree = parser.parse(text)
      const functions = new Map(),
        imports = new Set()
      for (const node of tree.rootNode.descendantsOfType(types)) {
        const name = symbol(node)
        if (name) functions.set(name, (functions.get(name) ?? '') + node.text)
      }
      if (grammar === 'go') {
        for (const node of tree.rootNode.descendantsOfType('import_spec')) {
          const ref = field(node, 'path')?.text
          if (ref) imports.add(ref.slice(1, -1))
        }
      }
      if (grammar === 'python') {
        for (const node of tree.rootNode.descendantsOfType([
          'import_statement',
          'import_from_statement',
        ])) {
          const base = field(node, 'module_name')?.text ?? ''
          if (base) imports.add(base)
          for (const item of node.childrenForFieldName('name')) {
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

// 为新语言增加一个描述项即可。graph 省略时提供函数比较，不对依赖或测试覆盖作猜测。
const builtins = [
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
].map(([name, extensions, parse, graph]) => ({ name, extensions: extensions.split(' '), parse, graph }))

// 注册表仅在单次报告内有效。额外适配器来自调用方代码，DSH 不从目标仓库加载脚本。
export function languageRegistry(extra = []) {
  const byExtension = new Map()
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
