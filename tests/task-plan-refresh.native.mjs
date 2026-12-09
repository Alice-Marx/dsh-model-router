import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir, mkdtemp} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {openTaskJournal} from '../packages/orchestration/src/task-journal.mjs'
import {taskHash} from '../packages/orchestration/src/task-contract.mjs'

// Plan state is derived, and it used to be re-derived for every plan on every
// journal write. A Host that has finished a dozen plans paid for all of them on
// each submit. These tests pin the cost down without changing what a plan says.

assert.ok(process.env.DSH_TASK_DRIVER, 'Run through integration-task-probe.mjs with the verified native driver')
const {default: Database} = await import(process.env.DSH_TASK_DRIVER)
const parent = resolve('tmp/integration/task-native')
await mkdir(parent, {recursive: true})
const fresh = async () => join(await mkdtemp(join(parent, 'db-')), 'orchestration.sqlite')

function counted(db) {
  const stats = {prepare: 0}
  const proxy = new Proxy(db, {
    get(target, key) {
      const value = target[key]
      if (key === 'prepare') return (...args) => { stats.prepare++; return target.prepare(...args) }
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return {proxy, stats}
}

const pkg = (id, dependsOn = []) => ({id, targetBotId: 'bot-0', objective: id, dependsOn, acceptance: ['verified'], effectClass: 'read'})
const planOf = (packages, taskId) => ({schemaVersion: 1, taskId, origin: {kind: 'private', botId: 'bot-0', sessionId: null}, planRevision: 1, packages})
const payloadOf = (item) => {
  const target = {effect: item.effectClass, machineId: 'machine-a', workspaceId: 'workspace-a'}
  return {backend: 'fixture', input: {task: item.objective}, target, targetHash: taskHash(target)}
}
const preparedOf = (value, deadline) => ({payloads: value.packages.map((item) => ({id: item.id, payload: payloadOf(item)})), deadline})

test('plan views read all packages and dependencies with a fixed query count', async t => {
  const {journal, fence, next, stats} = await seeded(t, {plans: 0})
  const plan = planOf(Array.from({length: 8}, (_, index) => pkg(`work-${index}`, index ? [`work-${index-1}`] : [])), 'batch-view')
  const submitted = journal.submitPlan(fence, 'bot-0', 'batch-view', plan, next(), preparedOf(plan, 4_000_000))
  stats.prepare = 0
  const view = journal.getPlan('bot-0', submitted.planId)
  assert.ok(stats.prepare <= 10, `plan read prepared ${stats.prepare} statements`)
  for (const [index, row] of view.packages.entries()) {
    const single = journal.get('bot-0', row.taskId)
    assert.equal(row.attemptId, single.attemptId)
    assert.equal(row.operationId, single.operationId)
    assert.deepEqual(row.result, single.result)
    assert.deepEqual(row.dependsOn, plan.packages[index].dependsOn)
  }
})

async function seeded(t, {plans = 12} = {}) {
  const path = await fresh()
  const raw = new Database(path)
  t.after(() => { try { raw.close() } catch {} })
  const {proxy, stats} = counted(raw)
  const journal = openTaskJournal(Database, path, {database: proxy})
  t.after(() => journal.close())
  const fence = journal.claimRunner('runner-a', 60_000, 0)
  let clock = 1000
  const made = []
  for (let i = 0; i < plans; i++) {
    const value = planOf([pkg('root')], `plan-${i}`)
    made.push(journal.submitPlan(fence, 'bot-0', `plan-request-${i}`, value, clock++, preparedOf(value, clock + 3_600_000)))
  }
  return {journal, stats, fence, made, next: () => clock++}
}

/** Finish a plan's single package so the plan comes to rest. */
function settle(journal, fence, planId, at) {
  const view = journal.getPlan('bot-0', planId)
  for (const entry of view.packages) {
    if (entry.state !== 'ready' || !entry.packageId) continue
    const task = journal.claim(fence, 'bot-0', entry.taskId, at)
    if (task) journal.finish(fence, 'bot-0', entry.taskId, entry.attemptId, 'succeeded', {code: 'OK'}, at + 1)
  }
  return journal.getPlan('bot-0', planId)
}

test('plan refresh/native: a Host with settled plans does not re-evaluate them all', async (t) => {
  const {journal, stats, fence, made, next} = await seeded(t, {plans: 12})
  for (const submitted of made) settle(journal, fence, submitted.planId, next())
  assert.ok(journal.listPlans('bot-0').every((entry) => ['succeeded', 'failed', 'cancelled'].includes(entry.state)), 'the fixture must start at rest')

  stats.prepare = 0
  journal.submit(fence, 'bot-0', 'one-more', 'hash-one-more',
    {backend: 'fixture', input: {text: 'x'}, target: {fixture: true}}, 4_000_000, next())
  assert.ok(stats.prepare < 40, `one submit beside twelve settled plans prepared ${stats.prepare} statements`)
})

test('plan refresh/native: a live plan still follows its members', async (t) => {
  const {journal, fence, made, next} = await seeded(t, {plans: 1})
  assert.equal(journal.getPlan('bot-0', made[0].planId).state, 'ready')
  const view = journal.getPlan('bot-0', made[0].planId)
  const entry = view.packages[0]
  journal.claim(fence, 'bot-0', entry.taskId, next())
  assert.equal(journal.getPlan('bot-0', made[0].planId).state, 'running')
  journal.finish(fence, 'bot-0', entry.taskId, entry.attemptId, 'succeeded', {code: 'OK'}, next())
  assert.equal(journal.getPlan('bot-0', made[0].planId).state, 'succeeded')
})

test('plan refresh/native: a settled plan is read, not rewritten, by an unrelated write', async (t) => {
  const {journal, fence, made, next} = await seeded(t, {plans: 1})
  const at = next()
  const settled = settle(journal, fence, made[0].planId, at)
  assert.equal(settled.state, 'succeeded')
  const before = journal.listPlans('bot-0').find((entry) => entry.planId === made[0].planId)
  journal.submit(fence, 'bot-0', 'unrelated', 'hash-unrelated',
    {backend: 'fixture', input: {text: 'x'}, target: {fixture: true}}, 4_000_000, at + 5000)
  const after = journal.listPlans('bot-0').find((entry) => entry.planId === made[0].planId)
  assert.deepEqual(after, before, 'a settled plan keeps its derived state and its updated_at')
})

test('plan refresh/native: cancelling a plan records the request once', async (t) => {
  const {journal, fence, made, next} = await seeded(t, {plans: 1})
  const at = next()
  const view = journal.getPlan('bot-0', made[0].planId)
  journal.claim(fence, 'bot-0', view.packages[0].taskId, at)
  const cancelled = journal.cancelPlan(fence, 'bot-0', made[0].planId, at + 10)
  assert.ok(['cancelling', 'cancelled'].includes(cancelled.state))
  const again = journal.cancelPlan(fence, 'bot-0', made[0].planId, at + 20)
  assert.ok(['cancelling', 'cancelled'].includes(again.state), 'a repeated cancel is idempotent')
  const events = journal.events('bot-0', view.packages[0].taskId).filter((entry) => entry.kind === 'cancel-requested')
  assert.equal(events.length, 1, 'one cancellation is one recorded request')
})

test('plan recovery keeps the original receipt and resumes only the unstarted dependents of a retried package', async t => {
  const {journal, fence, next} = await seeded(t, {plans: 0})
  const plan = planOf([
    pkg('remote-runtime'), pkg('workspace-recovery'),
    pkg('integration', ['remote-runtime', 'workspace-recovery']),
    pkg('report', ['integration']),
  ], 'receipt-recovery')
  const at = next()
  const submitted = journal.submitPlan(fence, 'bot-0', 'receipt-recovery', plan, at, preparedOf(plan, at + 1000))
  const [runtime, workspace, integration, report] = submitted.packages
  const current = () => journal.getPlan('bot-0', submitted.planId)
  const ready = () => journal.ready().map(row => row.id).sort()

  assert.deepEqual(ready(), [runtime.taskId, workspace.taskId].sort())
  journal.claim(fence, 'bot-0', runtime.taskId, at)
  journal.finish(fence, 'bot-0', runtime.taskId, runtime.attemptId, 'failed', {code: 'FIXTURE_RETRY'}, at)
  assert.deepEqual(current().packages.map(row => row.state), ['failed', 'ready', 'blocked', 'blocked'])

  journal.claim(fence, 'bot-0', workspace.taskId, at)
  journal.finish(fence, 'bot-0', workspace.taskId, workspace.attemptId, 'succeeded', {summary: {verified: true}}, at)
  assert.equal(current().state, 'failed')
  assert.deepEqual(ready(), [])
  const retry = journal.retry(fence, 'bot-0', runtime.taskId, 'retry-runtime', 'retry-runtime', at)
  assert.equal(current().state, 'ready', 'a retry can reopen a plan within the same clock tick')
  assert.notEqual(retry.attemptId, runtime.attemptId)
  assert.notEqual(retry.operationId, runtime.operationId)
  journal.claim(fence, 'bot-0', retry.taskId, at)
  const reference = {
    kind: 'cli-run', runId: 'remote-codex-fixture',
    marker: {schemaVersion: 1, taskId: retry.taskId, attemptId: retry.attemptId, operationId: retry.operationId, targetHash: retry.input.targetHash},
  }
  journal.linkExecution(fence, 'bot-0', retry.taskId, retry.attemptId, reference, at)
  journal.finish(fence, 'bot-0', retry.taskId, retry.attemptId, 'unknown', {}, at)
  assert.equal(current().state, 'needs-reconciliation')
  assert.deepEqual(ready(), [])

  const verdict = {outcome: 'succeeded', referenceHash: taskHash(reference), evidenceHash: 'a'.repeat(64)}
  const recovered = journal.reconcile(fence, 'bot-0', retry.taskId, retry.attemptId, 'observe-runtime', 'observe-runtime', verdict, next())
  assert.equal(recovered.operationId, retry.operationId)
  assert.equal(recovered.attempts.length, 2)
  assert.deepEqual(ready(), [integration.taskId])
  assert.equal(current().packages[1].attemptId, workspace.attemptId)
  assert.equal(current().packages[2].attemptId, integration.attemptId)
  assert.equal(current().packages[2].operationId, integration.operationId)
  assert.equal(current().packages[3].state, 'blocked')

  assert.equal(journal.reconcile(fence, 'bot-0', retry.taskId, retry.attemptId, 'observe-runtime', 'observe-runtime', verdict, next()).replayed, true)
  assert.equal(journal.events('bot-0', integration.taskId).filter(row => row.kind === 'queued').length, 2)
  journal.claim(fence, 'bot-0', integration.taskId, next())
  journal.finish(fence, 'bot-0', integration.taskId, integration.attemptId, 'succeeded', {}, next())
  assert.deepEqual(ready(), [report.taskId])
  assert.equal(current().packages[3].attemptId, report.attemptId)
  journal.claim(fence, 'bot-0', report.taskId, next())
  journal.finish(fence, 'bot-0', report.taskId, report.attemptId, 'succeeded', {}, next())
  assert.equal(current().state, 'succeeded')
})

test('a successful retry at the plan deadline does not queue an expired dependent', async t => {
  const {journal, fence, next} = await seeded(t, {plans: 0})
  const plan = planOf([pkg('execution'), pkg('verification', ['execution'])], 'expired-branch')
  const deadline = next() + 100
  const submitted = journal.submitPlan(fence, 'bot-0', 'expired-branch', plan, next(), preparedOf(plan, deadline))
  const [execution, verification] = submitted.packages

  journal.claim(fence, 'bot-0', execution.taskId, next())
  journal.finish(fence, 'bot-0', execution.taskId, execution.attemptId, 'failed', {}, next())
  const retry = journal.retry(fence, 'bot-0', execution.taskId, 'retry-expired-branch', 'retry-expired-branch', next())
  journal.claim(fence, 'bot-0', retry.taskId, next())
  journal.finish(fence, 'bot-0', retry.taskId, retry.attemptId, 'succeeded', {}, deadline)

  assert.equal(journal.get('bot-0', verification.taskId).state, 'blocked')
  assert.deepEqual(journal.ready(), [])
  assert.equal(journal.events('bot-0', verification.taskId).filter(row => row.kind === 'queued').length, 1)
})
