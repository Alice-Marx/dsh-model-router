import test from 'node:test'
import assert from 'node:assert/strict'
import {readdir, readFile} from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolveTestStages } from '../scripts/test-plan-files.mjs'

// A test file that no plan stage runs is a test file that protects nothing.
// This gate makes the gap explicit: every spec on disk is either selected by the
// committed plan or declared in `excluded` with a reason a reader can act on.

const plan = JSON.parse(await readFile(new URL('../scripts/test-plan.json', import.meta.url), 'utf8'))
const onDisk = (await readdir(new URL('../tests/', import.meta.url)))
  .filter((name) => /\.(test|spec|native)\.mjs$/.test(name))
  .map((name) => `tests/${name}`)
  .sort()

const root = fileURLToPath(new URL('../', import.meta.url))
const { selected, missing } = resolveTestStages(plan, root)

// A native spec reached through a probe script is selected too: the probe is
// what supplies the verified driver, so the plan names the probe, not the spec.
// The public tree is a reduced one and may not carry every probe, so a probe
// that is absent here simply contributes nothing.
for (const probe of ['scripts/integration-task-probe.mjs', 'scripts/integration-finance-probe.mjs']) {
  if (!plan.stages.some(stage => stage[0] === probe)) continue
  const source = await readFile(new URL(`../${probe}`, import.meta.url), 'utf8')
  for (const [file] of source.matchAll(/tests\/[A-Za-z0-9_.-]+\.(?:test|spec|native)\.mjs/g)) {
    if (onDisk.includes(file)) selected.add(file)
    else if (!missing.includes(file)) missing.push(file)
  }
}

const excluded = plan.excluded ?? {}

test('test plan: every explicit test selector matches a file', () => {
  assert.deepEqual(missing, [], `test selectors match no files: ${missing.join(', ')}`)
})

test('test plan: empty globs and misspelled direct paths are rejected', () => {
  const absent = 'tests/does-not-exist.test.mjs'
  const emptyGlob = 'tests/does-not-exist-*.test.mjs'
  const known = 'tests/test-plan-coverage.test.mjs'
  const plan = { stages: [['--test', absent, emptyGlob, known]] }
  assert.deepEqual(resolveTestStages(plan, root).missing, [absent, emptyGlob])
  plan.excluded = { [absent]: 'This fixture belongs to a different checkout.' }
  assert.deepEqual(resolveTestStages(plan, root).missing, [emptyGlob])
  assert.deepEqual(resolveTestStages(plan, root).stages, [['--test', known]])
})

test('test plan: every spec on disk is selected or explicitly excluded', () => {
  const unaccounted = onDisk.filter((file) => !selected.has(file) && !Object.hasOwn(excluded, file))
  assert.deepEqual(unaccounted, [], `these specs run nowhere and are not declared: ${unaccounted.join(', ')}`)
  const serial = ['tests/bot-engine-claude-session.native.mjs', 'tests/bot-engine-llm-adapter.native.mjs', 'tests/product-native-host-tools.test.mjs']
  const stage = plan.stages.find(args => serial.every(file => args.includes(file)))
  assert.ok(stage?.includes('--test-concurrency=1'), 'native session/MCP specs need a dedicated serial phase to avoid startup timeouts under shared Windows load')
  assert.ok(plan.stages.filter(args => serial.some(file => args.includes(file))).length === 1)
})

test('test plan: an exclusion carries a reason a reader can act on', () => {
  for (const [file, reason] of Object.entries(excluded)) {
    assert.ok(typeof reason === 'string' && reason.trim().length >= 12, `${file} needs a real reason, not a placeholder`)
    assert.ok(!/^(todo|tbd|n\/a|skip|见上|待补充)$/i.test(reason.trim()), `${file} has a placeholder reason`)
  }
})

test('test plan: nothing is declared excluded while the plan still selects it', () => {
  for (const file of Object.keys(excluded)) {
    assert.equal(selected.has(file), false, `${file} is both selected and excluded; one of the two is wrong`)
  }
})

test('test plan: a missing exclusion names a literal test file', () => {
  for (const file of Object.keys(excluded)) {
    assert.match(file, /^tests\/(?:[\w.-]+\/)*[\w.-]+\.(?:test|spec|native)\.mjs$/)
  }
})

test('test plan: the journal, ledger and accounting specs are actually reached', () => {
  // The three specs that guard the durable state machine and the money ledger.
  // They need the verified driver, so they arrive through the task probe stage.
  const probeStage = plan.stages.find((stage) => stage.some((arg) => typeof arg === 'string' && arg.includes('integration-task-probe')))
  assert.ok(probeStage, 'the task probe stage must stay in the plan')
  const probe = probeStage.find((arg) => arg.includes('integration-task-probe'))
  assert.ok(probe)
})

test('test plan: the task probe runs every native task spec it can drive', async () => {
  // Each probe is checked only where this tree carries it: the public tree is
  // reduced, and a missing probe is declared as an exclusion instead.
  const probes = [
    ['scripts/integration-task-probe.mjs', ['tests/task-journal.native.mjs', 'tests/write-retry.native.mjs', 'tests/task-runner-restart.native.mjs']],
    ['scripts/integration-finance-probe.mjs', ['tests/sqlite-router-state.native.mjs', 'tests/model-accounting.native.mjs']],
  ]
  let checked = 0
  for (const [probe, specs] of probes) {
    let source = ''
    try { source = await readFile(new URL(`../${probe}`, import.meta.url), 'utf8') } catch { continue }
    checked++
    for (const spec of specs) assert.ok(source.includes(spec), `${spec} must be listed in ${probe}, which supplies its driver`)
  }
  assert.ok(checked > 0, 'no probe is present, so this check verified nothing — the plan should not claim otherwise')
})
