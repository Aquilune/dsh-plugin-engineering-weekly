export type ErrorCode =
  | 'INVALID_ARGUMENT'
  | 'TEXT_LIMIT'
  | 'TEXT_READ'
  | 'ABORTED'
  | 'GIT_FAILED'
  | 'GIT_LIMIT'
  | 'GIT_UNAVAILABLE'
  | 'MEMORY_FAILED'
  | 'ANALYSIS_FAILED'
  | 'EXPERIMENT_FAILED'
export function hasCode(error: unknown, code: string | number) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code
}
// code 供程序判断，message 给用户阅读，cause 保留原始异常供开发者排查。
export class WeeklyError extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode, message: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
  }
}

// 多个异步步骤之间主动检查取消信号，避免用户取消后继续做下一段工作。
export function ensureActive(signal?: AbortSignal) {
  if (signal?.aborted) throw new WeeklyError('ABORTED', '已取消周报整理。')
}

export function argumentError(message: string) {
  return new WeeklyError('INVALID_ARGUMENT', message)
}
