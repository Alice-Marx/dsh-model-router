import test from 'node:test'
import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openTaskJournal } from '../packages/orchestration/src/task-journal.mjs'
import { taskHash } from '../packages/orchestration/src/task-contract.mjs'
import { createTaskService } from '../packages/orchestration/src/task-service.mjs'
import { createAuthority } from '../packages/capability-broker/src/authority.mjs'
import { createPrincipalDirectory } from '../packages/orchestration/src/principals.mjs'
import { inspectProductTask, readProductAttention } from '../packages/orchestration/src/task-product.mjs'
import { createProductReadModel } from '../modules/bot-runtime/read-model.mjs'

const payload = { backend: 'fixture', input: { task: '核对结果', private: 'input-sentinel' }, target: { location: 'local' } }
async function fixture(t) {
  const parent = resolve('tmp/integration/task-product'); await mkdir(parent, { recursive: true })
  const path = join(await mkdtemp(join(parent, 'case-')), 'tasks.sqlite'), j = openTaskJournal(Database, path)
  t.after(() => j.close())
  return { j, path, f: j.claimRunner('test-runner', 60_000, 0) }
}

test('contact attention is owner-only, bounded to committed Bot owners and carries no task input or funding data', async t => {
  const {j,f}=await fixture(t)
  j.submit(f,'bot-a','a','a',payload,50000,1)
  j.submit(f,'bot-b','b','b',payload,50000,2)
  j.submit(f,'deleted-bot','c','c',payload,50000,3)
  let loads=0
  const runtime={load:async()=>{loads++},state:{bots:{'bot-a':{id:'bot-a',name:'A'},'bot-b':{id:'bot-b',name:'B'}}},readOnly:()=>undefined,chatOf:id=>`session-${id}`}
  const model=createProductReadModel({runtime,actions:{'task.attention':body=>readProductAttention({runtime,journal:j,limit:1},body)}})
  const request={action:'task.attention',payload:{}}
  await assert.rejects(model.dispatch(request,{kind:'bot'}),{code:'REMOTE_OWNER_REQUIRED'});assert.equal(loads,0)
  const view=await model.dispatch(request,{kind:'owner'})
  assert.equal(view.schemaVersion,1);assert.equal(view.tasks.total,2);assert.equal(view.tasks.items.length,1);assert.equal(view.tasks.truncated,true)
  assert.ok(['bot-a','bot-b'].includes(view.tasks.items[0].botId))
  assert.deepEqual(Object.keys(view.tasks.items[0]).sort(),['botId','state','taskId'])
  assert.doesNotMatch(JSON.stringify(view),/input-sentinel|核对结果|funding|deleted-bot/)
  const inbox=await model.dispatch({...request,payload:{view:'inbox'}},{kind:'owner'})
  assert.equal(inbox.inboxView,true)
  assert.deepEqual(inbox.bots,[{id:'bot-a',name:'A',sessionId:'session-bot-a'},{id:'bot-b',name:'B',sessionId:'session-bot-b'}])
  assert.equal(inbox.tasks.items[0].title,'核对结果')
  assert.doesNotMatch(JSON.stringify(inbox),/input-sentinel|funding|deleted-bot|operationId/)
  await assert.rejects(model.dispatch({...request,payload:{view:'other'}},{kind:'owner'}),{code:'INVALID_ATTENTION_REQUEST'})
  await assert.rejects(model.dispatch({...request,payload:{botIds:['deleted-bot'],limit:99999}},{kind:'owner'}),{code:'INVALID_ATTENTION_REQUEST'})
  assert.equal(j.productList(['bot-a','bot-b','deleted-bot']).total,3)
})

test('product tasks include new records after 128 old successes and prioritize another Bot before truncating', async t => {
  const { j, f } = await fixture(t)
  for (let i = 0; i < 130; i++) {
    const row = j.submit(f, 'bot-a', `request-${i}`, `hash-${i}`, payload, 50_000, i * 3)
    j.claim(f, 'bot-a', row.taskId, i * 3 + 1); j.finish(f, 'bot-a', row.taskId, row.attemptId, 'succeeded', {}, i * 3 + 2)
  }
  const current = j.submit(f, 'bot-b', 'request-new', 'hash-new', payload, 50_000, 400)
  j.submit(f, 'deleted-bot', 'hidden', 'hidden', payload, 50_000, 401)
  assert.equal(j.pendingTaskCount('bot-a'), 0)
  assert.equal(j.pendingTaskCount('bot-b'), 1)
  const all = j.productList(['bot-a', 'bot-b', 'bot-a'])
  assert.equal(all.items.length, 131); assert.equal(all.total, 131); assert.equal(all.truncated, false)
  assert.equal(all.items[0].taskId, current.taskId)
  assert.equal(all.items[1].input.input.task, '核对结果')
  assert.equal(all.items[1].createdAt, 129 * 3, 'newer history is visible before older history')
  const limited = j.productList(['bot-a', 'bot-b'], { limit: 1 })
  assert.equal(limited.total, 131); assert.equal(limited.truncated, true); assert.equal(limited.items[0].taskId, current.taskId)
  assert.deepEqual(j.productList([]), { items: [], total: 0, truncated: false })
  assert.throws(() => j.productList(['bot-a'], { limit: 513 }), /INVALID_TASK_LIST/)
})

test('task history preserves retry identities, bounded chronological events and ownership across restart', async t => {
  const { j, f, path } = await fixture(t)
  let row = j.submit(f, 'bot-a', 'original', 'hash', payload, 50_000, 1)
  const original = row
  j.claim(f, 'bot-a', row.taskId, 2); j.finish(f, 'bot-a', row.taskId, row.attemptId, 'failed', {}, 3)
  row = j.retry(f, 'bot-a', row.taskId, 'retry', 'retry-hash', 4)
  j.claim(f, 'bot-a', row.taskId, 5); j.finish(f, 'bot-a', row.taskId, row.attemptId, 'succeeded', {}, 6)
  const all = j.events('bot-a', row.taskId), latest = j.timeline('bot-a', row.taskId, { limit: 2 })
  assert.deepEqual(latest.items, all.slice(-2)); assert.equal(latest.total, all.length); assert.equal(latest.truncated, true)
  assert.throws(() => j.timeline('bot-b', row.taskId), /TASK_NOT_FOUND/)
  assert.throws(() => j.timeline('bot-a', row.taskId, { limit: 201 }), /INVALID_TASK_HISTORY_LIMIT/)
  j.close()
  const cold = openTaskJournal(Database, path); t.after(() => cold.close())
  assert.equal(cold.get('bot-a', row.taskId).attempts.length, 2)
  assert.equal(cold.timeline('bot-a', row.taskId).items[0].attempt_id, original.attemptId)
  assert.deepEqual(cold.timeline('bot-a', row.taskId).items, all)
})

test('task inspection is owner authenticated, committed-grant scoped, read-only and excludes raw backend data', async t => {
  const { j, f } = await fixture(t), authority = createAuthority(), directory = createPrincipalDirectory(authority)
  t.after(() => authority.dispose())
  directory.register('bot-a', { tools: ['task/read'], modelRoutes: [] })
  directory.register('bot-b', { tools: ['task/read'], modelRoutes: [] })
  const service = createTaskService({ journal: j, authority, directory, backends: [] })
  const row = j.submit(f, 'bot-a', 'original', 'hash', payload, 50_000, 1)
  j.claim(f, 'bot-a', row.taskId, 2)
  j.finish(f, 'bot-a', row.taskId, row.attemptId, 'failed', { code: 'EXPECTED_FAILURE', secret: 'result-sentinel' }, 3)
  const model = createProductReadModel({ runtime: { readOnly: () => undefined }, actions: {
    'task.inspect': request => inspectProductTask({ service, journal: j, subject: directory.forBot(request.botId), taskId: request.taskId }),
  } })
  const request = { action: 'task.inspect', payload: { botId: 'bot-a', taskId: row.taskId } }
  const before = JSON.stringify(j.get('bot-a', row.taskId)), beforeEvents = j.events('bot-a', row.taskId)
  const detail = await model.dispatch(request, { kind: 'owner' })
  assert.equal(detail.task.title, '核对结果'); assert.equal(detail.task.operationId, row.operationId)
  assert.equal(detail.task.result.code, 'EXPECTED_FAILURE'); assert.equal(detail.attempts[0].attemptId, row.attemptId)
  assert.equal(detail.timeline.items.at(-1).outcome, 'failed')
  assert.doesNotMatch(JSON.stringify(detail), /input-sentinel|result-sentinel|executionRef|evidenceHash|"detail"/)
  assert.equal(JSON.stringify(j.get('bot-a', row.taskId)), before); assert.deepEqual(j.events('bot-a', row.taskId), beforeEvents)
  await assert.rejects(model.dispatch(request, { kind: 'bot' }), { code: 'REMOTE_OWNER_REQUIRED' })
  await assert.rejects(model.dispatch({ ...request, payload: { ...request.payload, botId: 'bot-b' } }, { kind: 'owner' }), /TASK_NOT_FOUND/)
  directory.replaceGrant('bot-a', { tools: [], modelRoutes: [] })
  await assert.rejects(model.dispatch(request, { kind: 'owner' }), /TOOL_DENIED/)
})

test('task inspection returns a Bot execution session only while the task owner owns that session', async t => {
  const { j, f } = await fixture(t), authority = createAuthority(), directory = createPrincipalDirectory(authority)
  t.after(() => authority.dispose())
  directory.register('bot-a', { tools: ['task/read'], modelRoutes: [] })
  const subject = directory.forBot('bot-a'), sessionId = 'original-agent-session'
  const detach = directory.bind('bot-a', { session: { id: sessionId } })
  const service = createTaskService({ journal: j, authority, directory, backends: [] })
  const targetHash = taskHash(payload.target)
  const row = j.submit(f, 'bot-a', 'linked', 'hash', { ...payload, backend: 'bot-turn-read', targetHash }, 50_000, 1)
  j.claim(f, 'bot-a', row.taskId, 2)
  j.linkExecution(f, 'bot-a', row.taskId, row.attemptId, {
    kind: 'bot-turn', runId: 'private-run', sessionId,
    marker: { schemaVersion: 1, taskId: row.taskId, attemptId: row.attemptId, operationId: row.operationId, targetHash },
  }, 3)
  const inspect = () => inspectProductTask({ service, journal: j, subject, taskId: row.taskId,
    canOpenSession(id) { try { return directory.forSession(id) === subject } catch { return false } } })
  assert.equal(inspect().attempts[0].sessionId, sessionId)
  assert.doesNotMatch(JSON.stringify(inspect()), /executionRef|targetHash/)
  detach()
  assert.equal(inspect().attempts[0].sessionId, undefined)
})

test('task inspection identifies the plan dependencies that still gate an authorized work package', async t => {
  const { j, f } = await fixture(t), authority = createAuthority(), directory = createPrincipalDirectory(authority)
  t.after(() => authority.dispose())
  directory.register('bot-a', { tools: ['task/read'], modelRoutes: [] })
  const subject = directory.forBot('bot-a')
  const service = createTaskService({ journal: j, authority, directory, backends: [] })
  const pkg = (id, dependsOn, acceptance = []) => ({ id, targetBotId: 'bot-a', objective: id, dependsOn, acceptance, effectClass: 'read' })
  const plan = { schemaVersion: 1, taskId: 'demo-plan', origin: { kind: 'private', botId: 'bot-a', sessionId: null },
    planRevision: 1, packages: [pkg('input', []), pkg('check', ['input'], ['检查结果'])] }
  const [input, check] = j.submitPlan(f, 'bot-a', 'plan', plan, 1, {
    deadline: 50_000,
    payloads: plan.packages.map(({ id }) => ({ id, payload: { ...payload, target: { ...payload.target, effect: 'read' } } })),
  }).packages
  const inspect = () => inspectProductTask({ service, journal: j, subject, taskId: check.taskId })
  assert.deepEqual(inspect().dependencies, [{ id: 'input', state: 'ready' }])
  assert.deepEqual(inspect().acceptance, ['检查结果'])
  j.claim(f, 'bot-a', input.taskId, 2)
  j.finish(f, 'bot-a', input.taskId, input.attemptId, 'succeeded', {}, 3)
  assert.deepEqual(inspect().dependencies, [{ id: 'input', state: 'succeeded' }])
})
