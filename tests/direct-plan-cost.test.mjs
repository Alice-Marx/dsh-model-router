import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const calls = []
const hook = registerHooks({ load(url, context, next) {
  if (!url.endsWith('/assignment-solver.mjs')) return next(url, context)
  return { format: 'module', shortCircuit: true, source: `
    import { solveCandidateAssignments as original } from ${JSON.stringify(url + '?original')};
    export function solveCandidateAssignments(options) {
      globalThis.__routingSolverCalls.push([options.budget, options.minimizeCost]);
      return original(options);
    }
  ` }
} })
globalThis.__routingSolverCalls = calls
const { createPlanFromRoutes, estimateDirectPlanCost } = await import('../.dsh-plugin/shared/harness-plan.mjs')
const { classifyTask, detectTaskTypes, estimateAssignedPackage } = await import('../.dsh-plugin/shared/router.mjs')
hook.deregister()
test.after(() => { delete globalThis.__routingSolverCalls })

const route = {
  provider: 'openai', model: 'gpt-5.6-sol', quality: 0.91, qualitySource: 'user',
  pricing: { input: 1.1251, output: 7.5533, cacheRead: 0.105, cacheWrite: 1.215 },
  reasoningEfforts: ['low', 'medium', 'high'], inputModalities: ['text'],
}
const pick = { directProvider: route.provider, directModel: route.model }

test('pinned cost matches the full plan at budget precision, including decomposition and modality', () => {
  const tasks = ['Hello', '分析 image 截图', '1. 实现项目 API\n2. 基于步骤 1 测试代码和部署\n3. 汇总验证报告']
  for (const text of tasks) {
    for (const available of [route, { ...route, inputModalities: ['image', 'text'] }, { ...route, pricing: null }]) {
      for (const pricing of [{}, { [route.model]: { input: 0.1152, output: 0.2367 } }]) {
        const options = { ...pick, pricing, cacheReadRatio: 0.25, cacheWriteRatio: 0.13 }
        const plan = createPlanFromRoutes(text, [available], options)
        assert.equal(estimateDirectPlanCost(text, [available], options), plan.estimatedCost)
      }
    }
  }
})

test('a pinned package estimate remains rounded while the budget retains precision', () => {
  const text = 'Hello'
  const plan = createPlanFromRoutes(text, [route], pick)
  const task = { type: plan.taskType, purpose: 'execution', difficulty: plan.complexity.band }
  const item = estimateAssignedPackage(route, task, text, plan.complexity.band)
  assert.equal(item.estimatedCost, Number(plan.estimatedCost.toFixed(6)))
  assert.notEqual(item.estimatedCost, plan.estimatedCost)
  assert.equal(estimateDirectPlanCost(text, [route], pick), plan.estimatedCost)
})

test('confirming the same pinned plan and quoting its execution skips a full solver pass', () => {
  const text = '实现两个 API 并测试结果'
  calls.length = 0
  const plan = createPlanFromRoutes(text, [route], pick)
  const baselineQuote = createPlanFromRoutes(text, [route], pick)
  assert.equal(calls.length, 2)
  assert.deepEqual(baselineQuote.subtasks, plan.subtasks)
  calls.length = 0
  const nextPlan = createPlanFromRoutes(text, [route], pick)
  const estimate = estimateDirectPlanCost(text, [route], pick)
  assert.equal(calls.length, 1)
  assert.deepEqual(nextPlan.subtasks, plan.subtasks)
  assert.equal(estimate, baselineQuote.estimatedCost)
  calls.length = 0
  const budget = createPlanFromRoutes(text, [route], { ...pick, budgetUsd: plan.estimatedCost * 2 })
  assert.equal(budget.optimization.budgetFeasible, true)
  assert.equal(calls.length, 1)
})

test('task signals retain order and frequency across repeated mixed-language matches', () => {
  const samples = [
    ['Image 截图 图片，proof 证明，API Code 代码 测试', ['code', 'vision', 'math']],
    ['写作 draft、引用 research、摘要 summar', ['research', 'summarization', 'writing']],
    ['Hello', []],
  ]
  for (let turn = 0; turn < 5; turn++) {
    for (const [text, expected] of samples) assert.deepEqual(detectTaskTypes(text), expected)
    assert.equal(classifyTask('请翻译下面的文字'), 'general')
  }
})
