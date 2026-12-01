import { globSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

// Expand once and pass literal paths to Node so an empty selector cannot
// silently report success or fall back to automatic test discovery.
export function resolveTestStages(plan, root) {
  const missing = []
  const selected = new Set()
  const isFile = path => statSync(resolve(root, path), { throwIfNoEntry: false })?.isFile()
  const stages = plan.stages.map(stage => {
    const args = []
    let testSelectors = 0
    let testFiles = 0
    for (const arg of stage) {
      if (!arg.startsWith('tests/')) {
        args.push(arg)
        continue
      }
      testSelectors++
      const glob = /[*?\[\]{}]/.test(arg)
      const files = glob
        ? globSync(arg, { cwd: root }).map(path => path.replaceAll('\\', '/')).filter(isFile).sort()
        : isFile(arg) ? [arg] : []
      if (!files.length && (glob || !Object.hasOwn(plan.excluded ?? {}, arg))) missing.push(arg)
      for (const file of files) {
        selected.add(file)
        if (!args.includes(file)) args.push(file)
      }
      testFiles += files.length
    }
    return testSelectors && !testFiles ? [] : args
  })
  return { stages, selected, missing }
}
