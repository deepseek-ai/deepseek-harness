import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { onTestFinished } from 'vitest'
import { describe, expect, it } from 'vitest'
import {
  EXCLUDED_SHARE_NAMESPACES,
  EndpointOfferCache,
  packageRoot,
  readPluginMetadata,
  readTitles,
  shareableEndpointOffer,
  shareableViewerCatalog,
  type PluginGroupingReader,
  type PluginMetadata,
} from '../src/host/shareable-catalog.ts'

/** A local registry snapshot from one package's <namespace>/<method> names. */
function registryOf(packageName: string, ...names: string[]) {
  return {
    list: () => names.map((name) => {
      const separator = name.indexOf('/')
      return {
        id: `${packageName}#${name}`,
        namespace: name.slice(0, separator),
        method: name.slice(separator + 1),
      }
    }),
  }
}

/** A local registry snapshot whose package this test tree cannot resolve. */
function registry(...names: string[]) {
  return registryOf('@fixture/plugins', ...names)
}

/** Write one temporary tree and remove it after the case. */
function fixture(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'liveshare-catalog-'))
  onTestFinished(() => { rmSync(root, { recursive: true, force: true }) })
  for (const [path, contents] of Object.entries(files)) {
    const target = join(root, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, contents)
  }
  return root
}

/** Every package groups by its own namespace, as for components no reported bundle names. */
const byNamespace: PluginGroupingReader = () => ({})

const metadata = (value: PluginMetadata) => () => value

describe('shareableViewerCatalog', () => {
  it('groups every registered method by namespace and carries the package', () => {
    expect(shareableViewerCatalog(registry('forgePanel/follow', 'forgePanel/changeRequestStates', 'mekGit/getGraph'),
      byNamespace, metadata({ package: '@fixture/plugins' })))
      .toEqual([
        {
          plugin: 'forgePanel',
          package: '@fixture/plugins',
          endpoints: ['forgePanel/changeRequestStates', 'forgePanel/follow'],
        },
        { plugin: 'mekGit', package: '@fixture/plugins', endpoints: ['mekGit/getGraph'] },
      ])
  })

  it('reads the plugin package locale titles', () => {
    const groups = shareableViewerCatalog(registryOf(
      '@deepseek-ai/dsh-experimental-client-ui-forge', 'forgePanel/follow',
    ), byNamespace, readPluginMetadata)
    expect(groups[0]).toMatchObject({
      plugin: 'forgePanel',
      package: '@deepseek-ai/dsh-experimental-client-ui-forge',
      titles: { zh: '变更请求面板', en: 'Change request panel' },
    })
  })

  it('omits package and titles when the descriptor id names no package', () => {
    const local = { list: () => [{ id: 'plain', namespace: 'mekGit', method: 'getGraph' }] }
    expect(shareableViewerCatalog(local, byNamespace, metadata({ package: 'ignored' }))).toEqual([
      { plugin: 'mekGit', endpoints: ['mekGit/getGraph'] },
    ])
  })

  it('carries titles from an injected reader and drops an empty package', () => {
    expect(shareableViewerCatalog(registry('mekGit/getGraph'), byNamespace,
      metadata({ package: 'mekGit-pkg', titles: { en: 'Mek Git' } }))).toEqual([
      { plugin: 'mekGit', package: 'mekGit-pkg', titles: { en: 'Mek Git' }, endpoints: ['mekGit/getGraph'] },
    ])
    expect(shareableViewerCatalog(registry('mekGit/getGraph'), byNamespace, metadata({}))).toEqual([
      { plugin: 'mekGit', endpoints: ['mekGit/getGraph'] },
    ])
  })

  it('skips empty namespace and method descriptors', () => {
    const local = {
      list: () => [
        { id: 'x#/method', namespace: '', method: 'method' },
        { id: 'x#ns/', namespace: 'ns', method: '' },
        { id: 'x#ns/ok', namespace: 'ns', method: 'ok' },
      ],
    }
    expect(shareableViewerCatalog(local, byNamespace, metadata({}))).toEqual([
      { plugin: 'ns', endpoints: ['ns/ok'] },
    ])
  })

  it('excludes DSH core services and LiveShare management', () => {
    for (const namespace of ['session', 'workspaceFiles', 'settings', 'credentials', 'terminal', 'pluginManager', 'liveshareShares']) {
      expect(EXCLUDED_SHARE_NAMESPACES.has(namespace)).toBe(true)
    }
    expect(shareableViewerCatalog(registry('session/events', 'settings/mutate', 'mekGit/getGraph'),
      byNamespace, metadata({ package: '@fixture/plugins' }))).toEqual([
      { plugin: 'mekGit', package: '@fixture/plugins', endpoints: ['mekGit/getGraph'] },
    ])
  })

  it('keeps experimental plugin namespaces and has no read/write filter', () => {
    const groups = shareableViewerCatalog(registry(
      'forgePanel/follow', 'cuaAccess/applications', 'dynamicCordisRunner/invoke', 'mekGit/writeThing',
    ), byNamespace, metadata({}))
    expect(groups.map(group => group.plugin)).toEqual(['cuaAccess', 'dynamicCordisRunner', 'forgePanel', 'mekGit'])
    expect(groups.flatMap(group => group.endpoints)).toContain('mekGit/writeThing')
  })

  it('offers nothing when the composition mounts no Typert registry', () => {
    expect(shareableViewerCatalog(undefined, byNamespace, readPluginMetadata)).toEqual([])
  })

  it('keeps the package name when the installed package ships no titles', () => {
    expect(shareableViewerCatalog(registryOf('@deepseek-ai/dsh-brand', 'brand/key'), byNamespace, readPluginMetadata).at(0))
      .toEqual({
        plugin: 'brand',
        package: '@deepseek-ai/dsh-brand',
        endpoints: ['brand/key'],
      })
  })

  it('falls back to no metadata when the package cannot be resolved', () => {
    expect(shareableViewerCatalog(registry('mekGit/getGraph'), byNamespace, readPluginMetadata).at(0)).toEqual({
      plugin: 'mekGit',
      package: '@fixture/plugins',
      endpoints: ['mekGit/getGraph'],
    })
  })

  it('carries each method description from its descriptor', () => {
    const local = {
      list: () => [
        { id: '@fixture/plugins#mekGit/getGraph', namespace: 'mekGit', method: 'getGraph', description: 'Read the graph' },
        { id: '@fixture/plugins#mekGit/reset', namespace: 'mekGit', method: 'reset' },
      ],
    }
    expect(shareableViewerCatalog(local, byNamespace, metadata({ package: '@fixture/plugins' }))).toEqual([{
      plugin: 'mekGit',
      package: '@fixture/plugins',
      endpoints: ['mekGit/getGraph', 'mekGit/reset'],
      descriptions: { 'mekGit/getGraph': 'Read the graph' },
    }])
  })

  it('omits components mounted by a core profile bundle without reading their metadata', () => {
    const read: string[] = []
    expect(shareableViewerCatalog(registry('webRuntime/info'), () => ({ bundle: '@deepseek-ai/dsh-web-app', core: true }),
      (name) => { read.push(name); return { package: name } })).toEqual([])
    expect(read).toEqual([])
  })

  it('merges component namespaces that belong to one feature bundle', () => {
    const local = {
      list: () => [
        { id: '@fixture/bundle#forgePanel/follow', namespace: 'forgePanel', method: 'follow' },
        { id: '@fixture/bundle#worktree/create', namespace: 'worktree', method: 'create' },
      ],
    }
    const groups = shareableViewerCatalog(local, () => ({ bundle: '@fixture/bundle' }), () => ({
      package: '@fixture/bundle',
      titles: { zh: '变更请求与工作树' },
    }))
    expect(groups).toEqual([{
      plugin: '@fixture/bundle',
      package: '@fixture/bundle',
      titles: { zh: '变更请求与工作树' },
      endpoints: ['forgePanel/follow', 'worktree/create'],
    }])
  })

  it('reads one package once however many rows it names', () => {
    const read: string[] = []
    const groups = shareableViewerCatalog(registry('mekGit/getGraph', 'mekGit/reset', 'forgePanel/follow'), byNamespace,
      (name) => {
        read.push(name)
        return { package: name }
      })
    expect(groups.map(group => group.plugin)).toEqual(['forgePanel', 'mekGit'])
    expect(read).toEqual(['@fixture/plugins'])
  })
})

describe('shareableEndpointOffer', () => {
  it('has the rows and row keys of the catalog, without the display fields', () => {
    const local = {
      list: () => [
        { id: '@fixture/bundle#forgePanel/follow', namespace: 'forgePanel', method: 'follow', description: 'Follow' },
        { id: '@fixture/bundle#worktree/create', namespace: 'worktree', method: 'create' },
        { id: '@fixture/core#webRuntime/info', namespace: 'webRuntime', method: 'info' },
        { id: '@fixture/loose#mekGit/getGraph', namespace: 'mekGit', method: 'getGraph' },
        { id: 'plain', namespace: 'plain', method: 'read' },
        { id: '@fixture/core#session/events', namespace: 'session', method: 'events' },
      ],
    }
    const groupingOf: PluginGroupingReader = name => name === '@fixture/bundle'
      ? { bundle: '@fixture/bundle' }
      : name === '@fixture/core' ? { bundle: '@deepseek-ai/dsh-web-app', core: true } : {}
    const offer = shareableEndpointOffer(local, groupingOf)
    expect(offer).toEqual([
      { plugin: '@fixture/bundle', endpoints: ['forgePanel/follow', 'worktree/create'] },
      { plugin: 'mekGit', endpoints: ['mekGit/getGraph'] },
      { plugin: 'plain', endpoints: ['plain/read'] },
    ])
    expect(shareableViewerCatalog(local, groupingOf, name => ({ package: name }))
      .map(group => ({ plugin: group.plugin, endpoints: group.endpoints })))
      .toEqual(offer)
  })
})

describe('EndpointOfferCache', () => {
  /** A registry whose descriptors stay the same objects until a case registers or withdraws one. */
  function liveRegistry(...names: string[]) {
    const descriptors = registry(...names).list()
    return { descriptors, local: { list: () => [...descriptors] } }
  }

  it('keeps the offer while the registry lists the same descriptors', () => {
    const { local } = liveRegistry('mekGit/getGraph')
    const cache = new EndpointOfferCache()
    let grouped = 0
    const groupingOf: PluginGroupingReader = () => { grouped += 1; return {} }
    const first = cache.read(local, groupingOf)
    expect(first).toEqual([{ plugin: 'mekGit', endpoints: ['mekGit/getGraph'] }])
    expect(cache.read(local, groupingOf)).toBe(first)
    expect(grouped).toBe(1)
  })

  it('regroups after a registration, a withdrawal, or a new grouping', () => {
    const { descriptors, local } = liveRegistry('mekGit/getGraph')
    const cache = new EndpointOfferCache()
    cache.read(local, byNamespace)
    descriptors.push(...registry('mekGit/reset').list())
    expect(cache.read(local, byNamespace)).toEqual([{ plugin: 'mekGit', endpoints: ['mekGit/getGraph', 'mekGit/reset'] }])
    descriptors.splice(0, 1)
    const withdrawn = cache.read(local, byNamespace)
    expect(withdrawn).toEqual([{ plugin: 'mekGit', endpoints: ['mekGit/reset'] }])
    // A re-registration hands out new descriptor objects with the same names.
    descriptors.splice(0, 1, ...registry('mekGit/reset').list())
    const reregistered = cache.read(local, byNamespace)
    expect(reregistered).toEqual(withdrawn)
    expect(reregistered).not.toBe(withdrawn)
    expect(cache.read(local, () => ({ bundle: '@fixture/bundle' })))
      .toEqual([{ plugin: '@fixture/bundle', endpoints: ['mekGit/reset'] }])
  })

  it('offers nothing while the composition mounts no Typert registry', () => {
    expect(new EndpointOfferCache().read(undefined, byNamespace)).toEqual([])
  })
})

describe('packageRoot', () => {
  it('finds the manifest beside the package name under a search path', () => {
    const root = fixture({ 'node_modules/@fixture/plugins/package.json': '{"name":"@fixture/plugins"}' })
    expect(packageRoot('@fixture/plugins', [join(root, 'node_modules')]))
      .toBe(join(root, 'node_modules/@fixture/plugins'))
  })

  it('skips a manifest whose name belongs to another package', () => {
    const root = fixture({ 'node_modules/@fixture/plugins/package.json': '{"name":"@other/plugins"}' })
    expect(packageRoot('@fixture/plugins', [join(root, 'node_modules')])).toBeUndefined()
  })

  it('skips an unreadable manifest and keeps searching', () => {
    const root = fixture({ 'node_modules/@fixture/plugins/package.json': '{not json' })
    expect(packageRoot('@fixture/plugins', [join(root, 'node_modules')])).toBeUndefined()
  })

  it('returns undefined when no search path carries the manifest', () => {
    const root = fixture({})
    expect(packageRoot('@fixture/plugins', [join(root, 'node_modules'), join(root, 'other')])).toBeUndefined()
    expect(packageRoot('@fixture/plugins', [])).toBeUndefined()
  })

  it('uses the resolver search paths when none are supplied', () => {
    expect(packageRoot('@deepseek-ai/dsh-experimental-client-ui-forge'))
      .toMatch(/dsh-experimental-client-ui-forge$/u)
    expect(packageRoot('fs')).toBeUndefined()
  })
})

describe('readTitles', () => {
  it('keeps every readable title and skips missing or invalid locale files', () => {
    const root = fixture({
      'locale/en.json': '{"meta":{"title":"Mek Git"}}',
      'locale/zh.json': '{"meta":{"title":"Mek 仓库"}}',
      'locale/ja.json': '{not json',
      'locale/es.json': '{"meta":{"title":42}}',
      'locale/fr.json': '{"meta":{"title":""}}',
    })
    expect(readTitles(root)).toEqual({ en: 'Mek Git', zh: 'Mek 仓库' })
  })

  it('returns undefined when the package ships no title', () => {
    const root = fixture({ 'locale/en.json': '{"meta":{}}' })
    expect(readTitles(root)).toBeUndefined()
  })
})
