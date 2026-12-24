import { describe, expect, it } from 'vitest'
import { DESKTOP_ONLY_BUNDLES, HIDDEN_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import { listedInPlugins } from '../src/catalog.ts'
import type { BundleInfo } from '../src/types.ts'

/** A shipped optional bundle that is switched off, changed by `fields`. */
function bundle(fields: Partial<BundleInfo> = {}): BundleInfo {
  return {
    name: 'official-bundle', official: true, optional: true, availability: 'installation',
    enabled: false, installed: false, removable: false, rows: [], overrides: [], ...fields,
  }
}

const hosts = [['the Desktop app', true], ['a browser', false]] as const

describe.each(hosts)('the bundles Plugins lists in %s', (_host, desktop) => {
  it('include a shipped optional bundle whether or not the profile selects it', () => {
    expect(listedInPlugins(bundle(), desktop)).toBe(true)
    expect(listedInPlugins(bundle({ listedByDefault: true }), desktop)).toBe(true)
    expect(listedInPlugins(bundle({ enabled: true }), desktop)).toBe(true)
  })

  it('leave out a bundle that is not listed by default until the profile selects or installs it', () => {
    expect(listedInPlugins(bundle({ listedByDefault: false }), desktop)).toBe(false)
    expect(listedInPlugins(bundle({ listedByDefault: false, error: { code: 'incompatible-version' } }), desktop)).toBe(false)
    expect(listedInPlugins(bundle({ listedByDefault: false, enabled: true }), desktop)).toBe(true)
    expect(listedInPlugins(bundle({ listedByDefault: false, installed: true }), desktop)).toBe(true)
  })

  it.each([...HIDDEN_BUNDLES])('never include %s, also while it is selected, installed or reports an error', (name) => {
    expect(listedInPlugins(bundle({ name }), desktop)).toBe(false)
    expect(listedInPlugins(bundle({ name, enabled: true, installed: true, error: { code: 'incompatible-version' } }), desktop)).toBe(false)
  })

  it.each([...DESKTOP_ONLY_BUNDLES])('include %s only in the Desktop app, also while it is selected', (name) => {
    expect(listedInPlugins(bundle({ name }), desktop)).toBe(desktop)
    expect(listedInPlugins(bundle({ name, enabled: true, installed: true }), desktop)).toBe(desktop)
  })

  it('include a third-party bundle only when the profile installed it or it reports an error', () => {
    const thirdParty = { name: 'third-party-bundle', official: false, optional: false } satisfies Partial<BundleInfo>
    expect(listedInPlugins(bundle(thirdParty), desktop)).toBe(false)
    expect(listedInPlugins(bundle({ ...thirdParty, enabled: true }), desktop)).toBe(false)
    expect(listedInPlugins(bundle({ ...thirdParty, installed: true }), desktop)).toBe(true)
    expect(listedInPlugins(bundle({ ...thirdParty, enabled: true, error: { code: 'not-bundle' } }), desktop)).toBe(true)
  })
})
