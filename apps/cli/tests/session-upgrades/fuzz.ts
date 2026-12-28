/** Seeded, stateful tasks. Only the published CLI may perform the mutations and log the results. */
import assert from 'node:assert/strict'
import type { Scenario } from './scenarios.ts'
import type { Call } from './model.ts'

/** A short byte sequence is enough to reproduce the launch and each dependent tool choice. */
export const fuzzSelector = /^(.+)-mix-([0-9a-f]{12})$/

/**
 * Turn a seed into a bounded trace and predict the resulting files independently of DSH.
 * The first byte controls path, parallel calls, read-only access, retry and interruption.
 * Remaining bytes encode operations on the last committed value, including rejected edits.
 * @param writer - published version and physical format.
 * @param seed - six bytes encoded as lowercase hex.
 * @returns A complete recording and verification plan.
 */
export function mixed(writer: Pick<Scenario, 'version' | 'format'>, seed: string): Scenario {
  assert(/^[0-9a-f]{12}$/.test(seed), 'Expected a six-byte seed')
  const [flags, ...steps] = Buffer.from(seed, 'hex')
  assert(flags !== undefined)
  const file = ['note.txt', 'field notes.txt', '珊瑚.txt', 'reef 🌊.txt'][flags & 3]!
  const readOnly = Boolean(flags & 4)
  const simultaneous = Boolean(flags & 8)
  const interrupt = Boolean(flags & 16)
  const retry = !interrupt && Boolean(flags & 32)
  const read = { name: 'read', input: { file_path: file } }
  const search = (pattern: string) => ({ name: 'grep', input: { pattern, include: '*.txt' } })
  const path = { name: 'glob', input: { pattern: '*.txt' } }
  let value = 'area-south'
  const files = { [file]: value + '\n' }
  const calls: Call[] = [read, path, search(value)]
  const expected: Record<string, string> = {}
  const errors: string[] = []
  for (const [i, op] of steps.entries()) {
    const next = `area-${i}-${op}`
    switch (op % 7) {
      case 0:
        calls.push({ name: 'read', input: { file_path: `missing-${i}.txt` } }, read)
        errors.push('read')
        break
      case 1:
        calls.push(search(value), path)
        break
      case 2:
        calls.push({ name: 'todo_write', input: { todos: [{ content: 'Check ' + value, status: 'in_progress' }] } })
        break
      case 3: {
        const target = `copy-${i}.txt`
        calls.push({ name: 'write', input: { file_path: target, content: value + '\n' } })
        if (readOnly) errors.push('write')
        else expected[target] = value + '\n'
        break
      }
      case 4:
        calls.push({ name: 'read', input: { path: file } }, read)
        errors.push('read')
        break
      default: {
        const stale = op % 7 === 5
        calls.push(read, { name: 'edit', input: {
          file_path: file, old_string: stale ? `wrong-${i}` : value, new_string: next,
        } })
        if (stale || readOnly) errors.push('edit')
        else value = next
      }
    }
  }
  calls.push(read)
  expected[file] = value + '\n'
  return {
    version: writer.version, format: writer.format, name: 'mix-' + seed, files, expected, readOnly,
    task: 'Check the survey value. Track and verify each revision. Recover from any unavailable file or denied change.',
    calls, errors, ...simultaneous ? { parallel: 3 } : {},
    ...interrupt ? { fault: 'interrupt' } : {},
    ...retry ? { fault: 'retry', events: ['llm/retry'] } : {},
  }
}

/** Retain a spread of storage generations and both model wire protocols. */
export const mixedCases: Scenario[] = [
  mixed({ version: '0.1.0-rc.2', format: 0 }, '9d8778f2c16f'),
  mixed({ version: '0.1.0-rc.8', format: 0 }, 'f3453b61f8db'),
  mixed({ version: '0.1.1-rc.2', format: 0 }, 'ed4e804ea894'),
  mixed({ version: '0.1.2-rc.1', format: 0 }, '3153c2a018e7'),
  mixed({ version: '0.1.3-alpha.2', format: 2 }, '48c0ddf04f23'),
  mixed({ version: '0.1.5-rc.3', format: 3 }, '24271810fef8'),
  mixed({ version: '0.1.7-rc.2', format: 4 }, '8d08fc7ce3d4'),
  mixed({ version: '0.2.1-rc.5', format: 4 }, '194d53d03dca'),
  mixed({ version: '0.2.2-rc.1', format: 4 }, 'eb5ac4faafec'),
  mixed({ version: '0.2.2-rc.5', format: 4 }, 'b54930068922'),
  mixed({ version: '0.3.0-rc.5', format: 4 }, '8a6db7846ddf'),
  mixed({ version: '0.4.0-rc.1', format: 4 }, 'c6d777e35dac'),
]
