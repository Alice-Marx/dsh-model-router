import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot'
import { OFFICIAL_TOOLS_REMOTE_DESCRIPTORS } from '../.dsh-plugin/shared/official-tools-remote.mjs'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const appBootManifest = JSON.parse(readFileSync(
  new URL('../node_modules/@deepseek-ai/dsh-app-boot/package.json', import.meta.url),
  'utf8',
))
const DSH_PEER_PREFIX = '@deepseek-ai/dsh-'
const SUPPORTED_DESKTOP_PEERS = '0.2.0-rc.1 || 0.2.0-rc.2 || 0.2.1-rc.2 || 0.2.1-rc.3 || 0.2.1-rc.4 || 0.2.1-rc.5 || 0.2.2-rc.1 || 0.2.2-rc.2 || 0.2.2-rc.3 || 0.2.2-rc.5 || 0.3.0-rc.1 || 0.3.0-rc.3 || 0.3.0-rc.4 || 0.3.0-rc.5 || 0.4.0-rc.2'
const SUPPORTED_DESKTOP_VERSIONS = ['0.2.0-rc.1', '0.2.0-rc.2', '0.2.1-rc.2', '0.2.1-rc.3', '0.2.1-rc.4', '0.2.1-rc.5', '0.2.2-rc.1', '0.2.2-rc.2', '0.2.2-rc.3', '0.2.2-rc.5', '0.3.0-rc.1', '0.3.0-rc.3', '0.3.0-rc.4', '0.3.0-rc.5', '0.4.0-rc.2']
const dshPeerNames = Object.keys(manifest.peerDependencies)
  .filter(name => name.startsWith(DSH_PEER_PREFIX))

function withDshPeers(version, range) {
  // Historical manifests predate engines.dsh, which takes precedence over peers.
  const { dsh, ...engines } = manifest.engines
  return {
    ...manifest,
    version,
    engines,
    peerDependencies: {
      ...manifest.peerDependencies,
      ...Object.fromEntries(dshPeerNames.map(name => [name, range])),
    },
  }
}

function assertRejected(candidate, runtimeVersion) {
  const issue = evaluatePluginCompatibility(candidate, {}, runtimeVersion)
  assert.ok(issue, `${candidate.version} must be rejected by Desktop ${runtimeVersion}`)
  assert.equal(issue.exempted, false)
  return issue
}

// This verifies the manifest gate, not execution on every declared SDK version.
test('the manifest gate accepts its declared Desktop release candidates without exemptions', () => {
  assert.ok(dshPeerNames.length > 0)
  assert.equal(manifest.engines.dsh, SUPPORTED_DESKTOP_PEERS)
  const peerManifest = withDshPeers(manifest.version, SUPPORTED_DESKTOP_PEERS)
  for (const name of dshPeerNames) {
    assert.equal(manifest.peerDependencies[name], SUPPORTED_DESKTOP_PEERS)
  }

  for (const runtimeVersion of SUPPORTED_DESKTOP_VERSIONS) {
    assert.equal(evaluatePluginCompatibility(manifest, {}, runtimeVersion), undefined)
    assert.equal(evaluatePluginCompatibility(peerManifest, {}, runtimeVersion), undefined)
  }

  for (const runtimeVersion of ['0.2.0-rc.3', '0.2.0', '0.2.1-rc.1', '0.2.1-rc.6', '0.2.1', '0.2.2-alpha.2', '0.2.2', '0.3.0-rc.2', '0.3.0-rc.6', '0.3.0', '0.4.0-rc.1', '0.4.0-rc.3', '0.4.0', '1.0.0']) {
    assertRejected(manifest, runtimeVersion)
    assertRejected(peerManifest, runtimeVersion)
  }
})

test('the installed app-boot gate accepts the release manifest without an exemption', () => {
  // Whatever audited candidate this checkout installed, the installed gate must accept us.
  assert.equal(evaluatePluginCompatibility(manifest, {}, appBootManifest.version), undefined)
})

test('the 0.10.1 rc.1-only manifest is rejected by Desktop rc.2 without an exemption', () => {
  const oldManifest = withDshPeers('0.10.1', '0.2.0-rc.1')
  const issue = assertRejected(oldManifest, '0.2.0-rc.2')
  assert.deepEqual(Object.keys(issue.requirements).sort(), [...dshPeerNames].sort())
})

test('the 0.8 0.1.7-rc.2-only manifest is rejected by all supported Desktop hosts', () => {
  const legacyManifest = withDshPeers('0.8.0', '0.1.7-rc.2')
  for (const runtimeVersion of SUPPORTED_DESKTOP_VERSIONS) {
    const issue = assertRejected(legacyManifest, runtimeVersion)
    assert.deepEqual(Object.keys(issue.requirements).sort(), [...dshPeerNames].sort())
  }
})

test('the original 0.20.0 manifest reproduces the Desktop 0.2.1-rc.2 rejection', () => {
  const oldManifest = withDshPeers('0.20.0', '0.2.0-rc.1 || 0.2.0-rc.2')
  const issue = assertRejected(oldManifest, '0.2.1-rc.2')
  assert.equal(issue.runtimeVersion, '0.2.1-rc.2')
  assert.deepEqual(Object.keys(issue.requirements).sort(), [...dshPeerNames].sort())
})

test('the original 0.25.0 manifest reproduces the Desktop 0.2.1-rc.3 rejection', () => {
  const oldManifest = withDshPeers('0.25.0', '0.2.0-rc.1 || 0.2.0-rc.2 || 0.2.1-rc.2')
  const issue = assertRejected(oldManifest, '0.2.1-rc.3')
  assert.equal(issue.runtimeVersion, '0.2.1-rc.3')
  assert.deepEqual(Object.keys(issue.requirements).sort(), [...dshPeerNames].sort())
  assert.equal(evaluatePluginCompatibility(oldManifest, {}, '0.2.1-rc.2'), undefined,
    'the historical manifest remains valid on its audited host')
})

test('typed remote methods avoid 0.2 client namespace service members', () => {
  const reserved = new Set(['ctx', 'empty', 'invokeRemote', 'methods', 'name',
    'namespace', 'install', 'installDirect', 'installScoped', 'has', 'assertMethodAvailable'])
  assert.ok(OFFICIAL_TOOLS_REMOTE_DESCRIPTORS.every(item => !reserved.has(item.method)))
  assert.ok(OFFICIAL_TOOLS_REMOTE_DESCRIPTORS.some(item => item.method === 'installTool'))
})

test('the immutable preview.1 peer manifest is rejected by rc.5 without weakening the gate', () => {
  const oldManifest = withDshPeers('0.26.0-preview.1', '0.2.0-rc.1 || 0.2.0-rc.2 || 0.2.1-rc.2 || 0.2.1-rc.3')
  const issue = assertRejected(oldManifest, '0.2.1-rc.5')
  assert.equal(issue.runtimeVersion, '0.2.1-rc.5')
  assert.deepEqual(Object.keys(issue.requirements).sort(), [...dshPeerNames].sort())
  assert.equal(evaluatePluginCompatibility(oldManifest, {}, '0.2.1-rc.3'), undefined)
})
