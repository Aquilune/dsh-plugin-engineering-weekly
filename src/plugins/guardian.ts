import type { Host, Execution } from './host.js'
/**
 * Git 操作约束插件。阅读时沿三个 DSH 事件走一遍：先决定是否允许，再记录执行前状态，
 * 最后检查工具结果。这里负责判断和反馈，实际命令仍由 DSH 原有工具执行。
 */

import { git } from '../infrastructure/git/client.js'
import { shells, isEdit, workspace, snapshot, workingDir } from './workspace.js'

export const name = 'git-guardian'
export const inject = ['tools']
// deny 直接拒绝；ask 把本次操作交给宿主审批。两种结果都不等于插件自己执行命令。
const deny = (reason: string) => ({ kind: 'deny' as const, reason })
const ask = (reason: string) => ({ kind: 'ask' as const, reason })
const protectedNames = new Set(['main', 'master', 'release', 'production'])
// 不同工具的命令字段可能不同。这里按文本识别常见 Git 命令，没有解析完整的 shell 语法。
const shell = (exec: Execution) =>
  String(exec.arguments?.command ?? exec.arguments?.text ?? exec.arguments?.input ?? '')
const isGit = /(?:^|[\s/\\'"&;|()])git(?:\.exe)?['"]?\s+/i
const commit = /\bcommit\b/i,
  push = /\bpush\b/i,
  merge = /\bmerge\b/i

/**
 * 返回 deny、ask 或 undefined。undefined 的意思是“本插件不追加限制”，其他策略仍可拒绝。
 * 文本匹配可能把参数中的单词也当作动作，脚本内部的操作则不一定可见。
 */
export async function policy(ctx: Host, exec: Execution, branches = protectedNames) {
  const command = shell(exec)
  // 既支持独立的 git_commit 等工具，也处理命令工具里能直接识别的 Git 文本。
  const direct = ['git_commit', 'git_push', 'git_merge'].includes(exec.name)
  if (!direct && (!shells.has(exec.name) || !isGit.test(command))) return
  const action = direct ? exec.name.slice(4) : command
  if (commit.test(action)) {
    const cwd = await workingDir(ctx, exec)
    // The shell can change directories or repositories. Only allow a simple,
    // single command when we can actually identify the target branch.
    // Shell 里可能切换目录或串联多个操作。无法确定最终提交仓库时，要求单独提交。
    if (
      !cwd ||
      (!direct &&
        (!/^\s*git(?:\.exe)?\s+commit(?:\s|$)/i.test(command) ||
          /[;&|$\x60\r\n]|--(?:git-dir|work-tree)|(?:^|\s)-C\s/.test(command)))
    ) {
      return deny('无法确定提交目标。请在目标工作区单独执行 git commit。')
    }
    // 直接查询实际分支名。分离 HEAD 等情况下查询失败，由下方监听器保守拒绝。
    const branch = (await git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'], exec.signal)).trim()
    // 配置数组替换默认的精确名称集合；release/ 前缀规则独立生效。
    if (branches.has(branch) || branch.startsWith('release/'))
      return deny('受保护分支 ' + branch + ' 禁止直接提交，请使用开发分支。')
  }
  if (push.test(action)) return ask('本次 Git 推送需要你单独确认。请检查目标远程和分支。')
  // 中止合并与发起合并含义不同。这里跳过 --abort 的合并审批提示。
  if (merge.test(action) && !/--abort\b/.test(action))
    return ask('合并前请核对最新测试和评审；检查失败请暂缓合并。')
  return undefined
}

/**
 * 三个监听器分别覆盖审批、工具体执行和结果处理。next() 代表继续执行当前阶段的后续处理。
 * 因此 pre-execute 中 await next() 拿到的是审批决定，post-execute 中拿到的是结果处理决定。
 */
export function apply(ctx: Host, config: { protectedBranches?: string[] } = {}) {
  const branches = new Set(config.protectedBranches ?? protectedNames)
  // ① 优先检查本插件的拒绝条件。注册时末尾的 true 表示将该监听器放在当前队列前面。
  ctx.on(
    'tools/pre-execute',
    async (exec, next) => {
      let rule
      try {
        rule = await policy(ctx, exec, branches)
      } catch {
        return deny('无法确认 Git 目标分支，已暂停此次操作。')
      }
      if (rule?.kind === 'deny') return rule
      // 仅在后续策略允许时追加自己的审批要求，不能把另一个策略的拒绝或取消改成允许。
      const existing = await next()
      return existing.kind === 'allow' && rule ? rule : existing
    },
    true,
  )
  // ② 审批通过后、原工具执行前尝试保存状态。快照是辅助记录，失败时此处仍继续执行。
  ctx.on('tools/execute', async (exec, next) => {
    if (isEdit(exec) || shells.has(exec.name) || /^git_(commit|push|merge)$/.test(exec.name)) {
      try {
        const repo = await workspace(ctx, exec)
        if (repo) await snapshot(repo, exec)
      } catch {
        /* No Git repository, or snapshot unavailable: never fake a backup. */
      }
    }
    return next()
  })
  // ③ 只在原结果可接受且没有被改写为结构化值时追加提示，保留其他监听器的决策。
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (decision.kind !== 'accept' || 'value' in decision || !shells.has(exec.name)) return decision
    // 命令工具可能返回成功的调用结果却携带非零进程退出码，因此同时检查两类失败。
    const status = result.value?.exitCode ?? result.value?.exit_code ?? result.value?.code
    if (
      (result.isError || (typeof status === 'number' && status !== 0)) &&
      /\b(test|build|check|lint|pytest|vitest|jest|tsc)\b/i.test(shell(exec))
    ) {
      return {
        ...decision,
        content: [
          ...(decision.content ?? result.content),
          { type: 'text', text: 'Git Guardian：本次检查失败，请暂缓合并，修复并复测后再继续。' },
        ],
      }
    }
    return decision
  })
}
