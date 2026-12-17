import { sanitizeInstallInput } from './sanitize-install-input.ts'
/**
 * The plugin manager's state: the Host's bundles joined with its plugin
 * entries, the action in flight, the install run, and the confirmation an
 * uninstall waits on. Every fact comes from the Host — the store re-reads
 * after each action and after every `plugin-manager/changed` event, so a
 * change made on another surface shows here without a manual refresh.
 */
import type {} from '@deepseek-ai/dsh-client-product-analytics/client'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {
  BundleInfo,
  ChangeResult,
  ManagementError,
  PluginEntryId,
  PluginInfo,
  PluginInspectProblem,
  PluginInstallFailureKind,
  PluginInstallLogChunk,
  PluginInstallProgress,
  PluginInstallRequestId,
  PluginRegistries,
  PluginSpecInspection,
  PluginUpdateProgress,
  PluginUpdateResult,
  PluginUpdateStep,
  PluginVersion,
  PluginVersionList,
  ReadOnlyReason,
  Registry,
  RestartReason,
} from '@deepseek-ai/dsh-api-remotes/client'
import { normalizeRegistry, NPMMIRROR_REGISTRY, OFFICIAL_NPM_REGISTRY, REGISTRY_URL } from '@deepseek-ai/dsh-plugin-manager/registry'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { LocalizedText, PluginLocalizedMeta } from '@deepseek-ai/dsh-package-manifest'
import type { SettingsDescribeFace, ConfigForms } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { ConfigLedger } from './config-ledger.ts'
import type { PluginTabInstall, PluginTabUpdate } from './slot-contract.ts'
import type { PluginTab } from './tab-ledger.ts'
import { shortName } from './presentation.ts'
import { BundleDetailController, type BundleDetailsState } from './detail-store.ts'
import type { LocaleSnapshot } from '@deepseek-ai/dsh-client-locale/client'

/**
 * Read whether a bundle has a pending management action.
 * @param state Current manager snapshot.
 * @param packageName Bundle whose controls and observers must wait.
 * @returns Whether the bundle's management operation is still pending.
 */
export function bundleBusy(state: PluginManagerState, packageName: string): boolean {
  return state.busy.includes(packageName) || state.update?.packageName === packageName
    || (state.install.subject?.name === packageName && (isInstallPending(state.install.phase) || state.install.phase === 'checking'))
}

/** The action a failed notice names. */
export type FailedAction = 'enable' | 'disable' | 'uninstall' | 'rowEnable' | 'rowDisable'

/** What the last action left to say, shown as a toast; `seq` tells one showing from the next. */
export type ManagerNotice =
  | { readonly kind: 'restart'; readonly packageName: string; readonly reason: RestartReason | undefined; readonly seq: number }
  | { readonly kind: 'overridden'; readonly packageName: string; readonly seq: number }
  | { readonly kind: 'cancelled'; readonly seq: number }
  | { readonly kind: 'refresh-failed'; readonly seq: number }
  | { readonly kind: 'install'; readonly outcome: 'done' | 'failed' | 'unconfirmed' | 'applying' | 'unknown'; readonly seq: number }
  | {
    readonly kind: 'failed'
    /** What was being done when it failed. */
    readonly action: FailedAction
    /** The Host's refusal, when the Host refused; absent when the transport failed. */
    readonly error?: ManagementError
    /** The Host's diagnostic or the transport's words, shown verbatim; empty when the code says it all. */
    readonly reason: string
    readonly packageName?: string
    readonly seq: number
  }

/** One row a bundle contributes, as the page lists it: the patch's declaration joined with its live entry. */
export interface PackageRow {
  /** The Loader entry carrying the row while the bundle is on; absent for a row of a bundle that is off. */
  readonly entryId?: PluginEntryId
  /** The row id as the bundle declares it. */
  readonly rowId: string
  /** The module the row names. */
  readonly moduleName: string
  /** Local package display text and metadata diagnostics supplied by the Host. */
  readonly meta?: PluginLocalizedMeta
  /** Whether the entry runs; false for a row without a live entry. */
  readonly enabled: boolean
  /** The entry's fiber phase, null without a live fiber. */
  readonly phase: PluginInfo['fiberPhase']
  /** Current startup failure projected by the Host inventory. */
  readonly diagnostic?: string
  /** Why the Host refuses to switch the row, when it does. */
  readonly readOnlyReason?: ReadOnlyReason
}

/** One bundle as the page shows it: the Host's bundle joined with the entries its rows run as. */
export interface PackageView {
  readonly name: string
  /** Official catalog identity is independent of installation and selection. */
  readonly official: boolean
  /** Readable package location, separately from the profile dependency declaration. */
  readonly availability: BundleInfo['availability']
  /** Host-derived exact version offered for installation or an explicit update. */
  readonly installTarget?: NonNullable<BundleInfo['installTarget']>
  readonly version?: string
  readonly description?: string
  /** Local package display text and metadata diagnostics supplied by the Host. */
  readonly meta?: PluginLocalizedMeta
  /** Whether the profile declares this dependency; availability separately describes its readable files. */
  readonly installed: boolean
  /** Default GUI visibility after package and Host checks; selected or profile-installed bundles remain manageable. */
  readonly listedByDefault?: boolean
  /** Present for a profile dependency the installation does not also supply: the spec `pnpm add` accepts. */
  readonly source?: string
  /** Whether the installation ships the bundle for the person to switch on: official, off until selected, never removable. */
  readonly optional: boolean
  /** Whether the Host removes the bundle: a profile dependency, or a selection that neither the profile nor the installation holds. */
  readonly removable: boolean
  /** How the Host updates the bundle: `registry` lists and installs newer registry versions; `git` installs a Git spec a tab names. */
  readonly update?: BundleInfo['update']
  /** Whether the bundle is in the profile's layer list. */
  readonly enabled: boolean
  /** Why the Host refuses to switch the bundle off or remove it, when it does. */
  readonly readOnlyReason?: ReadOnlyReason
  /** Why the Host cannot read or enable the bundle. */
  readonly error?: ManagementError
  readonly rows: readonly PackageRow[]
}

/** The typed spec as the Host read it, on the installing, installed, and failed screens. */
export type InstallSubject = Extract<PluginSpecInspection, { status: 'accepted' }> & {
  readonly spec: string
  /** The installation already provides this bundle; only explicit enablement remains. */
  readonly bundled?: true
  /** Explicit selection for a catalog toggle or update; typed installation offers enablement afterward. */
  readonly selection?: boolean
  /** Save an exact dependency version through the generic installer. */
  readonly saveExact?: boolean
}

/** The registry the person picked for an install: one the Host offers, or a typed URL. */
export type RegistryChoice =
  | { readonly kind: 'offered'; readonly registry: Registry }
  | { readonly kind: 'custom'; readonly url: string }

/** The choice shown until the Host has said which registry it asks first: the one pnpm's own configuration names. */
const OFFICIAL_REGISTRY: RegistryChoice = { kind: 'offered', registry: null }

/** Hold the manual-refresh spinner at least this long so a fast read does not flash it. */
const REFRESH_SPINNER_MIN_MS = 400

/**
 * The registry a choice asks, as the Host's install plan compares registries: pnpm's own configuration stands for
 * the URL it names, once the Host has read it.
 * @param registry - the registry, null for the one pnpm's own configuration names.
 * @param resolved - the URL pnpm's own configuration names, null while the Host could not read it.
 * @returns the comparison key; a registry that does not parse compares as written.
 */
export function registryKey(registry: Registry, resolved: string | null): string {
  const url = registry ?? resolved
  if (url === null) return ''
  try {
    return normalizeRegistry(url)
  } catch {
    // The Host validated its own registries; a remembered one that no longer parses compares as written.
    return url
  }
}

/**
 * The registries the dialog offers: the Host's first, its fallbacks, and pnpm's own, each once. pnpm's own
 * configuration stands for the registry it names, so it never repeats a registry the Host already offers.
 * @param registries - what the Host configured, or null while unread.
 * @returns the registries in the order the dialog lists them.
 */
export function offeredRegistries(registries: PluginRegistries | null): Registry[] {
  const offered: Registry[] = []
  const keys: string[] = []
  for (const registry of [...registries === null ? [] : [registries.registry, ...registries.fallbackRegistries], null]) {
    const key = registryKey(registry, registries?.resolved ?? null)
    if (keys.includes(key)) continue
    offered.push(registry)
    keys.push(key)
  }
  return offered
}

/** Why the typed spec was refused before anything installed. */
export interface InstallInputError {
  /** The Host's refusal, or `shipped` for a listed bundle the installation supplies. */
  readonly problem: PluginInspectProblem | 'shipped'
  readonly reason: string
  /** The registries the check asked, in order, when the refusal came from asking them. */
  readonly registries?: readonly Registry[]
}

/** One pnpm run of an install, as the dialog's terminal draws it. */
export interface InstallRun {
  readonly jobId: string
  /** The command line the Host ran, space-joined. */
  readonly command: string
  /** The directory the Host ran pnpm in: the profile directory. */
  readonly cwd: string
  /** stdout and stderr interleaved as they arrived, pnpm's colour escapes included. */
  readonly output: string
  /** pnpm's exit code once the run settled, null when it ended by a signal or never started; absent while it runs. */
  readonly exitCode?: number | null
}

/**
 * Installation input, Host progress, and the final outcome. `unconfirmed` keeps
 * an unresolved request pending; `unknown` releases it after the Host reports
 * no active request and its original reply is lost. Neither means cancellation.
 * Closing any pending phase preserves its request and output for reopening.
 * Confirmed cancellation and returning from an outcome keep the spec for editing.
 */
export interface InstallState {
  readonly open: boolean
  /** The package spec as typed. */
  readonly spec: string
  /** The spec form was reopened after switching away from a failed GitHub address. */
  readonly mirrorRecovery?: boolean
  /**
   * The spec came from a confirmed entry of another tab, with that entry's name and version: the dialog shows no spec
   * form, only its check and outcome.
   */
  readonly confirmed?: { readonly title: string; readonly version: string }
  /** The registries the Host configured, read when the dialog opens; null until the Host answered. */
  readonly registries: PluginRegistries | null
  /** The registry this install asks first: the one last used, else the Host's first. */
  readonly registry: RegistryChoice
  /** Whether the registry options are unfolded under the spec. */
  readonly registryOpen: boolean
  /** Whether the typed registry was refused for not being an http(s) URL. */
  readonly registryError: boolean
  /** The registries the Host asked for this install, in order, and how many it may ask; null before the run. */
  readonly attempts: { readonly registries: readonly Registry[]; readonly total: number } | null
  readonly phase: 'idle' | 'checking' | 'starting' | 'running' | 'cancelling' | 'applying' | 'unconfirmed' | 'unknown' | 'done' | 'failed'
  /** Identifies this dialog's installation, including log and cancellation messages. */
  readonly requestId?: PluginInstallRequestId
  /** Why the spec was refused before installing; shown under the field. */
  readonly inputError: InstallInputError | null
  /** What the spec names, once the Host has read it. */
  readonly subject: InstallSubject | null
  /** The pnpm runs of the open install, in the order they started. */
  readonly runs: readonly InstallRun[]
  /** Whether the run's command and output are unfolded, including after reopening. */
  readonly detailsOpen: boolean
  /**
   * The complete Host log file of the run that settled the dialog, which the details point
   * to for diagnostics the captured terminal output does not carry; null until a run settles.
   */
  readonly logPath: string | null
  /** The bundle ready for enablement, from an install run or the installation; catalog operations carry their selection. */
  readonly installed: string | null
  /** The available bundle's manifest version; null when undeclared. */
  readonly installedVersion: string | null
  /** Whether the finished run's bundle waits for the next start to load. */
  readonly restartRequired: boolean
  /** Why it waits, when the Host says. */
  readonly restartReason?: RestartReason
  /**
   * The run's failure, once one settled the dialog: the Host's refusal as
   * `error` with its diagnostic as `reason`, or the transport's words alone;
   * `kind` classifies a pnpm failure, and `pendingBuilds` names the packages
   * whose install scripts pnpm left undecided, offered for approval.
   * `uncertainty` distinguishes a lost installation reply, an unconfirmed
   * cancellation, and a cancellation awaiting the Host's acceptance of the run.
   */
  readonly failure: {
    readonly reason: string
    /** The Host's refusal, when the Host refused. */
    readonly error?: ManagementError
    readonly kind?: PluginInstallFailureKind
    /** The step the failed change reached; `enable` means the installation finished and applying the bundle failed. */
    readonly stage?: ChangeResult['stage']
    /** Whether the failed change also asked to enable the installed bundle; an enable-stage sentence needs both. */
    readonly enabled?: boolean
    /** What the last failed run could not reach, as the Host attributed it: the registry, or the spec's own host. */
    readonly failedAt?: 'registry' | 'spec-host'
    readonly pendingBuilds?: readonly string[]
    readonly uncertainty?: 'result' | 'cancellation' | 'acceptance'
  } | null
  /** The packages whose install scripts the finished run was allowed to execute, saved for this profile. */
  readonly approvedBuilds: readonly string[]
  /** Enabling the newly installed bundle from the installed screen is crossing the wire. */
  readonly enabling: boolean
}

/**
 * Whether an installation is still owned by the Host.
 * @param phase - the dialog's current installation phase.
 * @returns true while a Host result or a check for an active request is outstanding.
 */
export function isInstallPending(phase: InstallState['phase']): boolean {
  return phase === 'starting' || phase === 'running' || phase === 'cancelling' || phase === 'applying' || phase === 'unconfirmed'
}

/**
 * Offer the configured mainland mirror after a confirmed GitHub connection failure.
 * @param install - the installation and the Host's failure attribution.
 * @returns the offered entry that asks npmmirror, null when that entry is pnpm's own configuration, or undefined when
 * this recovery does not apply; test for undefined, because null is a valid entry.
 */
export function githubRecoveryRegistry(install: InstallState): Registry | undefined {
  // The mirror recovery reopens the spec form, which a confirmed spec does not have.
  if (install.confirmed !== undefined || install.phase !== 'failed' || install.failure?.failedAt !== 'spec-host'
    || (install.failure.kind !== 'network' && install.failure.kind !== 'timeout')) return undefined
  const host = install.subject?.host?.toLowerCase().split(':')[0]
  if (host !== 'github.com' && !host?.endsWith('.github.com')) return undefined
  const resolved = install.registries?.resolved ?? null
  return offeredRegistries(install.registries).find(registry => registryKey(registry, resolved) === NPMMIRROR_REGISTRY)
}

/**
 * Whether the install already asks npmmirror first, so switching to the offered mirror would not change the registry.
 * @param install - the installation and its registry choice.
 * @returns true when the chosen registry, offered or typed, compares as npmmirror.
 */
export function asksMirror(install: InstallState): boolean {
  const choice = install.registry
  return registryKey(choice.kind === 'custom' ? choice.url.trim() : choice.registry, install.registries?.resolved ?? null) === NPMMIRROR_REGISTRY
}

/** A destructive action waiting for the user's confirmation: a package's uninstall. */
export interface ConfirmState {
  readonly action: 'uninstall'
  readonly packageName: string
}

/** One package's version check: in flight, or the Host's answer and when it arrived. */
export type VersionCheck =
  | { readonly phase: 'checking' }
  | { readonly phase: 'done'; readonly list: PluginVersionList; readonly checkedAt: number }

/**
 * The version an update offers first: the newest one that declares a bundle, accepts the running DSH version, and is
 * neither deprecated nor a prerelease.
 * @param list - the Host's version list.
 * @returns the version, or undefined when none qualifies or the list was refused.
 */
export function updateCandidate(list: PluginVersionList): PluginVersion | undefined {
  if (list.status !== 'listed') return undefined
  return list.versions.find(version => installable(version) && version.deprecated === undefined && !version.prerelease)
}

/**
 * Whether the Host can install a listed version in place of the installed one.
 * @param version - one listed version.
 * @returns true when it declares a bundle and accepts the running DSH version.
 */
export function installable(version: PluginVersion): boolean {
  return version.bundle && version.incompatible === undefined
}

/**
 * Where an update's target comes from: the registry that listed it, which the Host checks and installs it from, or
 * the pinned Git spec a Discover entry names.
 */
export type UpdateSource =
  | { readonly kind: 'registry'; readonly registry: Registry }
  | { readonly kind: 'git'; readonly spec: string }

/** One update from its confirmation to its outcome. */
export interface UpdateState {
  readonly packageName: string
  readonly from: string
  readonly to: string
  readonly source: UpdateSource
  readonly phase: 'confirm' | 'running' | 'done'
  /** The steps the Host announced, in order; the last one runs while the update does. */
  readonly steps: readonly PluginUpdateStep[]
  readonly requestId?: PluginInstallRequestId
  /** The Host's answer, once it settled. */
  readonly result: PluginUpdateResult | null
  /** The transport's words when the answer was lost; the Host may still have finished the update. */
  readonly lost?: string
  /** Whether the failed installation's pnpm output is unfolded. */
  readonly outputOpen: boolean
}

/**
 * The build scripts a finished update can be retried with: the pending names of a failed target installation, while the
 * installed version stayed or was installed again. A package the update left uninstalled is not updated again.
 * @param update - the update.
 * @returns The pending names, empty when no retry is offered.
 */
export function pendingUpdateBuilds(update: UpdateState): readonly string[] {
  const result = update.phase === 'done' ? update.result : null
  if (result?.step !== 'install' || !failedChange(result.result) || (result.restore !== undefined && failedChange(result.restore))) return []
  return result.result.pendingBuilds ?? []
}

/**
 * Whether a change result left its operation undone.
 * @param change - a step's result.
 * @returns Whether the step failed or was cancelled.
 */
export function failedChange(change: PluginUpdateResult['result']): boolean {
  return change.application === 'failed' || change.application === 'cancelled'
}

/** What the tab renders. */
export interface PluginManagerState {
  /** `unavailable` when the Host runs without a managed profile; `error` keeps the last packages. */
  readonly status: 'idle' | 'loading' | 'ready' | 'error' | 'unavailable'
  /**
   * Manual refresh feedback: `refreshing` until reads settle and the 400 ms minimum elapses;
   * `failed` after a failed refresh without cached inventory; otherwise `idle`, including
   * cached refresh failures reported by toast. Background reads do not start the spinner.
   */
  readonly refreshStatus: 'idle' | 'refreshing' | 'failed'
  /**
   * What a manual refresh is waiting for: its reads, then the version check of the `current`th of `total` registry
   * packages; `null` outside a manual refresh and once its reads and checks settled.
   */
  readonly refreshProgress:
    | { readonly phase: 'loading' }
    | { readonly phase: 'checking'; readonly current: number; readonly total: number }
    | null
  readonly packages: readonly PackageView[]
  /** Package names and row keys with an action crossing the wire. */
  readonly busy: readonly string[]
  readonly notice: ManagerNotice | null
  readonly install: InstallState
  readonly confirm: ConfirmState | null
  /** The package the list scrolls to and marks, once an install enabled it. */
  readonly highlight: string | null
  /** Version checks by package name; a package never checked has no entry. */
  readonly versions: Readonly<Record<string, VersionCheck>>
  readonly update: UpdateState | null
}

/** The registration-side face the tab's slot entry injects. */
export interface PluginManagerFace {
  /** Resolve local package text in the current Client locale at render time. */
  resolveText: (text: LocalizedText) => string
  /** Resolve a configuration form by the Host entry id. */
  configForm: ConfigForms['get']
  hooks: {
    /** Shared accepted configuration values. */
    configurations: SettingsDescribeFace
    /** Tab snapshot bound by the renderer as usePluginManager. */
    pluginManager: SnapshotStore<PluginManagerState>
    /** The plugins carrying configuration, bound by the renderer as useConfigLedger. */
    configLedger: HostObservable<ConfigLedger>
    /** Tabs other plugins contribute, bound by the renderer as usePluginTabs. */
    pluginTabs: HostObservable<readonly PluginTab[]>
    /** Bundle detail reads, bound by the renderer as useBundleDetails. */
    bundleDetails: SnapshotStore<BundleDetailsState>
    /** The active locale, bound as useLocale, for the language detail documents are read in. */
    locale: HostObservable<LocaleSnapshot>
  }
  /** Read a bundle's detail document unless the read already ran or runs. */
  loadDetail: BundleDetailController['load']
  /** Read a bundle's detail document again. */
  retryDetail: BundleDetailController['retry']
  /** The URL of an image beside a bundle's detail document, or undefined for a destination the page loads as written. */
  detailImage: BundleDetailController['image']
  /** Read the Host once the tab first renders. */
  ensure: () => void
  /** Read the Host again, then check every registry package for newer versions. */
  refresh: () => void
  openInstall: () => void
  /**
   * Open the install dialog with a version the person confirmed elsewhere, such as a Discover entry, and start
   * checking it; the dialog shows no spec form. A hidden installation reopens instead. The registry is asked first for
   * this dialog only and never remembered.
   * @param target - the exact spec, optional registry, and the name and version the dialog shows.
   */
  installFrom: (target: PluginTabInstall) => void
  /** Hide immediately, abort a check, or request cancellation while retaining the Host-owned installation. */
  closeInstall: () => void
  editInstallSpec: (text: string) => void
  /** Check the spec with the Host, then install it; from the failed screen, run it again. */
  runInstall: () => void
  /** Fold or unfold the registry options under the spec. */
  toggleRegistryOptions: () => void
  /** Pick the registry the install asks first, or type one. */
  chooseRegistry: (choice: RegistryChoice) => void
  /** From the failed screen: back to the spec with the registry options unfolded. */
  changeRegistry: () => void
  /** Return from a GitHub connection failure to an empty spec asking the offered mainland mirror, keeping a choice that asks it. */
  useGithubMirror: () => void
  /** Allow the install scripts the failed run left pending, saved for this profile, and run the same spec again. */
  approveBuildsAndRetry: () => void
  /** Leave the check or the failed screen for the spec, or ask the Host to stop the run and wait for its cleanup. */
  cancelInstall: () => void
  /** Ask the Host for the result of an installation whose original reply was lost. */
  reconcileInstall: () => void
  toggleInstallDetails: () => void
  /** Enable the bundle the finished install added, then close the dialog and mark it in the list. */
  enableInstalled: () => void
  /** Drop the list mark once it has been shown. */
  clearHighlight: () => void
  /** Put a bundle into, or take it out of, the profile's layer list. */
  setEnabled: (packageName: string, enabled: boolean) => void
  /** Remove an installed package and install the host's catalog version, selected as the package was. */
  update: (packageName: string) => void
  /** Ask before removing a package from the profile. */
  uninstall: (packageName: string) => void
  confirm: () => void
  cancelConfirm: () => void
  /** Switch one of a bundle's rows on or off in the profile's user layer. */
  setRowEnabled: (entryId: PluginEntryId, enabled: boolean) => void
  dismissNotice: () => void
  /** Ask the Host for a registry package's newer versions, again when asked again. */
  checkVersions: (packageName: string) => void
  /** Check a package's versions once: a package already checked or being checked is left as it is. */
  ensureVersions: (packageName: string) => void
  /** Ask before replacing a package's installed version with a listed newer one. */
  openUpdate: (packageName: string, version: string) => void
  /**
   * Ask before replacing a Git copy with a newer Git version another tab names, such as a Discover entry, from the
   * version the list holds; ignored unless the list holds the package as a Git copy, and while an update runs.
   * @param target - the package, the target version, and its Git spec.
   */
  openGitUpdate: (target: PluginTabUpdate) => void
  /** Start the confirmed update. */
  runUpdate: () => void
  /** Allow the build scripts the failed update's target installation left pending and run the same update again. */
  approveUpdateBuildsAndRetry: () => void
  /** Leave the confirmation or the outcome; a running update keeps its dialog. */
  closeUpdate: () => void
  /** Fold or unfold a failed installation's pnpm output. */
  toggleUpdateOutput: () => void
}

/** A Remote answer as the generated client returns it. */
type Answer<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: { readonly code: string; readonly message: string; readonly details?: unknown } }

/** A refused answer or a change the Host could not apply, carrying what it said and, for a refusal, the Host's error. */
class RemoteAnswerError extends Error {
  constructor(readonly reason: string, readonly error?: ManagementError) {
    super(reason)
    this.name = 'RemoteAnswerError'
  }
}

/** The dialog's reading of a failed change: the Host's code and diagnostic, the step it reached, and the run's classified failure. */
function failureOf(
  error: ManagementError | undefined, kind: PluginInstallFailureKind | undefined, pendingBuilds: readonly string[] | undefined,
  failedAt: ChangeResult['failedAt'], stage: ChangeResult['stage'], enabled: ChangeResult['enabled'],
): NonNullable<InstallState['failure']> {
  return {
    reason: error?.diagnostic ?? '',
    ...error === undefined ? {} : { error },
    ...kind === undefined ? {} : { kind },
    stage,
    ...enabled === undefined ? {} : { enabled },
    ...failedAt === undefined ? {} : { failedAt },
    ...pendingBuilds === undefined || pendingBuilds.length === 0 ? {} : { pendingBuilds },
  }
}

/** The notice a thrown failure becomes: a refusal keeps the Host's error, anything else its words. */
function failedNotice(error: unknown, subject: { action: FailedAction; packageName?: string }, seq: number): ManagerNotice {
  const refusal = error instanceof RemoteAnswerError ? error.error : undefined
  return { kind: 'failed', reason: reasonOf(error), ...refusal === undefined ? {} : { error: refusal }, ...subject, seq }
}

/** The runs with every one still open settled at `exitCode`. */
function settledRuns(runs: readonly InstallRun[], exitCode: number | null): readonly InstallRun[] {
  return runs.map(run => run.exitCode === undefined ? { ...run, exitCode } : run)
}

/**
 * The key one row occupies in the busy list.
 * @param entryId - the row's Loader entry id.
 * @returns the busy key.
 */
export function rowKey(entryId: string): string {
  return `row:${entryId}`
}

/**
 * One bundle as the page shows it: its rows joined with the Host's entries.
 * @param bundle - the Host's bundle.
 * @param plugins - the Host's plugin entries.
 * @returns the package view.
 */
export function packageView(bundle: BundleInfo, plugins: readonly PluginInfo[]): PackageView {
  const rows = bundle.rows.map((row): PackageRow => {
    const live = row.entryId === undefined ? undefined : plugins.find(plugin => plugin.entryId === row.entryId)
    return {
      rowId: row.rowId,
      moduleName: row.moduleName,
      enabled: live?.enabled ?? false,
      phase: live?.fiberPhase ?? null,
      ...live?.diagnostic === undefined ? {} : { diagnostic: live.diagnostic },
      ...row.meta === undefined ? {} : { meta: row.meta },
      ...row.entryId === undefined ? {} : { entryId: row.entryId },
      ...live?.readOnlyReason === undefined ? {} : { readOnlyReason: live.readOnlyReason },
    }
  })
  return {
    name: bundle.name,
    official: bundle.official,
    availability: bundle.availability,
    ...bundle.installTarget === undefined ? {} : { installTarget: bundle.installTarget },
    installed: bundle.installed,
    ...bundle.listedByDefault === undefined ? {} : { listedByDefault: bundle.listedByDefault },
    optional: bundle.optional,
    removable: bundle.removable,
    ...bundle.update === undefined ? {} : { update: bundle.update },
    enabled: bundle.enabled,
    rows,
    ...bundle.version === undefined ? {} : { version: bundle.version },
    ...bundle.source === undefined ? {} : { source: bundle.source },
    ...bundle.description === undefined ? {} : { description: bundle.description },
    ...bundle.meta === undefined ? {} : { meta: bundle.meta },
    ...bundle.readOnlyReason === undefined ? {} : { readOnlyReason: bundle.readOnlyReason },
    ...bundle.error === undefined ? {} : { error: bundle.error },
  }
}

/**
 * The order the list shows packages in: by the short name a person reads, so a
 * card stays put when its bundle is switched, whatever order the Host answers in.
 * @param packages - the Host's bundles as views.
 * @returns the views sorted by short name.
 */
export function sortPackages(packages: readonly PackageView[]): PackageView[] {
  return [...packages].sort((a, b) => shortName(a.name).localeCompare(shortName(b.name)))
}

const IDLE_INSTALL: InstallState = {
  open: false, spec: '', registries: null, registry: OFFICIAL_REGISTRY, registryOpen: false, registryError: false, attempts: null,
  phase: 'idle', inputError: null, subject: null, runs: [], detailsOpen: false, logPath: null,
  installed: null, installedVersion: null, restartRequired: false, failure: null, approvedBuilds: [], enabling: false,
}

/** The dialog back at its spec: the run and its outcome forgotten, the spec and the registries kept. */
function specAgain(install: InstallState): InstallState {
  const { open, spec, registries, registry, mirrorRecovery, confirmed } = install
  return {
    ...IDLE_INSTALL, open, spec, registries, registry,
    ...install.subject?.selection === undefined ? {} : { subject: install.subject },
    ...mirrorRecovery === undefined ? {} : { mirrorRecovery }, ...confirmed === undefined ? {} : { confirmed },
  }
}

/**
 * The choice as the dialog can show it once the Host has answered: nothing remembered starts from the registry the
 * Host asks first; a remembered registry the Host now asks under another entry takes that entry, and one it no
 * longer offers is kept as a typed one.
 */
function reconciled(remembered: RegistryChoice | null, registries: PluginRegistries): RegistryChoice {
  if (remembered === null) return { kind: 'offered', registry: registries.registry }
  if (remembered.kind === 'custom' || remembered.registry === null) return remembered
  const key = registryKey(remembered.registry, registries.resolved)
  const offered = offeredRegistries(registries)
    .find(registry => registryKey(registry, registries.resolved) === key)
  return offered === undefined ? { kind: 'custom', url: remembered.registry } : { kind: 'offered', registry: offered }
}

interface RegistryRead {
  /** Last automatically assigned choice; a different object belongs to a manual selection. */
  choice: RegistryChoice
  /** Pending initial registry list and response probes; an untouched installation waits until it settles. */
  done?: Promise<void>
}

/** Only the shipped public mirror can replace an unconfigured official npm default. */
function eligibleMirror(registries: PluginRegistries): string | undefined {
  if (registries.registry !== null || registries.resolved === null) return undefined
  let resolved: string
  try { resolved = normalizeRegistry(registries.resolved) }
  catch (_error) {
    // An invalid pnpm registry cannot receive a public mirror recommendation.
    return undefined
  }
  if (resolved !== OFFICIAL_NPM_REGISTRY) return undefined
  return registries.fallbackRegistries.find(registry => registry === NPMMIRROR_REGISTRY)
}

/** One installation owns acceptance, response recovery, and every cancellation attempt. */
interface InstallRequest {
  readonly requestId: PluginInstallRequestId
  acknowledged: boolean
  replyLost: boolean
  recovering: boolean
  cancellation?: { waitingForStart: boolean } | undefined
}

/** Reads and mutates the profile's plugins through the `pluginManager` Remote. */
export class PluginManagerController {
  private readonly store: SnapshotStore<PluginManagerState>
  private inFlight: Promise<void> | undefined
  /** Version checks in flight by package name, so a refresh waits for a check another action started. */
  private readonly versionChecks = new Map<string, Promise<void>>()
  private rerun = false
  private generation = 0
  private disposed = false
  /** A successful managed-profile read remains usable even when it returned no bundles. */
  private hasCachedInventory = false
  private pendingConfirm: (() => Promise<void>) | undefined
  /** Cancels the check the dialog has in flight. */
  private inspectAbort: AbortController | undefined
  private request: InstallRequest | undefined
  private noticeSeq = 0
  private analyticsAttempt: { input: string; started: number } | undefined
  private registryRead: RegistryRead | undefined
  /** A Discover entry chose the dialog's registry; that choice applies to this dialog only and is never remembered. */
  private transientRegistry = false
  /** Bundle detail documents the page shows. */
  readonly details: BundleDetailController
  /** The registry last used from this browser, kept across dialogs and page loads; null until one was used. */
  private readonly registryMemory: SnapshotStore<RegistryChoice | null> = createSnapshotStore<RegistryChoice | null>(null, {
    persist: { name: 'dsh.plugin-manager.install-registry' },
  })

  /**
   * @param ctx - the tab plugin's context, whose `remote.pluginManager` and `remote.pluginInventory` namespaces answer.
   */
  constructor(
    private readonly ctx: ClientContext,
  ) {
    this.details = new BundleDetailController(ctx, () => document.baseURI)
    this.store = createSnapshotStore<PluginManagerState>({
      status: 'idle', refreshStatus: 'idle', refreshProgress: null, packages: [], busy: [], notice: null,
      install: IDLE_INSTALL, confirm: null, highlight: null, versions: {}, update: null,
    })
  }

  /**
   * Read the tab's state.
   * @returns the current sync snapshot (stable reference until the next change).
   */
  getSnapshot(): PluginManagerState {
    return this.store.getSnapshot()
  }

  /**
   * Observe existing bundle and row operations independently of the page's lifetime.
   * @param packageName Bundle whose management activity is observed.
   * @returns A read-only source; unsubscribe releases the caller's observation.
   */
  observeChanges(packageName: string): HostObservable<boolean> {
    return {
      getSnapshot: () => {
        const state = this.getSnapshot()
        return bundleBusy(state, packageName) || (state.packages.find(pkg => pkg.name === packageName)?.rows.some(row =>
          row.entryId !== undefined && state.busy.includes(rowKey(row.entryId))) ?? false)
      },
      subscribe: listener => this.store.subscribe(listener),
    }
  }

  /** Stop publishing and drop every late settlement. */
  dispose(): void {
    this.disposed = true
    this.details.dispose()
    this.registryRead = undefined
    this.request = undefined
    this.generation += 1
  }

  /**
   * Build the face the tab's slot registration injects.
   * @param configLedger - the projection of the plugins carrying configuration, bound beside the tab's own state.
   * @param pluginTabs - the tabs other plugins contribute through `plugins.tab`.
   * @param resolveText - render-time package text resolution supplied by the locale service.
   * @returns the tab's snapshot sources and its actions.
   */
  inject(
    configLedger: HostObservable<ConfigLedger>, pluginTabs: HostObservable<readonly PluginTab[]>, resolveText: PluginManagerFace['resolveText'],
  ): PluginManagerFace {
    const details = this.details
    return {
      resolveText,
      hooks: {
        pluginManager: this.store, configLedger, pluginTabs, configurations: this.ctx.configForms.describe(),
        bundleDetails: details.store, locale: this.ctx.locale,
      },
      loadDetail: (name, version, language, fromNpm) => { details.load(name, version, language, fromNpm) },
      retryDetail: (name, version, language, fromNpm) => { details.retry(name, version, language, fromNpm) },
      detailImage: (name, document, destination, fromNpm) => details.image(name, document, destination, fromNpm),
      configForm: id => this.ctx.configForms.get(id),
      ensure: () => { if (this.getSnapshot().status === 'idle') void this.load() },
      refresh: () => { void this.refresh() },
      openInstall: () => {
        this.ctx.get('productAnalytics')?.track('plugin_add_button_click', {})
        this.openDialog()
      },
      installFrom: ({ spec, registry, title, version }) => {
        // A hidden installation reopens as it is; only one installation runs at a time.
        if (!this.openDialog()) return
        this.transientRegistry = registry !== undefined
        this.patchInstall({ spec, confirmed: { title, version }, ...registry === undefined ? {} : { registry: { kind: 'custom', url: registry } } })
        void this.runInstall()
      },
      closeInstall: () => {
        if (isInstallPending(this.getSnapshot().install.phase)) {
          this.patchInstall({ open: false })
          void this.cancelInstall()
          return
        }
        if (this.getSnapshot().install.phase === 'checking' || this.getSnapshot().install.subject?.bundled) this.finishAnalytics('cancelled')
        this.abortInspect()
        this.registryRead = undefined
        this.patch({ install: IDLE_INSTALL })
      },
      editInstallSpec: (text) => {
        const install = this.getSnapshot().install
        // Typing while the Host checks or installs is not possible; a new spec after an outcome starts over.
        if (install.phase === 'checking' || isInstallPending(install.phase)) return
        this.patchInstall(install.phase === 'idle' ? { spec: text, inputError: null, subject: null }
          : { ...specAgain(install), spec: text, subject: null })
      },
      runInstall: () => { void this.runInstall() },
      toggleRegistryOptions: () => { this.patchInstall({ registryOpen: !this.getSnapshot().install.registryOpen }) },
      chooseRegistry: (choice) => {
        if (this.getSnapshot().install.phase !== 'idle') return
        this.transientRegistry = false
        this.patchInstall({ registry: choice, registryError: false })
      },
      changeRegistry: () => {
        const install = this.getSnapshot().install
        if (install.phase === 'failed') this.patch({ install: { ...specAgain(install), registryOpen: true } })
      },
      useGithubMirror: () => {
        const install = this.getSnapshot().install
        const mirror = githubRecoveryRegistry(install)
        if (mirror === undefined) return
        const recovered = { ...specAgain(install), spec: '', mirrorRecovery: true }
        // A typed address or pnpm's own entry that already asks the mirror stays chosen instead of becoming the offered one.
        if (asksMirror(install)) {
          this.patch({ install: recovered })
          return
        }
        const registry: RegistryChoice = { kind: 'offered', registry: mirror }
        this.registryMemory.set(registry)
        this.patch({ install: { ...recovered, registry } })
      },
      approveBuildsAndRetry: () => { void this.approveBuildsAndRetry() },
      cancelInstall: () => { void this.cancelInstall() },
      reconcileInstall: () => { void this.reconcileInstall() },
      toggleInstallDetails: () => { this.patchInstall({ detailsOpen: !this.getSnapshot().install.detailsOpen }) },
      enableInstalled: () => { void this.enableInstalled() },
      clearHighlight: () => { if (this.getSnapshot().highlight !== null) this.patch({ highlight: null }) },
      setEnabled: (packageName, enabled) => {
        const pkg = this.getSnapshot().packages.find(pkg => pkg.name === packageName)
        if (enabled && pkg?.availability === 'missing' && pkg.installTarget !== undefined) {
          this.openCatalogInstall(pkg, pkg.installTarget, true, resolveText)
          return
        }
        void this.run(packageName, { packageName, action: enabled ? 'enable' : 'disable' }, async () => {
          const result = await this.ctx.remote.pluginManager.setBundleEnabled(packageName, enabled)
          this.applied(result, packageName)
          if (result.ok && (result.value.application === 'applied' || result.value.application === 'restart-required')) this.trackToggle(packageName, enabled)
        })
      },
      update: (packageName) => {
        const pkg = this.getSnapshot().packages.find(pkg => pkg.name === packageName)
        const target = pkg?.installTarget
        if (pkg === undefined || target === undefined || pkg.availability === 'installation') return
        if (!pkg.installed) {
          this.openCatalogInstall(pkg, target, pkg.enabled, resolveText)
          return
        }
        // An installed package is removed before another version is installed. Without HMR a running bundle stays
        // installed, and the installation over it waits for the restart.
        void this.run(packageName, { packageName, action: 'uninstall' }, async () => {
          const removed = await this.ctx.remote.pluginManager.removeBundle(packageName)
          if (removed.ok && removed.value.error?.code === 'stop-profile') {
            this.openCatalogInstall(pkg, target, pkg.enabled, resolveText)
            return
          }
          // A failed removal throws; without HMR a removal waits for the restart, and the installation follows it.
          this.applied(removed, packageName)
          this.openCatalogInstall(pkg, target, pkg.enabled, resolveText)
        })
      },
      uninstall: (packageName) => {
        this.pendingConfirm = () => this.run(packageName, { packageName, action: 'uninstall' }, async () => {
          this.ctx.get('productAnalytics')?.track('confirm_uninstall_plugin', { plugin_name: packageName })
          this.applied(await this.ctx.remote.pluginManager.removeBundle(packageName), packageName)
        })
        this.patch({ confirm: { action: 'uninstall', packageName } })
      },
      confirm: () => { void this.confirm() },
      cancelConfirm: () => { this.pendingConfirm = undefined; this.patch({ confirm: null }) },
      setRowEnabled: (entryId, enabled) => {
        void this.run(rowKey(entryId), { packageName: entryId, action: enabled ? 'rowEnable' : 'rowDisable' }, async () => {
          const result = await this.ctx.remote.pluginManager.setPluginEnabled(entryId, enabled)
          this.applied(result, entryId)
          if (result.ok && (result.value.application === 'applied' || result.value.application === 'restart-required')) this.trackToggle(entryId, enabled, true)
        })
      },
      dismissNotice: () => { this.patch({ notice: null }) },
      checkVersions: (packageName) => { void this.checkVersions(packageName) },
      ensureVersions: (packageName) => {
        if (this.getSnapshot().versions[packageName] === undefined) void this.checkVersions(packageName)
      },
      openUpdate: (packageName, version) => {
        const state = this.getSnapshot()
        const check = state.versions[packageName]
        if (state.update?.phase === 'running'
          || check?.phase !== 'done' || check.list.status !== 'listed') return
        this.openUpdateDialog(packageName, check.list.installed, version, { kind: 'registry', registry: check.list.registry })
      },
      openGitUpdate: ({ packageName, version, spec }) => {
        const { packages, update } = this.getSnapshot()
        const pkg = packages.find(item => item.name === packageName)
        if (update?.phase === 'running'
          || pkg?.update !== 'git' || pkg.version === undefined) return
        this.openUpdateDialog(packageName, pkg.version, version, { kind: 'git', spec })
      },
      runUpdate: () => { void this.runUpdate() },
      approveUpdateBuildsAndRetry: () => {
        const update = this.getSnapshot().update
        const pending = update === null ? [] : pendingUpdateBuilds(update)
        if (pending.length > 0) void this.runUpdate(pending, 'done')
      },
      closeUpdate: () => { if (this.getSnapshot().update?.phase !== 'running') this.patch({ update: null }) },
      toggleUpdateOutput: () => {
        const update = this.getSnapshot().update
        if (update !== null) this.patch({ update: { ...update, outputOpen: !update.outputOpen } })
      },
    }
  }

  /**
   * Open the install dialog: a new one starts from the registry last used here and reads what the Host offers; a hidden
   * installation reopens as it is.
   * @returns whether a new dialog started.
   */
  private openDialog(): boolean {
    const started = this.getSnapshot().install.requestId === undefined
    if (started) {
      this.transientRegistry = false
      this.patch({ install: { ...IDLE_INSTALL, open: true, registry: this.registryMemory.getSnapshot() ?? OFFICIAL_REGISTRY } })
      const read: RegistryRead = { choice: this.getSnapshot().install.registry }
      this.registryRead = read
      read.done = this.readRegistries(read).finally(() => { delete read.done })
    } else {
      this.patchInstall({ open: true })
    }
    void this.reconcileInstall()
    return started
  }

  /** Show an update's confirmation. */
  private openUpdateDialog(packageName: string, from: string, to: string, source: UpdateSource): void {
    this.patch({ update: { packageName, from, to, source, phase: 'confirm', steps: [], result: null, outputOpen: false } })
  }

  /**
   * Follow the Host's steps of this tab's update.
   * @param progress - a request id and step received from the Host.
   */
  updateProgress(progress: PluginUpdateProgress): void {
    const update = this.getSnapshot().update
    if (update?.phase !== 'running' || update.requestId !== progress.requestId || update.steps.includes(progress.step)) return
    this.patch({ update: { ...update, steps: [...update.steps, progress.step] } })
  }

  /**
   * Read one package's newer versions; a transport failure reads as an unknown refusal.
   * @returns settlement of this check, or of the one already in flight for the package.
   */
  private checkVersions(packageName: string): Promise<void> {
    const inFlight = this.versionChecks.get(packageName)
    if (inFlight !== undefined) return inFlight
    const { update } = this.getSnapshot()
    // A check during the package's update would answer for the version being replaced.
    if (this.disposed || (update?.phase === 'running' && update.packageName === packageName)) return Promise.resolve()
    this.patchVersions(packageName, { phase: 'checking' })
    const check = (async () => {
      // The generated Remote takes every business argument before its optional signal; `{}` asks the Host's own plan.
      const answer = await this.ctx.remote.pluginManager.listVersions(packageName, {})
      const list: PluginVersionList = answer.ok ? answer.value : { status: 'refused', problem: 'unknown', reason: answer.error.message, attempts: [] }
      this.patchVersions(packageName, { phase: 'done', list, checkedAt: Date.now() })
    })().finally(() => { this.versionChecks.delete(packageName) })
    this.versionChecks.set(packageName, check)
    return check
  }

  /**
   * Check the registry packages one after another, so one click starts at most one package's registry lookups.
   * @param report - called with the 1-based position and the count before each package's check.
   */
  private async checkAllVersions(report: (current: number, total: number) => void): Promise<void> {
    const registry = this.getSnapshot().packages.filter(item => item.update === 'registry')
    for (const [index, pkg] of registry.entries()) {
      report(index + 1, registry.length)
      await this.checkVersions(pkg.name)
    }
  }

  /**
   * Hand the confirmed update, or a failed one retried with build approval, to the Host, keep its outcome, then read the
   * package and a registry package's versions again.
   * @param approvedBuilds - the pending build scripts allowed on retry.
   * @param expectedPhase - phase required before starting (default `'confirm'`).
   */
  private async runUpdate(approvedBuilds?: readonly string[], expectedPhase: 'confirm' | 'done' = 'confirm'): Promise<void> {
    const update = this.getSnapshot().update
    if (this.disposed || update === null || update.phase !== expectedPhase) return
    const requestId = randomUUID() as PluginInstallRequestId
    const running: UpdateState = { ...update, phase: 'running', steps: [], requestId, result: null, outputOpen: false }
    this.patch({ update: running })
    const { source } = update
    const approval = approvedBuilds === undefined ? {} : { approvedBuilds: [...approvedBuilds] }
    const answer = await this.ctx.remote.pluginManager.updateBundle(update.packageName, update.to,
      source.kind === 'registry' ? { registry: source.registry, requestId, ...approval } : { spec: source.spec, requestId, ...approval })
    // Refresh inventory while the update is still running so removal tracking never mistakes a mid-update snapshot for uninstall.
    await this.load()
    // Nothing closes or replaces a running update before its answer; after disposal `patch` publishes nothing.
    const current = this.getSnapshot().update as UpdateState
    const succeeded = answer.ok && answer.value.step === 'install' && !failedChange(answer.value.result)
    this.patch({
      update: { ...current, phase: 'done', ...answer.ok ? { result: answer.value } : { lost: answer.error.message } },
      ...succeeded ? { highlight: update.packageName } : {},
    })
    if (source.kind === 'registry') await this.checkVersions(update.packageName)
  }

  /**
   * Forget the checks that no longer describe a listed package: one that left the list or stopped being a registry
   * package, and one answered for another installed version, after a reinstallation or a change from another surface.
   */
  private dropStaleVersions(): void {
    const { packages, versions } = this.getSnapshot()
    const current = Object.fromEntries(Object.entries(versions).filter(([name, check]) => {
      const pkg = packages.find(item => item.name === name)
      return pkg?.update === 'registry' && (check.phase === 'checking' || check.list.status !== 'listed' || check.list.installed === pkg.version)
    }))
    if (Object.keys(current).length !== Object.keys(versions).length) this.patch({ versions: current })
  }

  private patchVersions(packageName: string, check: VersionCheck): void {
    this.patch({ versions: { ...this.getSnapshot().versions, [packageName]: check } })
  }

  /**
   * Follow the Host's cancellation window for this dialog's installation.
   * @param progress - a request id and phase received from the Host.
   */
  installProgress(progress: PluginInstallProgress): void {
    const install = this.getSnapshot().install
    if (install.requestId !== progress.requestId || !isInstallPending(install.phase)) return
    const request = this.request
    if (request === undefined) return
    request.acknowledged = true
    // Host progress cannot reopen a cancellation window that has already closed.
    if (install.phase === 'applying') return
    if (progress.phase === 'installing' && request.cancellation !== undefined) {
      if (request.cancellation.waitingForStart) void this.sendCancellation(request, request.cancellation)
      return
    }
    const attempt = progress.attempt
    this.patchInstall({
      phase: progress.phase === 'installing' ? 'running' : progress.phase,
      ...attempt === undefined
        ? {}
        : { attempts: { registries: [...install.attempts?.registries ?? [], attempt.registry], total: attempt.total } },
    })
  }

  private currentRegistryRead(read: RegistryRead): boolean {
    return !this.disposed && this.registryRead === read
  }

  /** Whether the install dialog has not yet dispatched a Host install request and may still adopt a Host registry choice. */
  private canSelectRegistry(phase: InstallState['phase']): boolean {
    return phase === 'idle' || phase === 'checking' || (phase === 'starting' && this.request === undefined)
  }

  /** Read the registries the Host offers, for the dialog just opened; a refused read leaves pnpm's own and a typed one. */
  private async readRegistries(read: RegistryRead): Promise<void> {
    const answer = await this.ctx.remote.pluginManager.registries()
    const install = this.getSnapshot().install
    if (!this.currentRegistryRead(read) || !install.open || !answer.ok) return
    const remembered = this.registryMemory.getSnapshot()
    const untouched = install.registry === read.choice && this.canSelectRegistry(install.phase)
    if (untouched) read.choice = reconciled(remembered, answer.value)
    this.patchInstall({ registries: answer.value, ...untouched ? { registry: read.choice } : {} })
    const mirror = eligibleMirror(answer.value)
    if (!untouched || remembered !== null || mirror === undefined) return
    const fastest = await this.ctx.remote.pluginRegistryProbe.fastest()
    const current = this.getSnapshot().install
    if (!this.currentRegistryRead(read) || !current.open || !this.canSelectRegistry(current.phase)
      || current.registry !== read.choice || !fastest.ok || fastest.value !== mirror) return
    read.choice = { kind: 'offered', registry: mirror }
    this.patchInstall({ registry: read.choice })
  }

  /**
   * Fold a chunk belonging to this installation into its run. The install answer and the log travel over
   * separate transports, so the run that ended the installation can arrive after its answer: a settled
   * dialog keeps that run too, with the outcome's exit code when the chunk carries none of its own.
   * @param chunk - the chunk the Host forwarded.
   */
  appendLog(chunk: PluginInstallLogChunk): void {
    const install = this.getSnapshot().install
    if (chunk.requestId !== install.requestId) return
    // Output also acknowledges an install when its start notification was lost.
    if (install.requestId !== undefined && (install.phase === 'starting' || install.phase === 'cancelling' || install.phase === 'unconfirmed')) {
      this.installProgress({ requestId: install.requestId, phase: 'installing' })
    }
    const index = install.runs.findIndex(run => run.jobId === chunk.jobId)
    const settled = chunk.exitCode === undefined ? {} : { exitCode: chunk.exitCode }
    const settledRun = install.phase === 'failed' || install.phase === 'done'
    if (index === -1 && !isInstallPending(install.phase) && !settledRun) return
    const runs = index === -1
      ? [...install.runs, {
        jobId: chunk.jobId, command: chunk.argv.join(' '), cwd: chunk.cwd, output: chunk.text,
        ...settledRun && chunk.exitCode === undefined ? { exitCode: null } : settled,
      }]
      : install.runs.map((run, at) => at === index ? { ...run, output: run.output + chunk.text, ...settled } : run)
    this.patchInstall({ runs })
  }

  /**
   * Read the bundles and the entries their rows run as. A call during an
   * in-flight read marks one rerun after it settles.
   * @returns settlement after this call's freshness is reflected.
   */
  load(): Promise<void> {
    if (this.disposed) return Promise.resolve()
    void this.reconcileInstall()
    if (this.inFlight !== undefined) {
      this.rerun = true
      return this.inFlight
    }
    const run = Promise.resolve().then(() => this.read())
    this.inFlight = run
    return run
  }

  /**
   * Keep manual refresh feedback until its coalesced reads and the version checks of the registry packages settle,
   * without clearing cached cards; a failed read checks nothing.
   */
  private async refresh(): Promise<void> {
    if (this.disposed || this.getSnapshot().refreshStatus === 'refreshing') return
    const startedAt = Date.now()
    this.patch({
      refreshStatus: 'refreshing',
      refreshProgress: { phase: 'loading' },
      ...this.getSnapshot().notice?.kind === 'refresh-failed' ? { notice: null } : {},
    })
    try {
      await this.load()
      if (this.getSnapshot().status !== 'error') await this.checkAllVersions((current, total) => { this.patch({ refreshProgress: { phase: 'checking', current, total } }) })
    } catch (_error) {
      // A rejected transport request leaves the cached cards available for retry.
      this.patch({ status: 'error' })
    } finally {
      this.patch({ refreshProgress: null })
      // Hold the spinner to its minimum so a fast read does not flash it, then settle.
      const remaining = REFRESH_SPINNER_MIN_MS - (Date.now() - startedAt)
      if (remaining > 0) await new Promise<void>((resolve) => { setTimeout(resolve, remaining) })
      this.settleRefresh()
    }
  }

  /** Publish refresh feedback only before disposal. */
  private settleRefresh(): void {
    if (this.disposed) return
    const failed = this.getSnapshot().status === 'error'
    this.patch(failed && this.hasCachedInventory
      ? { status: 'ready', refreshStatus: 'idle', notice: { kind: 'refresh-failed', seq: ++this.noticeSeq } }
      : { refreshStatus: failed ? 'failed' : 'idle' })
  }

  private async read(): Promise<void> {
    try {
      do {
        this.rerun = false
        const generation = ++this.generation
        if (this.getSnapshot().status === 'idle') this.patch({ status: 'loading' })
        const [bundles, plugins] = await Promise.all([
          this.ctx.remote.pluginManager.listBundles({}),
          this.ctx.remote.pluginManager.listPlugins(),
        ])
        if (generation !== this.generation) return
        if (!bundles.ok || !plugins.ok) {
          // A refused manager read does not say whether the Host runs the plugin manager; the inventory does. It is read
          // only here because every inventory call reads each plugin's display metadata from disk.
          const inventory = await this.ctx.remote.pluginInventory.list()
          if (generation !== this.generation) return
          if (inventory.ok && inventory.value.managementAvailable !== true) {
            this.hasCachedInventory = false
            this.patch({ status: 'unavailable', packages: [] })
          } else {
            this.patch({ status: 'error' })
          }
          continue
        }
        this.hasCachedInventory = true
        this.patch({
          status: 'ready',
          refreshStatus: this.getSnapshot().refreshStatus === 'refreshing' ? 'refreshing' : 'idle',
          packages: sortPackages(bundles.value.map(bundle => packageView(bundle, plugins.value))),
        })
        this.dropStaleVersions()
      } while (this.shouldRerun())
    } finally {
      this.inFlight = undefined
    }
  }

  private shouldRerun(): boolean {
    return this.rerun
  }

  private async confirm(): Promise<void> {
    const pending = this.pendingConfirm
    this.pendingConfirm = undefined
    this.patch({ confirm: null })
    if (pending !== undefined) await pending()
  }

  /** Drop the check in flight; its answer is ignored. */
  private abortInspect(): void {
    this.inspectAbort?.abort()
    this.inspectAbort = undefined
  }

  /** Whether a settlement arrives too late to matter: the store is disposed, or the dialog moved on. */
  private gone(signal: AbortSignal): boolean {
    return this.disposed || signal.aborted
  }

  /** Reuse the install dialog with an exact catalog target and an explicit selection outcome. */
  private openCatalogInstall(
    pkg: PackageView, target: NonNullable<BundleInfo['installTarget']>, enabled: boolean, resolveText: PluginManagerFace['resolveText'],
  ): void {
    if (this.disposed) return
    const { phase } = this.getSnapshot().install
    if (phase === 'checking' || isInstallPending(phase)) {
      this.patchInstall({ open: true })
      return
    }
    this.abortInspect()
    const registry = this.registryMemory.getSnapshot() ?? OFFICIAL_REGISTRY
    const local = target.spec.startsWith('link:')
    const title = (pkg.meta?.title === undefined ? '' : resolveText(pkg.meta.title).trim()) || pkg.name
    const confirmed = { title, version: target.version }
    const subject: InstallSubject = {
      status: 'accepted', kind: local ? 'path' : 'registry', name: pkg.name, version: target.version, bundle: true,
      spec: target.spec, registry: registry.kind === 'custom' ? registry.url : registry.registry,
      selection: enabled, ...local ? {} : { saveExact: true },
    }
    this.patch({ install: { ...IDLE_INSTALL, open: true, spec: subject.spec, confirmed, registry, subject } })
    const read: RegistryRead = { choice: registry }
    this.registryRead = read
    read.done = this.readRegistries(read).finally(() => { delete read.done })
    void this.runInstall()
  }

  /**
   * Offer a default-hidden shipped bundle for explicit enablement, or check
   * and install the typed spec. A refused spec returns to the field with its
   * reason; an accepted one becomes the subject shown while pnpm runs.
   */
  private async runInstall(): Promise<void> {
    const state = this.getSnapshot()
    const install = state.install
    const spec = install.spec.trim()
    if (install.phase === 'checking' || isInstallPending(install.phase) || spec === '') return
    const listed = state.packages.find(pkg => pkg.name === spec)
    let catalogSubject = install.subject?.selection === undefined || install.subject.spec !== spec ? undefined : install.subject
    if (listed?.availability === 'missing' && listed.installTarget !== undefined
      && listed.error === undefined && catalogSubject === undefined) {
      const target = listed.installTarget
      const local = target.spec.startsWith('link:')
      catalogSubject = {
        status: 'accepted', kind: local ? 'path' : 'registry', name: listed.name, version: target.version, bundle: true,
        spec: target.spec, registry: null, ...local ? {} : { saveExact: true },
      }
    }
    if (this.ctx.get('productAnalytics')?.enabled) {
      this.analyticsAttempt = { input: sanitizeInstallInput(spec), started: Date.now() }
      this.ctx.get('productAnalytics')?.track('plugin_install_click', { input_value: sanitizeInstallInput(spec) })
    }
    if (listed?.availability === 'installation' && listed.optional && listed.listedByDefault === false
      && !listed.enabled && listed.error === undefined && listed.readOnlyReason === undefined) {
      this.abortInspect()
      this.patch({ install: {
        ...IDLE_INSTALL, open: true, spec, registries: install.registries, registry: install.registry,
        phase: 'done', installed: listed.name, installedVersion: listed.version ?? null,
        subject: { status: 'accepted', kind: 'registry', bundle: true, name: listed.name, spec, registry: null, bundled: true,
          ...listed.version === undefined ? {} : { version: listed.version },
          ...listed.description === undefined ? {} : { description: listed.description } },
      } })
      return
    }
    if (listed !== undefined && listed.availability !== 'missing' && catalogSubject === undefined) {
      this.finishAnalytics('failed', 'already-installed')
      this.patchInstall({ phase: 'idle', inputError: { problem: listed.availability === 'installation' ? 'shipped' : 'already-installed', reason: spec } })
      return
    }
    const choice = install.registry
    const typed = choice.kind === 'custom' ? choice.url.trim() : undefined
    if (typed !== undefined && !REGISTRY_URL.test(typed)) {
      this.finishAnalytics('failed', 'invalid-registry')
      this.patchInstall({ phase: 'idle', registryError: true, registryOpen: true })
      return
    }
    this.abortInspect()
    const controller = new AbortController()
    this.inspectAbort = controller
    this.patchInstall({
      phase: catalogSubject === undefined ? 'checking' : 'starting',
      inputError: null, subject: catalogSubject ?? null, runs: [], detailsOpen: false, attempts: null, registryOpen: false,
      installed: null, installedVersion: null, restartRequired: false, failure: null, approvedBuilds: [], logPath: null,
    })
    const read = this.registryRead
    if (read !== undefined && choice === read.choice && read.done !== undefined) {
      await read.done
      if (this.gone(controller.signal) || this.registryRead !== read) return
    }
    const currentChoice = this.getSnapshot().install.registry
    const selected = currentChoice.kind === 'custom' ? { ...currentChoice, url: currentChoice.url.trim() } : currentChoice
    const registry: Registry = selected.kind === 'custom' ? selected.url : selected.registry
    if (!this.transientRegistry) this.registryMemory.set(selected)
    if (catalogSubject !== undefined) {
      this.inspectAbort = undefined
      await this.startInstall({ ...catalogSubject, registry })
      return
    }
    const inspected = await this.ctx.remote.pluginManager.inspect(spec, { registry }, controller.signal)
    if (this.gone(controller.signal)) return
    this.inspectAbort = undefined
    if (!inspected.ok) {
      this.finishAnalytics('failed', inspected.error.code)
      this.patchInstall({ phase: 'idle', inputError: { problem: 'unknown', reason: inspected.error.message } })
      return
    }
    if (inspected.value.status === 'refused') {
      const { problem, reason, registries } = inspected.value
      this.finishAnalytics('failed', problem)
      this.patchInstall({ phase: 'idle', inputError: { problem, reason, ...registries === undefined ? {} : { registries } } })
      return
    }
    await this.startInstall({ spec, ...inspected.value })
  }

  /**
   * Hand the checked spec to the Host and settle the dialog from its answer.
   * `approvedBuilds` names the pending install scripts the person allowed;
   * the Host saves that permission for this profile before pnpm runs.
   */
  private async startInstall(subject: InstallSubject, approvedBuilds?: readonly string[]): Promise<void> {
    const { spec, registry } = subject
    const requestId = randomUUID() as PluginInstallRequestId
    const request: InstallRequest = { requestId, acknowledged: false, replyLost: false, recovering: false }
    this.request = request
    this.patchInstall({
      phase: 'starting', requestId, subject, runs: [], attempts: null, failure: null, installed: null, installedVersion: null,
      approvedBuilds: [], logPath: null,
    })
    // The Host announces `plugin-manager/changed` while the run is still on
    // the wire, and every such event reads again; those reads must not cancel
    // the run's settlement.
    const result = await this.ctx.remote.pluginManager.installBundle(spec, {
      enabled: subject.selection ?? false, requestId, registry,
      ...subject.saveExact === undefined ? {} : { saveExact: subject.saveExact },
      ...approvedBuilds === undefined ? {} : { approvedBuilds: [...approvedBuilds] },
    })
    if (this.disposed || this.request !== request) return
    if (!result.ok) {
      request.replyLost = true
      this.installUncertain('result', result.error.message)
      void this.reconcileInstall()
      return
    }
    await this.settleInstall(result.value, request)
  }

  /** A recovery call shares the Host's active result; absent results are explicitly unknown. */
  private async reconcileInstall(): Promise<void> {
    const request = this.request
    if (request === undefined || !request.replyLost || request.recovering) return
    request.recovering = true
    const result = await this.ctx.remote.pluginManager.waitForInstall(request.requestId)
    if (this.disposed || this.request !== request) return
    request.recovering = false
    if (!result.ok) {
      this.installUncertain('result', result.error.message)
      return
    }
    if (result.value !== null) {
      request.replyLost = false
      await this.settleInstall(result.value, request)
      return
    }
    this.request = undefined
    this.finishAnalytics('unknown')
    this.patchInstall({ phase: 'unknown', failure: null, runs: settledRuns(this.getSnapshot().install.runs, null) })
    this.notifyHiddenInstall('unknown')
    void this.load()
  }

  private async settleInstall(result: ChangeResult, request: InstallRequest): Promise<void> {
    if (result.application === 'cancelled') {
      this.finishAnalytics('cancelled', undefined, result.bundle)
      this.offerSpecAgain({ kind: 'cancelled', seq: ++this.noticeSeq })
      void this.load()
      return
    }
    if (result.application !== 'failed') {
      // Refresh inventory before transitioning to `done` so removal tracking and post-install UI observe the installed bundle.
      request.cancellation = undefined
      this.patchInstall({ phase: 'applying' })
      await this.load()
      if (this.disposed) return
    }
    this.finishAnalytics(result.application === 'failed' ? 'failed' : 'success', result.application === 'failed' ? result.error?.code : undefined, result.bundle)
    const { runs, attempts } = this.getSnapshot().install
    this.request = undefined
    // The Host's answer names every registry it asked, whether or not each attempt's announcement arrived.
    const asked = result.registries === undefined
      ? {}
      : { attempts: { registries: result.registries, total: Math.max(attempts?.total ?? 0, result.registries.length) } }
    if (result.application === 'failed') {
      const packages = result.packageResult
      this.patchInstall({
        phase: 'failed', runs: settledRuns(runs, packages?.exitCode ?? null),
        failure: failureOf(result.error, packages?.kind, result.pendingBuilds, result.failedAt, result.stage, result.enabled),
        logPath: result.packageResult?.logPath ?? null,
        ...asked,
      })
      this.notifyHiddenInstall('failed')
      void this.load()
      return
    }
    this.patchInstall({
      phase: 'done', runs: settledRuns(runs, 0), failure: null,
      installed: result.bundle ?? null,
      installedVersion: result.version ?? null,
      restartRequired: result.application === 'restart-required',
      ...result.restartReason === undefined ? {} : { restartReason: result.restartReason },
      logPath: result.packageResult?.logPath ?? null,
      approvedBuilds: result.approvedBuilds ?? [],
      ...asked,
    })
    const completed = this.getSnapshot().install
    if (completed.subject?.selection !== undefined && result.bundle !== undefined) {
      this.applied({ ok: true, value: result }, result.bundle)
      this.patch({ highlight: result.bundle })
      if (completed.subject.selection) this.trackToggle(result.bundle, true)
    }
    this.notifyHiddenInstall('done')
  }

  private installUncertain(uncertainty: NonNullable<InstallState['failure']>['uncertainty'] & string, reason: string): void {
    this.patchInstall({
      phase: this.getSnapshot().install.phase === 'applying' ? 'applying' : 'unconfirmed',
      failure: { reason, uncertainty },
    })
    this.notifyHiddenInstall('unconfirmed')
  }

  /**
   * Allow the install scripts the failed run left pending and run the same
   * spec again. Only the failed screen with pending names offers this.
   */
  private async approveBuildsAndRetry(): Promise<void> {
    const install = this.getSnapshot().install
    const pending = install.failure?.pendingBuilds
    if (install.phase !== 'failed' || install.subject === null || pending === undefined || pending.length === 0) return
    if (this.ctx.get('productAnalytics')?.enabled) this.analyticsAttempt = { input: sanitizeInstallInput(install.subject.spec), started: Date.now() }
    await this.startInstall(install.subject, pending)
  }

  /**
   * Leave the check or the failed screen for the spec at once; a Host-owned
   * run is asked to stop and its state waits for the Host's word, since
   * neither a dropped RPC nor a closed connection means pnpm has stopped.
   */
  private async cancelInstall(): Promise<void> {
    const install = this.getSnapshot().install
    const request = this.request
    if (install.phase === 'checking' || install.phase === 'failed' || install.phase === 'unknown'
      || (install.phase === 'starting' && request === undefined)) {
      if (install.phase === 'checking' || install.phase === 'starting') this.finishAnalytics('cancelled')
      this.abortInspect()
      this.offerSpecAgain()
      return
    }
    if ((install.phase !== 'starting' && install.phase !== 'running' && install.phase !== 'unconfirmed') || request === undefined) return
    if (request.cancellation !== undefined && !request.cancellation.waitingForStart) return
    const cancellation = { waitingForStart: false }
    request.cancellation = cancellation
    await this.sendCancellation(request, cancellation)
  }

  /** A cancellation that overtakes installation is retried after the Host acknowledges that request. */
  private async sendCancellation(request: InstallRequest, cancellation: NonNullable<InstallRequest['cancellation']>): Promise<void> {
    const acknowledged = request.acknowledged
    cancellation.waitingForStart = false
    this.patchInstall({ phase: 'cancelling', failure: null })
    const result = await this.ctx.remote.pluginManager.cancelInstall(request.requestId)
    if (this.disposed || this.request !== request || request.cancellation !== cancellation) return
    if (!result.ok) {
      cancellation.waitingForStart = !request.acknowledged
      if (request.acknowledged) request.cancellation = undefined
      this.installUncertain(request.replyLost ? 'result' : 'cancellation', result.error.message)
      return
    }
    if (result.value.status === 'cancelled') {
      this.finishAnalytics('cancelled')
      this.offerSpecAgain({ kind: 'cancelled', seq: ++this.noticeSeq })
      void this.load()
    } else if (result.value.status === 'too-late') {
      request.acknowledged = true
      request.cancellation = undefined
      this.patchInstall({ phase: 'applying' })
      this.notifyHiddenInstall('applying')
      void this.reconcileInstall()
    } else if (request.replyLost) {
      request.cancellation = undefined
      this.installUncertain('result', '')
      void this.reconcileInstall()
    } else if (!acknowledged && this.getSnapshot().install.phase !== 'applying') {
      if (request.acknowledged) {
        await this.sendCancellation(request, cancellation)
      } else {
        cancellation.waitingForStart = true
        this.installUncertain('acceptance', '')
      }
    } else {
      request.cancellation = undefined
      this.installUncertain('cancellation', '')
    }
  }

  private notifyHiddenInstall(outcome: Extract<ManagerNotice, { kind: 'install' }>['outcome']): void {
    if (!this.getSnapshot().install.open) this.patch({ notice: { kind: 'install', outcome, seq: ++this.noticeSeq } })
  }

  /**
   * Release the tracked request and return to editing with its spec retained.
   * A cancellation notice is supplied only after the Host confirms it stopped.
   */
  private offerSpecAgain(notice: ManagerNotice | null = null): void {
    this.request = undefined
    this.patch({ install: specAgain(this.getSnapshot().install), ...notice === null ? {} : { notice } })
  }

  /**
   * Enable the bundle ready from an install or the installation, then close the dialog and
   * mark it in the list. A refusal toasts and still closes.
   */
  private async enableInstalled(): Promise<void> {
    const install = this.getSnapshot().install
    if (install.phase !== 'done' || install.enabling) return
    const name = install.installed
    this.patchInstall({ enabling: true })
    if (name !== null) {
      const result = await this.ctx.remote.pluginManager.setBundleEnabled(name, true)
      if (this.disposed) return
      this.finishAnalytics(result.ok && result.value.application !== 'failed' ? 'success' : 'failed',
        result.ok ? result.value.error?.code : result.error.code, name)
      try {
        this.applied(result, name)
        if (result.ok && (result.value.application === 'applied' || result.value.application === 'restart-required')) this.trackToggle(name, true)
      } catch (error) {
        this.patch({ notice: failedNotice(error, { packageName: name, action: 'enable' }, ++this.noticeSeq) })
      }
    }
    this.patch({ install: IDLE_INSTALL, highlight: name })
    await this.load()
  }

  /**
   * Run one action under a busy key, turn its failure into the notice, and
   * re-read the Host afterwards whatever happened. The key stays busy until
   * that read publishes, so a control never shows the pre-action state as settled.
   */
  private async run(
    key: string,
    subject: { action: FailedAction; packageName?: string },
    action: () => Promise<void>,
  ): Promise<void> {
    if (this.disposed || this.getSnapshot().busy.includes(key)) return
    this.patch({ busy: [...this.getSnapshot().busy, key], notice: null })
    try {
      await action()
    } catch (error) {
      // `patch` drops the notice after disposal.
      this.patch({ notice: failedNotice(error, subject, ++this.noticeSeq) })
    }
    try {
      await this.load()
    } finally {
      this.patch({ busy: this.getSnapshot().busy.filter(entry => entry !== key) })
    }
  }

  /**
   * Publish a change's outcome: a refused answer or a change the Host could
   * not apply throws for {@link run} to report; a change that waits for the
   * next start, that a higher layer overrides, or that the Host stopped is
   * said in passing.
   */
  private applied(answer: Answer<ChangeResult>, packageName: string): void {
    if (!answer.ok) throw new RemoteAnswerError(answer.error.message)
    const result = answer.value
    switch (result.application) {
      case 'failed':
        throw new RemoteAnswerError(result.error?.diagnostic ?? '', result.error)
      case 'cancelled':
        this.patch({ notice: { kind: 'cancelled', seq: ++this.noticeSeq } })
        return
      case 'restart-required':
        this.patch({ notice: { kind: 'restart', packageName, reason: result.restartReason, seq: ++this.noticeSeq } })
        return
      case 'overridden':
        this.patch({ notice: { kind: 'overridden', packageName, seq: ++this.noticeSeq } })
        return
      case 'applied':
        return
    }
  }

  private trackToggle(name: string, enabled: boolean, row = false): void {
    const bundle = this.getSnapshot().packages.find(pkg => row ? pkg.rows.some(item => item.entryId === name) : pkg.name === name)
    const pluginName = row ? bundle?.rows.find(item => item.entryId === name)?.moduleName : name
    if (bundle === undefined || pluginName === undefined) return
    this.ctx.get('productAnalytics')?.track('plugin_toggle', {
      plugin_name: pluginName, plugin_type: row ? 'plugin' : 'bundle', is_enabled: enabled, is_builtin: bundle.availability === 'installation',
    })
  }

  private finishAnalytics(status: 'success' | 'failed' | 'cancelled' | 'unknown', reason?: string, name?: string): void {
    const attempt = this.analyticsAttempt
    this.analyticsAttempt = undefined
    if (attempt === undefined || this.disposed) return
    const errorReason = status === 'cancelled' ? 'user_cancelled' : status === 'unknown' ? 'unknown_result' : reason
    this.ctx.get('productAnalytics')?.track('install_plugin_result', {
      input_value: attempt.input, is_success: status === 'success',
      duration: Math.max(0, Date.now() - attempt.started),
      ...errorReason === undefined ? {} : { error_reason: errorReason }, ...name === undefined ? {} : { plugin_name: name },
    })
  }

  private patch(next: Partial<PluginManagerState>): void {
    if (this.disposed) return
    this.store.set({ ...this.getSnapshot(), ...next })
  }

  private patchInstall(next: Partial<InstallState>): void {
    this.patch({ install: { ...this.getSnapshot().install, ...next } })
  }
}

/** What a thrown failure said: a refused answer's reason, else the error's message. */
function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
