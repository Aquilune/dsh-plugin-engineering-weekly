import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { WeeklyError, ensureActive, hasCode } from '../../shared/errors.js'

const run = promisify(execFile)

/**
 * 以参数数组运行 Git，不经 shell 拼接命令。用 -C 指定目录，不改变整个进程的工作目录。
 * limit 限制单次命令缓冲区；正常时只返回标准输出，失败时由调用方决定中止还是降级。
 */
export async function git(
  directory: string,
  args: string[],
  signal?: AbortSignal,
  failureMessage = '无法读取 Git 变更。',
  limit = 512 * 1024,
) {
  ensureActive(signal)
  // Inherited Git overrides can point a local command at a different repository.
  // 移除继承的 GIT_DIR、GIT_WORK_TREE 等覆盖项，避免命令误读另一个工作区。
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^git_/i.test(key)))
  try {
    const { stdout } = await run('git', ['--no-pager', '-C', directory, ...args], {
      signal,
      env,
      windowsHide: true,
      timeout: 10000,
      maxBuffer: limit,
      encoding: 'utf8',
    })
    return stdout
  } catch (error) {
    ensureActive(signal)
    // 区分启动失败、超时或输出超限与普通 Git 退出错误，调用方可以给出不同处理建议。
    if (hasCode(error, 'ENOENT'))
      throw new WeeklyError('GIT_UNAVAILABLE', '找不到 Git。请确认 Git 已安装并可从 PATH 调用。')
    if (
      (error instanceof Error && 'killed' in error && error.killed) ||
      hasCode(error, 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
    ) {
      throw new WeeklyError('GIT_LIMIT', '读取 Git 记录超出时间或输出限制。可以缩短日期范围后重试。')
    }
    throw new WeeklyError('GIT_FAILED', failureMessage, { cause: error })
  }
}
