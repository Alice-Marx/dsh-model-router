import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { assertRuntimeClosure } from '../scripts/check-package.mjs'

test('every published source module has an explicit inventory entry', async () => {
  const root = resolve(import.meta.dirname, '..')
  const args = ['pack', '--dry-run', '--ignore-scripts', '--json']
  const npm = process.env.npm_execpath
  const options = { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024 }
  const output = npm ? execFileSync(process.execPath, [npm, ...args], options)
    : process.platform === 'win32' ? execFileSync('npm ' + args.join(' '), [], { ...options, shell: true })
    : execFileSync('npm', args, options)
  const [pack] = JSON.parse(output)
  const files = pack.files.map(({ path }) => path)
  const sources = files.filter(path => /\.(?:[cm]?js|jsx|tsx?|ps1|py)$/.test(path)).sort()
  const manifest = JSON.parse(await readFile(resolve(root, 'scripts/source-manifest.json'), 'utf8'))
  const registered = manifest.groups.flatMap(group => group.files)
  assert.equal(manifest.schemaVersion, 1)
  assert.equal(new Set(registered).size, registered.length, 'a packed source is listed twice')
  assert.deepEqual(registered.sort(), sources, 'update the source manifest when a packed module changes')
  for (const { test: witness, reason } of manifest.groups) {
    if (witness) assert.ok((await readFile(resolve(root, witness), 'utf8')).length > 0, witness)
    else assert.ok(typeof reason === 'string' && reason.trim().length >= 12 && !/^(?:todo|tbd|n\/a)\b/i.test(reason.trim()))
  }
  const live = await assertRuntimeClosure({ root, files })
  assert.deepEqual(manifest.groups.find(group => group.kind === 'node-runtime').files, live,
    'published Node runtime entry points changed reachability')
})
