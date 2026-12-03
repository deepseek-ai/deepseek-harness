import { describe, expect, it } from 'vitest'
import { bundleTitleMap, bundleTitlesOf, type BundleTitleBundle } from '../src/host/bundle-titles.ts'

describe('bundleTitleMap', () => {
  it('maps a component row to its bundle identity and marks profile bundles as core', () => {
    const bundles: BundleTitleBundle[] = [
      { name: '@deepseek-ai/dsh-base', meta: { title: 'DSH' }, rows: [{ moduleName: '@fixture/base-component' }] },
      { name: '@fixture/forge-bundle', meta: { title: { zh: '变更请求与工作树', en: 'Change requests' } },
        rows: [{ moduleName: '@deepseek-ai/dsh-experimental-client-ui-forge' }] },
    ]
    const titles = bundleTitleMap(bundles)
    expect(titles.get('@fixture/base-component')).toEqual({
      name: '@deepseek-ai/dsh-base',
      core: true,
      titles: { en: 'DSH' },
    })
    expect(titles.get('@deepseek-ai/dsh-experimental-client-ui-forge')).toEqual({
      name: '@fixture/forge-bundle',
      core: false,
      titles: { zh: '变更请求与工作树', en: 'Change requests' },
    })
  })

  it('accepts a literal string title and skips missing or empty titles and rows', () => {
    const titles = bundleTitleMap([
      { name: '@fixture/string-bundle', meta: { title: 'String bundle' }, rows: [{ moduleName: '@fixture/component' }] },
      { name: '@fixture/no-title', rows: [{ moduleName: '@fixture/untitled' }] },
      { name: '@fixture/empty-title', meta: { title: '' }, rows: [{ moduleName: '@fixture/empty' }] },
      { name: '@fixture/empty-row', meta: { title: 'Empty row' }, rows: [{ moduleName: '' }, {}] },
    ])
    expect(titles.get('@fixture/component')).toEqual({
      name: '@fixture/string-bundle',
      core: false,
      titles: { en: 'String bundle' },
    })
    expect(titles.has('@fixture/untitled')).toBe(false)
    expect(titles.has('@fixture/empty')).toBe(false)
  })

  it('attributes a component several bundles list to the bundle that mounts it here', () => {
    const titles = bundleTitleMap([
      // The core composition mounts these components; an unselected feature bundle lists them again later.
      { name: '@deepseek-ai/dsh-base', enabled: true, rows: [
        { moduleName: '@fixture/session', entryId: 'session' },
        { moduleName: '@fixture/approval', entryId: 'approval' },
      ] },
      // A core bundle of another profile lists a component that a selected feature bundle mounts here.
      { name: '@deepseek-ai/dsh-sdk-minimal', meta: { title: 'SDK' }, rows: [{ moduleName: '@fixture/terminal' }] },
      { name: '@fixture/terminal-bundle', enabled: true, meta: { title: 'Terminal' }, rows: [
        { moduleName: '@fixture/terminal', entryId: 'terminal' },
      ] },
      { name: '@fixture/unselected', meta: { title: 'Unselected' }, rows: [
        { moduleName: '@fixture/session' },
        { moduleName: '@fixture/approval' },
        { moduleName: '@fixture/only-here' },
      ] },
      { name: '@fixture/later-unselected', meta: { title: 'Later' }, rows: [{ moduleName: '@fixture/only-here' }] },
      // Between two selected bundles whose rows are both live, the core bundle keeps the component.
      { name: '@fixture/feature', enabled: true, meta: { title: 'Feature' }, rows: [{ moduleName: '@fixture/shared', entryId: 'a' }] },
      { name: '@deepseek-ai/dsh-web-app', enabled: true, rows: [{ moduleName: '@fixture/shared', entryId: 'b' }] },
    ])
    expect(titles.get('@fixture/session')).toEqual({ name: '@deepseek-ai/dsh-base', core: true })
    expect(titles.get('@fixture/approval')).toEqual({ name: '@deepseek-ai/dsh-base', core: true })
    expect(titles.get('@fixture/terminal')).toEqual({ name: '@fixture/terminal-bundle', core: false, titles: { en: 'Terminal' } })
    expect(titles.get('@fixture/only-here')).toEqual({ name: '@fixture/unselected', core: false, titles: { en: 'Unselected' } })
    expect(titles.get('@fixture/shared')).toEqual({ name: '@deepseek-ai/dsh-web-app', core: true })
  })

  it('skips a bundle without a name', () => {
    expect(bundleTitleMap([{ name: '', rows: [] }])).toEqual(new Map())
  })

  it('keeps only the non-empty string entries of a localized title and drops one left with none', () => {
    const titles = bundleTitleMap([
      { name: '@fixture/mixed-title', meta: { title: { en: 'Mixed', zh: '' } }, rows: [{ moduleName: '@fixture/mixed' }] },
      { name: '@fixture/unusable-title', meta: { title: { zh: 3 } }, rows: [{ moduleName: '@fixture/unusable' }] },
    ])
    expect(titles.get('@fixture/mixed')).toEqual({
      name: '@fixture/mixed-title',
      core: false,
      titles: { en: 'Mixed' },
    })
    expect(titles.has('@fixture/unusable')).toBe(false)
  })

  it('maps a core bundle without a title and skips a bundle that reports no rows', () => {
    const titles = bundleTitleMap([
      { name: '@deepseek-ai/dsh-base', rows: [{ moduleName: '@fixture/base-component' }] },
      { name: '@fixture/rows-less', meta: { title: 'Rows-less' } },
    ])
    expect([...titles]).toEqual([
      ['@fixture/base-component', { name: '@deepseek-ai/dsh-base', core: true }],
    ])
  })

  it('reads the titles the plugin manager lists, and passes on its failure', async () => {
    const titled = { listBundles: async () => [{ name: '@fixture/bundle', meta: { title: 'Bundle' }, rows: [{ moduleName: '@fixture/a' }] }] }
    await expect(bundleTitlesOf(titled)).resolves.toEqual(new Map([
      ['@fixture/a', { name: '@fixture/bundle', core: false, titles: { en: 'Bundle' } }],
    ]))
    const failing = { listBundles: async () => { throw new Error('not mounted') } }
    await expect(bundleTitlesOf(failing)).rejects.toThrow('not mounted')
  })
})
