/**
 * Static comparison of every plugin row of the shipped `sdk-preset` profile with the Desktop composition, read from
 * `dsh --dump-config` without booting. The agent presets differ only in Web selection rules. A Host row compares with the
 * Desktop Host row of the same id, and a row enabled on one side only is reported. Rows switched off on both sides
 * are not compared, and neither are Desktop rows of browser UI plugins (`@deepseek-ai/dsh-client-ui-*`), which a
 * composition without a browser cannot mount. Record differences in `presetConfigParityExceptions`.
 */
import { expect, it, type TestContext } from 'vitest'
import { configDumper, leaves, literal, PRESET, type Row } from './fixtures/config-rows.ts'
import { presetConfigParityExceptions } from './parity-exceptions.ts'
import { assertParity, compareEntries, type ParityDifference } from './parity.ts'

const UI_PLUGIN = /^@deepseek-ai\/dsh-client-ui-/u

interface Leaf { name?: string; disabled: unknown }

/** The preset declaration rows of one composition, by row id. */
function declarations(rows: readonly Row[]): Map<string, unknown> {
  return new Map(rows.filter(row => row.name === PRESET).map(row => [row.id!, literal(row)]))
}

/**
 * Pair the Host rows of both sides. A row takes part when at least one side enables it; a side that lacks the row or
 * a Desktop-only UI plugin row contributes nothing.
 */
function hostDifferences(sdkRows: readonly Row[], desktopRows: readonly Row[]): ParityDifference[] {
  const host = (rows: readonly Row[]) => leaves(rows.filter(row => row.name !== PRESET)) as Map<string, Leaf>
  const [sdk, desktop] = [host(sdkRows), host(desktopRows)]
  const enabled = (leaf: Leaf | undefined): boolean => leaf !== undefined && leaf.disabled !== true
  const comparedSdk = new Map<string, unknown>()
  const comparedDesktop = new Map<string, unknown>()
  for (const id of new Set([...sdk.keys(), ...desktop.keys()])) {
    const [left, right] = [sdk.get(id), desktop.get(id)]
    if (!enabled(left) && !enabled(right)) continue
    if (left === undefined && UI_PLUGIN.test(right?.name ?? '')) continue
    if (left !== undefined) comparedSdk.set(id, left)
    if (right !== undefined) comparedDesktop.set(id, right)
  }
  return compareEntries('config', 'config', comparedSdk, comparedDesktop)
}

async function fixture(test: TestContext) {
  /** Desktop composes the Web template's bundles, and the dump leaves `!!js` unevaluated, so `web` dumps Desktop's rows. */
  const dump = await configDumper(test)
  const desktop = await dump('web')
  return {
    desktop,
    /** @param patches - overlay rows for the SDK side. */
    sdk: (patches: object[] = []) => dump('sdk-preset', patches),
  }
}

it('declares the same agent presets as Desktop without Web selection restrictions', async (test) => {
  const { desktop, sdk } = await fixture(test)
  const declared = declarations(await sdk())
  const web = declarations(desktop)
  expect(compareEntries('config', 'config', declared, web)).toEqual([
    { kind: 'config', key: 'preset-chat:/config/availability' },
    { kind: 'config', key: 'preset-minimal:/config/availability' },
    { kind: 'config', key: 'preset-standard:/config/availability' },
  ])
  expect(web.get('preset-chat')).toHaveProperty('config.availability', 'chat')
  expect(web.get('preset-minimal')).toHaveProperty('config.availability', 'hidden')
  expect(web.get('preset-standard')).toHaveProperty('config.availability', 'legacy')
})

it('compares the Host rows with the Desktop composition', async (test) => {
  const { desktop, sdk } = await fixture(test)
  assertParity(['config'], hostDifferences(await sdk(), desktop), presetConfigParityExceptions)
})

it('detects a one-sided Host row change, an SDK-only row, and a row only Desktop enables', async (test) => {
  const { desktop, sdk } = await fixture(test)
  const changed = hostDifferences(await sdk([
    { id: 'hmr', disabled: true },
    { id: 'subagent-model-selection-settings', disabled: true },
    { insert: [{ id: 'parity-sdk-only', name: '@deepseek-ai/dsh-tool-present' }] },
  ]), desktop)
  const failure = (): void => { assertParity(['config'], changed, presetConfigParityExceptions) }
  expect(failure).toThrow('config hmr:/disabled (differs)')
  expect(failure).toThrow('config subagent-model-selection-settings:/disabled (differs)')
  expect(failure).toThrow('config parity-sdk-only (sdk only)')
})
