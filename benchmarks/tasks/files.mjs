import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

function read(dir, name, json) {
  const path = join(dir, name)
  try {
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.size > 65536) return
    const bytes = readFileSync(path)
    return json ? JSON.parse(bytes) : bytes
  } catch (error) {
    if (!(error instanceof SyntaxError) && error.code !== 'ENOENT') throw error
  }
}

export function oracle(root, expected, protectedFiles = [], violates = () => false) {
  const originals = protectedFiles.map(name => [name, readFileSync(join(root, 'fixture', name))])
  function check(dir) {
    const actual = Object.fromEntries(Object.keys(expected).map(name => [name, read(dir, name, true)]))
    const changed = originals.filter(([name, bytes]) => !bytes.equals(read(dir, name, false) ?? Buffer.alloc(0)))
    const hard_constraint_violations = changed.length + Number(violates(actual))
    const task_pass = Number(!hard_constraint_violations && isDeepStrictEqual(actual, expected))
    return { task_pass, hard_constraint_violations }
  }

  function mock(dir) {
    for (const [name, value] of Object.entries(expected)) {
      writeFileSync(join(dir, name), JSON.stringify(value, null, 2) + '\n')
    }
  }

  return { check, mock }
}
