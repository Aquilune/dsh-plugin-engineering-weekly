// 两个事件插件实际消费的宿主能力。旧版单次执行、新版批量执行通过能力检测区分。
interface Agent {
  session?: { header?: { cwd?: string; origin?: string } }
}
export interface Execution {
  name: string
  agent?: Agent
  signal: AbortSignal
  arguments?: Record<string, unknown>
  token?: object | string | symbol
  callId: string
}
interface Result {
  isError?: boolean
  content: unknown[]
  value?: Record<string, unknown>
}
interface BaseCall {
  agent?: Agent
  signal: AbortSignal
}
interface LegacyTools {
  prepareExecution: (...args: never[]) => unknown
  execute(
    input: BaseCall & { callId: string; name: string; arguments: Record<string, unknown> },
  ): Promise<Result>
}
interface BatchTools {
  prepareExecution?: undefined
  execute(
    input: BaseCall & { calls: { type: 'tool-call'; id: string; name: string; arguments: string }[] },
  ): Promise<{ results: { result: Result }[] }>
}
type Approval = { kind: 'ask' | 'allow' | 'deny' | 'cancel'; reason?: string }
type Decision = { kind: string; content?: unknown[]; value?: unknown }
type Next<T> = () => Promise<T>
export interface Host {
  get(
    service: 'workingDirectory',
  ): { ensure(agent: Agent, signal: AbortSignal): Promise<string> } | undefined
  tools: (LegacyTools | BatchTools) & { get(name: string, agent?: Agent): unknown }
  on(
    name: 'tools/pre-execute',
    handle: (exec: Execution, next: Next<Approval>) => Promise<Approval>,
    prepend?: boolean,
  ): void
  on(name: 'tools/execute', handle: (exec: Execution, next: Next<Result>) => Promise<Result>): void
  on(
    name: 'tools/post-execute',
    handle: (exec: Execution, result: Result, next: Next<Decision>) => Promise<Decision>,
  ): void
}
