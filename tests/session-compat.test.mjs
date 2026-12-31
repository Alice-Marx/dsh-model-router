import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { historyPages, onRequestFailure, readHistoryPage } from '../modules/bot-runtime/session-compat.mjs'
import { createRuntime } from '../modules/bot-runtime/vendor/ds-bot/index.js'
import { fakeContext } from '../modules/bot-runtime/vendor/ds-bot/test/fake-ctx.js'
import { exchangeLog, turnOf } from '../modules/bot-runtime/vendor/ds-bot/src/host/resume.js'
import { STEER_CUT } from '../modules/bot-runtime/vendor/ds-bot/src/host/constants.js'

const event = (type, data = {}) => ({ type, data })
const start = turn => event('turn/start', { turn })
const user = (text, source = { kind: 'user' }) => event('user/message', { source, content: [{ type: 'text', text }] })
const answer = (text, extra = {}) => event('assistant/message', { message: { content: [{ type: 'text', text }] }, ...extra })
const end = (reason = { kind: 'stop' }) => event('turn/end', { reason })
const request = { address: { kind: 'session', sessionId: 'main' }, maxMessages: 2 }
const signal = () => AbortSignal.timeout(5000)

function reader(logs, width = 2) {
  return {
    calls: [],
    async events(input, abort) {
      assert.ok(abort instanceof AbortSignal)
      this.calls.push(input)
      const events = logs[input.address.sessionId]
      const cursor = input.throughSeq ?? events.length - 1
      const until = Math.min(cursor + 1, input.beforeSeq ?? Infinity)
      const from = Math.max(0, until - width)
      const records = events.slice(from, until).map((value, index) => ({ event: { ...value, seq: from + index } }))
      return { records, cursor, hasMore: from > 0 }
    },
    resolveAgent() { assert.fail('history reads must not attach an Agent') },
  }
}

async function runtime(t, controller, { bot = {}, services = {}, browser = false } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'router-history-'))
  const ctx = fakeContext({ services })
  ctx.sessionController = controller
  let route
  ctx.connection.fetch.register = value => { route = value; return () => {} }
  t.after(async () => {
    await ctx.dispose()
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  })
  await writeFile(join(home, 'state.json'), JSON.stringify({
    version: 1, revision: 1, mainBotIds: ['chief'], rooms: {}, agents: {}, exchanges: [],
    exchangeTurns: {}, questions: {}, whaleStored: true,
    bots: {
      chief: { id: 'chief', name: 'Chief', sessionId: 'chief', createdAt: 1 },
      worker: { id: 'worker', name: 'Worker', sessionId: 'main', createdAt: 2, ...bot },
    },
  }))
  const rt = createRuntime(ctx, { home, browser, github: false, diagnosticsFile: false })
  await rt.load()
  return { ctx, rt, route, home }
}

test('events takes precedence and a rejected or cancelled request never tries page', async () => {
  const denied = new Error('unavailable')
  let attempts = 0
  const controller = {
    events() { attempts++; throw denied },
    page() { assert.fail('unexpected fallback') },
  }
  await assert.rejects(readHistoryPage(controller, request, signal()), denied)
  await assert.rejects(readHistoryPage(controller, request, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(attempts, 1)
})

test('legacy page and inspect keep their controller receiver', async () => {
  const legacy = {
    log: [{ seq: 0, ...start(1) }],
    page() { return { events: this.log, hasMore: false } },
    inspect() { return { events: this.log } },
  }
  assert.deepEqual((await readHistoryPage(legacy, request, signal())).events, legacy.log)
  delete legacy.page
  assert.deepEqual(await exchangeLog(legacy, 'main', 'x'), legacy.log)
})

test('a cold read pins its first cursor and paginates without reattaching an Agent', async t => {
  const log = [start(1), user('first'), answer('ok'), end(), start(2)]
  const controller = reader({ main: log })
  const { rt } = await runtime(t, controller)
  const seen = []
  for await (const row of rt.eventsBackwards('main', signal())) {
    seen.push(row.seq)
    if (row.seq === 4) log.push(user('later'))
  }
  assert.deepEqual(seen, [4, 3, 2, 1, 0])
  assert.deepEqual(controller.calls.map(x => [x.throughSeq, x.beforeSeq]), [[undefined, undefined], [4, 3], [4, 1]])
})

test('a repeated page, missing records and holes cannot advance the watermark', async () => {
  const repeated = { events: () => ({ cursor: 2, events: [{ seq: 1 }, { seq: 2 }], hasMore: true }) }
  await assert.rejects(Array.fromAsync(historyPages(repeated, request, signal())), /gap/)
  for (const page of [{}, { records: [], hasMore: true }, { events: [{ seq: 0 }, { seq: 2 }] }]) {
    await assert.rejects(readHistoryPage({ events: () => page }, request, signal()), /history/)
  }
})

test('a legacy flushed prefix can be displayed but cannot advance usage beyond the available log', async t => {
  const log = [event('request/context', { provider: 'p', model: 'm' }),
    answer('a', { turn: 1, step: 1, usage: { inputTokens: 2 } })]
  const controller = {
    list: async () => ({ items: [] }),
    projections: async ({ sessionId }) => sessionId === 'main' ? { asOfSeq: 2 } : null,
    page: async () => ({ records: log.map((row, seq) => ({ event: { ...row, seq } })), hasMore: false }),
  }
  const { rt, home } = await runtime(t, controller)
  const page = await readHistoryPage(controller, { ...request, throughSeq: 2 })
  assert.equal(page.cursor, 1)
  assert.equal(page.events.length, 2)
  const warnings = []
  rt.warn = (...args) => warnings.push(args.join(' '))
  const view = await rt.usageView()
  assert.equal(view.rows.length, 0)
  assert.match(warnings.join(' '), /incomplete/)
  const db = new DatabaseSync(join(home, 'usage.sqlite'), { readOnly: true })
  try { assert.equal(db.prepare('SELECT through FROM marks WHERE session = ?').get('main'), undefined) }
  finally { db.close() }
})

test('cold chat preserves turns split across pages and skips backtracking at a turn boundary', async t => {
  const controller = reader({ main: [start(1), user('first'), start(2), user('second'), answer('ready'), end()] })
  const { rt } = await runtime(t, controller)
  const latest = await rt.chatPage('worker')
  assert.equal(latest.items[0].turn, 2)
  assert.equal(latest.items[0].text, 'ready')
  assert.deepEqual(latest.cursor, { part: 0, beforeSeq: 4 })
  assert.equal(controller.calls.length, 2)
  const older = await rt.chatPage('worker', latest.cursor)
  assert.equal(older.items[0].turn, 2)
  assert.equal(older.items[0].text, 'second')
  assert.equal(controller.calls.length, 3)
})

test('concurrent indexing shares reads, skips unchanged logs and hides the asking turn', async t => {
  const log = [start(1), user('first search'), answer('reply'), end()]
  const controller = reader({ main: log })
  const session = { get seq() { return log.length } }
  const { rt } = await runtime(t, controller, { services: { sessions: new Map([['main', session]]) } })
  const [latest, hits] = await Promise.all([rt.latestOwnChat('worker'), rt.searchOwnChat('worker', 'search')])
  assert.equal(latest.length, 2)
  assert.equal(hits.lines.length, 1)
  assert.equal(controller.calls.length, 2)
  assert.deepEqual(await rt.latestOwnChat('worker'), latest)
  assert.equal(controller.calls.length, 2)
  log.push(start(2), user('second search'))
  const result = await rt.searchOwnChat('worker', 'search', { askingId: 'main' })
  assert.equal(result.lines.length, 1)
  assert.match(result.lines[0], /first search/)
  assert.equal(controller.calls.length, 3)
})

test('a busy SQLite file is kept and is usable again after the other writer releases it', async t => {
  const controller = reader({ main: [start(1), user('saved')] })
  const { rt, home } = await runtime(t, controller)
  const file = join(home, 'chat-index.sqlite')
  const db = new DatabaseSync(file)
  try {
    db.exec('CREATE TABLE marker (value INTEGER); INSERT INTO marker VALUES (42); BEGIN EXCLUSIVE')
    const lines = await rt.latestOwnChat('worker')
    assert.match(lines.join(' '), /saved/)
  } finally {
    db.exec('ROLLBACK')
    db.close()
  }
  assert.equal((await rt.searchOwnChat('worker', 'saved')).lines.length, 1)
  const check = new DatabaseSync(file, { readOnly: true })
  try { assert.equal(check.prepare('SELECT value FROM marker').get().value, 42) } finally { check.close() }
})

test('recovery stops at the matching turn, preserving a steered continuation and dropping its cut draft', async () => {
  const controller = reader({ main: [
    start(1), end(), start(2), user('ask', { exchangeId: 'x' }), event('step/start'), answer('draft'),
    end({ kind: 'aborted', reason: { kind: 'hook', reason: STEER_CUT } }), start(3), answer('done'), end(),
  ] })
  const found = turnOf(await exchangeLog(controller, 'main', 'x'), 'x')
  assert.deepEqual(found.texts, ['done'])
  assert.equal(found.turn, 3)
  assert.equal(controller.calls.length, 4)
})

test('a delivered reply short-circuits recovery and an incomplete log stays unknown', async () => {
  const controller = reader({ main: [start(1), user('ask'), user('delivered', { replyTo: 'x' })] })
  const sent = await exchangeLog(controller, 'main', 'x', { reply: true })
  assert.equal(sent.at(-1).data.source.replyTo, 'x')
  assert.equal(controller.calls.length, 1)
  const broken = { events: () => ({ records: [], hasMore: true }) }
  assert.equal(await exchangeLog(broken, 'main', 'x', { reply: true }), undefined)
  const long = reader({ main: Array.from({ length: 51 }, () => start(1)) }, 1)
  assert.equal(await exchangeLog(long, 'main', 'x', { reply: true }), undefined)
  assert.equal(long.calls.length, 50)
})

test('both failure hooks forward the same failure, while successes only call downstream', async () => {
  const ctx = fakeContext()
  const failures = []
  onRequestFailure(ctx, (payload, next) => { failures.push(payload.failure.code); return next() })
  const next = () => 'retry'
  const failure = { code: 'IMAGE_OFFLOAD_REQUIRED' }
  const finish = ctx.listeners.get('agent/request-finish')[0]
  for (const kind of ['stop', 'tool-calls', 'error', 'aborted']) assert.equal(await finish({ reason: { kind, failure } }, next), 'retry')
  assert.equal(await ctx.listeners.get('agent/request-error')[0]({ failure }, next), 'retry')
  assert.deepEqual(failures, Array(3).fill(failure.code))
})

test('usage counts old parts and threads, with retries and streamed usage split across pages', async t => {
  const logs = {}
  for (const id of ['worker', 'main', 'thread', 'archived']) {
    logs[id] = [
      event('request/header', { header: { config: { provider: 'p', model: 'm' } } }),
      event('assistant/attempt', { turn: 1, step: 0, stream: [{ type: 'chunk', chunk: { type: 'usage', usage: { inputTokens: 3 } } }] }),
      event('llm/retry-started', { turn: 1, step: 0 }),
      answer('settled', { turn: 1, step: 0, usage: { inputTokens: 4, outputTokens: 2 } }),
    ]
  }
  const controller = Object.assign(reader(logs), {
    list: async () => ({ items: [] }),
    projections: async ({ sessionId }) => logs[sessionId] ? { asOfSeq: 3 } : null,
  })
  const bot = { segments: [{ sessionId: 'worker', endedAt: 10 }], threads: [
    { sessionId: 'thread', threadId: 'one' }, { sessionId: 'archived', threadId: 'two', archivedAt: 10 },
  ], private: true }
  const { rt, ctx } = await runtime(t, controller, { bot })
  assert.deepEqual(rt.folderSessionsOfBot('worker'), ['main', 'thread'])
  const view = await rt.usageView({ timeZone: 'UTC' })
  assert.deepEqual(view.rows.map(row => row.slice(4)), [[28, 0, 0, 8, 8]])
  assert.equal(view.owners[0].id, 'worker')
  assert.equal(view.models[0].key, 'p/m')
  const guard = ctx.listeners.get('tools/execute')[0]
  for (const id of ['main', 'thread', 'archived']) {
    await assert.rejects(guard({ name: 'session_event_read', agent: { id: 'chief' }, arguments: { session_id: id } },
      () => assert.fail('private Session was exposed')), /private Bot/)
  }
})

test('browser-wait forwards Fetch cancellation into the Desktop poll', async t => {
  const { route, rt } = await runtime(t, {}, { browser: true })
  const stop = new AbortController()
  const request = new Request('http://localhost/api/bot', { method: 'POST', signal: stop.signal,
    body: JSON.stringify({ endpoint: 'browser-wait', payload: { clientId: 'one', open: {} } }) })
  const wait = rt.browserChannel.wait
  rt.browserChannel.wait = (clientId, open, signal) => {
    assert.equal(signal, request.signal)
    const poll = wait(clientId, open, signal)
    stop.abort()
    return poll
  }
  const response = await (await route.fetch(request)).json()
  assert.equal(response.ok, true, JSON.stringify(response))
  assert.deepEqual(response.value.requests, [])
  assert.equal(stop.signal.aborted, true)
})
