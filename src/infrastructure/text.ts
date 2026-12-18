import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import path from 'node:path'
import { WeeklyError, ensureActive, argumentError } from '../shared/errors.js'

// 字节数限制文件读取量，行数和字符数限制最终送进周报的资料量。中文的字节数与字符数不同。
export const maxFileBytes = 64 * 1024
// fatal 模式让无效 UTF-8 直接报错，避免工单编号或验收描述被悄悄替换成乱码。
const textDecoder = new TextDecoder('utf-8', { fatal: true })
/**
 * 将指定的文本文件读成 { source, text }。相对路径从 Git 根目录开始解析。
 * 仓库内文件在报告中显示相对路径，仓库外文件保留绝对路径，方便核对证据。
 */
export async function readText(
  repository: string,
  requested: string,
  signal?: AbortSignal,
  experiment = false,
) {
  ensureActive(signal)
  const file = path.resolve(repository, requested)
  if (experiment) {
    if (!/\.(json|csv|jsonl|log)$/i.test(file))
      throw argumentError('实验文件请使用 JSON、CSV、JSONL 或逐行 JSON 日志。')
  } else if (!/\.(md|markdown|txt)$/i.test(file))
    throw argumentError('周报和笔记文件请使用 .md、.markdown 或 .txt。')
  const source = path.relative(repository, file)
  const relative =
    source && !path.isAbsolute(source) && source !== '..' && !source.startsWith('..' + path.sep)
  let handle
  try {
    handle = await open(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > maxFileBytes) {
      throw new WeeklyError('TEXT_LIMIT', '输入须为普通 UTF-8 文件，每个不超过 64 KiB。')
    }
    // 多分配一个字节检查溢出。即使文件在 stat 后继续增长，也不会把超限内容当作完整输入。
    const buffer = Buffer.alloc(maxFileBytes + 1)
    let offset = 0
    while (offset < buffer.length) {
      ensureActive(signal)
      // 一次 read 可能只读到部分数据。offset 既是已读总数，也是下一段要写入缓冲区的位置。
      const result = await handle.read(buffer, offset, buffer.length - offset, null)
      if (!result.bytesRead) break
      offset += result.bytesRead
    }
    if (offset > maxFileBytes) throw new WeeklyError('TEXT_LIMIT', '输入文件不能超过 64 KiB。')
    return {
      source: relative ? source.split(path.sep).join('/') : file,
      text: textDecoder.decode(buffer.subarray(0, offset)),
    }
  } catch (error) {
    if (error instanceof WeeklyError) throw error
    throw new WeeklyError(
      'TEXT_READ',
      '无法读取“' + requested + '”。请检查文件路径、读取权限和 UTF-8 编码。',
      { cause: error },
    )
  } finally {
    // 正常返回、读取失败和中途取消都会经过 finally；打开失败时 handle 可能还不存在。
    await handle?.close()
  }
}
