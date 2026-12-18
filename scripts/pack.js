/**
 * 发布脚本：通过 npm.cmd run pack:release 调用。源码在同一工程内共享，
 * 三个插件打包后各有自己的入口、插件补丁和运行依赖，使用者可以按需安装。
 */

import ts from 'typescript'
import { copyFile, mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const release = path.join(root, 'release')
await mkdir(release, { recursive: true })
const meta = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
// 通过 npm 提供的 npm_execpath 调用打包命令，--ignore-scripts 禁止再次触发包内生命周期脚本。
const pack = cwd =>
  execFileSync(
    process.execPath,
    [process.env.npm_execpath, 'pack', '--ignore-scripts', '--pack-destination', release, '--silent'],
    { cwd, stdio: 'inherit' },
  )
// 从事件入口遍历静态 ESM 依赖。插件各自打包，只共享真实使用的模块。
async function copyModules(staging, entry) {
  const pending = new Set([entry])
  for (const name of pending) {
    const from = path.join(root, 'dist', name)
    const target = path.join(staging, name)
    await mkdir(path.dirname(target), { recursive: true })
    await copyFile(from, target)
    const source = ts.createSourceFile(name, await readFile(from, 'utf8'), ts.ScriptTarget.Latest)
    for (const statement of source.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue
      const specifier = statement.moduleSpecifier?.text
      if (!specifier?.startsWith('.')) continue
      const dep = path.posix.join(path.posix.dirname(name), specifier)
      if (dep.startsWith('../')) throw Error('引用超出构建目录：' + dep)
      pending.add(dep)
    }
  }
}
// 周报插件直接使用根目录 package.json 的 files 白名单和 cordis.patch.yml。
pack(root)
// 另外两个包在临时目录单独组装。entry 决定 JS 入口，id 同时用于组件标识和 npm 包名。
for (const [entry, id, description] of [
  ['guardian', 'git-guardian', 'Git 提交分支约束、推送确认、工作区状态记录和检查提示。'],
  ['review', 'code-review-assistant', 'DSH 文件编辑后自动检查、历史提示和按需派发代码评审。'],
]) {
  const staging = await mkdtemp(path.join(release, 'pack-'))
  try {
    const name = 'dsh-plugin-' + id
    // 事件插件不需要引入周报分析器的全部依赖，宿主提供的工具服务声明为 peerDependencies。
    const info = {
      name,
      version: '0.2.0',
      description,
      type: 'module',
      main: './plugins/' + entry + '.js',
      engines: meta.engines,
      keywords: ['dsh-plugin', 'git'],
      dsh: meta.dsh,
      peerDependencies: { '@deepseek-ai/dsh-tools': meta.peerDependencies['@deepseek-ai/dsh-tools'] },
    }
    await writeFile(path.join(staging, 'package.json'), JSON.stringify(info, null, 2))
    await writeFile(
      path.join(staging, 'cordis.patch.yml'),
      '- insert:\n    - id: ' + id + '\n      name: ' + name + '\n',
    )
    await copyFile(path.join(root, 'docs', 'WORKFLOW.md'), path.join(staging, 'README.md'))
    await copyModules(staging, 'plugins/' + entry + '.js')
    pack(staging)
  } finally {
    // 只清理本轮 mkdtemp 创建的临时目录。打包失败也会经过 finally，已输出的 tgz 位于其外部。
    await rm(staging, { recursive: true, force: true })
  }
}
