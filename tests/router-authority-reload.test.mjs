import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { start } from '../.dsh-plugin/bot-product.mjs'
import * as router from '../.dsh-plugin/router-core.mjs'
import { billingContext } from '../.dsh-plugin/shared/router-state-billing.mjs'
import { createDeferredRouterState } from '../packages/orchestration/src/deferred-router-state.mjs'
import { productContext } from './helpers/product-independent-composition.mjs'

const conflict = /ROUTER_STATE_AUTHORITY_ALREADY_SET_OR_INVALID/
function host() {
  const ctx = productContext()
  for (const name of ['llm', 'tools', 'systemPrompt', 'sessionController', 'sessions', 'sessionTitle', 'workspaceRegistry', 'connection']) {
    ctx.provide(name, ctx[name])
  }
  return ctx
}

test('Cordis can restart the Bot repeatedly on the same SQLite ledger in one process', { timeout: 30000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), 'dsh-reload-'))
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = home
  t.after(async () => {
    if (previous === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous
    await rm(home, { recursive: true, force: true })
  })
  const root = new Context()
  let product
  const fiber = await root.plugin(scope => {
    const ctx = host()
    ctx.effect = (...args) => scope.effect(...args)
    product = start(ctx, {}, router)
  })
  try {
    await product.boot
    const completedAt = Date.now()
    let current = router.routerStateStore()
    await current.completeOnboarding(completedAt)
    for (let i = 0; i < 2; i++) {
      assert.throws(() => start(host(), {}, router), conflict)
      assert.equal(router.routerStateStore(), current)
      await fiber.restart()
      await product.boot
      const next = router.routerStateStore()
      assert.notEqual(current, next)
      assert.equal(next.kind, 'sqlite-router-state')
      assert.equal(next.file, current.file)
      assert.equal((await next.read()).onboarding.completedAt, completedAt)
      await assert.rejects(current.read(), /ROUTER_STORE_CLOSED/)
      current = next
    }
  } finally {
    await fiber.dispose()
  }
  assert.throws(() => router.routerStateStore(), /ROUTER_STORE_CLOSED/)
})

test('failed synchronous setup releases its registration without hiding the original error', async () => {
  const broken = host()
  assert.throws(() => start(broken, { taskCli: {} }, router), /TASK_CLI_ENTRY_REQUIRED/)
  const next = createDeferredRouterState({ file: 'retry.sqlite' }).state
  const release = router.installRouterStateStore(next)
  await broken.dispose()
  assert.equal(router.routerStateStore(), next)
  assert.throws(() => router.installRouterStateStore(next), conflict)
  release()
})

test('a late health probe and an old quota tracker cannot write into the next activation', async () => {
  const writes = []
  const store = id => ({
    ...createDeferredRouterState({ file: id }).state,
    read: async () => ({}),
    saveQuota: async () => { writes.push([id, 'quota']) },
    saveHealth: async () => { writes.push([id, 'health']) },
  })
  const release = router.installRouterStateStore(store('first'))
  const { quota } = await billingContext({})
  const pending = router.toolHealthReport({ probeTools: async () => [], latest: { lookupAll: async () => ({}) } })
  release()
  const next = router.installRouterStateStore(store('second'))
  try {
    await pending
    quota.mark('cli:test', { detail: 'old' }, { cooldownMinutes: 5 })
    assert.deepEqual(writes, [])
    assert.deepEqual(await router.currentQuotaSnapshot(), {})
    const active = await billingContext({})
    active.quota.mark('cli:test', { detail: 'new' }, { cooldownMinutes: 5 })
    assert.deepEqual(writes, [['second', 'quota']])
  } finally {
    next()
  }
})

test('invalid stores and stale cleanup cannot replace an active authority', () => {
  assert.throws(() => router.installRouterStateStore({ kind: 'sqlite-router-state' }), conflict)
  const store = createDeferredRouterState({ file: 'ownership.sqlite' }).state
  const oldRelease = router.installRouterStateStore(store)
  oldRelease()
  const release = router.installRouterStateStore(store)
  oldRelease()
  assert.equal(router.routerStateStore(), store)
  assert.throws(() => router.installRouterStateStore(store), conflict)
  release()
})
