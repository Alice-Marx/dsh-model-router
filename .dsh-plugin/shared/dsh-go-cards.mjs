import { JSON_OUTPUT, text } from './router-core-utils.mjs'

const ROUTE_LIMIT = 8
const CARD_LIMIT = 8 * 1024

function routeLabel(route) {
  const provider = text(route?.provider)
  const model = text(route?.model)
  return provider && model ? Array.from(`${provider}/${model}`).slice(0, 120).join('') : ''
}

function note(text, tone = 'muted') {
  return { type: 'text', text, tone }
}

export function routesCard({ routes }) {
  const shown = routes.slice(0, ROUTE_LIMIT).map(route => ({ title: routeLabel(route), icon: 'model' }))
  return {
    type: 'stack',
    title: `Harness 已配置路线 · ${routes.length}`,
    children: [
      shown.length ? { type: 'list', items: shown } : note('请先在 Harness 模型设置中添加可用路线。'),
      ...(routes.length > ROUTE_LIMIT ? [note(`显示前 ${ROUTE_LIMIT} 条路线。`)] : []),
      note('目录条目未验证凭据和网络。'),
    ],
  }
}

export function planCard(plan) {
  const selected = routeLabel(plan.selected)
  if (!selected) {
    return { type: 'stack', title: '没有可推荐的模型路线', children: [note('请检查 Harness 模型设置和任务所需的能力。')] }
  }

  const channel = plan.executionChannel === 'official-cli' ? '官方 CLI' : 'Harness API'
  const { apiExposure, apiEstimatedCostUsd } = plan.accounting ?? {}
  const apiCost = apiExposure === false ? '当前计划使用订阅'
    : Number.isFinite(apiEstimatedCostUsd) ? `USD ${apiEstimatedCostUsd.toFixed(6)}（估算）` : '价格资料不足'
  return {
    type: 'stack',
    title: '模型路由建议',
    children: [
      { type: 'text', text: selected },
      { type: 'keyValue', items: [['渠道', channel], ['API 费用', apiCost]] },
      ...(plan.budgetStatus?.exceeded ? [note('计划超出预算，请先检查费用。', 'warn')] : []),
    ],
  }
}

/** Use a transcript view for DSH Go and the usual tool output for Harness. */
export function dshGoCardOutput(view) {
  return {
    ...JSON_OUTPUT,
    presentationMeta(_args, value) {
      try {
        const json = JSON.stringify(view(value))
        if (Buffer.byteLength(json, 'utf8') <= CARD_LIMIT) return { 'dsh-go/view': JSON.parse(json) }
      } catch {
        // A bad presentation must never fail a completed tool call.
      }
      return {}
    },
  }
}
