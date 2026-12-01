import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { defaultBotSettings, normalizeBotSettings, openBotSettings } from '../packages/orchestration/src/bot-settings.mjs'

const base = extra => ({ ...defaultBotSettings(), enabled: false, ...extra })

test('settings: routing is null by default and inherits the global policy', () => {
  assert.equal(normalizeBotSettings(base({})).routing, null)
})

test('settings: old stored routing budgets are discarded without changing funding or the preset', () => {
  const settings = base({ routing: { preset: 'quality', dailyBudgetUsd: 5, monthlyBudgetUsd: 80 } })
  settings.funding.dailyBudgetUsd = 7
  const value = normalizeBotSettings(settings, { allowLegacyRouting: true })
  assert.deepEqual(value.routing, { preset: 'quality' })
  assert.equal(value.funding.dailyBudgetUsd, 7)
  assert.equal(normalizeBotSettings(base({ routing: { preset: null, dailyBudgetUsd: 5 } }), { allowLegacyRouting: true }).routing, null)
})

test('settings: a partial routing policy keeps the rest null', () => {
  const value = normalizeBotSettings(base({ routing: { preset: 'economy' } }))
  assert.deepEqual(value.routing, { preset: 'economy' })
})

// The policy errors carry a code rather than a message prefix, so assert on the code.
const refuses = input => assert.throws(() => normalizeBotSettings(input), error => {
  assert.match(String(error?.code ?? ''), /^BOT_SETTINGS_/, `unexpected error: ${error?.message}`)
  return true
})

test('settings: new saves refuse routing budgets and unknown presets', () => {
  refuses(base({ routing: { preset: 'fastest' } }))
  refuses(base({ routing: { dailyBudgetUsd: 1 } }))
  refuses(base({ routing: { monthlyBudgetUsd: null } }))
})

test('settings: an unknown routing key is refused instead of silently dropped', () => {
  refuses(base({ routing: { preste: 'economy' } }))
})

test('old SQLite rows load and new saves persist just the preset', async t => {
  const file = join(mkdtempSync(join(tmpdir(), 'router-budget-')), 'bindings.sqlite')
  const store = openBotSettings({ Database, file, botExists: () => true, catalogFor: () => ({}) })
  t.after(() => store.close())
  const old = base({ routing: { preset: 'quality', dailyBudgetUsd: 1, monthlyBudgetUsd: 2 } })
  const db = new Database(file)
  t.after(() => db.close())
  db.prepare('INSERT INTO bot_settings_records VALUES(?,1,1,?,1,0,NULL)').run('bot-a', JSON.stringify(old))
  assert.deepEqual(store.get('bot-a').settings.routing, { preset: 'quality' })
  const context = { kind: 'owner' }
  await assert.rejects(store.save({ botId: 'bot-a', expectedRevision: 1, settings: old }, context), { code: 'BOT_SETTINGS_INVALID' })
  const saved = await store.save({ botId: 'bot-a', expectedRevision: 1, settings: base({ routing: { preset: 'economy' } }) }, context)
  assert.deepEqual(saved.settings.routing, { preset: 'economy' })
  assert.deepEqual(JSON.parse(db.prepare('SELECT settings_json FROM bot_settings_records').get().settings_json).routing, { preset: 'economy' })
})
