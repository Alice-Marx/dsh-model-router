import test from 'node:test'
import assert from 'node:assert/strict'
import { guardDsWorkspaceReads } from '../packages/orchestration/src/ds-workspace-privacy.mjs'

const workspace = (() => {
  const root = process.platform === 'win32' ? 'C:\\bot-workspace' : '/bot-workspace'
  return { root, inside: `${root}/notes.txt`, outside: process.platform === 'win32' ? 'C:\\outside.txt' : '/outside.txt' }
})()

function fixture() {
  let handler
  const calls = []
  const runtime = {
    isBotSession: id => id.startsWith('bot-'),
    sessionFolder: () => workspace.root,
    real: async path => path,
  }
  guardDsWorkspaceReads({ on: (name, listener) => {
    assert.equal(name, 'tools/execute')
    handler = listener
    return () => {}
  } }, runtime)
  return {
    calls,
    execute: (name, sessionId, args = {}) => handler(
      { name, agent: sessionId === null ? undefined : { session: { id: sessionId } }, arguments: args },
      async () => { calls.push(name) },
    ),
  }
}

test('ordinary operator sessions keep native execution and unrestricted file access', async () => {
  const host = fixture()
  await host.execute('pwsh', 'operator-chat', { command: 'Get-Location' })
  for (const name of ['read', 'read_image']) {
    await host.execute(name, 'operator-chat', { file_path: workspace.outside })
  }
  await host.execute('glob', 'operator-chat', { path: workspace.outside })
  await host.execute('grep', 'operator-chat', { path: workspace.outside })
  assert.deepEqual(host.calls, ['pwsh', 'read', 'read_image', 'glob', 'grep'])
})

test('Bot sessions cannot execute native commands', async () => {
  const host = fixture()
  await assert.rejects(() => host.execute('pwsh', 'bot-chat', { command: 'whoami' }), { code: 'BOT_NATIVE_EXECUTION_DENIED' })
  assert.deepEqual(host.calls, [])
})

test('Bot sessions can read inside their workspace but cannot escape it', async () => {
  const host = fixture()
  await host.execute('read', 'bot-chat', { file_path: workspace.inside })
  await assert.rejects(() => host.execute('read', 'bot-chat', { file_path: workspace.outside }), { code: 'BOT_WORKSPACE_READ_DENIED' })
  await assert.rejects(() => host.execute('glob', 'bot-chat', { path: workspace.outside }), { code: 'BOT_WORKSPACE_READ_DENIED' })
  await assert.rejects(() => host.execute('read', 'bot-chat', { file_path: 42 }), { code: 'BOT_WORKSPACE_READ_DENIED' })
  assert.deepEqual(host.calls, ['read'])
})

test('executions without a session keep Host behavior', async () => {
  const host = fixture()
  await host.execute('pwsh', null)
  await host.execute('read', null, { file_path: workspace.outside })
  assert.deepEqual(host.calls, ['pwsh', 'read'])
})
