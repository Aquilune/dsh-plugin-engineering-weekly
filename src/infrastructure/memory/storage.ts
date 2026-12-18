import { createHash, randomUUID } from 'node:crypto'
import { mkdir, rename, writeFile, unlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { git } from '../git/client.js'

const hash = (value: string) => createHash('sha256').update(value).digest('hex')

/**
 * 周报、自动评审和 Git 约束共用这套目录规则。将工作区根路径与引用一起散列，
 * 避免两个项目都有 main 分支时混淆。散列只用于目录命名，目录内 JSON 仍是明文。
 */
export async function projectDir(
  repository: string,
  ref = 'HEAD',
  signal?: AbortSignal,
  base = process.env.DSH_ENGINEERING_HOME || path.join(os.homedir(), '.dsh-engineering'),
) {
  // 尽量把 HEAD 和显式分支名解析为同一个完整引用，例如 refs/heads/main。
  const branch = (
    await git(
      repository,
      ['rev-parse', '--symbolic-full-name', '--verify', '--end-of-options', ref],
      signal,
    ).catch(error => {
      if (error.code !== 'GIT_FAILED') throw error
      return ''
    })
  ).trim()
  // 新仓库尚无提交时仍可用符号分支名；分离 HEAD 时则回退到具体提交号。
  const key =
    branch && branch !== 'HEAD'
      ? branch
      : ref === 'HEAD'
        ? (await git(repository, ['symbolic-ref', '-q', 'HEAD'], signal).catch(() => '')).trim() ||
          (await git(repository, ['rev-parse', 'HEAD'], signal)).trim()
        : ref
  const normalized = path.normalize(repository)
  return path.join(
    base,
    hash((process.platform === 'win32' ? normalized.toLowerCase() : normalized) + '\0' + key),
  )
}

/**
 * 先在目标目录写完唯一的临时文件，再重命名到正式路径，减少读到半份 JSON 的可能。
 * 这不能合并并发写入：同时保存同一期时，最后一次成功写入的内容生效。
 */
export async function storeJSON(file: string, data: unknown) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 })
    await rename(temp, file)
  } finally {
    // 重命名成功后原临时路径通常已不存在；失败时尽力清理，不覆盖最初的写入异常。
    await unlink(temp).catch(() => {})
  }
}
