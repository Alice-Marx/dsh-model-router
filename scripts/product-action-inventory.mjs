const literals = source => [...source.matchAll(/['"]([a-zA-Z][\w.]*)['"]/g)].map(match => match[1])

export function productActionInventory(door, composition) {
  const allowlist = /\bconst ACTIONS = new Set\(\[([\s\S]*?)\]\)/.exec(door)
  if (!allowlist) throw new Error('Cannot read product channel action allowlist')
  const entries = new Map()
  for (const match of composition.matchAll(/(?:^\s*|\{\s*)'([a-zA-Z][\w.]*)':\s*([^\r\n]+)/gm)) {
    entries.set(match[1], { expression: match[2], offset: match.index + match[0].length })
  }
  for (const match of composition.matchAll(/machineActions\['([\w.]+)'\]\s*=\s*([^\r\n]+)/g)) {
    entries.set(match[1], { expression: match[2], offset: match.index + match[0].length })
  }
  const machine = /(\[[^\r\n]+?\])\.map\(name=>\[`machine\.\$\{name\}`,(ownerOnly\()?/.exec(composition)
  if (machine) for (const name of literals(machine[1])) {
    const action = `machine.${name}`
    if (!entries.has(action)) entries.set(action, { expression: machine[2] ?? '' })
  }
  const desktop = /for \(const \[action, method\] of (\[\[[^\r\n]+?)\) \{\s*machineActions\[`machine\.desktop\.\$\{action\}`\]\s*=\s*([^\r\n]+)/.exec(composition)
  if (desktop) for (const [, name] of desktop[1].matchAll(/\['([\w-]+)',/g)) {
    entries.set(`machine.desktop.${name}`, { expression: desktop[2], offset: desktop.index + desktop[0].length })
  }
  return new Map(literals(allowlist[1]).map(name => {
    const entry = entries.get(name)
    const next = entry?.offset === undefined ? '' : composition.slice(entry.offset)
    const owner = entry?.expression.startsWith('ownerOnly(') || (entry?.expression.endsWith('{')
      && /^\s*if\s*\(context\?\.kind\s*!==\s*'owner'\)\s*throw\s+new Error\('REMOTE_OWNER_REQUIRED'\)/.test(next))
    return [name, entry ? (owner ? 'owner' : 'bot') : null]
  }))
}

export function clientActionNames(source) {
  const calls = [...source.matchAll(/\b(dispatch|call|run|write|requestAction|request|send|read)\s*\(\s*(['"])([a-zA-Z][\w.]*)\2/g)]
    .filter(([, fn, , name]) => fn === 'dispatch' || name.includes('.') || /^bot(?:Routing|Runtime)[A-Z]/.test(name))
    .map(match => match[3])
  // The local computer panel's run helper takes a button label before its action.
  const labelled = [...source.matchAll(/\brun\s*\(\s*['"][\w-]+['"]\s*,\s*(['"])([a-zA-Z][\w]*\.[\w.]+)\1/g)]
    .map(match => match[2])
  const threads = /\bconst THREAD_ACTIONS = Object\.freeze\(\{([\s\S]*?)\}\)/.exec(source)
  const activity = /\bconst NATIVE_ACTIVITY_ACTION = (['"])([\w.]+)\1/.exec(source)
  return [...calls, ...labelled, ...literals(threads?.[1] ?? ''), ...(activity ? [activity[2]] : [])]
}
