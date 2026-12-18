/**
 * 把一份源码解析成抽象语法树（AST），提取“限定函数名 → 节点文本”和相对导入路径。
 * 不执行被分析的项目。这里不做类型推断或完整模块解析，别名与运行时拼接的路径可能遗漏。
 */
export async function parseScript(file, text) {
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
