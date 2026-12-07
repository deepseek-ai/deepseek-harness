/** Profile and home patch configuration edits, serialized with Loader hot reload. */
import { readFileSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Context, FiberState, Service } from '@deepseek-ai/cordis'
import { applyEntryPatches, parseEntryYaml, type PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import type { Entry, EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import type {} from '@deepseek-ai/dsh-hmr'
import {
  composeEntries, loadOptionalPatches, loadProfileDirectory, PROFILE_PATCH_FILENAME, readProfilePatches, reconcileProfilePatches,
} from '@deepseek-ai/dsh-app-boot'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { isMap, isNode, isSeq, parseDocument, Scalar, visit, type Document, type YAMLSeq } from 'yaml'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Persistent edits to the active profile's plugin configuration, stored in its profile or home patch. */
    configEditor: ConfigEditor
  }
}

function flatten(rows: EntryOptions[]): EntryOptions[] {
  return rows.flatMap(row => [row, ...row.group && Array.isArray(row.config) ? flatten(row.config as EntryOptions[]) : []])
}

/** Delete one top-level patch item. The comment above it, which can be the file header, moves above the item that
 * takes its place, stays above an emptied list, or follows the items that remain. */
function deleteItem(document: Document, items: YAMLSeq, index: number): void {
  const [item] = items.items.splice(index, 1)
  const comment = isNode(item) && item.commentBefore
  if (!comment) return
  const next = items.items[index]
  if (isNode(next)) next.commentBefore = next.commentBefore ? `${comment}\n${next.commentBefore}` : comment
  else if (items.items.length === 0) items.commentBefore = comment
  else document.comment = document.comment ? `${comment}\n${document.comment}` : comment
}

/** The patch file that receives an entry's config edits. */
interface Target {
  /** The parsed contents of the patch to edit. */
  layer: PatchOptions[]
  /** Patch layers applied before `layer`. */
  below: PatchOptions[][]
}

/** The home patch and the bundle and profile patches preceding it. */
interface HomeLayer {
  prefix: PatchOptions[]
  patches: PatchOptions[]
}

/** Persist complete raw configs and profile rows, and apply them through the normal Loader path. */
export class ConfigEditor extends Service {
  static inject = ['loader', 'profileContext']

  constructor(private readonly ownerContext: Context) {
    super(ownerContext, 'configEditor')
  }

  /** The active profile's patch file. */
  get documentPath(): string { return this.ownerContext.profileContext.patchPath }

  /** Addressable profile rows; nested Includes have independent configuration ownership.
   * @returns Active entries with unique profile patch ids.
   */
  entries(): Entry[] {
    const candidates = [...this.ownerContext.loader.entries()].filter(entry => entry.parent.tree.ctx.fiber.entry?.id === 'include')
    const counts = new Map<string, number>()
    for (const entry of candidates) counts.set(entry.options.id, (counts.get(entry.options.id) ?? 0) + 1)
    return candidates.filter(entry => counts.get(entry.options.id) === 1)
  }

  /** The home patch shared by all profiles. */
  private get homePatchPath(): string { return join(this.ownerContext.profileContext.home, PROFILE_PATCH_FILENAME) }

  /** Read inherited and explicit values of each entry's written layer.
   * @returns Detached layer values alongside their Loader entries. `inserted` marks a row that an `insert` item of
   * the profile patch lists directly; `remove()` accepts only such a row.
   */
  configuration(): Array<{ entry: Entry; inherited: Record<string, unknown>; override: Record<string, unknown>; inserted: boolean }> {
    const loaded = this.load()
    const entries = this.entries()
    const inserted = new Set(loaded.profile.patches.flatMap(patch => patch.insert ?? []).map(row => row.id))
    const targets = entries.map((entry) => {
      const target = this.target(entry, loaded)
      const override = target.layer.findLast(row => overridesConfig(row, entry))
      return { entry, target, override }
    })
    const composed = new Map<string, EntryOptions>()
    if (targets.some(row => row.override === undefined)) {
      for (const row of flatten(composeEntries([...loaded.profile.layers.map(layer => layer.patches), loaded.profile.patches]))) {
        if (!composed.has(row.id)) composed.set(row.id, row)
      }
    }
    return targets.map(({ entry, target, override }) => {
      return {
        entry,
        inherited: override !== undefined
          ? inherited(entry, target)
          : structuredClone((composed.get(entry.options.id)?.config ?? {}) as Record<string, unknown>),
        override: structuredClone((override?.config ?? {}) as Record<string, unknown>),
        inserted: inserted.has(entry.options.id),
      }
    })
  }

  private load() {
    const context = this.ownerContext.profileContext
    const profile = loadProfileDirectory('dsh', context.dir, context.installAnchor)
    const home = loadOptionalPatches('dsh', this.homePatchPath) ?? []
    const prefix = [...profile.layers.flatMap(layer => layer.patches), ...profile.patches]
    const { index } = applyEntryPatches([], structuredClone([...prefix, ...home]))
    return { profile, home, index, prefix }
  }

  /** Select the home patch only when Loader records that it overrides an entry declared below it. */
  private target(entry: Entry, loaded: ReturnType<ConfigEditor['load']>): Target {
    const bundles = loaded.profile.layers.map(layer => layer.patches)
    const declaration = loaded.index.entry(entry.options.id)
    const config = loaded.index.key(entry.options.id, 'config')
    const homeStart = loaded.prefix.length
    const declaredBelowHome = declaration.type === 'embedded' && declaration.index < homeStart
    const overriddenByHome = config.type === 'patch' && config.index >= homeStart
    if (declaredBelowHome && overriddenByHome) {
      return { layer: loaded.home, below: [...bundles, loaded.profile.patches] }
    }
    return { layer: loaded.profile.patches, below: bundles }
  }

  /** Validate, persist, and reconcile a plugin's next config; ordinary fields keep normal lifecycle rules.
   * @param entry Current Loader entry, also used to detect replacement during the write.
   * @param change Derive a raw config from the current entry and its inherited layer.
   * @returns Fulfillment after Loader reconciliation completes.
   */
  async edit(
    entry: Entry,
    change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<void> {
    await this.replaceConfig(entry, change, true)
  }

  /** Persist and reconcile a row's next config whether or not its plugin runs. An active plugin validates the config
   * as {@link edit} requires. A row that is switched off or failed stores the config as given, and its plugin
   * validates it when the row next starts. A row that is switched on must be active after the reconciliation, so a
   * row that fails again, or that waits for a service, rejects the write.
   * @param entry Current Loader entry, also used to detect replacement during the write.
   * @param change Derive a raw config from the current entry and its inherited layer.
   * @returns Fulfillment after Loader reconciliation completes.
   * @throws When the entry is gone, an active plugin rejects the config, a higher layer overrides the stored config, or
   * a row that is switched on does not start. In the last case the file gets its prior content back, and the Loader is
   * reconciled with the prior patches.
   */
  async editRow(
    entry: Entry,
    change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>,
  ): Promise<void> {
    await this.replaceConfig(entry, change, false)
  }

  /** Add a row at the end of the profile patch, where no existing profile patch item applies to it, and start it.
   * @param row Row id, module name of the row's plugin, and the row's complete raw config.
   * @returns Fulfillment after Loader reconciliation completes with the row active, or switched off by a higher layer.
   * @throws When a row of the composed profile uses the id, a higher layer overrides the stored config, or the row does
   * not start. In the last case the file gets its prior content back, and the Loader is reconciled with the prior
   * patches.
   */
  async insert(row: { id: string; name: string; config: Record<string, unknown> }): Promise<void> {
    await this.exclusive(async () => {
      const beforePatches = readProfilePatches('dsh', this.ownerContext.profileContext)
      await this.reconcile(beforePatches)
      if (flatten(composeEntries([beforePatches])).some(existing => existing.id === row.id)) {
        throw new Error(`Configuration entry "${row.id}" already exists`)
      }
      await this.commit(beforePatches, new Map([[row.id, row.config]]), (document, items) => {
        const node = { id: row.id, name: row.name, config: row.config }
        const last = items.items.at(-1)
        const list = isMap(last) && !last.has('id') && last.get('insert')
        if (isSeq(list)) list.add(document.createNode(node))
        else document.add(document.createNode({ insert: [node] }))
      })
    })
  }

  /** Remove a row that an `insert` item of the profile patch lists directly, together with the profile patch's
   * override items for that row.
   * @param entry Current Loader entry of the row.
   * @returns Fulfillment after Loader reconciliation completes.
   * @throws When the entry is gone, or no `insert` item of the profile patch lists the row: a bundle or a higher
   * layer adds it. After a rejected reconciliation the file gets its prior content back, and the Loader is reconciled
   * with the prior patches.
   */
  async remove(entry: Entry): Promise<void> {
    await this.exclusive(async () => {
      const beforePatches = await this.synchronize(entry)
      const id = entry.options.id
      await this.commit(beforePatches, new Map(), (document, items) => {
        let inserted = false
        for (let index = items.items.length - 1; index >= 0; index--) {
          const item = items.items[index]
          const list = isMap(item) && item.get('insert')
          if (isSeq(list)) {
            const position = list.items.findIndex(row => isMap(row) && row.get('id') === id)
            if (position < 0) continue
            inserted = true
            list.items.splice(position, 1)
            if (list.items.length === 0) deleteItem(document, items, index)
          } else if (isMap(item) && item.get('id') === id) deleteItem(document, items, index)
        }
        if (!inserted) throw new Error(`Configuration entry "${id}" is not a row this profile adds`)
      })
    })
  }

  private async replaceConfig(entry: Entry, change: Parameters<ConfigEditor['edit']>[1], requireActive: boolean): Promise<void> {
    await this.exclusive(async () => {
      if (requireActive && entry.fiber === undefined) throw new Error('Configuration entry is no longer available')
      const beforePatches = await this.synchronize(entry)
      const id = entry.options.id
      const current = structuredClone((entry.options.config ?? {}) as Record<string, unknown>)
      const loaded = this.load()
      const { index } = applyEntryPatches([], structuredClone(beforePatches))
      const declaration = index.entry(id)
      const config = index.key(id, 'config')
      if (declaration.type !== 'embedded' || declaration.index >= loaded.prefix.length) throw overridden(id)
      const target = this.target(entry, loaded)
      if (target.layer === loaded.home && config.type === 'patch' && config.index >= loaded.prefix.length + loaded.home.length) {
        throw overridden(id)
      }
      const base = inherited(entry, target)
      const next = change(current, base)
      const fiber = entry.fiber
      if (fiber?.state === FiberState.ACTIVE) fiber.resolveConfig(next)
      else if (requireActive) throw new Error('Configuration plugin is no longer active')
      const home = target.layer === loaded.home ? { prefix: loaded.prefix, patches: loaded.home } : undefined
      await this.commit(beforePatches, new Map([[id, next]]), (document, items) => {
        const rows = parseEntryYaml(String(document)) as PatchOptions[]
        const matches = (item: unknown, index: number): boolean => {
          const patch = rows[index]
          return isMap(item) && matchesOverride(patch, entry)
        }
        const index = items.items.findLastIndex(matches)
        if (isDeepStrictEqual(next, base)) {
          for (let index = items.items.length - 1; index >= 0; index--) {
            const row = items.items[index]
            if (!isMap(row) || !row.has('config') || !matches(row, index)) continue
            row.delete('config')
            if (row.items.length === Number(row.has('id')) + Number(row.has('name'))) deleteItem(document, items, index)
          }
        } else if (index < 0) document.add(document.createNode({ id, name: entry.options.name, config: next }))
        else document.setIn([index, 'config'], document.createNode(next))
      }, home)
    })
  }

  /** Run one profile write under the profile lock and the lock of the home patch, which every profile shares, alone
   * with respect to hot reloads. */
  private async exclusive(run: () => Promise<void>): Promise<void> {
    const locked = async (): Promise<void> => {
      await withFileLock(join(this.ownerContext.profileContext.dir, 'package.json'), () => withFileLock(this.homePatchPath, run))
    }
    const hmr = this.ownerContext.get('hmr')
    await (hmr === undefined ? locked() : hmr.runExclusive(locked))
  }

  /** Reconcile the Loader with the patch files as they are; `entry` must exist before and after.
   * @returns The composed patches a rejected write restores.
   */
  private async synchronize(entry: Entry): Promise<PatchOptions[]> {
    if (!this.entries().includes(entry)) throw new Error('Configuration entry is no longer available')
    const patches = readProfilePatches('dsh', this.ownerContext.profileContext)
    await this.reconcile(patches)
    if (!this.entries().includes(entry)) throw new Error('Configuration entry changed during reload')
    return patches
  }

  /** Apply a complete patch list to the running Loader tree; a row in `requiredIds` that is switched on must be active afterwards. */
  private async reconcile(patches: PatchOptions[], requiredIds: readonly string[] = []): Promise<void> {
    await reconcileProfilePatches(this.ownerContext[Context.root], patches, 'dsh', requiredIds)
  }

  /** Validate and write a patch, then reconcile the Loader. A rejected reconciliation restores the file and reloads
   * the prior patches. If that reload fails, the caller still receives the original rejection and the reload failure
   * is logged. If the file cannot be restored, the caller receives the restore failure instead.
   * @param beforePatches Composed patches to restore after a rejected reconciliation.
   * @param expected Config each written row must have in the composed profile; these rows are required to start.
   * @param rewrite Edit the parsed patch in place.
   * @param home Home layer and its offset in `beforePatches` for a home edit. Otherwise writes the profile patch.
   */
  private async commit(
    beforePatches: PatchOptions[],
    expected: ReadonlyMap<string, Record<string, unknown>>,
    rewrite: (document: Document, items: YAMLSeq) => void,
    home?: HomeLayer,
  ): Promise<void> {
    const target = home === undefined ? this.documentPath : this.homePatchPath
    let existing: string | undefined
    try { existing = await readFile(target, 'utf8') }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    // Preserve a home patch symlink managed outside DSH.
    const path = home === undefined ? target : realpathSync(target)
    const before = existing ?? '[]\n'
    const document = parseDocument(before, {
      customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }],
    })
    if (document.errors[0] !== undefined) throw document.errors[0]
    if (!isSeq(document.contents)) throw new Error(`Patch ${target} must be a YAML sequence`)
    document.contents.flow = false
    const anchoredInserts = new Map<unknown, EntryOptions[]>()
    for (const [index, patch] of home?.patches.entries() ?? []) {
      if (patch.insert !== undefined) anchoredInserts.set(document.contents.items[index], patch.insert)
    }
    rewrite(document, document.contents)
    visit(document, { Map(_key, node) {
      if (node.items.length !== 1 || typeof node.get('__jsExpr') !== 'string') return
      const expression = new Scalar(node.get('__jsExpr'))
      expression.tag = 'tag:yaml.org,2002:js'
      return expression
    } })
    const text = String(document)
    const edited = parseEntryYaml(text) as PatchOptions[]
    const profile = this.ownerContext.profileContext
    let patches: PatchOptions[]
    if (home === undefined) {
      const loaded = loadProfileDirectory('dsh', profile.dir, profile.installAnchor)
      patches = readProfilePatches('dsh', profile, { ...loaded, patches: edited })
    } else {
      // Home config edits leave insert nodes intact. Reuse their anchored names from the Loader's parsed layer.
      const prefix = [...home.prefix, ...home.patches]
      const current = [readProfilePatches('dsh', profile), readFileSync(target, 'utf8'), beforePatches.slice(0, prefix.length)]
      if (!isDeepStrictEqual(current, [beforePatches, before, prefix])) {
        throw new Error('Configuration changed during the edit; reload and try again')
      }
      for (const [index, patch] of edited.entries()) {
        const insert = anchoredInserts.get(document.contents.items[index])
        if (insert !== undefined) patch.insert = insert
      }
      patches = [...home.prefix, ...edited, ...beforePatches.slice(prefix.length)]
    }
    const effective = flatten(composeEntries([patches]))
    for (const [id, config] of expected) {
      if (!isDeepStrictEqual(effective.find(row => row.id === id)?.config ?? {}, config)) throw overridden(id)
    }
    await writeFileAtomic(path, text, { mode: 0o600 })
    try {
      await this.reconcile(patches, [...expected.keys()])
    } catch (error) {
      if (home !== undefined && readFileSync(path, 'utf8') !== text) {
        throw new Error('The home patch changed after the write was rejected; reload to apply the current file', { cause: error })
      }
      await writeFileAtomic(path, before, { mode: 0o600 })
      // A row that already failed before the write fails again under the prior patches; the caller needs the rejection of its own write.
      await this.reconcile(beforePatches).catch((restoreError: unknown) => {
        this.ownerContext.logger.warn('Prior profile patches did not reconcile after a rejected write', restoreError)
      })
      throw error
    }
  }
}

/** Match overrides the Loader applies to this entry, excluding rows for another plugin. */
function matchesOverride(patch: PatchOptions | undefined, entry: Entry): patch is PatchOptions {
  return patch?.id === entry.options.id && patch.insert === undefined && (!patch.name || patch.name === entry.options.name)
}

/** An own config key replaces inherited config even when its value is undefined. */
function overridesConfig(patch: PatchOptions, entry: Entry): boolean {
  return Object.hasOwn(patch, 'config') && matchesOverride(patch, entry)
}

/** Compose the write target with the entry's config overrides removed from its layer. */
function inherited(entry: Entry, target: Target): Record<string, unknown> {
  const layer = target.layer.map((patch) => {
    if (!overridesConfig(patch, entry)) return patch
    const rest = { ...patch }; Reflect.deleteProperty(rest, 'config')
    return rest
  })
  const row = flatten(composeEntries([...target.below, layer])).find(row => row.id === entry.options.id)
  return structuredClone((row?.config ?? {}) as Record<string, unknown>)
}

function overridden(id: string): Error {
  return new Error(`Configuration for "${id}" is overridden by a home patch or command-line overlay`)
}

export default ConfigEditor
