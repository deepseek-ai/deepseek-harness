/** Plugin rows of the shipped profiles, read from `dsh --dump-config` without booting, for the configuration comparisons. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import type { TestContext } from 'vitest'
import { parseEntryYaml, stringifyEntryYaml } from '@deepseek-ai/cordis-plugin-include'
import { profileEnvironment } from './profile-environment.ts'

const repo = fileURLToPath(new URL('../../../../../../', import.meta.url))
/** Plugin name of an agent preset declaration row. */
export const PRESET = '@deepseek-ai/dsh-agent-preset'
const GROUP = 'cordis:group'

/** One plugin row of a composition dump. */
export interface Row { id?: string; name?: string; disabled?: unknown; config?: unknown }

/**
 * Replace each unevaluated `!!js` node with `!!js <source>`, so a differing expression reports at its own field.
 * @param value - a parsed row or one of its fields.
 * @returns the value with every expression node rendered as text.
 */
export function literal(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(literal)
  if (value === null || typeof value !== 'object') return value
  const entries = Object.entries(value)
  if (entries.length === 1 && entries[0]![0] === '__jsExpr') return `!!js ${String(entries[0]![1])}`
  return Object.fromEntries(entries.map(([key, item]) => [key, literal(item)]))
}

/**
 * Combine the `disabled` of an enclosing group with a member's own. A disabled group disables every member; an
 * expression on the group is recorded beside the member's value, since either one disables it.
 * @param group - the enclosing groups' combined value; `false` outside any group.
 * @param row - the member's own value, `false` when absent.
 * @returns `true`, the member's value, or both conditions.
 */
function combineDisabled(group: unknown, row: unknown): unknown {
  if (group === false || row === true) return row
  if (group === true || row === false) return group
  return { group, row }
}

/**
 * Leaf rows by id; group rows contribute their members with the group's `disabled` combined into each, and an absent
 * `disabled` reads as `false`.
 * @param rows - rows of one list.
 * @param into - table the leaves are added to.
 * @param group - the enclosing groups' combined `disabled`.
 * @returns `into`, holding `{ name, disabled, config }` for each leaf.
 */
export function leaves(rows: readonly Row[], into = new Map<string, unknown>(), group: unknown = false): Map<string, unknown> {
  for (const row of rows) {
    const disabled = combineDisabled(group, row.disabled ?? false)
    if (row.name === GROUP && Array.isArray(row.config)) leaves(row.config as Row[], into, disabled)
    else if (row.id !== undefined) into.set(row.id, literal({ name: row.name, disabled, config: row.config }))
  }
  return into
}

/**
 * Prepare `--dump-config` runs of the built CLI in a directory the test removes.
 * @param test - owning test.
 * @returns a reader of one shipped profile's rows under extra patch rows; the dump leaves `!!js` unevaluated.
 */
export async function configDumper(test: TestContext): Promise<(profile: string, patches?: readonly object[]) => Promise<Row[]>> {
  const root = await mkdtemp(join(tmpdir(), 'sdk-desktop-config-'))
  test.onTestFinished(() => rm(root, { recursive: true, force: true }))
  const env = profileEnvironment(root, 'http://127.0.0.1:9')
  return async (profile, patches = []) => {
    const home = await mkdtemp(join(root, `${profile}-`))
    const patch = join(home, 'mutation.patch.yml')
    await writeFile(patch, stringifyEntryYaml(patches))
    const result = await execa(process.execPath, [join(repo, 'apps/cli/lib/bin.js'), '--profile', profile, '--dump-config',
      '--patch', patch], {
      cwd: home, env: { ...env, DSH_HOME: home }, extendEnv: false, cancelSignal: test.signal,
    })
    return parseEntryYaml(result.stdout) as Row[]
  }
}
