/**
 * Host half of Connectors: the `connectors` service, present while the Connectors bundle is enabled. Its Remote streams
 * the MCP server rows of the profile's composition, saves, removes, or switches one as a single Host operation, and
 * imports the servers of the Codex and Claude Code configuration files; while the MCP account service runs, it shows
 * the account of each OAuth server row that is on.
 */
import { createHash, createHmac, randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import { FiberState, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@deepseek-ai/dsh-app-boot'
import { brandString } from '@deepseek-ai/dsh-brand'
import type ConfigEditor from '@deepseek-ai/dsh-config-editor'
import { credentialKey, type CredentialKey, type CredentialProvider, type CredentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-launch-environment'
import type {} from '@deepseek-ai/dsh-mcp-account'
import type McpServerManager from '@deepseek-ai/dsh-mcp-manager'
import { Config as ServerRowConfig } from '@deepseek-ai/dsh-mcp-manager/server'
import type { ChangeResult, PluginEntryId, PluginManager } from '@deepseek-ai/dsh-plugin-manager'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { assertNever, type JsonValue } from '@deepseek-ai/dsh-util-values'
import { grantName, type ImportCandidate } from './import-shared.ts'
import { directoriesAmong, importFiles, readSource } from './import.ts'
import { serverCopy } from './server-copy.ts'
import { credentialRef, draftFromEntry, entryFromDraft, entryRefs, holdsExpression, ownedRefs, validateDraft } from './server-form.ts'
import type {
  CustomServersList, CustomServerStatus, CustomServerView, ImportBlock, ImportItem, ImportOutcome, ImportPick, ImportReference,
  ImportResult, ImportSource, ImportSourceKind, ServerDraft,
} from './types.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The Connectors tab's custom MCP servers; present while the Connectors bundle is enabled. */
    connectors: Connectors
  }
}

/** The module name of the MCP manager's server row plugin. */
const SERVER_ROW = '@deepseek-ai/dsh-mcp-manager/server'

type Row = ReturnType<ConfigEditor['configuration']>[number]
type RowConfig = Readonly<Record<string, JsonValue>>

/** One MCP server row as the list and a change read it. */
interface ServerRow {
  readonly entry: Row['entry']
  /** The row's config when it is a map, whether or not the form can edit it. */
  readonly config: RowConfig | undefined
  readonly view: CustomServerView
}

/** The services the custom servers need. */
interface Services {
  readonly editor: ConfigEditor
  readonly plugins: PluginManager
  readonly credentials: CredentialProvider
  readonly manager: McpServerManager
}

/** The services and server rows one change works with, read at the revision the caller named. */
interface Change extends Services {
  readonly rows: readonly ServerRow[]
}

/** What an import writes for one found server. */
interface ImportPlan {
  readonly draft: ServerDraft
  /** The entry fields outside the draft. */
  readonly raw: RowConfig
  /** The row config the import writes. */
  readonly entry: RowConfig
  /** The credential references the entry reads whose values the import does not store. */
  readonly reads: readonly Omit<ImportReference, 'configured'>[]
  /** Whether the import probes the written server for an authorization requirement. */
  readonly probe: boolean
}

/** One found server as the preview lists it, with what an import writes for it; a blocked server has no plan. */
interface Found {
  readonly item: ImportItem
  readonly plan?: ImportPlan | undefined
}

/** A picked item after its row write: the outcome when the import ends there, otherwise what the outcome is decided from. */
type Written =
  | { readonly outcome: ImportOutcome }
  | { readonly plan: ImportPlan; readonly missing: readonly string[] }

function record(value: unknown): RowConfig | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as RowConfig : undefined
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function refused(server: string, message: string, cause?: unknown): RemoteError {
  return new RemoteError('connectors/refused', message, { server }, { cause })
}

function conflict(server: string, cause?: unknown): RemoteError {
  return new RemoteError('connectors/conflict', 'the server rows changed; read the servers again', { server }, { cause })
}

/** The row's config when the form can edit it. */
function editable(config: RowConfig | undefined): RowConfig | undefined {
  if (config === undefined || typeof config.serverName !== 'string') return undefined
  if (config.transport !== 'stdio' && config.transport !== 'streamable-http') return undefined
  return holdsExpression(config) ? undefined : config
}

/** Whether a row is switched off, runs, or is switched on without running, with the reason it does not run. */
async function stateOf(entry: Row['entry']): Promise<CustomServerStatus> {
  try {
    // A `disabled` expression that throws leaves the row switched on and not running, as app-boot reports it.
    if (entry.disabled) return { state: 'off' }
    await entry.fiber?.await()
  } catch (error) {
    return { state: 'failed', error: messageOf(error) }
  }
  return entry.fiber?.state === FiberState.ACTIVE ? { state: 'on' } : { state: 'failed', error: 'the server row is not running' }
}

async function readRow({ entry, inserted }: Row): Promise<ServerRow> {
  const options: unknown = entry.options.config
  const config = record(options)
  const id = entry.options.id
  const name = typeof config?.serverName === 'string' ? config.serverName : id
  const raw = editable(config)
  return { entry, config, view: { id, name, ...await stateOf(entry), ...raw === undefined ? {} : { raw }, inherited: !inserted } }
}

/** Read every MCP server row of the profile's composition, including rows that are off and rows that did not start. */
function readRows(editor: ConfigEditor): Promise<ServerRow[]> {
  return Promise.all(editor.configuration().filter(row => row.entry.options.name === SERVER_ROW).map(readRow))
}

/** A digest of the rows' ids, configs, and switches, and of which rows the profile patch adds. */
function revisionOf(rows: readonly ServerRow[]): string {
  const facts = rows.map(row => [row.view.id, row.config, row.view.state === 'off', row.view.inherited])
  return createHash('sha256').update(JSON.stringify(facts)).digest('hex')
}

/**
 * Streams and changes the MCP server rows of the profile's composition for the Connectors tab, imports servers from the
 * Codex and Claude Code configuration files as new rows, and shows the account of each OAuth server row that is on.
 */
export class Connectors extends TypertRemoteService {
  /** A service method's `this.ctx` is the caller's context, so the methods reach the other services through this one. */
  private readonly host: Context
  private readonly watchers = new Set<() => void>()
  private readonly lifetime = new AbortController()
  private tail: Promise<unknown> = Promise.resolve()
  /** Keys the digests of previewed import items, so that a digest tells nothing of the secret values it covers. */
  private readonly key = randomBytes(32)

  /** @param ctx - the Host plugin context. */
  constructor(ctx: Context) {
    super(ctx, 'connectors')
    this.host = ctx
    ctx.on('app-boot/config-reload', () => { this.changed() })
    ctx.on('plugin-manager/changed', () => { this.changed() })
    ctx.effect(() => () => { this.lifetime.abort() }, 'connectors: server streams')
    ctx.inject(['mcpAccounts', 'configEditor'], (scope) => { this.showAccounts(scope) })
  }

  /**
   * Stream the MCP server rows: the rows of the profile's composition that load the MCP manager's server row plugin,
   * including rows that are switched off and rows that did not start. A list follows every successful reload of the
   * composition, every change the plugin manager reports, and every change made through this service.
   * @param signal - ends the stream.
   * @returns each list with the revision a change names, or that the profile has no configuration editor, plugin
   *   manager, credentials, or MCP manager to keep custom servers with.
   */
  @Remote({ mode: 'stream' })
  async* watchServers(signal: AbortSignal): AsyncIterable<CustomServersList> {
    for await (const _tick of this.ticks(signal)) yield await this.list()
  }

  /**
   * Save one server from the form. A new server becomes the row `mcp-server-<name>` of the profile patch, switched on;
   * an edit replaces the config of the row `id` names. The save writes the row, stores the secret values entered in
   * the form, then deletes the secrets the row stopped using; an edit that drops OAuth removes the grant first. The
   * first refused step stops the save, so a refused write stores nothing. A row that is switched on must run after the
   * write: when it does not start, the configuration editor restores the profile patch and the save is refused with
   * the row's failure, while a row that is switched off is only written. The manager starts a written row at once and
   * connects it again when a secret it references is stored after that. A save is refused when a reference under the
   * server's own prefix is used by another row, and it never deletes a reference another row still uses, whether that
   * row is on or off.
   * @param draft - the form's values, including newly entered secret values.
   * @param revision - the revision of the list the save was made on.
   * @param id - the row to edit; omitted for a new server.
   * @throws RemoteError `connectors/conflict` when the server rows changed after that revision, or
   *   `connectors/refused` for a draft the form would not save, a config the row plugin's schema rejects, or the first
   *   refused step.
   */
  @Remote
  saveServer(draft: ServerDraft, revision: string, id?: string): Promise<void> {
    return this.serial(async () => {
      const { name } = draft
      const change = await this.begin(name, revision)
      const row = id === undefined ? undefined : change.rows.find(other => other.view.id === id)
      if (id !== undefined && (row?.view.raw === undefined || row.view.name !== name)) {
        throw refused(name, 'the server row cannot be edited: it is gone, the form cannot read it, or the draft renames it')
      }
      await writeServer(change, draft, row, row?.view.raw)
    })
  }

  /**
   * Remove one server row the profile patch adds: remove an OAuth server's grant, delete the row with its overrides,
   * then delete the secrets it owned that no other row uses. The first refused step stops the removal. A row the form
   * cannot read is removed without its grant and secrets.
   * @param id - the row.
   * @param revision - the revision of the list the removal was made on.
   * @throws RemoteError `connectors/conflict` when the server rows changed after that revision, or
   *   `connectors/refused` for a row the profile patch does not add, or the first refused step.
   */
  @Remote
  removeServer(id: string, revision: string): Promise<void> {
    return this.serial(async () => {
      const change = await this.begin(id, revision)
      const row = rowOf(change, id)
      const { name, raw: previous } = row.view
      // Refused before any step, so a row that cannot be removed keeps its grant.
      if (row.view.inherited) throw refused(id, 'the profile patch does not add this server row; switch it off instead of removing it')
      if (previous?.oauth !== undefined) await dropGrant(change, row, id)
      await step(id, () => change.editor.remove(row.entry))
      const foreign = foreignRefs(change.rows.filter(other => other !== row))
      await release(change, id, previous === undefined ? [] : ownedRefs(name, previous).filter(ref => !foreign.has(ref)))
    })
  }

  /**
   * Switch one server row on or off through the plugin manager, which writes the switch to the profile patch and
   * reloads the composition. A row that does not start after it is switched on stays switched on and is listed as
   * failed.
   * @param id - the row.
   * @param enabled - whether the row runs.
   * @param revision - the revision of the list the switch was made on.
   * @throws RemoteError `connectors/conflict` when the server rows changed after that revision, or
   *   `connectors/refused` when the switch did not take effect: the row did not start, another patch decides the
   *   switch, or the composition applies it only after a restart.
   */
  @Remote
  setServerEnabled(id: string, enabled: boolean, revision: string): Promise<void> {
    return this.serial(async () => {
      const change = await this.begin(id, revision)
      const row = rowOf(change, id)
      const result = await step(id, () => change.plugins.setPluginEnabled(brandString<PluginEntryId>(row.entry.id), enabled))
      const refusal = switchRefusal(result)
      if (refusal !== undefined) throw refused(id, refusal)
    })
  }

  /**
   * List the MCP servers that the user-level Codex `config.toml` and the Claude Code `.claude.json` hold, the latter in
   * its user scope and in each project's local scope, with whether an import can write each. `CODEX_HOME` and
   * `CLAUDE_CONFIG_DIR`, as the process inherited them, locate the files as the two tools do. The scan writes nothing,
   * and header and environment values stay on the Host.
   * @returns the Codex file, then the Claude Code file, each absent, unreadable, or read with the servers it holds.
   * @throws RemoteError `connectors/refused` when the profile cannot keep custom servers, or the server rows or a
   *   credential reference cannot be read.
   */
  @Remote
  async scanImports(): Promise<readonly ImportSource[]> {
    const services = this.need('')
    const rows = await step('', () => readRows(services.editor))
    return (await this.scan({ ...services, rows })).sources
  }

  /**
   * Import previewed servers, each as a new row that is switched on. The files are read again, and an item is written
   * only while its digest is the one its preview gave it and no server row or manager server refuses it. Each item is
   * written as the form saves a new server: the row, then the literal credentials of the source entry as secrets. One
   * item's refusal does not stop the others. After the writes, each written remote server whose source entry names no
   * authentication is probed once; a server that answers that authorization is required takes OAuth, unless its row
   * changed after the import wrote it.
   * @param picks - the items, each with the digest its preview gave it.
   * @returns one outcome per pick, in the order of the picks.
   * @throws RemoteError `connectors/refused` when the profile cannot keep custom servers, or the server rows or a
   *   credential reference cannot be read.
   */
  @Remote
  async importServers(picks: readonly ImportPick[]): Promise<readonly ImportResult[]> {
    const services = this.need('')
    const writes = await this.serial(async () => {
      const rows = await step('', () => readRows(services.editor))
      const { found } = await this.scan({ ...services, rows })
      const writes: { readonly id: string; readonly written: Written }[] = []
      for (const pick of picks) writes.push({ id: pick.id, written: await write(services, found.get(pick.id), pick.digest) })
      return writes
    })
    return Promise.all(writes.map(async ({ id, written }) => ({ id, ...await this.settle(services, written) })))
  }

  private services(): Services | undefined {
    const editor = this.host.get('configEditor')
    const plugins = this.host.get('pluginManager')
    const credentials = this.host.get('credentials')
    const manager = this.host.get('mcpManager')
    if (editor === undefined || plugins === undefined || credentials === undefined || manager === undefined) return undefined
    return { editor, plugins, credentials, manager }
  }

  private async list(): Promise<CustomServersList> {
    const services = this.services()
    if (services === undefined) return { available: false }
    const rows = await readRows(services.editor)
    return { available: true, revision: revisionOf(rows), servers: rows.map(row => row.view) }
  }

  /** The services a change or an import works with; without one of them the request is refused before any step runs. */
  private need(server: string): Services {
    const services = this.services()
    if (services === undefined) {
      throw refused(server, 'custom MCP servers need the profile configuration editor, the plugin manager, credentials, and the MCP manager')
    }
    return services
  }

  /** Read the server rows for a change, refusing one whose revision is no longer current before any step runs. */
  private async begin(server: string, revision: string): Promise<Change> {
    const services = this.need(server)
    const rows = await step(server, () => readRows(services.editor))
    if (revisionOf(rows) !== revision) throw conflict(server)
    return { ...services, rows }
  }

  /** The value the process inherited for a variable. A `.env` file's value is not read, as the two tools read none. */
  private inherited(name: string): string | undefined {
    const environment = this.host.get('launchEnvironment')
    return environment === undefined ? process.env[name] : environment.getFrom(name, ['process'])?.value
  }

  /** Read both configuration files and decide, against the rows of `change`, what an import writes for each server. */
  private async scan(change: Change): Promise<{ readonly sources: readonly ImportSource[]; readonly found: ReadonlyMap<string, Found> }> {
    const files = importFiles(this.inherited('CODEX_HOME'), this.inherited('CLAUDE_CONFIG_DIR'), homedir())
    const readings = await Promise.all(files.map(async file => ({ file, reading: await readSource(file) })))
    const candidates = readings.flatMap(({ reading }) => reading.state === 'read' ? reading.servers : [])
    const directories = await directoriesAmong(candidates.flatMap(candidate => commandProject(candidate) ?? []))
    const found = new Map<string, Found>()
    const sources: ImportSource[] = []
    for (const { file, reading } of readings) {
      switch (reading.state) {
        case 'missing':
          sources.push({ ...file, state: 'missing' })
          break
        case 'unreadable': {
          const reason = reading.reason === 'access' ? messageOf(reading.error) : 'the text does not parse into the tables that hold servers'
          this.host.logger.warn('connectors: the import did not read %s: %s', file.path, reason)
          sources.push({ ...file, state: 'unreadable', reason: reading.reason })
          break
        }
        case 'read': {
          const servers: ImportItem[] = []
          for (const candidate of reading.servers) {
            const server = await this.itemOf(change, file.kind, candidate, directories)
            found.set(server.item.id, server)
            servers.push(server.item)
          }
          sources.push({ ...file, state: 'read', servers })
          break
        }
        /* v8 ignore next -- ImportReading.state is a closed union */
        default: assertNever(reading)
      }
    }
    return { sources, found }
  }

  /** Describe one found server for the preview: its id, its digest, and whether each reference it reads resolves now. */
  private async itemOf(
    change: Change, kind: ImportSourceKind, candidate: ImportCandidate, directories: ReadonlySet<string>,
  ): Promise<Found> {
    const { plan, blocked } = decide(change, candidate, directories)
    const { name, project, transport, target, keys, notes } = candidate
    const id = JSON.stringify([kind, project, name])
    const references: ImportReference[] = []
    for (const read of plan?.reads ?? []) {
      const { configured } = await step('', () => change.credentials.describe(brandString<CredentialRef>(read.name)))
      references.push({ ...read, configured })
    }
    const digest = createHmac('sha256', this.key).update(JSON.stringify([id, candidate, blocked])).digest('hex')
    return { item: { id, digest, name, project, transport, target, keys, blocked, notes, references }, plan }
  }

  /** Decide the outcome of one picked item after the row writes: probe a written server that names no authentication. */
  private async settle(services: Services, written: Written): Promise<ImportOutcome> {
    if ('outcome' in written) return written.outcome
    const { plan, missing } = written
    const { name } = plan.draft
    // The manager cannot connect a server whose entry reads a reference without a value, so such a server is not probed.
    if (missing.length > 0) return { status: 'missing-value', references: missing }
    if (plan.draft.auth === 'oauth') return { status: 'sign-in' }
    if (!plan.probe) return { status: 'imported' }
    try {
      const result = await services.manager.probe(name)
      if (result.ok) return { status: 'imported' }
      if (result.authorizationRequired === undefined) return { status: 'unconfirmed' }
    } catch (error) {
      this.host.logger.warn('connectors: imported server "%s" was not probed: %s', name, messageOf(error))
      return { status: 'unconfirmed' }
    }
    return this.serial(() => this.addOAuth(services, plan))
  }

  /** Add OAuth to a row the import wrote, as the form does for a server without authentication, unless the row changed. */
  private async addOAuth(services: Services, plan: ImportPlan): Promise<ImportOutcome> {
    const { name } = plan.draft
    try {
      const rows = await readRows(services.editor)
      const row = rows.find(other => other.view.id === `mcp-server-${name}`)
      if (row === undefined || !isDeepStrictEqual(row.config, plan.entry)) throw new Error('the server row changed after the import wrote it')
      const base = { ...plan.entry, oauth: { credentialKey: `mcp-client/${grantName(name)}` } }
      await writeServer({ ...services, rows }, { ...draftFromEntry(name, plan.entry), auth: 'oauth' }, row, base)
      return { status: 'sign-in' }
    } catch (error) {
      this.host.logger.warn('connectors: imported server "%s" requires authorization and did not take OAuth: %s', name, messageOf(error))
      return { status: 'sign-in-unavailable' }
    }
  }

  /**
   * Run one change after every earlier one, so each reads the rows the one before it left, and wake the streams when
   * it settles: a refused write can leave rows inactive, which no event reports.
   */
  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.tail.then(run).finally(() => { this.changed() })
    this.tail = next.then(() => undefined, () => undefined)
    return next
  }

  /** Wake every stream of this service. */
  private changed(): void {
    for (const notify of this.watchers) notify()
  }

  /** Yield once at subscription, then once after each wake; wakes that arrive before the consumer returns make one tick. */
  private async* ticks(signal: AbortSignal): AsyncGenerator<void> {
    const ended = AbortSignal.any([signal, this.lifetime.signal])
    let next = Promise.withResolvers<void>()
    const notify = (): void => { next.resolve() }
    this.watchers.add(notify)
    ended.addEventListener('abort', notify, { once: true })
    try {
      while (!ended.aborted) {
        yield
        await next.promise
        next = Promise.withResolvers<void>()
      }
    } finally {
      this.watchers.delete(notify)
      ended.removeEventListener('abort', notify)
    }
  }

  /**
   * Register the account of each OAuth server row that is on with `scope.mcpAccounts`, following the rows
   * `scope.configEditor` lists, until the scope ends. A server whose account a connector already registered keeps that
   * account.
   */
  private showAccounts(scope: Context): void {
    scope.effect(() => {
      const ending = new AbortController()
      const shown = new Map<string, () => void>()
      const following = this.followAccounts(scope, shown, ending.signal)
      return async () => {
        ending.abort()
        await following
        for (const withdraw of shown.values()) withdraw()
      }
    }, 'connectors: server row accounts')
  }

  private async followAccounts(scope: Context, shown: Map<string, () => void>, signal: AbortSignal): Promise<void> {
    for await (const _tick of this.ticks(signal)) {
      let rows: readonly ServerRow[]
      try {
        rows = await readRows(scope.configEditor)
      } catch (error) {
        scope.logger.warn('connectors: server row accounts were not read: %s', messageOf(error))
        continue
      }
      // The scope ended during the read, so its account service takes no registration.
      if (signal.aborted) return
      const oauth = new Set(rows.filter(row => row.view.state === 'on' && row.view.raw?.oauth !== undefined).map(row => row.view.name))
      for (const [name, withdraw] of shown) {
        if (oauth.has(name)) continue
        withdraw()
        shown.delete(name)
      }
      for (const name of oauth) {
        if (shown.has(name)) continue
        try {
          shown.set(name, scope.mcpAccounts.register({ server: name, copy: serverCopy(name) }))
        } catch (error) {
          scope.logger.warn('connectors: server row "%s" shows no account: %s', name, messageOf(error))
        }
      }
    }
  }
}

/** Run one step of a change; its refusal stops the change. */
async function step<T>(server: string, run: () => T | Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (error) {
    throw refused(server, messageOf(error), error)
  }
}

/**
 * Write one server: the row, then the secret values the draft carries, then the removal of the secrets the row stopped
 * using. An edit that drops OAuth removes the grant first. The first refused step stops the write.
 * @param change - the services and the rows the write was decided on.
 * @param draft - the values to write.
 * @param row - the row to edit, or undefined to add the row `mcp-server-<name>`.
 * @param base - the entry whose fields outside the draft the written entry keeps, if any.
 */
async function writeServer(change: Change, draft: ServerDraft, row: ServerRow | undefined, base: RowConfig | undefined): Promise<void> {
  const { name } = draft
  const previous = row?.view.raw
  const others = change.rows.filter(other => other !== row)
  const problems = validateDraft(draft, others.map(other => other.view.name), base)
  if (problems.length > 0) throw refused(name, `the server cannot be saved: ${problems.join(', ')}`)
  // A draft keeps a stored secret only by a reference its entry already uses, so it cannot reach another secret.
  const used = new Set(previous === undefined ? [] : entryRefs(previous))
  const named = [...draft.headers, ...draft.env].map(item => item.ref).concat(draft.tokenRef)
  if (named.some(ref => ref !== undefined && !used.has(ref))) throw refused(name, 'the server names a credential reference its entry does not use')
  const { entry, secrets } = entryFromDraft(draft, base)
  const foreign = foreignRefs(others)
  const shared = ownedRefs(name, entry).find(ref => foreign.has(ref))
  if (shared !== undefined) throw refused(name, `the server would share the credential reference ${shared} with another server`)
  // A row that is off is written without starting, so the row plugin's schema is checked here.
  await step(name, () => { z.resolve(entry, ServerRowConfig, {}) })
  if (row !== undefined && previous?.oauth !== undefined && entry.oauth === undefined) await dropGrant(change, row, name)
  if (row === undefined) await step(name, () => change.editor.insert({ id: `mcp-server-${name}`, name: SERVER_ROW, config: entry }))
  else await replace(change, row, entry)
  for (const secret of secrets) await step(name, () => change.credentials.set(brandString<CredentialRef>(secret.ref), secret.value))
  const kept = new Set(ownedRefs(name, entry))
  const dropped = previous === undefined ? [] : ownedRefs(name, previous).filter(ref => !kept.has(ref) && !foreign.has(ref))
  await release(change, name, dropped)
}

/**
 * Write the row and the secrets of one picked import item.
 * @param services - the services the write works with.
 * @param found - the item as the files hold it now, or undefined when they hold none under the picked id.
 * @param digest - the digest the pick repeats from its preview.
 * @returns `skipped` when the item is gone, differs from its preview, or cannot be imported, `failed` with the first
 *   refused step, otherwise the plan that was written with the references that resolve to no value.
 */
async function write(services: Services, found: Found | undefined, digest: string): Promise<Written> {
  const plan = found?.plan
  if (plan === undefined || found?.item.digest !== digest) return { outcome: { status: 'skipped' } }
  try {
    // An earlier pick of the same request can have written a row that refuses this one.
    const change = { ...services, rows: await readRows(services.editor) }
    if (refusalOf(change, plan.draft.name, plan.entry) !== undefined) return { outcome: { status: 'skipped' } }
    await writeServer(change, plan.draft, undefined, plan.raw)
  } catch (error) {
    return { outcome: { status: 'failed', message: messageOf(error) } }
  }
  return { plan, missing: found.item.references.filter(reference => !reference.configured).map(reference => reference.name) }
}

/** The listed row a removal or a switch names. */
function rowOf(change: Change, id: string): ServerRow {
  const row = change.rows.find(other => other.view.id === id)
  if (row === undefined) throw refused(id, 'the server row is gone')
  return row
}

/** Replace one row's config; a row whose config changed after the revision check is a conflict. */
async function replace(change: Change, row: ServerRow, entry: RowConfig): Promise<void> {
  const seen = { stale: false }
  try {
    await change.editor.editRow(row.entry, (current) => {
      // Another writer can change the row between the revision check and the profile lock.
      seen.stale = !isDeepStrictEqual(current, row.config)
      if (seen.stale) throw new Error('the server row changed')
      return entry
    })
  } catch (error) {
    throw seen.stale ? conflict(row.view.name, error) : refused(row.view.name, messageOf(error), error)
  }
}

/** The OAuth grant record a row's config names, or undefined when it names none the credentials service could hold. */
function grantKey(config: RowConfig | undefined): CredentialKey | undefined {
  const key = record(config?.oauth)?.credentialKey
  if (typeof key !== 'string') return undefined
  const slash = key.indexOf('/')
  if (slash < 0) return undefined
  try {
    return credentialKey(key.slice(0, slash), key.slice(slash + 1))
  } catch (_error) {
    // The manager refuses a malformed key at registration, so no grant is stored under it.
    return undefined
  }
}

/**
 * Remove the OAuth grant of a row that stops using it. The manager signs out a server that is on, which closes its
 * connections first. For a row that is off or did not start, the record its config names is deleted from the
 * credentials store, unless another server row names the same record or the name of a server the manager holds forms
 * its key: a connector registers its server without a row and keeps its grant under `mcp-client/<server name>`.
 */
async function dropGrant(change: Change, row: ServerRow, server: string): Promise<void> {
  if (row.view.state === 'on') {
    await step(server, () => change.manager.signOut(row.view.name))
    return
  }
  const key = grantKey(row.config)
  if (key === undefined) return
  const shared = change.rows.some(other => other !== row && grantKey(other.config) === key)
    || change.manager.list().some(listed => listed.configured && `mcp-client/${listed.name}` === key)
  if (!shared) await step(server, () => change.credentials.deleteRecord(key))
}

/**
 * The credential references the other rows' configs use, whether or not the form can read those rows: a save never
 * takes one over, and a removal never deletes one.
 */
function foreignRefs(others: readonly ServerRow[]): Set<string> {
  return new Set(others.flatMap(other => other.config === undefined ? [] : entryRefs(other.config)))
}

/** Delete the secrets no row references any more; the first refusal stops. */
async function release(change: Change, server: string, refs: readonly string[]): Promise<void> {
  for (const ref of refs) await step(server, () => change.credentials.unset(brandString<CredentialRef>(ref)))
}

/**
 * Why the server rows and the manager's servers refuse an imported server: another server holds its name or a name with
 * the same credential reference prefix, the row plugin's schema rejects its config, or it would share a credential
 * reference under its own prefix or read one under another row's prefix.
 */
function refusalOf(change: Change, name: string, entry: RowConfig): ImportBlock | undefined {
  const prefix = credentialRef(name, '')
  const registered = change.manager.list().filter(listed => listed.configured).map(listed => listed.name)
  const holder = [...change.rows.map(row => row.view.name), ...registered].find(other => credentialRef(other, '') === prefix)
  if (holder !== undefined) return { kind: 'name-taken', detail: holder }
  try {
    z.resolve(entry, ServerRowConfig, {})
  } catch (_error) {
    // The schema's message can quote a value of the entry, so the refusal carries none.
    return { kind: 'schema' }
  }
  const foreign = foreignRefs(change.rows)
  const owned = new Set(change.rows.flatMap(row => row.config === undefined ? [] : ownedRefs(row.view.name, row.config)))
  const shared = ownedRefs(name, entry).find(ref => foreign.has(ref)) ?? entryRefs(entry).find(ref => owned.has(ref))
  return shared === undefined ? undefined : { kind: 'foreign-ref', detail: shared }
}

/** The project directory a Claude Code local-scope command runs in; undefined for any other found server. */
function commandProject(candidate: ImportCandidate): string | undefined {
  return 'draft' in candidate && candidate.draft.transport === 'stdio' ? candidate.project : undefined
}

/**
 * Decide what an import writes for one found server.
 * @param change - the services and the rows the decision is made on.
 * @param candidate - the found server.
 * @param directories - the project directories that exist.
 * @returns the plan, or why the server cannot be imported.
 */
function decide(
  change: Change, candidate: ImportCandidate, directories: ReadonlySet<string>,
): { readonly plan?: ImportPlan | undefined; readonly blocked?: ImportBlock | undefined } {
  if ('blocked' in candidate) return { blocked: candidate.blocked }
  const { draft, raw, probe } = candidate
  const { entry, secrets } = entryFromDraft(draft, raw)
  const refusal = refusalOf(change, draft.name, entry)
  if (refusal !== undefined) return { blocked: refusal }
  const project = commandProject(candidate)
  if (project !== undefined && !directories.has(project)) return { blocked: { kind: 'directory' } }
  const stored = new Set(secrets.map(secret => secret.ref))
  // The server form shows a secret field for a value that is one reference, and for the token of a bearer header.
  const form = draftFromEntry(draft.name, entry)
  const fields = new Set([...form.headers, ...form.env].map(row => row.ref).concat(form.tokenRef))
  const reads = entryRefs(entry).filter(ref => !stored.has(ref)).map(name => ({ name, fillable: fields.has(name) }))
  return { plan: { draft, raw, entry, reads, probe } }
}

/** Why a switch did not take effect, or undefined when it did. */
function switchRefusal(result: ChangeResult): string | undefined {
  switch (result.application) {
    case 'applied': return undefined
    case 'restart-required': return 'the switch is saved and takes effect after DSH restarts'
    case 'overridden': return 'a home patch or command-line overlay decides whether this server is on'
    case 'failed':
    case 'cancelled': return result.error?.diagnostic ?? result.error?.code ?? 'the plugin manager did not apply the switch'
    /* v8 ignore next -- ChangeResult.application is a closed union */
    default: return assertNever(result.application)
  }
}

export default Connectors
