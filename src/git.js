import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { ticketIds } from './acceptance.js'

const run = promisify(execFile)
const maxCommits = 80
const maxSubjectLength = 300

export class WeeklyError extends Error {
  constructor(code, message, options) {
    super(message, options)
    this.code = code
  }
}

export function ensureActive(signal) {
  if (signal?.aborted) throw new WeeklyError('ABORTED', '已取消周报整理。')
}

export async function git(directory, args, signal, failureMessage = '无法读取 Git 变更。', limit = 512 * 1024) {
  ensureActive(signal)
  // Inherited Git overrides can point a local command at a different repository.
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
    if (error.code === 'ENOENT') throw new WeeklyError('GIT_UNAVAILABLE', '找不到 Git。请确认 Git 已安装并可从 PATH 调用。')
    if (error.killed || error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw new WeeklyError('GIT_LIMIT', '读取 Git 记录超出时间或输出限制。可以缩短日期范围后重试。')
    }
    throw new WeeklyError('GIT_FAILED', failureMessage, { cause: error })
  }
}

const commonTypes = {
  feat: 'feature', fix: 'fix', perf: 'refactor', refactor: 'refactor', test: 'test', docs: 'docs',
}

function classify(subject) {
  const conventional = /^(feat|fix|perf|refactor|test|docs|build|ci|chore|style|revert)(\([^)]*\))?!?\s*[:：]/i.exec(subject)
  if (conventional) return commonTypes[conventional[1].toLowerCase()] ?? 'other'
  if (/^(修复|修正|纠正|fix\b)/i.test(subject)) return 'fix'
  if (/^(新增|添加|引入|实现|支持|补齐|add\b|implement\b)/i.test(subject)) return 'feature'
  if (/^(重构|优化|refactor\b|optimi[sz]e\b)/i.test(subject)) return 'refactor'
  if (/^(测试|验证|test\b)/i.test(subject)) return 'test'
  if (/^(文档|docs?\b)/i.test(subject)) return 'docs'
  return 'other'
}

export async function readCommits(directory, ref, period, signal) {
  const repository = (await git(directory, ['rev-parse', '--show-toplevel'], signal,
    '无法打开指定的 Git 工作区。请检查目录、访问权限及 Git 的安全目录设置。')).replace(/\r?\n$/, '')
  const warnings = []
  let revision
  try {
    revision = (await git(directory, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'], signal,
      '找不到指定的 Git 提交或分支。')).trim()
  } catch (error) {
    if (ref !== 'HEAD' || error.code !== 'GIT_FAILED' || error.cause?.code !== 128) throw error
    const branch = (await git(directory, ['symbolic-ref', '--quiet', 'HEAD'], signal,
      '无法确定 HEAD 指向的分支或提交。')).trim()
    try {
      await git(directory, ['show-ref', '--verify', '--quiet', branch], signal, '无法检查当前分支。')
    } catch (branchError) {
      if (branchError.code !== 'GIT_FAILED' || branchError.cause?.code !== 1) throw branchError
      warnings.push('当前分支尚无提交。草稿只使用你提供的计划和笔记。')
      return { repository: path.normalize(repository), revision: '', commits: [], warnings }
    }
    throw error
  }
  const raw = await git(directory, [
    '-c', 'i18n.logOutputEncoding=utf-8', 'log', '--no-show-signature', '--no-notes', '--no-merges', '-z',
    '--since-as-filter=' + period.start + 'T00:00:00+08:00',
    '--until=' + period.end + 'T23:59:59+08:00',
    '--max-count=' + (maxCommits + 1),
    '--format=tformat:%H%x00%cI%x00%s%x00%(trailers:key=Refs,key=Fixes,key=Closes,valueonly,unfold)', revision, '--',
  ], signal, '无法读取指定日期内的 Git 提交。')
  const fields = raw ? raw.slice(0, -1).split('\0') : []
  if (fields.length % 4 !== 0) throw new WeeklyError('GIT_FAILED', 'Git 返回的提交记录格式不完整。')
  if (fields.length / 4 > maxCommits) warnings.push('提交超过 80 条，只收录 Git 遍历返回的前 80 条。')
  if ((await git(directory, ['rev-parse', '--is-shallow-repository'], signal,
    '无法判断 Git 历史是否完整。')).trim() === 'true') {
    warnings.push('这是浅克隆，当前本地历史可能只覆盖本周的一部分。')
  }
  const commits = []
  for (let index = 0; index < Math.min(fields.length, maxCommits * 4); index += 4) {
    const [id, committedAt, fullSubject, trailers] = fields.slice(index, index + 4)
    const tickets = ticketIds(fullSubject + '\n' + trailers)
    commits.push({
      id,
      committedAt,
      category: classify(fullSubject),
      subject: fullSubject.length > maxSubjectLength ? fullSubject.slice(0, maxSubjectLength - 1) + '…' : fullSubject,
      tickets: tickets.slice(0, 12),
    })
    if (tickets.length > 12) warnings.push('提交 ' + id.slice(0, 12) + ' 中的工单号超过 12 个，只保留前 12 个。')
  }
  if (!commits.length) warnings.push('所选分支在这段日期内没有可见的非合并提交。')
  return { repository: path.normalize(repository), revision, commits, warnings }
}
