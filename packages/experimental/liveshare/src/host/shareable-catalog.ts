/**
 * Installed-plugin Remote methods a share may offer its viewers.
 *
 * The catalog is read from the Host's live local Typert registry: every method the current
 * composition registers belongs to a namespace, and namespaces that belong to DSH core services or
 * LiveShare itself are excluded. The owner still chooses which of the remaining methods one share
 * exposes; the catalog only states the offer, and never distinguishes read from write.
 *
 * Both readers group the registry through one {@link PluginGroupingReader}, so their rows and row keys
 * agree. {@link shareableEndpointOffer} keeps plugin keys and endpoint names, which is all an authorization
 * decision and the owner's selection check read. {@link shareableViewerCatalog} adds the registering
 * package, its localized titles, and method descriptions for the share dialog.
 * @module @deepseek-ai/dsh-experimental-liveshare/src/host/shareable-catalog
 */

import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ShareableEndpointOffer, ShareablePluginCatalog } from './viewer-capability-types.ts'

/**
 * Namespaces whose methods never enter the share catalog.
 *
 * These are DSH core services, Session/Workspace plumbing, the plugin manager, and LiveShare's own
 * management Remote. A method that is not listed stays governed by the existing share roles.
 */
export const EXCLUDED_SHARE_NAMESPACES: ReadonlySet<string> = new Set([
  'session', 'workspace', 'workspaceFiles', 'terminal', 'settings', 'credentials', 'account',
  'job', 'goals', 'schedule', 'subagents', 'userQuestions', 'messageFeedback', 'llm',
  'pluginManager', 'pluginMarket', 'pluginRegistryProbe', 'directoryPicker', 'fileUploads',
  'skills', 'toolResults', 'remoteAccess', 'sessionFeedback', 'sessionReferenceResolver',
  'agentPresets', 'liveshareShares',
])

/** Languages the owner-facing dialog can display. */
const TITLE_LANGUAGES = ['en', 'zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt'] as const

/** How one registering package joins the catalog. */
export interface PluginGrouping {
  /** Feature bundle that introduces this component; components of one bundle share a row. */
  readonly bundle?: string
  /** Whether the component belongs to a core profile bundle rather than an installable feature. */
  readonly core?: boolean
}

/**
 * Read one package's grouping.
 *
 * Every authorization decision groups the registry through this reader, so an implementation answers
 * from data the Host already holds in memory and never reads the disk.
 */
export type PluginGroupingReader = (packageName: string) => PluginGrouping

/** What the share dialog shows for one registering package. */
export interface PluginMetadata {
  /** Package name parsed from the descriptor id, when the id names one. */
  readonly package?: string
  /** Localized plugin titles keyed by language. */
  readonly titles?: Readonly<Record<string, string>>
}

/** Read one package's display metadata; injected so catalog tests need no installed package. */
export type PluginMetadataReader = (packageName: string) => PluginMetadata

const require = createRequire(import.meta.url)

/**
 * Find one package directory by looking for its manifest under the resolver's search paths.
 *
 * The package entry itself may not exist on the source plane, so this looks only for the manifest
 * beside the package name rather than resolving the entry module.
 * @param packageName - Package that registered the namespace.
 * @param searchPaths - Directories the package may live under; defaults to Node's resolution paths.
 * @returns The package directory, or undefined when this Host cannot find its manifest.
 */
export function packageRoot(
  packageName: string,
  searchPaths: readonly string[] = require.resolve.paths(packageName) ?? [],
): string | undefined {
  for (const searchPath of searchPaths) {
    const directory = join(searchPath, packageName)
    const manifestPath = join(directory, 'package.json')
    if (!existsSync(manifestPath)) continue
    let name: unknown
    try {
      name = (JSON.parse(readFileSync(manifestPath, 'utf8')) as { name?: unknown }).name
    } catch (_unreadableManifest) {
      // A candidate whose manifest cannot be read is not this package; keep searching.
    }
    if (name === packageName) return directory
  }
  return undefined
}

/**
 * Read a package's localized plugin titles.
 * @param root - Package directory.
 * @returns Titles keyed by language, or undefined when the package ships no title.
 */
export function readTitles(root: string): Readonly<Record<string, string>> | undefined {
  const titles: Record<string, string> = {}
  for (const language of TITLE_LANGUAGES) {
    const path = join(root, 'locale', `${language}.json`)
    if (!existsSync(path)) continue
    let title: unknown
    try {
      title = (JSON.parse(readFileSync(path, 'utf8')) as { meta?: { title?: unknown } }).meta?.title
    } catch (_unreadableLocale) {
      // One unreadable locale file does not hide the package's other names.
    }
    if (typeof title === 'string' && title !== '') titles[language] = title
  }
  return Object.keys(titles).length === 0 ? undefined : titles
}

/**
 * Read one package's display metadata from its installed files.
 * @param packageName - Package that registered the namespace.
 * @returns The package name and titles this Host could read.
 */
export function readPluginMetadata(packageName: string): PluginMetadata {
  const root = packageRoot(packageName)
  const titles = root === undefined ? undefined : readTitles(root)
  return {
    package: packageName,
    ...(titles === undefined ? {} : { titles }),
  }
}

/** The part of the Host's local Typert registry this catalog reads. */
export interface ShareableEndpointRegistry {
  /**
   * Snapshot the Host's local invocation descriptors.
   * @returns One descriptor per registered Remote method.
   */
  list(): readonly {
    readonly id: string
    readonly namespace: string
    readonly method: string
    readonly description?: string
  }[]
}

/** One catalog row while it is being collected. */
interface EndpointGroup {
  readonly plugin: string
  /** Package of the first descriptor that opened this row; the dialog names the row after it. */
  readonly packageName: string | undefined
  readonly endpoints: Set<string>
  readonly descriptions: Map<string, string>
}

/**
 * Group the registry's shareable methods into catalog rows.
 * @param local - The Host's local Typert registry.
 * @param groupingOf - Grouping of one registering package.
 * @returns Rows keyed by plugin: the feature bundle when one introduces the package, else the namespace.
 */
function groupShareableEndpoints(
  local: ShareableEndpointRegistry,
  groupingOf: PluginGroupingReader,
): ReadonlyMap<string, EndpointGroup> {
  const groups = new Map<string, EndpointGroup>()
  for (const descriptor of local.list()) {
    const namespace = descriptor.namespace
    if (namespace === '' || descriptor.method === '' || EXCLUDED_SHARE_NAMESPACES.has(namespace)) continue
    const separator = descriptor.id.indexOf('#')
    const packageName = separator > 0 ? descriptor.id.slice(0, separator) : undefined
    const grouping = packageName === undefined ? {} : groupingOf(packageName)
    if (grouping.core === true) continue
    const plugin = grouping.bundle ?? namespace
    let group = groups.get(plugin)
    if (group === undefined) {
      group = { plugin, packageName, endpoints: new Set<string>(), descriptions: new Map<string, string>() }
      groups.set(plugin, group)
    }
    const endpoint = `${namespace}/${descriptor.method}`
    group.endpoints.add(endpoint)
    if (descriptor.description !== undefined && descriptor.description !== '') {
      group.descriptions.set(endpoint, descriptor.description)
    }
  }
  return groups
}

/** Order catalog rows by their plugin key. */
function byPlugin(left: { readonly plugin: string }, right: { readonly plugin: string }): number {
  return left.plugin.localeCompare(right.plugin)
}

/**
 * Build the offer an authorization decision reads: plugin keys and their endpoint names.
 * @param local - The Host's local Typert registry.
 * @param groupingOf - Grouping of one registering package.
 * @returns One row per offered plugin, sorted by plugin and then endpoint.
 */
export function shareableEndpointOffer(
  local: ShareableEndpointRegistry,
  groupingOf: PluginGroupingReader,
): readonly ShareableEndpointOffer[] {
  return [...groupShareableEndpoints(local, groupingOf).values()]
    .map(group => ({ plugin: group.plugin, endpoints: [...group.endpoints].sort() }))
    .sort(byPlugin)
}

/** One registry snapshot as the offer cache compares it. */
type RegistrySnapshot = ReturnType<ShareableEndpointRegistry['list']>

/**
 * The offer for the registry snapshot and grouping it was last built from.
 *
 * The registry hands out the descriptor objects it keeps for as long as a registration lives, so a snapshot
 * holding the same objects in the same order groups into the same rows: a registration, a withdrawal, or a
 * re-registration each change the snapshot, and a new grouping reader replaces the grouping. Comparing costs
 * one pass over the snapshot; rebuilding adds grouping and sorting every row.
 */
export class EndpointOfferCache {
  private kept: {
    readonly snapshot: RegistrySnapshot
    readonly groupingOf: PluginGroupingReader
    readonly offer: readonly ShareableEndpointOffer[]
  } | undefined

  /**
   * Read the offer of the registry as it stands now.
   * @param local - The Host's local Typert registry, when the composition mounts Typert.
   * @param groupingOf - Grouping of one registering package; a different reader regroups.
   * @returns The same rows {@link shareableEndpointOffer} builds for this snapshot and reader.
   */
  read(local: ShareableEndpointRegistry | undefined, groupingOf: PluginGroupingReader): readonly ShareableEndpointOffer[] {
    if (local === undefined) return []
    const snapshot = local.list()
    const kept = this.kept
    if (kept !== undefined && kept.groupingOf === groupingOf && sameSnapshot(kept.snapshot, snapshot)) return kept.offer
    const offer = shareableEndpointOffer({ list: () => snapshot }, groupingOf)
    this.kept = { snapshot, groupingOf, offer }
    return offer
  }
}

/**
 * Whether two registry snapshots list the same descriptor objects in the same order.
 * @param left - Snapshot the kept offer came from.
 * @param right - Snapshot read now.
 * @returns True when both list identical descriptors.
 */
function sameSnapshot(left: RegistrySnapshot, right: RegistrySnapshot): boolean {
  return left.length === right.length && left.every((descriptor, index) => descriptor === right[index])
}

/**
 * Build the catalog the share dialog displays from the live local Typert registry.
 *
 * Its rows and row keys are the offer's for the same registry and grouping; the metadata reader runs at most
 * once per registering package that names a row, for one call.
 * @param local - The Host's local Typert registry, when the composition mounts Typert.
 * @param groupingOf - Grouping of one registering package.
 * @param readMetadata - Display metadata of one registering package.
 * @returns One group per included plugin, sorted by plugin and then endpoint.
 */
export function shareableViewerCatalog(
  local: ShareableEndpointRegistry | undefined,
  groupingOf: PluginGroupingReader,
  readMetadata: PluginMetadataReader,
): readonly ShareablePluginCatalog[] {
  if (local === undefined) return []
  const read = new Map<string, PluginMetadata>()
  const metadataOf = (packageName: string): PluginMetadata => {
    let metadata = read.get(packageName)
    if (metadata === undefined) {
      metadata = readMetadata(packageName)
      read.set(packageName, metadata)
    }
    return metadata
  }
  return [...groupShareableEndpoints(local, groupingOf).values()]
    .map((group) => {
      const metadata = group.packageName === undefined ? {} : metadataOf(group.packageName)
      return {
        plugin: group.plugin,
        ...(metadata.package === undefined ? {} : { package: metadata.package }),
        ...(metadata.titles === undefined ? {} : { titles: metadata.titles }),
        endpoints: [...group.endpoints].sort(),
        /* v8 ignore start -- catalog fixtures carry no descriptions; the client title tests cover the field. */
        ...(group.descriptions.size === 0
          ? {}
          : { descriptions: Object.fromEntries([...group.descriptions].sort(([left], [right]) => left.localeCompare(right))) }),
        /* v8 ignore stop */
      }
    })
    .sort(byPlugin)
}
