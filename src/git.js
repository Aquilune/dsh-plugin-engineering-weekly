/**
 * Git 访问层。readCommits 决定哪些提交进入周报，changes.js 再按这些提交读取代码。
 * 其他模块也复用 git() 运行命令，使取消、超时、输出上限及错误翻译保持一致。
 */

import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { ticketIds } from './acceptance.js'

const run = promisify(execFile)
const maxCommits = 80
const maxSubjectLength = 300

// code 供程序判断，message 给用户阅读，cause 保留原始异常供开发者排查。
export class WeeklyError extends Error {
  constructor(code, message, options) {
    super(message, options)
    this.code = code
  }
}

// 多个异步步骤之间主动检查取消信号，避免用户取消后继续做下一段工作。
export function ensureActive(signal) {
  if (signal?.aborted) throw new WeeklyError('ABORTED', '已取消周报整理。')
}

/**
 * 以参数数组运行 Git，不经 shell 拼接命令。用 -C 指定目录，不改变整个进程的工作目录。
 * limit 限制单次命令缓冲区；正常时只返回标准输出，失败时由调用方决定中止还是降级。
 */
export async function git(
  directory,
  args,
  signal,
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
    if (error.code === 'ENOENT')
      throw new WeeklyError('GIT_UNAVAILABLE', '找不到 Git。请确认 Git 已安装并可从 PATH 调用。')
    if (error.killed || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new WeeklyError('GIT_LIMIT', '读取 Git 记录超出时间或输出限制。可以缩短日期范围后重试。')
    }
    throw new WeeklyError('GIT_FAILED', failureMessage, { cause: error })
  }
}

const commonTypes = {
  feat: 'feature',
  fix: 'fix',
  perf: 'refactor',
  refactor: 'refactor',
  test: 'test',
  docs: 'docs',
}

// 优先识别 feat(scope):、fix!: 等约定，再匹配常见中文或英文开头。
// 分类只依据标题，无法证明修复有效；没有足够信号时保留为 other。
export function classify(subject) {
  const conventional =
    /^(feat|fix|perf|refactor|test|docs|build|ci|chore|style|revert)(\([^)]*\))?!?\s*[:：]/i.exec(
      subject,
    )
  if (conventional) return commonTypes[conventional[1].toLowerCase()] ?? 'other'
  if (/^(修复|修正|纠正|fix\b)/i.test(subject)) return 'fix'
  if (/^(新增|添加|引入|实现|支持|补齐|增加|完善|add\b|implement\b)/i.test(subject)) return 'feature'
  if (/^(重构|优化|refactor\b|optimi[sz]e\b)/i.test(subject)) return 'refactor'
  if (/^(测试|验证|test\b)/i.test(subject)) return 'test'
  if (/^(文档|docs?\b)/i.test(subject)) return 'docs'
  return 'other'
}

/**
 * directory 可是项目子目录。ref 是分支、标签或提交号，period 是含首尾的北京时间周期。
 * 返回完整 revision 作为取材锚点，以及 commits 和无法保证完整性时的 warnings。
 */
export async function readCommits(directory, ref, period, signal) {
  const repository = (
    await git(
      directory,
      ['rev-parse', '--show-toplevel'],
      signal,
      '无法打开指定的 Git 工作区。请检查目录、访问权限及 Git 的安全目录设置。',
    )
  ).replace(/\r?\n$/, '')
  const warnings = []
  // 把可变引用解析为固定提交号，后续 log 不再重新解析分支。^{commit} 要求目标能解析为提交。
  let revision
  try {
    revision = (
      await git(
        directory,
        ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'],
        signal,
        '找不到指定的 Git 提交或分支。',
      )
    ).trim()
  } catch (error) {
    // 新仓库可能已有分支名但还没有首个提交。仅在 HEAD 确实指向未创建的分支时返回空草稿，
    // 避免把输错分支名或普通读取错误解释成“本周没有进展”。
    if (ref !== 'HEAD' || error.code !== 'GIT_FAILED' || error.cause?.code !== 128) throw error
    const branch = (
      await git(
        directory,
        ['symbolic-ref', '--quiet', 'HEAD'],
        signal,
        '无法确定 HEAD 指向的分支或提交。',
      )
    ).trim()
    try {
      await git(directory, ['show-ref', '--verify', '--quiet', branch], signal, '无法检查当前分支。')
    } catch (branchError) {
      if (branchError.code !== 'GIT_FAILED' || branchError.cause?.code !== 1) throw branchError
      warnings.push('当前分支尚无提交。草稿只使用你提供的计划和笔记。')
      return { repository: path.normalize(repository), revision: '', commits: [], warnings }
    }
    throw error
  }
  // 按提交者时间取范围，显式写 +08:00，避免主机时区改变边界。排除合并提交。
  // 多读一条用于判断是否截断。每条记录依次输出哈希、提交时间、标题和指定的工单尾注。
  const raw = await git(
    directory,
    [
      '-c',
      'i18n.logOutputEncoding=utf-8',
      'log',
      '--no-show-signature',
      '--no-notes',
      '--no-merges',
      '-z',
      '--since-as-filter=' + period.start + 'T00:00:00+08:00',
      '--until=' + period.end + 'T23:59:59+08:00',
      '--max-count=' + (maxCommits + 1),
      '--format=tformat:%H%x00%cI%x00%s%x00%(trailers:key=Refs,key=Fixes,key=Closes,valueonly,unfold)',
      revision,
      '--',
    ],
    signal,
    '无法读取指定日期内的 Git 提交。',
  )
  // -z 与 %x00 使用 NUL 分隔记录和字段。去掉最后的分隔符，再按四个字段一组解析；
  // 尾注即使为空也占一个字段，所以不能用 filter(Boolean) 删除空字符串。
  const fields = raw ? raw.slice(0, -1).split('\0') : []
  if (fields.length % 4 !== 0) throw new WeeklyError('GIT_FAILED', 'Git 返回的提交记录格式不完整。')
  if (fields.length / 4 > maxCommits) warnings.push('提交超过 80 条，只收录 Git 遍历返回的前 80 条。')
  if (
    (
      await git(
        directory,
        ['rev-parse', '--is-shallow-repository'],
        signal,
        '无法判断 Git 历史是否完整。',
      )
    ).trim() === 'true'
  ) {
    warnings.push('这是浅克隆，当前本地历史可能只覆盖本周的一部分。')
  }
  const commits = []
  for (let index = 0; index < Math.min(fields.length, maxCommits * 4); index += 4) {
    const [id, committedAt, fullSubject, trailers] = fields.slice(index, index + 4)
    // 先从完整标题和尾注提取工单，再截短展示标题，防止漏掉末尾的工单号。
    const tickets = ticketIds(fullSubject + '\n' + trailers)
    commits.push({
      id,
      committedAt,
      category: classify(fullSubject),
      subject:
        fullSubject.length > maxSubjectLength
          ? fullSubject.slice(0, maxSubjectLength - 1) + '…'
          : fullSubject,
      tickets: tickets.slice(0, 12),
    })
    if (tickets.length > 12)
      warnings.push('提交 ' + id.slice(0, 12) + ' 中的工单号超过 12 个，只保留前 12 个。')
  }
  if (!commits.length) warnings.push('所选分支在这段日期内没有可见的非合并提交。')
  return { repository: path.normalize(repository), revision, commits, warnings }
}
