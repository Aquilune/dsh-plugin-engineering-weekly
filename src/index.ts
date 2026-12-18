import type { Context } from '@deepseek-ai/cordis'
import { weeklyReport, evidenceLookup } from './presentation/tools.js'

export const name = 'engineering-weekly'
// Cordis 通过 inject 声明插件依赖的服务，apply 再使用注入的 ctx.tools。
export const inject = ['tools']

// DSH 加载插件时只注册定义，直到会话请求该工具才开始读取项目。
export function apply(ctx: Pick<Context, 'tools'>) {
  ctx.tools.register(weeklyReport)
  ctx.tools.register(evidenceLookup)
}
