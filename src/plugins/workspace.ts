import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Host, Execution } from './host.js'
import { hasCode } from '../shared/errors.js'
import { git } from '../infrastructure/git/client.js'
import { projectDir, storeJSON } from '../infrastructure/memory/storage.js'

/**
 * 两个事件插件共享的工作区适配层。把 DSH 的工具名、会话目录、文件路径转换成
 * Git 仓库根目录和本地记录目录，让不同插件能指向同一个项目。
 */

// 只识别列出的命令工具。工具名单独维护，便于核对 DSH 版本或扩展的命名差异。
export const shells = new Set([
  'bash',
  'pwsh',
  'shell',
  'bash_persistent',
  'pwsh_persistent',
  'terminal_send',
])
// 判断工具是否可能写文件。str_replace_editor 同时提供查看功能，所以先排除 view。
// 实际内容是否变化留给 review.ts 比较编辑前后的摘要。
export function isEdit(exec: Execution) {
  return (
    ['edit', 'write', 'apply_patch', 'write_file', 'edit_file'].includes(exec.name) ||
    (exec.name === 'str_replace_editor' && exec.arguments?.command !== 'view')
  )
}
/**
 * 优先查询会话当前工作目录，服务不可用时参考会话启动目录。
 * 工具显式传入 workdir 或 cwd 时，再按该调用的参数解析实际目标目录。
 */
export async function workingDir(ctx: Host, exec: Execution) {
  const service = ctx.get('workingDirectory')
  const cwd =
    exec.agent && service
      ? await service.ensure(exec.agent, exec.signal)
      : exec.agent?.session?.header?.cwd
  const requested = exec.arguments?.workdir || exec.arguments?.cwd
  const specified = typeof requested === 'string' ? requested : ''
  // 没有基准目录时只能接受绝对路径，避免意外把插件自身的启动目录当作用户项目。
  if (!cwd && !path.isAbsolute(specified || '')) return null
  return path.resolve(cwd || specified, specified || '.')
}
/**
 * 编辑的文件可能属于另一个仓库，所以优先从文件所在目录向上定位 Git 根。
 * 返回 repository 给 Git 命令使用，dir 给本地记忆与状态记录使用。
 */
export async function workspace(ctx: Host, exec: Execution) {
  let cwd = await workingDir(ctx, exec)
  const file = exec.arguments?.file_path ?? exec.arguments?.path
  if (isEdit(exec) && typeof file === 'string' && (cwd || path.isAbsolute(file))) {
    cwd = path.dirname(path.resolve(cwd || '', file))
    // 新文件的父目录可能尚未创建。仅对无法启动 Git 的这一类错误尝试上一级，其他错误交由调用方处理。
    while (path.dirname(cwd) !== cwd) {
      try {
        await git(cwd, ['rev-parse', '--show-toplevel'], exec.signal)
        break
      } catch (e) {
        if (!hasCode(e, 'GIT_UNAVAILABLE')) throw e
        cwd = path.dirname(cwd)
      }
    }
  }
  if (!cwd) return null
  const repository = path.normalize(
    (await git(cwd, ['rev-parse', '--show-toplevel'], exec.signal)).trimEnd(),
  )
  // 使用当前 HEAD 对应的隔离目录，与按默认引用生成的周报共享记录。
  const dir = await projectDir(repository, 'HEAD', exec.signal)
  return { repository, dir }
}
/**
 * 执行前记录 HEAD、分支、工作区状态和工具名。这里用的是状态清单，不包含可恢复的文件内容。
 * --no-optional-locks 减少读取状态时对 Git 索引的附带写入。
 */
export async function snapshot(
  { repository, dir }: { repository: string; dir: string },
  exec: Execution,
) {
  const status = await git(
    repository,
    ['--no-optional-locks', 'status', '--short', '--branch', '--untracked-files=normal'],
    exec.signal,
  )
  // 首个提交尚未创建时可能没有 HEAD 哈希；读取失败也会留下空值，不据此推断仓库为空。
  const head = await git(repository, ['rev-parse', '--verify', 'HEAD'], exec.signal).catch(() => '')
  // 毫秒时间戳便于按时间排序，UUID 避免同一毫秒产生的多条快照重名。
  const file = path.join(dir, 'snapshots', Date.now() + '-' + randomUUID() + '.json')
  await storeJSON(file, { time: new Date().toISOString(), tool: exec.name, head: head.trim(), status })
  return file
}
