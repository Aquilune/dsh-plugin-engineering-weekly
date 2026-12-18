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

export function argumentError(message) {
  return new WeeklyError('INVALID_ARGUMENT', message)
}
