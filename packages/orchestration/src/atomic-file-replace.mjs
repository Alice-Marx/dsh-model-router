import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname } from 'node:path'

const SHARING_ERRORS = new Set(['EPERM', 'EACCES', 'EBUSY'])
const waitWord = new Int32Array(new SharedArrayBuffer(4))

/** Retry only the final rename of the same completed temporary file. */
export function replaceAtomicFile(source, target, rename = renameSync) {
  for (let attempt = 0; ; attempt++) {
    try {
      rename(source, target)
      return
    } catch (error) {
      if (attempt >= 5 || !SHARING_ERRORS.has(error?.code)) throw error
      Atomics.wait(waitWord, 0, 0, 5 * (attempt + 1))
    }
  }
}

export function writeAtomicJson(target, value) {
  mkdirSync(dirname(target), { recursive: true })
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
    replaceAtomicFile(temporary, target)
  } catch (error) {
    try { rmSync(temporary, { force: true }) } catch { /* preserve the commit error */ }
    throw error
  }
}
