/**
 * Global plugin management: grouped cards for official configuration and
 * optional bundles, the Installed group's cards for the profile's bundles,
 * their row switches, the install dialog with its guide and folded pnpm
 * output, the uninstall confirmation, and the toasts an action's outcome
 * becomes. A bundle's page lists the rows it contributes as the Host runs
 * them; a plugin's configuration renders on its own page through the slots
 * the page declares.
 */

import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import type { PluginInstallFailureKind, Registry } from '@deepseek-ai/dsh-api-remotes/client'
import {
  Button, FailureNotice, focusWithoutRing, IconArrowBigUpOutlineRegular, IconCheckCircleFillRegular, IconChevronDownOutlineRegular,
  IconChevronLeftOutlineMedium,
  IconChevronRightOutlineRegular, IconCloseOutlineMedium, IconDisableOutlineRegular, IconDownloadOutlineRegular,
  IconEnableFillMedium, IconEllipsisOutlineRegular, IconPackageAddOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular,
  IconTrashOutlineRegular, IconWarningOutlineRegular, Input, Menu, MenuItemButton, Modal,
  pointerModality, useClipboardCopy,
  PluginArtworkDefault, PluginArtworkLoop, PluginArtworkSearch, PluginArtworkSubagent, PluginArtworkTerminal,
  SegmentedTabs, StateDot, Switch, Tag, TerminalBlock, Toast, Tooltip, useDismissOnOutsidePointer,
  type IconProps, type StateDotState, type TerminalBlockLabels,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ClientEntryState } from '@deepseek-ai/dsh-client-modules/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type {
  GlobalStandardProps, InjectFace, PropsLocale, PropsRenderFactories, PropsRenderSlots, PropsRuntime, PropsStore, SlotFactoryMap,
} from '@deepseek-ai/dsh-client-ui-slots/client'
import { CONNECTOR_BUNDLES, DESKTOP_ONLY_BUNDLES, EXTENSION_BUNDLES, HIDDEN_BUNDLES, MORE_BUNDLES } from '@deepseek-ai/dsh-official-bundles'
import { localizedValues, TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
// Type-only: the `useMediaQuery` standard prop merge.
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type { createNavigationStore } from './navigation-store.ts'
import type { PluginSectionsFace } from './section-ledger.ts'
import { rowConfigKey, type OfficialItem, type SettingsSectionItem } from './config-ledger.ts'
import { INSTALL_GIT_EXAMPLE, INSTALL_PATH_EXAMPLE, type PluginManagerLocaleKey } from './locales.ts'
import {
  bundleBusy, asksMirror, githubRecoveryRegistry, isInstallPending, offeredRegistries, rowKey, updateCandidate,
  type InstallInputError, type InstallState, type InstallSubject, type PackageRow, type PackageView,
  type PluginManagerFace, type PluginManagerState, type RegistryChoice, type VersionCheck,
} from './manager-store.ts'
import { managementText, noticeText, packageText, registryText, restartText, rowText, type Translate } from './presentation.ts'
import type { PluginPackageRef, PluginRowRef, PluginsSubject } from './slot-contract.ts'
import type { ConfigPageForm } from './slot-contract.ts'
import { UpdateDialog, VersionSection } from './versions.tsx'
import { BuildApproval } from './BuildApproval.tsx'
import {
  BundleDetailSection, bundleDocumentHasOverview, bundleDocumentImage,
  type BundleDetailSectionProps, type BundleDocumentImage,
} from './BundleDetailSection.tsx'
import { bundleDetailKey } from './detail-store.ts'
import { OFFICIAL_PREVIEW_DOCUMENT, officialPreviewFile } from './official-previews.ts'
import { ClientSyncNotice } from './ClientSyncNotice.tsx'
import { PackageErrorNotice } from './PackageErrorNotice.tsx'
import { MyPluginsWorkspace, type MyPluginGroup } from './MyPluginsWorkspace.tsx'
import { CARD_ARTWORK_SIZE, PackageArtwork, PluginDetailHero } from './PluginDetailShell.tsx'
import { PluginDetailSkeleton } from './PluginDetailSkeleton.tsx'
import { useDetailInformation } from './use-detail-information.ts'
import my from './MyPluginsWorkspace.module.css'
import unified from './UnifiedPluginDetail.module.css'
import css from './PluginManagerPage.module.css'

/** Full component props assembled by the main slot renderer. */
export type PluginManagerPageProps =
  PropsRuntime<'main'>
  & PropsLocale<'pluginManager'>
  & PropsRenderSlots<
    | 'plugins.item' | 'plugins.item.preview' | 'plugins.item.control' | 'plugins.bundle.config' | 'plugins.row.config' | 'plugins.bundle.activation'
    | 'plugins.add.actions' | 'plugins.tab' | 'plugins.section.detail'
    | 'plugins.detail.actions' | 'plugins.detail.badge' | 'plugins.detail.section'
  >
  & PropsRenderFactories
  & InjectFace<PluginManagerFace & PluginSectionsFace>
  & InjectFace<ClientSyncFace>
  & PropsStore<ReturnType<typeof createNavigationStore>>

/** This page's client plugin synchronization, read from the page's module system. */
export interface ClientSyncFace {
  readonly hooks: { readonly clientSync: ObservableSnapshot<ClientEntryState> }
  /** Retry the latest client graph without changing the Host composition. */
  readonly retryClient: () => void
}

/** The page's slot renderer, narrowed to the configuration slots. */
type RenderConfig = PluginManagerPageProps['renderSlot']
type ResolveText = PluginManagerFace['resolveText']
type RenderFactory = PluginManagerPageProps['renderFactorySlot']

type RowPhase = NonNullable<PackageRow['phase']>

function WorkspaceEmptyState({ title, hint, colorScheme }: {
  readonly title: string
  readonly hint: string
  readonly colorScheme: 'light' | 'dark'
}): ReactNode {
  return (
    <div className={my.empty}>
      <span className={my.emptyArtwork} data-plugin-empty-artwork data-color-scheme={colorScheme} aria-hidden="true" />
      <h2>{title}</h2>
      <p>{hint}</p>
    </div>
  )
}

/** The primary action installs; the adjacent menu offers every add-plugin path. */
function AddPluginMenu({ t, disabled, openInstall, renderSlot }: {
  readonly t: Translate
  readonly disabled: boolean
  readonly openInstall: () => void
  readonly renderSlot: RenderConfig
}): ReactNode {
  const [open, setOpen] = useState(false)
  const onDismiss = useCallback((): void => { setOpen(false) }, [])
  const onOpenInstall = useCallback((): void => { setOpen(false); openInstall() }, [openInstall])
  const onToggleMenu = useCallback((): void => { setOpen(value => !value) }, [])
  const onAnchorKeyDown = useCallback((event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (!open && event.key === 'ArrowDown') { event.preventDefault(); setOpen(true) }
  }, [open])
  return (
    <span className={css.addGroup} role="group" aria-label={t('addPlugin')}>
      <Tooltip label={t('addPlugin')} side="bottom" delayMs={500} focusDelayMs={500} portal disabled={disabled}>
        <Button variant="primary" size="sm" className={css.addPrimary} icon={<IconPlusOutlineRegular size={13} />}
          aria-label={t('addPlugin')} disabled={disabled} onClick={onOpenInstall}>
          <span className={css.toolbarLabel}>{t('addPlugin')}</span>
        </Button>
      </Tooltip>
      <Menu open={open} onClose={onDismiss} align="end" portal autoFocus listClassName={css.addMenu}
        anchor={(
          <Button variant="primary" size="sm" className={css.addMore}
            disabled={disabled} aria-label={t('chooseAddMethod')} aria-haspopup="menu" aria-expanded={open}
            onClick={onToggleMenu}
            onKeyDown={onAnchorKeyDown}>
            <IconChevronDownOutlineRegular size={12} aria-hidden="true" />
          </Button>
        )}>
        <MenuItemButton icon={<IconDownloadOutlineRegular size={14} />} onSelect={onOpenInstall}>
          <span className={css.addMenuItem}>
            <span>{t('installExisting')}</span>
            <span className={css.addMenuDescription}>{t('installExistingDescription')}</span>
          </span>
        </MenuItemButton>
        {renderSlot('plugins.add.actions', { onDismiss })}
      </Menu>
    </span>
  )
}

/** How long the list marks a package an install just enabled. */
const HIGHLIGHT_MS = 2_400

/**
 * Whether any plugin row this bundle's patch declares is running.
 *
 * A default-hidden bundle's rows may run without the profile selecting it, for example through
 * `cordis.patch.yml`; that run state is the effective enablement the lists offer.
 * @param pkg - the bundle as the Host reports it.
 * @returns whether at least one declared row runs.
 */
function rowsRunning(pkg: PackageView): boolean {
  return pkg.rows.some(row => row.enabled)
}

/**
 * Whether the main list shows an official optional bundle: any bundle outside `MORE_BUNDLES`, and any held-back one the profile enabled.
 * @param pkg - the official bundle as the Host reports it.
 * @returns whether the main list shows it.
 */
function pinnedToMainList(pkg: PackageView): boolean {
  return !MORE_BUNDLES.includes(pkg.name) || pkg.enabled
}

/**
 * Where an optional bundle sits on both lists: the `EXTENSION_BUNDLES` in their order, then the bundles neither list
 * ranks, then the held-back ones in theirs, so Codex and Claude Code stay last on the More list.
 * @param name - the bundle's package name.
 * @returns the rank; bundles of equal rank keep the order the Host reported.
 */
function optionalBundleRank(name: string): number {
  const ranked = EXTENSION_BUNDLES.indexOf(name)
  if (ranked >= 0) return ranked
  const heldBack = MORE_BUNDLES.indexOf(name)
  return heldBack < 0 ? EXTENSION_BUNDLES.length : EXTENSION_BUNDLES.length + 1 + heldBack
}

/**
 * Order the official optional bundles as both lists show them, so a bundle the profile picks from the More list
 * keeps its place among the neighbours the main list already holds.
 * @param packages - the official bundles the Host offers.
 * @returns the bundles in display order.
 */
function orderOptionalBundles(packages: readonly PackageView[]): PackageView[] {
  return [...packages].sort((a, b) => optionalBundleRank(a.name) - optionalBundleRank(b.name))
}

/** How long a toast holds: long enough to read a failure that names what broke. */
function toastHoldMs(text: string): number {
  return Math.min(8_000, Math.max(3_000, text.length * 80))
}

const PHASE_KEYS = {
  pending: 'rowPhasePending',
  loading: 'rowPhaseLoading',
  active: 'rowPhaseActive',
  failed: 'rowPhaseFailed',
  unloading: 'rowPhaseUnloading',
} satisfies Record<RowPhase, PluginManagerLocaleKey>

/** Status dot naming a root-fiber phase; loading and unloading are live transitions. */
const PHASE_STATES = {
  pending: 'idle',
  loading: 'ongoing',
  active: 'done',
  failed: 'error',
  unloading: 'ongoing',
} satisfies Record<RowPhase, StateDotState>

/** Total count above the component list. */
function partsSummary(rows: readonly PackageRow[], t: Translate): string {
  return t('partsCountTotal', { count: String(rows.length) })
}

/** Switching for a pack's rows: which rows have a write in flight, and the write. */
interface RowToggles {
  readonly busy: (row: PackageRow) => boolean
  readonly onSetEnabled: (row: PackageRow, enabled: boolean) => void
}

/** Configuration for a pack's rows: which rows registered a page of their own, and opening it. */
interface RowConfigure {
  readonly has: (row: PackageRow) => boolean
  readonly open: (row: PackageRow) => void
}

/** Rows beyond this count get a filter box above the list. */
const ROW_FILTER_THRESHOLD = 10

/** The artwork of the official plugins that registered their configuration, by registration id. */
const ITEM_ARTWORK = new Map<string, (props: IconProps) => ReactNode>([
  ['shell', PluginArtworkTerminal],
  ['agent-loop', PluginArtworkLoop],
  ['subagent', PluginArtworkSubagent],
  ['web-search', PluginArtworkSearch],
])

/** An official plugin's card and page artwork; plugins without their own get the default. */
function itemArtwork(id: string, icon?: string): ReactNode {
  if (icon !== undefined && !ITEM_ARTWORK.has(id)) return <PackageArtwork src={icon} />
  const Artwork = ITEM_ARTWORK.get(id) ?? PluginArtworkDefault
  return <Artwork size={CARD_ARTWORK_SIZE} />
}

/** A row's switch: locked, saying why, when the Host refuses to address the row through the profile patch. */
function RowSwitch({ row, title, t, busy, onSetEnabled }: {
  readonly row: PackageRow
  readonly title: string
  readonly t: Translate
  readonly busy: boolean
  readonly onSetEnabled: (row: PackageRow, enabled: boolean) => void
}): ReactNode {
  const locked = row.readOnlyReason !== undefined || row.entryId === undefined
  const onChange = useCallback((enabled: boolean) => { onSetEnabled(row, enabled) }, [onSetEnabled, row])
  return (
    <Switch
      checked={row.enabled}
      label={t('partToggle', { name: title })}
      disabled={busy || locked}
      {...row.readOnlyReason === undefined ? {} : { title: managementText({ code: row.readOnlyReason }, t) }}
      onChange={onChange}
    />
  )
}

/** What a row's state line says: off, or the phase its fiber is in. */
function rowStateText(row: PackageRow, t: Translate): string {
  if (!row.enabled) return t('partOff')
  return row.phase === null ? t('rowStateIdle') : t(PHASE_KEYS[row.phase])
}

/** The dot beside a row: its fiber phase, or idle. */
function rowDotState(row: PackageRow): StateDotState {
  if (!row.enabled || row.phase === null) return 'idle'
  return PHASE_STATES[row.phase]
}

/** A Host metadata diagnostic does not change the package's management permissions. */
function MetadataError({ error, t }: { readonly error: string | undefined; readonly t: Translate }): ReactNode {
  return error === undefined ? null : <p className={css.reason} role="status" data-package-meta-error>{t('metadataError', { error })}</p>
}

/** A failed component keeps its current Host diagnostic beside its controls. */
function RuntimeError({ error }: { readonly error: string | undefined }): ReactNode {
  return error === undefined ? null : <p className={css.reason} role="status" data-plugin-runtime-error>{error}</p>
}

/**
 * A pack's rows as a list in the order the pack declares them: a state dot,
 * the row id, one line saying its state, a configure control for a row that
 * registered a page, and, when the pack is on, a switch. A pack like base
 * carries close to a hundred rows, so a long list gets a filter.
 */
function RowsSection({ rows, t, resolveText, toggle, configure }: {
  readonly rows: readonly PackageRow[]
  readonly t: Translate
  readonly resolveText: ResolveText
  readonly toggle?: RowToggles | undefined
  readonly configure?: RowConfigure | undefined
}): ReactNode {
  const [filter, setFilter] = useState('')
  const onFilterChange = useCallback((event: ChangeEvent<HTMLInputElement>) => { setFilter(event.target.value) }, [])
  // Rows display one language; matching covers every language a value carries.
  const rowIndex = useMemo(() => new TextSearchIndex(rows, row => ({
    fuzzy: [row.rowId, row.moduleName, ...localizedValues(row.meta?.title)],
    substring: localizedValues(row.meta?.description),
  })), [rows])
  const shown = rowIndex.search(filter).map(row => ({ row, ...rowText(row, resolveText) }))
  return (
    <section className={css.detailSection} data-plugin-rows>
      <div className={css.sectionHead}>
        <h4 className={css.sectionTitle}>{t('partsLabel')}</h4>
        {rows.length === 0 ? null : <span className={css.sectionCount}>{partsSummary(rows, t)}</span>}
      </div>
      {rows.length === 0 ? <p className={css.status}>{t('partsEmpty')}</p> : null}
      {rows.length > ROW_FILTER_THRESHOLD
        ? (
          <Input
            type="search"
            className={css.partsFilter as string}
            placeholder={t('partsFilter')}
            aria-label={t('partsFilter')}
            value={filter}
            onChange={onFilterChange}
          />
        )
        : null}
      {rows.length > 0 && shown.length === 0 ? <p className={css.status}>{t('partsFilterEmpty')}</p> : null}
      {shown.length === 0
        ? null
        : (
          <ul className={css.rows}>
            {shown.map(({ row, title, description }) => (
              <li
                key={row.rowId}
                className={css.row}
                data-plugin-row={row.entryId ?? row.rowId}
                {...row.phase === 'failed' ? { 'data-state': 'failed' } : row.enabled ? {} : { 'data-state': 'off' }}
              >
                <div className={css.rowLine}>
                  <span className={css.rowIcon} aria-hidden="true"><PackageArtwork key={row.meta?.icon} src={row.meta?.icon} row /></span>
                  <div className={css.rowMain}>
                    {configure?.has(row) === true
                      ? (
                        <button type="button" className={css.rowOpen} aria-label={t('configureRow', { name: title })} onClick={() => { configure.open(row) }}>
                          <span className={css.rowId}>{title}</span>
                          <IconChevronRightOutlineRegular className={css.rowOpenIcon} aria-hidden="true" />
                        </button>
                      )
                      : <span className={css.rowId}>{title}</span>}
                    {description === undefined ? null : <span className={css.rowModule}>{description}</span>}
                    {title === row.rowId ? null : <code className={css.rowModule}>{row.rowId}</code>}
                    {title === row.moduleName ? null : <code className={css.rowModule}>{row.moduleName}</code>}
                  </div>
                  <span className={css.rowState}>
                    <StateDot state={rowDotState(row)} />
                    {rowStateText(row, t)}
                  </span>
                  {toggle === undefined
                    ? null
                    : <RowSwitch
                      row={row} title={title} t={t} busy={toggle.busy(row)}
                      onSetEnabled={toggle.onSetEnabled}
                    />}
                </div>
                <MetadataError error={row.meta?.error} t={t} />
                <RuntimeError error={row.diagnostic} />
              </li>
            ))}
          </ul>
        )}
    </section>
  )
}

/** Center a highlighted sidebar entry inside its scroll rail without disturbing the detail pane. */
function scrollHighlightedEntry(rail: HTMLElement, entry: Element): void {
  if (rail.hasAttribute('data-mobile')) {
    if (typeof entry.scrollIntoView === 'function') entry.scrollIntoView({ block: 'center', behavior: 'smooth' })
    return
  }
  const entryRect = entry.getBoundingClientRect()
  const railRect = rail.getBoundingClientRect()
  const target = Math.max(0, rail.scrollTop + entryRect.top - railRect.top - (rail.clientHeight - entryRect.height) / 2)
  if (typeof rail.scrollTo === 'function') rail.scrollTo({ top: target, behavior: 'smooth' })
  else rail.scrollTop = target
}

/** Version and package facts; unavailable files retain their recorded dependency spec. */
function PackageFacts({ pkg, t }: { readonly pkg: PackageView; readonly t: Translate }): ReactNode {
  return (
    <dl className={css.facts} data-plugin-source>
      {pkg.version === undefined ? null : (
        <div>
          <dt>{t('sourceVersion')}</dt>
          <dd>{pkg.version}</dd>
        </div>
      )}
      <div>
        <dt>{t('sourceSpec')}</dt>
        <dd>{pkg.source !== undefined ? <code>{pkg.source}</code> : pkg.availability === 'missing'
          ? t(pkg.installed ? 'statusMissingFiles' : 'sourceNotInstalled') : t('sourceBuiltIn')}</dd>
      </div>
      <div>
        <dt>{t('sourcePackageName')}</dt>
        <dd><code data-plugin-name>{pkg.name}</code></dd>
      </div>
      {pkg.installTarget === undefined || pkg.name === '@deepseek-ai/dsh-subagent-codex'
        || pkg.name === '@deepseek-ai/dsh-subagent-claude-code' ? null : (
          <>
            <div>
              <dt>{t('sourceTargetSpec')}</dt>
              <dd><code>{pkg.installTarget.spec}</code></dd>
            </div>
            <div>
              <dt>{t('sourceTargetVersion')}</dt>
              <dd>{pkg.installTarget.version}</dd>
            </div>
          </>
        )}
    </dl>
  )
}

/** The status one card carries: running, off, not running because the Host skipped a selected bundle's layer, or another problem. */
type PackageStatus = 'running' | 'disabled' | 'not-running' | 'problem'

/** The tag each status shows beside the title on a card and on its page; running and off show none. */
const STATUS_TAG_KEYS = {
  'running': undefined,
  'disabled': undefined,
  'not-running': 'statusNotRunning',
  'problem': 'statusProblem',
} satisfies Record<PackageStatus, PluginManagerLocaleKey | undefined>

/** A selected bundle the Host reports an error for is not running when none of its rows has a live entry. */
function packageStatus(pkg: PackageView): PackageStatus {
  if (pkg.enabled && pkg.error !== undefined && pkg.rows.every(row => row.entryId === undefined)) return 'not-running'
  if (pkg.error !== undefined || (pkg.enabled && pkg.rows.some(row => row.phase === 'failed'))) return 'problem'
  return pkg.enabled ? 'running' : 'disabled'
}

/** The danger tag a status carries. */
function StatusTag({ status, t }: { readonly status: PackageStatus; readonly t: Translate }): ReactNode {
  const key = STATUS_TAG_KEYS[status]
  return key === undefined ? null : <Tag className={css.statusTag} tone="danger">{t(key)}</Tag>
}

/**
 * The top bar a detail subpage shares: the crumb leading back, optional icon, and trailing actions.
 */
function DetailTop({ crumbLabel, crumbText, onBack, icon, actions, drag = true }: {
  readonly crumbLabel: string
  readonly crumbText: string
  readonly onBack: () => void
  readonly icon?: ReactNode
  readonly actions?: ReactNode
  readonly drag?: boolean
}): ReactNode {
  return (
    <div className={css.detailTop} data-window-drag={drag ? '' : undefined}>
      <button type="button" className={css.crumb} aria-label={crumbLabel} onClick={onBack}>
        <IconChevronDownOutlineRegular className={css.crumbIcon} aria-hidden="true" />
        <span>{crumbText}</span>
      </button>
      {icon === undefined
        ? null
        : (
          <div className={css.detailHead}>
            <span className={css.cardIcon} aria-hidden="true">{icon}</span>
            {actions}
          </div>
        )}
    </div>
  )
}

/** The registry version a finished version check offers for a package, when it offers one. */
function versionUpdate(check: VersionCheck | undefined): string | undefined {
  return check?.phase === 'done' ? updateCandidate(check.list)?.version : undefined
}

/** Screen-reader announcement during a manual refresh; the Refresh button itself shows the check count. */
function refreshAnnouncement(progress: PluginManagerState['refreshProgress'], t: Translate): string | undefined {
  if (progress?.phase === 'loading') return t('loading')
  if (progress?.phase === 'checking') return t('refreshChecking', { current: String(progress.current), total: String(progress.total) })
  return undefined
}

function needsInstallation(pkg: PackageView): boolean {
  return !pkg.installed && pkg.availability === 'missing'
}

function updateAvailable(pkg: PackageView): boolean {
  const target = pkg.installTarget
  // An update removes the installed package first, so a package that cannot be removed offers none.
  if (!pkg.installed || !pkg.removable || pkg.availability === 'installation' || target === undefined) return false
  return pkg.version !== target.version
    || ((target.spec.startsWith('link:') || pkg.source?.startsWith('link:') === true) && pkg.source !== target.spec)
}

/** One row as the detail slots see it. */
function rowRef(row: PackageRow): PluginRowRef {
  return { rowId: row.rowId, moduleName: row.moduleName, enabled: row.enabled }
}

/** One bundle as the detail slots see it. */
function packageRef(pkg: PackageView): PluginPackageRef {
  return {
    name: pkg.name,
    ...pkg.version === undefined ? {} : { version: pkg.version },
    installed: pkg.installed,
    availability: pkg.availability,
    official: pkg.official,
    enabled: pkg.enabled,
    rows: pkg.rows.map(rowRef),
  }
}

/**
 * @param props Plugin state, localized labels, and the profile update action.
 * @returns The shared enable or disable button for plugin details.
 */
export function PluginEnableButton({
  checked, disabled, label, onChange, primary, busy, title, t,
}: SlotFactoryMap['plugins.detail.toggle']['props'] & PropsLocale<'pluginManager'>): ReactNode {
  const toggle = useCallback(() => { onChange(!checked) }, [onChange, checked])
  let icon: ReactNode = <IconEnableFillMedium size={13} />
  if (busy) icon = <StateDot state="ongoing" />
  else if (checked) icon = <IconDisableOutlineRegular size={13} />
  return (
    <Button variant={!checked && primary ? 'primary' : 'outline'} size="md" className={unified.actionControl}
      role="switch" aria-checked={checked} aria-label={label} title={title} aria-busy={busy || undefined}
      disabled={busy || disabled} onClick={toggle} icon={icon}>
      {t(checked ? 'unifiedDisablePlugin' : 'unifiedEnablePlugin')}
    </Button>
  )
}

/**
 * A built-in official plugin's detail & configuration pane inside the workspace.
 */
function ItemDetail({ item, icon, renderSlot, form }: {
  readonly icon?: string | undefined
  readonly item: OfficialItem
  readonly renderSlot: RenderConfig
  readonly form: ConfigPageForm | undefined
}): ReactNode {
  const subject: PluginsSubject = { kind: 'item', id: item.id }
  return (
    <div className={unified.detail} data-plugin-item-detail={item.id}>
      <div className={unified.hero}>
        <div className={unified.identity}>
          <span className={unified.icon} aria-hidden="true">{itemArtwork(item.id, icon)}</span>
          <div className={unified.headingRow}>
            <h3>{item.label}</h3>
            {renderSlot('plugins.detail.badge', { subject })}
          </div>
          <p className={unified.description}>{renderSlot('plugins.item', { view: 'summary' }, { only: item.id })}</p>
          <div className={unified.actions}>
            {renderSlot('plugins.item.control', { view: 'detail' }, { entryKey: item.id })}
            {renderSlot('plugins.detail.actions', { subject })}
          </div>
        </div>
        {renderSlot('plugins.item.preview', {}, { entryKey: item.id })}
      </div>
      <div className={unified.columns} data-compact="true">
        <div className={unified.main}>
          <section className={unified.section} data-plugin-config>
            {renderSlot('plugins.item', { view: 'page', form }, { only: item.id })}
          </section>
          {renderSlot('plugins.detail.section', { subject })}
        </div>
      </div>
    </div>
  )
}

/**
 * A row's configuration page keeps its technical identity beside local package
 * text and the form supplied by its configuration entry.
 */
function RowDetail({ pkg, row, t, resolveText, onBack, renderSlot, renderFactory, form, sections }: {
  readonly pkg: PackageView
  readonly row: PackageRow
  readonly t: Translate
  readonly resolveText: ResolveText
  readonly onBack: () => void
  readonly renderSlot: RenderConfig
  readonly renderFactory: RenderFactory
  readonly form: ConfigPageForm | undefined
  /** The settings pages the row's module registered, shown when the row registers no configuration of its own. */
  readonly sections: readonly SettingsSectionItem[]
}): ReactNode {
  const { title } = packageText(pkg, resolveText)
  const { title: rowTitle, description } = rowText(row, resolveText)
  const key = rowConfigKey(pkg.name, row.rowId)
  const subject: PluginsSubject = { kind: 'row', pkg: packageRef(pkg), row: rowRef(row) }
  return (
    <div className={css.detail} data-plugin-row-detail={key}>
      <DetailTop
        drag={false}
        crumbLabel={t('backToPackage', { name: title })}
        crumbText={title}
        onBack={onBack}
        icon={<PackageArtwork key={row.meta?.icon} src={row.meta?.icon} row size={CARD_ARTWORK_SIZE} />}
        actions={<div className={css.detailActions}>{renderSlot('plugins.detail.actions', { subject })}</div>}
      />
      <div className={css.detailMain}>
        <div className={css.titleRow}>
          <h3 className={css.detailTitle}>{rowTitle}</h3>
          {renderSlot('plugins.detail.badge', { subject })}
        </div>
        {rowTitle === row.rowId ? null : <p className={css.detailName}><code>{row.rowId}</code></p>}
        <p className={css.detailName}><code>{row.moduleName}</code></p>
        <p className={css.detailDesc}>{description ?? renderSlot('plugins.row.config', { view: 'summary' }, { entryKey: key })}</p>
      </div>
      <MetadataError error={row.meta?.error} t={t} />
      <RuntimeError error={row.diagnostic} />
      <div className={css.detailSections} data-plugin-config>
        {renderSlot('plugins.row.config', { view: 'page', form }, { entryKey: key })}
        {sections.map(section => <Fragment key={section.id}>{renderFactory('settings.section.view', { id: section.id, close: onBack })}</Fragment>)}
        {renderSlot('plugins.detail.section', { subject })}
      </div>
    </div>
  )
}

/** Secondary package actions, with destructive operations behind the shared menu. */
function PackageMoreMenu({ t, busy, onUninstall }: {
  readonly t: Translate
  readonly busy: boolean
  readonly onUninstall: () => void
}): ReactNode {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => { setOpen(false) }, [])
  const toggle = useCallback(() => { setOpen(value => !value) }, [])
  const uninstall = useCallback(() => { setOpen(false); onUninstall() }, [onUninstall])
  const onKeyDown = useCallback((event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!open && event.key === 'ArrowDown') { event.preventDefault(); setOpen(true) }
  }, [open])
  return (
    <Menu open={open} onClose={close} align="end" portal autoFocus anchor={(
      <Button variant="outline" size="md" className={`${unified.actionControl} ${unified.moreAction}`}
        aria-label={t('moreAction')} aria-haspopup="menu" aria-expanded={open} disabled={busy}
        onClick={toggle} onKeyDown={onKeyDown}>
        <IconEllipsisOutlineRegular size={16} aria-hidden="true" />
      </Button>
    )}>
      <MenuItemButton danger disabled={busy} icon={<IconTrashOutlineRegular size={16} />} onSelect={uninstall}>
        {t('uninstall')}
      </MenuItemButton>
    </Menu>
  )
}

/**
 * One package's unified workspace detail pane: hero header with actions, segmented Settings/Overview tabs,
 * and responsive Version/Source rail (or Information tab at narrow widths). Configuration stays mounted across tab switches.
 */
function PackageDetail({
  pkg, t, resolveText, busy, rowBusy, configured, configure, sections, renderSlot, renderFactory, versions, document,
  section, onSection, returnCrumb, onBack, onSetEnabled, onUninstall, onUpdate, onSetRowEnabled, onEnsureVersions,
  onCheckVersions, onUpdateVersion,
}: {
  readonly pkg: PackageView
  /** The package's version check, when one started. */
  readonly versions: VersionCheck | undefined
  /** The bundle's detail document props used for hero preview extraction and Overview rendering. */
  readonly document: BundleDetailSectionProps
  readonly section: 'overview' | 'settings'
  readonly onSection: (section: 'overview' | 'settings') => void
  readonly t: Translate
  readonly resolveText: ResolveText
  readonly busy: boolean
  /** Whether a row has a write in flight. */
  readonly rowBusy: (row: PackageRow) => boolean
  /** Whether the bundle registered a configuration of its own. */
  readonly configured: boolean
  readonly configure: RowConfigure
  /**
   * The settings pages the bundle's own package registered, shown when the bundle has no configuration and no listed
   * row's module is that package.
   */
  readonly sections: readonly SettingsSectionItem[]
  readonly renderSlot: RenderConfig
  readonly renderFactory: RenderFactory
  /** Show a return breadcrumb when opened from a contributed tab such as Discover or Connectors. */
  readonly returnCrumb?: boolean
  readonly onBack: () => void
  readonly onSetEnabled: (enabled: boolean) => void
  readonly onUninstall: () => void
  readonly onUpdate: () => void
  readonly onSetRowEnabled: (row: PackageRow, enabled: boolean) => void
  /** Check a package's versions unless a check already started. */
  readonly onEnsureVersions: (packageName: string) => void
  readonly onCheckVersions: () => void
  /** Ask before installing one listed newer version. */
  readonly onUpdateVersion: (version: string) => void
}): ReactNode {
  const { title, description, beta } = packageText(pkg, resolveText)
  const newer = versionUpdate(versions)
  const status = packageStatus(pkg)
  const subject: PluginsSubject = { kind: 'bundle', pkg: packageRef(pkg) }
  const tabsId = useId()
  const documentKey = bundleDetailKey(document.name, document.version, document.language)
  useEffect(() => {
    document.load(document.name, document.version, document.language, document.fromNpm)
  }, [documentKey, document.details])
  const canUseOfficialPreview = pkg.official || CONNECTOR_BUNDLES.some(bundle => bundle === pkg.name)
  const officialPreview = canUseOfficialPreview ? officialPreviewFile(pkg.name, document.language) : undefined
  const officialPreviewSrc = officialPreview === undefined
    ? undefined
    : document.image(pkg.name, OFFICIAL_PREVIEW_DOCUMENT, officialPreview, document.fromNpm)
  const docImage = canUseOfficialPreview ? bundleDocumentImage(document) : undefined
  const preview: BundleDocumentImage | undefined = officialPreviewSrc === undefined
    ? undefined
    : { src: officialPreviewSrc, alt: docImage?.alt ?? '' }
  const hasOverview = bundleDocumentHasOverview(document, preview !== undefined)
  const hasFiles = pkg.availability !== 'missing'
  const hasMain = hasFiles || hasOverview
  const visibleSection: 'overview' | 'settings' = hasOverview && (section === 'overview' || !hasFiles) ? 'overview' : 'settings'
  const information = useDetailInformation(visibleSection, onSection)
  const compactInfo = hasMain && information.compact
  const needsInstall = needsInstallation(pkg)
  const hasUpdate = updateAvailable(pkg)
  let primaryAction: 'install' | 'upgrade' | 'update' | 'enable' = 'enable'
  if (needsInstall) primaryAction = 'install'
  else if (newer !== undefined) primaryAction = 'upgrade'
  else if (hasUpdate) primaryAction = 'update'
  const enableDisabled = busy || pkg.readOnlyReason !== undefined || (!pkg.enabled && pkg.error !== undefined
    && (pkg.error.code === 'unsupported-platform' || !(pkg.availability === 'missing' && pkg.installTarget !== undefined)))
  const canUninstall = pkg.removable && pkg.readOnlyReason === undefined
  const directUninstall = pkg.error !== undefined && pkg.installed && canUninstall && !pkg.official
    && pkg.availability !== 'installation' && pkg.installTarget === undefined
  const skippedRows = pkg.availability === 'missing' || (pkg.error !== undefined && pkg.rows.length === 0)
  const sectionTab = <T extends 'settings' | 'overview' | 'information'>(value: T, label: string) => (
    { value, label: <span className={css.tabLabel} data-text={label}>{label}</span>, id: `${tabsId}-${value}`, panelId: `${tabsId}-${value}-panel` }
  )
  const tabItems = [
    ...(hasFiles ? [sectionTab('settings', t('unifiedSettings'))] : []),
    ...(hasOverview ? [sectionTab('overview', t('unifiedOverview'))] : []),
    ...(compactInfo ? [sectionTab('information', t('versionsTitle'))] : []),
  ]
  const [firstTab, ...restTabs] = tabItems
  const showTabs = firstTab !== undefined
  const onUpgrade = useCallback(() => { onUpdateVersion(newer as string) }, [onUpdateVersion, newer])
  return (
    <div className={unified.detail} data-plugin-detail={pkg.name}>
      {returnCrumb ? (
        <div className={my.detailBackBar}>
          <button type="button" className={css.crumb} aria-label={t('backToList')} onClick={onBack}>
            <IconChevronDownOutlineRegular className={css.crumbIcon} aria-hidden="true" />
            <span>{t('crumbRoot')}</span>
          </button>
        </div>
      ) : null}
      <PluginDetailHero
        iconSrc={pkg.meta?.icon}
        title={title}
        badges={(
          <>
            {pkg.version === undefined ? null : <Tag className={css.versionTag} tone="neutral">{t('versionTag', { version: pkg.version })}</Tag>}
            {beta ? <Tag className={css.statusTag} tone="info">{t('statusBeta')}</Tag> : null}
            <StatusTag status={status} t={t} />
            {pkg.availability === 'missing' ? <Tag className={css.statusTag}>{t(pkg.installed ? 'statusMissingFiles' : 'statusNotInstalled')}</Tag> : null}
            {renderSlot('plugins.detail.badge', { subject })}
          </>
        )}
        description={description}
        actions={(
          <>
            {pkg.error === undefined ? null : <PackageErrorNotice key={pkg.name} error={pkg.error} t={t} canUninstall={canUninstall} />}
            {hasUpdate && (
              <Button variant={primaryAction === 'update' ? 'primary' : 'outline'} size="md" className={unified.actionControl}
                icon={<IconArrowBigUpOutlineRegular size={13} />}
                disabled={busy} aria-label={t('updateLabel', { name: title })} onClick={onUpdate}>
                {t('update')}
              </Button>
            )}
            {newer === undefined ? null : (
              <Button variant="primary" size="md" className={unified.actionControl}
                icon={<IconArrowBigUpOutlineRegular size={13} />}
                disabled={busy} aria-label={t('versionsUpdateLabel', { version: newer })} onClick={onUpgrade}>
                {t('versionsUpdateLabel', { version: newer })}
              </Button>
            )}
            {needsInstall ? (
              <Button variant="primary" size="md" className={unified.actionControl}
                icon={<IconPackageAddOutlineRegular size={16} />} aria-label={t('installActionLabel', { name: title })}
                disabled={enableDisabled || pkg.installTarget === undefined} onClick={onUpdate}>
                {t('unifiedInstallPlugin')}
              </Button>
            ) : null}
            {(!needsInstall || pkg.enabled) && (!directUninstall || pkg.enabled) && (
              <>
                <span className={css.progressAnnouncement} role="status">
                  {busy ? <StateDot state="ongoing" /> : null}
                  {busy ? t('applyingChange', { name: title }) : ''}
                </span>
                <PluginEnableButton key={pkg.name} t={t} checked={pkg.enabled} primary={primaryAction === 'enable'}
                  label={t('enableToggle', { name: title })} busy={busy} disabled={enableDisabled} onChange={onSetEnabled}
                  title={pkg.readOnlyReason === undefined ? undefined : managementText({ code: pkg.readOnlyReason }, t)} />
              </>
            )}
            {directUninstall && (
              <Button variant="outline" size="md" className={`${css.danger} ${unified.actionControl}`}
                icon={busy ? <StateDot state="ongoing" /> : <IconTrashOutlineRegular size={13} />}
                aria-label={t('uninstallLabel', { name: title })} aria-busy={busy || undefined}
                disabled={busy} onClick={onUninstall}>
                {t('uninstall')}
              </Button>
            )}
            {!directUninstall && canUninstall && (
              <span className={unified.secondaryActions}>
                <PackageMoreMenu key={pkg.name} t={t} busy={busy} onUninstall={onUninstall} />
              </span>
            )}
            <div className={unified.slotActions}>
              {renderSlot('plugins.detail.actions', { subject })}
            </div>
          </>
        )}
        preview={preview}
        previewKey={pkg.name}
        t={t}
      />
      <MetadataError error={pkg.meta?.error} t={t} />
      {pkg.readOnlyReason === undefined || pkg.readOnlyReason === 'management-required' ? null : <p className={css.reason} role="status">{managementText({ code: pkg.readOnlyReason }, t)}</p>}
      <div ref={information.navigationRef} className={unified.sectionNavigation} data-tabs={showTabs ? 'visible' : 'hidden'}>
        {showTabs ? (
          <SegmentedTabs
            className={unified.tabs}
            label={title}
            value={information.value}
            onChange={information.select}
            items={[firstTab, ...restTabs]}
          />
        ) : null}
      </div>
      <div className={unified.columns} data-compact={information.compact}>
        <div className={unified.main} hidden={!hasMain || (compactInfo && information.value === 'information')}>
          {hasFiles && (
            <div
              className={unified.panel}
              hidden={visibleSection !== 'settings'}
              role="tabpanel"
              id={`${tabsId}-settings-panel`}
              aria-labelledby={`${tabsId}-settings`}
            >
              {configured && (
                <section className={unified.section} data-plugin-config>
                  {renderSlot('plugins.bundle.config', { view: 'page' }, { entryKey: pkg.name })}
                </section>
              )}
              {sections.map(entry => (
                <section key={entry.id} className={unified.section} data-plugin-config>
                  {renderFactory('settings.section.view', { id: entry.id, close: onBack })}
                </section>
              ))}
              {!skippedRows && (
                <div className={unified.components}>
                  <RowsSection
                    rows={pkg.rows}
                    t={t}
                    resolveText={resolveText}
                    toggle={pkg.enabled ? { busy: row => busy || rowBusy(row), onSetEnabled: onSetRowEnabled } : undefined}
                    configure={configure}
                  />
                </div>
              )}
              {!configured && sections.length === 0 && skippedRows && (
                <p className={unified.noSettings}>{t('unifiedNoSettings')}</p>
              )}
            </div>
          )}
          {hasOverview ? (
            <div
              className={unified.panel}
              hidden={visibleSection !== 'overview'}
              role="tabpanel"
              id={`${tabsId}-overview-panel`}
              aria-labelledby={`${tabsId}-overview`}
            >
              <div className={unified.document}>
                <BundleDetailSection {...document} />
              </div>
            </div>
          ) : null}
        </div>
        <aside
          className={unified.rail}
          data-package-info
          hidden={compactInfo && information.value !== 'information'}
          role={compactInfo ? 'tabpanel' : 'complementary'}
          id={`${tabsId}-information-panel`}
          aria-labelledby={compactInfo ? `${tabsId}-information` : undefined}
        >
          <section className={`${css.detailSection} ${css.versionInformation}`} data-plugin-versions>
            <VersionSection
              pkg={pkg} check={versions} t={t} busy={busy} onEnsure={onEnsureVersions} onCheck={onCheckVersions} onUpdate={onUpdateVersion}
            />
            <PackageFacts pkg={pkg} t={t} />
          </section>
        </aside>
      </div>
      {renderSlot('plugins.detail.section', { subject })}
    </div>
  )
}

/** Output lines an install run's terminal shows before its middle folds: the first and last six of a long pnpm log. */
const INSTALL_TERMINAL_LINES = 12

/** The install terminal's display copy, from the tab's dictionary. */
function terminalLabels(t: Translate): TerminalBlockLabels {
  return {
    commandLine: line => t('terminalCommandLine', { n: String(line) }),
    /* v8 ignore next -- the Host reports a killed pnpm as a null exit code, never a signal name; the label interface needs one */
    signal: signal => t('terminalSignal', { signal }),
    exitCode: code => t('terminalExitCode', { code: String(code) }),
    noExitCode: t('terminalNoExitCode'),
    running: t('terminalRunning'),
    failed: t('terminalFailed'),
    done: t('terminalDone'),
    copy: t('terminalCopy'),
    copied: t('terminalCopied'),
    noOutput: t('terminalNoOutput'),
    collapseAria: t('terminalCollapseAria'),
    collapse: t('terminalCollapse'),
    expandAria: hidden => t('terminalExpandAria', { n: String(hidden) }),
    expand: hidden => t('terminalExpand', { n: String(hidden) }),
  }
}

/** The sentence under the field for a spec the check refused. */
const INPUT_PROBLEM_KEYS = {
  'invalid-spec': 'installProblemInvalid',
  'already-installed': 'installProblemInstalled',
  'shipped': 'installProblemShipped',
  'not-found': 'installProblemNotFound',
  'not-a-package': 'installProblemNotPackage',
  'not-a-bundle': 'installProblemNotBundle',
  'network': 'installProblemNetwork',
  'unknown': 'installProblemUnknown',
} satisfies Record<InstallInputError['problem'], PluginManagerLocaleKey>

/** One row of the install guide: a spec form's title, its example, and where the person finds it. */
interface GuideExample {
  readonly key: string
  readonly titleKey: PluginManagerLocaleKey
  readonly exampleKey: PluginManagerLocaleKey
  readonly hintKey: PluginManagerLocaleKey
}

/** The spec form the install guide shows, with an example the person can drop into the field. */
const GUIDE_EXAMPLES = [
  { key: 'id', titleKey: 'installGuideIdTitle', exampleKey: 'installGuideIdExample', hintKey: 'installGuideIdHint' },
] as const satisfies readonly GuideExample[]

/** The one-line reading of a classified pnpm failure. */
const FAILURE_KIND_KEYS = {
  'pnpm-missing': 'installFailurePnpmMissing',
  'timeout': 'installFailureTimeout',
  'not-found': 'installFailureNotFound',
  'no-matching-version': 'installFailureNoMatchingVersion',
  'network': 'installFailureNetwork',
  'disk-full': 'installFailureDiskFull',
  'permission': 'installFailurePermission',
  'build-blocked': 'installFailureBuildBlocked',
  'integrity': 'installFailureIntegrity',
  'unknown': 'installFailureGeneric',
} satisfies Record<PluginInstallFailureKind, PluginManagerLocaleKey>

/** The navigation value of the page's own tab; contributed tabs use their registration ids. */
const INSTALLED_TAB = 'installed'

/** The heading of each screen past the spec. */
const SCREEN_TITLE_KEYS = {
  starting: 'installStarting',
  running: 'installingTitle',
  cancelling: 'installCancelling',
  applying: 'installApplying',
  unconfirmed: 'installUnconfirmedTitle',
  unknown: 'installUnknownTitle',
  done: 'installedTitle',
  failed: 'installFailedTitle',
} satisfies Record<Exclude<InstallState['phase'], 'idle' | 'checking'>, PluginManagerLocaleKey>

/** What the spec's kind reads as when the package carries no description of its own. */
const SUBJECT_KIND_KEYS = {
  registry: undefined,
  path: 'installSubjectPath',
  git: 'installSubjectGit',
  tarball: 'installSubjectTarball',
} satisfies Record<InstallSubject['kind'], PluginManagerLocaleKey | undefined>

/** A check no registry answered names every registry asked; any other refusal reads by its problem. */
function inputProblemSentence(problem: InstallInputError, t: Translate, resolved: string | null): string {
  const asked = problem.registries ?? []
  return problem.problem === 'network' && asked.length > 1
    ? t('installProblemNetworkAll', { registries: registryList(asked, t, resolved) })
    : t(INPUT_PROBLEM_KEYS[problem.problem], { reason: problem.reason })
}

/** The registries asked, by name, in the dictionary's list form. */
function registryList(registries: readonly Registry[], t: Translate, resolved: string | null): string {
  return registries.map(registry => registryText(registry, t, resolved).name).join(t('registryListSeparator'))
}

/** An option's name with its host in tertiary text, unless the host is the name. */
function registryOption(registry: Registry, t: Translate, resolved: string | null): ReactNode {
  const { name, host } = registryText(registry, t, resolved)
  return name === host ? name : <>{name}{' '}<span className={css.registryHint}>{host}</span></>
}

/**
 * The failed screen's one line: a pnpm failure by its kind, a refusal by its
 * code, any other failure in the Host's words; the run's output stays behind the details.
 * A run the Host laid at the spec's own host says so; one it laid at a registry
 * names every registry asked when there were several.
 */
function failureText(failure: InstallState['failure'], t: Translate, install?: Pick<InstallState, 'attempts' | 'subject' | 'registries'>): string {
  if (failure === null) return t('installFailureGeneric')
  // A compatibility refusal is the package's own answer, whatever pnpm's exit classified the run as.
  if (failure.error?.code === 'incompatible-version') return managementText({ ...failure.error, installing: true }, t)
  // Blocked scripts the Host could not name leave the person to allow them in the profile's pnpm settings by hand.
  if (failure.kind === 'build-blocked' && !failure.pendingBuilds?.length) return t('installFailureBuildBlockedManual')
  const host = install?.subject?.host
  if (failure.failedAt === 'spec-host' && host !== undefined) return t('installFailureNetworkHost', { host })
  const asked = install?.attempts?.registries ?? []
  if (failure.failedAt === 'registry' && (failure.kind === 'network' || failure.kind === 'timeout') && asked.length > 1) {
    return t('installFailureNetworkAll', { registries: registryList(asked, t, install?.registries?.resolved ?? null) })
  }
  if (failure.kind !== undefined) return t(FAILURE_KIND_KEYS[failure.kind])
  if (failure.error !== undefined) return managementText(failure.error, t)
  if (failure.reason !== '') return failure.reason
  // An enabled install that failed applying the bundle names that step, never the install command it already finished.
  return failure.stage === 'enable' && failure.enabled === true ? t('installFailedEnabling') : t('installFailureGeneric')
}

interface SubjectLines {
  readonly spec: string
  readonly title: string
  readonly description?: string | undefined
  readonly version?: string | undefined
  /** A confirmed version is named by its tab, so the spec follows as reference text. */
  readonly showSpec: boolean
}

/** The package an install is about: its name, one-liner, version, and, when `showSpec` is set, its spec. */
function SubjectBlock({ lines, t }: { readonly lines: SubjectLines; readonly t: Translate }): ReactNode {
  return (
    <div className={css.subject} data-install-subject={lines.spec}>
      <p className={css.subjectName}>{lines.title}</p>
      {lines.description === undefined ? null : <p className={css.subjectDesc}>{lines.description}</p>}
      {lines.version === undefined ? null : <p className={css.subjectMeta}>{t('installVersion', { version: lines.version })}</p>}
      {lines.showSpec ? <p className={css.subjectSpec}>{lines.spec}</p> : null}
    </div>
  )
}

/** The checked package as the Host read it before installing; a confirmed version keeps its tab's name and version. */
function SubjectCard({ subject, confirmed, t }: {
  readonly subject: InstallSubject
  readonly confirmed: InstallState['confirmed']
  readonly t: Translate
}): ReactNode {
  const kindKey = SUBJECT_KIND_KEYS[subject.kind]
  return (
    <SubjectBlock t={t} lines={{
      spec: subject.spec,
      title: confirmed?.title ?? subject.name ?? subject.spec,
      description: subject.description ?? (kindKey === undefined ? undefined : t(kindKey)),
      version: subject.version ?? confirmed?.version,
      showSpec: confirmed !== undefined,
    }} />
  )
}

/** Track one install field's composition, including Safari's 10ms post-composition Enter window. */
function useInstallComposition(active: boolean) {
  const composition = useRef({ active: false, until: 0 })
  useEffect(() => { composition.current = { active: false, until: 0 } }, [active])
  return {
    onCompositionStart: () => { composition.current.active = true },
    onCompositionEnd: () => { composition.current = { active: false, until: Date.now() + 10 } },
    onBlur: () => { composition.current = { active: false, until: 0 } },
    isComposing: (event: KeyboardEvent) => event.isComposing || Reflect.get(event, 'keyCode') === 229
      || composition.current.active || Date.now() < composition.current.until,
  }
}

function GuideExampleFillButton({ example, label, ariaLabel, disabled, onEditSpec }: {
  readonly example: string
  readonly label: string
  readonly ariaLabel: string
  readonly disabled: boolean
  readonly onEditSpec: (text: string) => void
}): ReactNode {
  const onClick = useCallback(() => { onEditSpec(example) }, [onEditSpec, example])
  return (
    <Button
      variant="outline"
      size="sm"
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={onClick}
    >
      {label}
    </Button>
  )
}

/**
 * The install dialog: the spec and its check, then the installing, installed,
 * and failed screens over the same subject card. A failed run that left
 * install scripts undecided shows them for approval in place of plain retry.
 */
function InstallDialog({
  install, t, onClose, onEditSpec, onRun, onCancel, onReconcile, onToggleDetails, onEnableNow, onApproveBuilds,
  onToggleRegistry, onChooseRegistry, onChangeRegistry, onUseGithubMirror, Portal,
}: {
  readonly install: InstallState
  readonly t: Translate
  /** Portal that places the registry options in the application document's body. */
  readonly Portal: ReturnType<GlobalStandardProps['useDocumentPortal']>
  readonly onClose: () => void
  readonly onEditSpec: (text: string) => void
  readonly onRun: () => void
  readonly onCancel: () => void
  readonly onReconcile: () => void
  readonly onToggleDetails: () => void
  readonly onEnableNow: () => void
  readonly onApproveBuilds: () => void
  readonly onToggleRegistry: () => void
  readonly onChooseRegistry: (choice: RegistryChoice) => void
  /** From the failed screen: back to the spec with the registry options unfolded. */
  readonly onChangeRegistry: () => void
  readonly onUseGithubMirror: () => void
}): ReactNode {
  const errorId = useId()
  const templateHintId = useId()
  const guideId = useId()
  const registryId = useId()
  const registryErrorId = useId()
  const [guideOpen, setGuideOpen] = useState(false)
  const [customRegistryDraft, setCustomRegistryDraft] = useState('')
  const { phase } = install
  // The registry options float over the dialog from their toggle, so unfolding them never adds to its height;
  // the store folds them when a run starts, so they show at the spec only.
  const registryToggleRef = useRef<HTMLButtonElement | null>(null)
  const registryPanelRef = useRef<HTMLFieldSetElement | null>(null)
  const registryCustomRef = useRef<HTMLInputElement | null>(null)
  const registryShown = install.registryOpen && phase === 'idle'
  const specComposition = useInstallComposition(install.open && phase === 'idle')
  const registryComposition = useInstallComposition(install.open && registryShown)
  const registryAnchorName = `--dsh-registry-${registryId.replace(/[^\w-]/g, '')}`
  useEffect(() => {
    if (registryShown && install.registryError) registryCustomRef.current?.focus()
  }, [registryShown, install.registryError])
  // The hook only ever asks to close.
  useDismissOnOutsidePointer(registryToggleRef, registryShown, onToggleRegistry, registryPanelRef)
  // Escape folds the options and goes no further: the dialog under them listens for the same key.
  const onRegistryKeyDown = useCallback((event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    onToggleRegistry()
  }, [onToggleRegistry])
  const anotherWay = asksMirror(install)
  const onGithubRecovery = useCallback((): void => {
    // The mirror is already asked, so the form opens with the package-name guide.
    if (anotherWay) setGuideOpen(true)
    onUseGithubMirror()
  }, [anotherWay, onUseGithubMirror])
  if (githubRecoveryRegistry(install) !== undefined) {
    return (
      <Modal
        open={install.open}
        onClose={onClose}
        title={t(install.failure?.kind === 'timeout' ? 'installGithubTimeoutTitle' : 'installGithubFailedTitle')}
        closeLabel={t('close')}
        description={t('installGithubFailedDescription')}
        footer={(
          <>
            <Button variant="outline" onClick={onClose}>{t('cancel')}</Button>
            <Button
              variant="primary"
              autoFocus
              onClick={onGithubRecovery}
            >
              {t(anotherWay ? 'installTryAnotherWay' : 'installUseGithubMirror')}
            </Button>
          </>
        )}
      />
    )
  }
  if ((phase === 'idle' || phase === 'checking') && install.confirmed !== undefined) {
    // A confirmed spec has no form to return to: the dialog names the plugin and version above the spec, with its
    // check, a refusal with a retry, or, after a cancelled run, Install.
    const checking = phase === 'checking'
    const problem = install.inputError
    return (
      <Modal
        open={install.open}
        onClose={onClose}
        title={t(problem === null ? 'installConfirmedTitle' : 'installConfirmedRefused')}
        closeLabel={t('close')}
        className={css.installDialog as string}
        footer={checking ? undefined : (
          <>
            <Button variant="outline" onClick={onClose}>{t('close')}</Button>
            <Button variant="primary" autoFocus onClick={onRun}>{t(problem === null ? 'installRun' : 'retry')}</Button>
          </>
        )}
      >
        <div className={css.installBody} data-install-phase={phase}>
          <SubjectBlock t={t} lines={{ spec: install.spec, ...install.confirmed, showSpec: true }} />
          {checking
            ? <p className={`${css.status} ${css.statusWithDot}`} role="status"><StateDot state="ongoing" />{t('installChecking')}</p>
            : problem === null
              ? null
              : (
                <p className={css.inputError} role="alert">{inputProblemSentence(problem, t, install.registries?.resolved ?? null)}</p>
              )}
        </div>
      </Modal>
    )
  }
  if (phase === 'idle' || phase === 'checking') {
    const checking = phase === 'checking'
    const empty = install.spec.trim() === ''
    const choice = install.registry
    const resolved = install.registries?.resolved ?? null
    const chosenTitle = choice.kind === 'custom' ? t('registryCustom') : registryText(choice.registry, t, resolved).name
    const inputSentence = install.inputError === null ? null : inputProblemSentence(install.inputError, t, resolved)
    const templateHint = install.spec === INSTALL_GIT_EXAMPLE
      ? t('installGitTemplateHint')
      : install.spec === INSTALL_PATH_EXAMPLE ? t('installPathTemplateHint') : null
    return (
      <Modal
        open={install.open}
        onClose={onClose}
        title={t('installTitle')}
        closeLabel={t('close')}
        {...install.mirrorRecovery ? {} : { description: t('installDescription') }}
        className={css.installDialog as string}
        contentClassName={css.installContent as string}
        footer={(
          <div className={css.installFooter}>
            <p className={css.installSafety} role="note">
              <IconWarningOutlineRegular size={14} aria-hidden="true" />
              <span className={css.installSafetyText}>
                <span>{t('installGuideSafety')}</span>
                <span>{t('installUpgradeNotice')}</span>
              </span>
            </p>
            <Button variant="primary" className={css.wide} disabled={checking || empty} aria-busy={checking} onClick={onRun}>
              {checking ? <StateDot state="ongoing" /> : null}
              {t(checking ? 'installChecking' : 'installRun')}
            </Button>
          </div>
        )}
      >
        <div className={css.installBody}>
          <div className={css.installField}>
            <input
              type="text"
              autoFocus={install.mirrorRecovery === true}
              data-modal-autofocus
              value={install.spec}
              placeholder={t('installSpecPlaceholder')}
              disabled={checking}
              aria-label={t(install.mirrorRecovery ? 'installPackageLabel' : 'installSpecLabel')}
              aria-invalid={install.inputError !== null}
              aria-describedby={inputSentence !== null ? errorId : templateHint !== null ? templateHintId : undefined}
              onChange={(event) => { onEditSpec(event.currentTarget.value) }}
              onCompositionStart={specComposition.onCompositionStart}
              onCompositionEnd={specComposition.onCompositionEnd}
              onBlur={specComposition.onBlur}
              onKeyDown={(event) => {
                if (specComposition.isComposing(event.nativeEvent)) return
                if (event.key === 'Enter' && !empty && !checking) onRun()
              }}
            />
          </div>
          {inputSentence === null
            ? null
            : <p id={errorId} className={css.inputError} role="alert">{inputSentence}</p>}
          {inputSentence === null && templateHint !== null
            ? <p id={templateHintId} className={css.templateHint} role="status">{templateHint}</p>
            : null}
          <div className={css.optionsRow}>
            <button
              type="button"
              className={css.guideToggle}
              aria-expanded={guideOpen}
              aria-controls={guideId}
              onClick={() => { setGuideOpen(open => !open) }}
            >
              <IconChevronDownOutlineRegular className={css.guideChevron} aria-hidden="true" />
              <span>{t(guideOpen ? 'installGuideHide' : 'installGuideToggle')}</span>
            </button>
            <button
              ref={registryToggleRef}
              style={{ anchorName: registryAnchorName }}
              type="button"
              className={css.registryToggle}
              aria-expanded={install.registryOpen}
              aria-controls={registryId}
              aria-haspopup="dialog"
              disabled={checking}
              onClick={onToggleRegistry}
            >
              <span>{t('registryToggle')}</span>
              {' '}
              <span className={css.registryChosen}>{chosenTitle}</span>
              <IconChevronDownOutlineRegular className={css.guideChevron} aria-hidden="true" />
            </button>
          </div>
          {guideOpen
            ? (
              <div id={guideId} className={css.guide} data-install-guide>
                <ol className={css.guideList}>
                  {GUIDE_EXAMPLES.map(({ key, titleKey, exampleKey, hintKey }) => (
                    <li key={key} className={css.guideItem}>
                      <div className={css.guideMain}>
                        <span className={css.guideTitle}>{t(titleKey)}</span>
                        <span className={css.guideHint}>{t(hintKey)}</span>
                        <span className={css.guideExample}>
                          <span className={css.guideExampleLabel}>{t('installGuideExampleLabel')}</span>
                          <code>{t(exampleKey)}</code>
                        </span>
                      </div>
                      <GuideExampleFillButton
                        example={t(exampleKey)}
                        label={t('installGuideFill')}
                        ariaLabel={t('installGuideFillAria', { example: t(exampleKey) })}
                        disabled={checking}
                        onEditSpec={onEditSpec}
                      />
                    </li>
                  ))}
                </ol>
              </div>
            )
            : null}
          {registryShown && <Portal onKeyDownCapture={onRegistryKeyDown}>
            <fieldset
              ref={registryPanelRef}
              id={registryId}
              className={css.registry}
              style={{ positionAnchor: registryAnchorName }}
              data-install-registry
              aria-label={t('registryLegend')}
              onKeyDown={(event) => {
                if (event.key !== 'Tab' || event.ctrlKey || event.altKey || event.metaKey || event.nativeEvent.isComposing) return
                event.preventDefault()
                event.stopPropagation()
                const radio = event.currentTarget.querySelector<HTMLInputElement>('input[type="radio"]:checked')
                const field = registryCustomRef.current
                if (event.shiftKey && event.target === field) radio?.focus()
                else if (!event.shiftKey && event.target !== field) field?.focus()
                else {
                  onToggleRegistry()
                  registryToggleRef.current?.focus()
                }
              }}
            >
              {offeredRegistries(install.registries).map((registry) => {
                const checked = choice.kind === 'offered' && choice.registry === registry
                return (
                  <label key={registry ?? ''} className={css.registryOption} data-checked={checked}>
                    <input type="radio" name={registryId} checked={checked} onChange={() => {
                      if (choice.kind === 'custom') setCustomRegistryDraft(choice.url)
                      onChooseRegistry({ kind: 'offered', registry })
                    }} />
                    <span className={css.registryTitle}>{registryOption(registry, t, resolved)}</span>
                  </label>
                )
              })}
              <div className={css.registryOption} data-checked={choice.kind === 'custom'}
                onClick={(event) => {
                  // Keep label activation from moving focus back to the radio.
                  if ((event.target as Partial<Element>).matches?.('input') !== true) event.preventDefault()
                  registryCustomRef.current?.focus()
                }}>
                <label className={css.registryCustomPick}>
                  <input
                    type="radio"
                    name={registryId}
                    checked={choice.kind === 'custom'}
                    onChange={() => {
                      onChooseRegistry({ kind: 'custom', url: customRegistryDraft })
                      registryCustomRef.current?.focus()
                    }}
                  />
                  <span className={css.registryTitle}><span>{t('registryCustom')}</span></span>
                </label>
                <input
                  ref={registryCustomRef}
                  type="text"
                  className={css.registryCustomField}
                  aria-label={t('registryCustom')}
                  placeholder={t('registryCustomPlaceholder')}
                  value={choice.kind === 'custom' ? choice.url : customRegistryDraft}
                  aria-invalid={install.registryError}
                  aria-describedby={install.registryError ? registryErrorId : undefined}
                  onFocus={() => {
                    if (pointerModality() && choice.kind !== 'custom') onChooseRegistry({ kind: 'custom', url: customRegistryDraft })
                  }}
                  onChange={(event) => { onChooseRegistry({ kind: 'custom', url: event.currentTarget.value }) }}
                  onCompositionStart={registryComposition.onCompositionStart}
                  onCompositionEnd={registryComposition.onCompositionEnd}
                  onBlur={registryComposition.onBlur}
                  onKeyDown={(event) => {
                    if (registryComposition.isComposing(event.nativeEvent)) return
                    if (event.key === 'Enter' && !empty) onRun()
                  }}
                />
                {install.registryError
                  ? <p id={registryErrorId} className={css.inputError} role="alert">{t('registryCustomInvalid')}</p>
                  : null}
                <span className={css.registryHint}>{t('registryCustomHint')}</span>
              </div>
            </fieldset>
          </Portal>}
        </div>
      </Modal>
    )
  }
  const heading = t(phase === 'done' && install.subject?.bundled ? 'installBundledTitle' : SCREEN_TITLE_KEYS[phase])
  const pending = isInstallPending(phase)
  // A settled screen whose install never reported a run can say the details received no terminal output.
  const settledDetails = phase === 'failed' || phase === 'done' || phase === 'unknown'
  const cancellable = phase === 'starting' || phase === 'running' || phase === 'unconfirmed'
  const stoppable = cancellable || phase === 'failed' || phase === 'unknown'
  const failure = install.failure
  const uncertainty = failure?.uncertainty
  const uncertaintyText = failure?.uncertainty === undefined ? null : t(({
    result: 'installResultUnconfirmed',
    cancellation: phase === 'applying' ? 'installApplyingCancellationError' : 'installCancelUnconfirmed',
    acceptance: 'installAwaitingAcceptance',
  } as const)[failure.uncertainty], { reason: failure.reason })
  const pendingBuilds = phase === 'failed' ? install.failure?.pendingBuilds ?? [] : []
  const approvable = pendingBuilds.length > 0
  const firstRun = install.runs[0]
  // The registries the Host asked, once there is more than one: the attempt under way while it runs, a badge on each run.
  const asked = install.attempts !== null && install.attempts.registries.length > 1 ? install.attempts : null
  const current = asked === null ? undefined : asked.registries.at(-1)
  const previous = asked === null ? undefined : asked.registries.at(-2)
  const resolved = install.registries?.resolved ?? null
  const attemptLine = pending && asked !== null && current !== undefined && previous !== undefined
    ? t('installAttempt', {
      previous: registryText(previous, t, resolved).name, registry: registryText(current, t, resolved).name,
      index: String(asked.registries.length), total: String(asked.total),
    })
    : null
  // Another registry is worth offering only for a failure the Host laid at the one it asked.
  const changeable = phase === 'failed' && !approvable && install.failure?.failedAt === 'registry' && install.confirmed === undefined
  const subject = install.subject
  return (
    <Modal open={install.open} onClose={onClose} title={heading} headless className={css.installDialog as string}>
      <div className={css.wizard} data-install-phase={phase}>
        <div className={css.wizardHead}>
          {phase === 'done' || (install.confirmed !== undefined && !pending)
            ? <span />
            : (
              <button type="button" className={css.wizardBack} aria-label={t(install.confirmed !== undefined ? 'cancel' : pending ? 'installCancelAndEdit' : 'installEditAria')}
                disabled={!stoppable} onClick={onCancel}>
                <IconChevronLeftOutlineMedium aria-hidden="true" />
                <span>{t(install.confirmed !== undefined ? 'cancel' : pending ? 'installCancelAndEdit' : 'installEdit')}</span>
              </button>
            )}
          <button
            type="button"
            className={css.wizardClose}
            aria-label={t(cancellable ? 'installCloseCancels' : 'close')}
            onClick={onClose}
          >
            <IconCloseOutlineMedium size={14} />
          </button>
        </div>
        <div className={css.wizardScroll}>
          <div className={css.wizardHero}>
            <span className={css.wizardIcon} data-state={pending ? 'ongoing' : phase === 'done' ? 'done' : 'error'} aria-hidden="true">
              {pending
                ? <StateDot state="ongoing" size={28} />
                : phase === 'done'
                  ? <IconCheckCircleFillRegular size={28} />
                  : <IconWarningOutlineRegular size={28} />}
            </span>
            <h2 className={css.wizardTitle} role={phase === 'failed' ? 'alert' : 'status'}>{heading}</h2>
            {phase === 'done' && subject?.bundled ? <p className={css.wizardSub}>{t('installBundledDescription')}</p> : null}
            {phase === 'failed' ? <p className={css.wizardSub}>{failureText(install.failure, t, install)}</p> : null}
            {phase === 'failed' && failure?.stage === 'enable' && failure.enabled === true
              && (failure.error !== undefined || failure.reason !== '')
              ? <p className={css.wizardSub}>{t('installFailedEnabling')}</p>
              : null}
            {attemptLine === null ? null : <p className={css.wizardSub}>{attemptLine}</p>}
            {uncertaintyText === null ? null : <p className={css.wizardSub} role="alert">{uncertaintyText}</p>}
            {phase === 'unknown' ? <p className={css.wizardSub}>{t('installUnknownDescription')}</p> : null}
          </div>
          {subject === null
            ? null
            : <SubjectCard subject={phase === 'done' && install.installedVersion !== null ? { ...subject, version: install.installedVersion } : subject} confirmed={install.confirmed} t={t} />}
          {approvable
            ? <BuildApproval names={pendingBuilds} t={t} onApprove={onApproveBuilds} />
            : null}
          {phase === 'done' && install.installed === null
            ? <p className={css.result} role="status">{t('installDoneNothing')}</p>
            : null}
          {phase === 'done' && install.restartRequired
            ? <p className={css.resultWarn} role="status">{restartText('installDoneRestart', install.restartReason, t)}</p>
            : null}
          {phase === 'done' && subject?.kind === 'registry' && subject.name !== undefined && subject.version !== undefined
            && install.installedVersion !== null && install.installedVersion !== subject.version
            // A fallback registry can serve another release than the one inspected, so only a single-registry run is explained.
            && (install.attempts?.registries.length ?? 1) === 1
            ? (
              <p className={css.resultWarn} role="status">
                {t('installDoneOtherVersion', {
                  installed: install.installedVersion, version: subject.version, exact: `${subject.name}@${subject.version}`,
                })}
              </p>
            )
            : null}
          {phase === 'done' && install.approvedBuilds.length > 0
            ? <p className={css.result} role="status">{t('installDoneApproved', { names: install.approvedBuilds.join(', ') })}</p>
            : null}
          <div className={css.wizardFoot}>
            {subject?.bundled ? null : (
              <button type="button" className={css.detailsToggle} aria-expanded={install.detailsOpen} onClick={onToggleDetails}>
                <span>{t(install.detailsOpen ? 'installDetailsHide' : 'installDetailsShow')}</span>
                <IconChevronDownOutlineRegular className={css.detailsChevron} aria-hidden="true" />
              </button>
            )}
            {uncertainty === 'result' ? <Button variant="outline" size="sm" className={css.footAction} onClick={onReconcile}>{t('installReconcile')}</Button> : null}
            {pending
              ? (
                <Button variant="outline" size="sm" className={css.footAction} disabled={!cancellable} onClick={onCancel}>
                  {t(phase === 'cancelling' ? 'installCancelling' : 'installCancel')}
                </Button>
              )
              : null}
            {phase === 'failed' && !approvable
              ? (
                <span className={css.wizardActions}>
                  {changeable
                    ? <Button variant="outline" size="sm" className={css.footAction} onClick={onChangeRegistry}>{t('installChangeRegistry')}</Button>
                    : null}
                  <Button variant="primary" size="sm" className={css.footAction} onClick={onRun}>{t('installRetry')}</Button>
                </span>
              )
              : null}
          </div>
          {install.detailsOpen
            ? (
              <div className={css.detailsBody}>
                {firstRun !== undefined
                  ? <p className={css.installLocation}>{t('installLocation', { dir: firstRun.cwd })}</p>
                  : settledDetails
                    ? <p className={css.installLocation}>{t('installDetailsNoOutput')}</p>
                    : null}
                {install.runs.map((run, index) => {
                  const registry = asked?.registries[index]
                  return (
                    <div key={run.jobId} className={css.run}>
                      {registry === undefined
                        ? null
                        : <p className={css.attemptBadge}>{t('installAttemptBadge', { index: String(index + 1), registry: registryText(registry, t, resolved).name })}</p>}
                      <TerminalBlock
                        command={run.command}
                        output={run.output}
                        running={run.exitCode === undefined}
                        exitCode={run.exitCode}
                        maxLines={INSTALL_TERMINAL_LINES}
                        labels={{ ...terminalLabels(t), ...phase === 'cancelling' ? { failed: t('installCancelledShort') } : {} }}
                        className={css.terminal}
                      />
                    </div>
                  )
                })}
                {install.logPath === null
                  ? null
                  : <p className={css.installLocation}>{t('installLogPath', { path: install.logPath })}</p>}
              </div>
            )
            : null}
        </div>
        {phase === 'done' && (
          install.installed !== null && install.subject?.selection !== true
            ? <Button variant="primary" className={css.wide} disabled={install.enabling} aria-busy={install.enabling} onClick={onEnableNow}>{t('installEnableNow')}</Button>
            : <Button variant="primary" className={css.wide} onClick={onClose}>{t('installClose')}</Button>
        )}
      </div>
    </Modal>
  )
}

/** The confirmation an uninstall waits on. */
function ConfirmDialog({ name, t, onConfirm, onCancel }: {
  readonly name: string
  readonly t: Translate
  readonly onConfirm: () => void
  readonly onCancel: () => void
}): ReactNode {
  return (
    <Modal
      open
      onClose={onCancel}
      title={t('confirmUninstallTitle', { name })}
      closeLabel={t('close')}
      description={t('confirmUninstallDescription')}
      footer={(
        <>
          <Button variant="outline" onClick={onCancel}>{t('cancel')}</Button>
          <Button variant="primary" className={css.dangerButton} onClick={onConfirm}>
            {t('confirmUninstall')}
          </Button>
        </>
      )}
    />
  )
}

function ActionFailureDialog({ title, target, detail, t, onClose }: {
  readonly title: string
  readonly target?: string | undefined
  readonly detail: string
  readonly t: Translate
  readonly onClose: () => void
}): ReactNode {
  const { copied, onCopy } = useClipboardCopy(detail)
  return (
    <Modal open title={title} closeLabel={t('close')} onClose={onClose} footer={(
      <>
        <Button variant="outline" onClick={onCopy}>{t(copied ? 'terminalCopied' : 'terminalCopy')}</Button>
        <Button variant="primary" onClick={onClose}>{t('close')}</Button>
      </>
    )}>
      {target && <div className={css.failureTarget}>{target}</div>}
      <div className={css.actionDiagnostic}>{detail}</div>
    </Modal>
  )
}

/** Render the plugin manager: two-column My Plugins workspace, contributed tabs, install/update dialogs, and confirmations. */
export function PluginManagerPage(props: PluginManagerPageProps): ReactNode {
  const { t, ensure, renderSlot, resolveText } = props
  const Portal = props.useDocumentPortal()
  const configurations = props.useConfigurations(snapshot => snapshot.view?.namespaces)
  const formFor = (id: string): ConfigPageForm | undefined => {
    if (!configurations?.some(view => view.ns === id)) return undefined
    const form = props.configForm<Record<string, unknown>>(id)
    return { state: form.getSnapshot(), mutate: (ops, revision) => form.mutate(ops, revision) }
  }
  const rememberedView = props.useStore(storeState => storeState.view), { setView, setTab } = props.actions
  const mineCompact = props.useMediaQuery('(max-width: 767px)')
  const [mineMobileDetail, setMineMobileDetail] = useState(
    () => rememberedView.kind !== 'list' && rememberedView.kind !== 'empty',
  )
  const mineWorkspace = useRef<HTMLDivElement>(null)
  const mineBack = useRef<HTMLButtonElement>(null)
  const mineListScroll = useRef(0)
  const mineFocus = useRef<'list' | 'detail' | null>(null)
  const pageBody = useRef<HTMLDivElement>(null)
  const state = props.usePluginManager(snapshot => snapshot)
  const ledger = props.useConfigLedger(snapshot => snapshot)
  const detailTabs = props.useStore(storeState => storeState.detailTabs)
  const expandedGroupIds = props.useStore(storeState => storeState.expandedGroups)
  const expandedGroups = useMemo(() => new Set(expandedGroupIds), [expandedGroupIds])
  const navScrollTop = props.useStore(storeState => storeState.navScrollTop)
  const detailScrollTop = props.useStore(storeState => storeState.detailScrollTop)
  const sidebarWidth = props.useStore(storeState => storeState.sidebarWidth)
  const detailScrollRef = useRef(detailScrollTop)
  const detailScrollRestored = useRef(false)
  const tabs = props.usePluginTabs(snapshot => snapshot)
  const sections = props.useSections(snapshot => snapshot)
  const bundleDetails = props.useBundleDetails(snapshot => snapshot)
  const language = props.useLocale(snapshot => snapshot.active)
  const colorScheme = props.useTheme(snapshot => snapshot.active.colorScheme)
  const selectedTab = props.useStore(storeState => storeState.tab)
  // A contributed tab that left the ledger falls back to Installed, and stays there when it returns.
  const tab = tabs.some(item => item.id === selectedTab) ? selectedTab : INSTALLED_TAB
  useEffect(() => { if (tab !== selectedTab) setTab(tab) }, [tab, selectedTab, setTab])
  const tabsId = useId()
  const [activation, setActivation] = useState<string | null>(null)
  useEffect(() => { ensure() }, [ensure])

  const previousMineView = useRef(rememberedView)
  useLayoutEffect(() => {
    const changed = previousMineView.current !== rememberedView
    previousMineView.current = rememberedView
    if (!changed) return
    if (!mineCompact) {
      detailScrollRef.current = 0
      ;(pageBody.current as HTMLDivElement).scrollTop = 0
    }
    if (rememberedView.kind === 'list' || rememberedView.kind === 'empty') {
      setMineMobileDetail(false)
      return
    }
    if (mineCompact) mineFocus.current = 'detail'
    setMineMobileDetail(true)
  }, [rememberedView, mineCompact])

  useLayoutEffect(() => {
    const workspace = mineWorkspace.current
    const intent = mineFocus.current
    mineFocus.current = null
    if (workspace === null || pageBody.current === null) return
    const active = document.activeElement
    const hiddenFocus = active instanceof HTMLElement && active.closest('[hidden]') !== null && workspace.contains(active)
    if (intent === null && !hiddenFocus) return
    if (mineCompact && intent !== null) {
      pageBody.current.scrollTop = intent === 'list' ? mineListScroll.current : 0
    }
    const target = mineCompact && mineMobileDetail
      ? mineBack.current
      : workspace.querySelector<HTMLElement>('nav [aria-current="page"]') ?? workspace.querySelector<HTMLElement>('nav button')
    if (target !== null) focusWithoutRing(target, { preventScroll: true })
  }, [mineCompact, mineMobileDetail])

  // Installation highlights visible sidebar entries without changing the user's current tab or detail scroll.
  const { highlight, clearHighlight } = { highlight: state.highlight, clearHighlight: props.clearHighlight }
  useEffect(() => {
    if (highlight === null) return
    const navigation = mineWorkspace.current?.querySelector<HTMLElement>('nav') ?? null
    if (navigation !== null && !navigation.hidden) {
      const rail = navigation.hasAttribute('data-mobile')
        ? navigation
        : navigation.querySelector<HTMLElement>('[data-plugin-scroll-list]')
      const entry = rail?.querySelector(`[data-plugin-package="${highlight}"]`) ?? null
      if (rail !== null && entry !== null) scrollHighlightedEntry(rail, entry)
    }
    const timer = setTimeout(clearHighlight, HIGHLIGHT_MS)
    return () => { clearTimeout(timer) }
  }, [highlight, clearHighlight])

  const closeFailure = useCallback(() => { setFailureDialog(null) }, [])
  const [failureDialog, setFailureDialog] = useState<{ title: string; target: string | undefined; detail: string } | null>(null)
  const failure = state.notice?.kind === 'failed' ? state.notice : undefined
  const error = failure?.error
  const detail = error?.code === 'operation-error' ? error.diagnostic?.trim() || undefined : undefined
  const noticeLine = state.notice === null || state.notice.kind === 'refresh-failed' ? null : noticeText(state.notice, t)

  const desktop = 'dshDesktop' in globalThis
  const listed = useMemo(() => state.packages.filter(pkg => !HIDDEN_BUNDLES.has(pkg.name)
    && (desktop || !DESKTOP_ONLY_BUNDLES.has(pkg.name))
    && (pkg.listedByDefault !== false || pkg.enabled || pkg.installed || rowsRunning(pkg))
    && (pkg.installed || pkg.official || pkg.error !== undefined)), [state.packages, desktop])
  const listedByName = useMemo(() => new Map(listed.map(pkg => [pkg.name, pkg])), [listed])
  const ownedBySections = useMemo(
    () => new Set(sections.flatMap(section => section.snapshot.ownedPackages ?? [])),
    [sections],
  )
  const mine = useMemo(() => listed.filter(pkg => !pkg.official), [listed])
  const installedMine = useMemo(() => mine.filter(pkg => !ownedBySections.has(pkg.name)), [mine, ownedBySections])
  const official = useMemo(() => listed.filter(pkg => pkg.official), [listed])
  // Official extensions stay ordered consistently between folded and expanded sidebar states.
  const ordered = useMemo(() => orderOptionalBundles(official), [official])
  const rowModules = useMemo(() => new Set(listed.flatMap(pkg => pkg.rows.map(row => row.moduleName))), [listed])
  const sectionsOf = (pkg: PackageView, row: PackageRow): readonly SettingsSectionItem[] =>
    ledger.rows.has(rowConfigKey(pkg.name, row.rowId)) ? [] : ledger.sections.filter(section => section.module === row.moduleName)
  const bundleSections = (pkg: PackageView): readonly SettingsSectionItem[] => ledger.bundles.has(pkg.name) || rowModules.has(pkg.name)
    ? []
    : ledger.sections.filter(section => section.module === pkg.name)

  const loaded = state.status === 'ready' || state.status === 'error'
  const refreshing = state.refreshStatus !== 'idle'
  const retrying = state.refreshStatus === 'retrying'
  const onInstalled = tab === INSTALLED_TAB

  useLayoutEffect(() => {
    if (!onInstalled || mineCompact) {
      detailScrollRestored.current = false
      return
    }
    if (!loaded || detailScrollRestored.current) return
    detailScrollRestored.current = true
    detailScrollRef.current = detailScrollTop
    const body = pageBody.current as HTMLDivElement
    body.scrollTop = detailScrollTop
  }, [onInstalled, mineCompact, loaded, detailScrollTop])

  useLayoutEffect(() => {
    if (!onInstalled || mineCompact) return
    return () => { props.actions.setDetailScrollTop(detailScrollRef.current) }
  }, [onInstalled, mineCompact, props.actions])
  const view = rememberedView
  const showPendingLanding = (state.status === 'idle' || state.status === 'loading')
    && (view.kind === 'list' || view.kind === 'empty')

  const activeSection = view.kind === 'section' ? sections.find(section => section.id === view.sectionId) : undefined
  const activeSectionEntry = view.kind === 'section'
    ? activeSection?.snapshot.entries.find(entry => entry.id === view.entryId)
    : undefined
  const activeSectionPkg = activeSectionEntry?.packageName === undefined
    ? undefined
    : listedByName.get(activeSectionEntry.packageName)

  const openPkg = view.kind === 'package' || view.kind === 'row'
    ? listedByName.get(view.name)
    : activeSectionPkg
  const openItem = view.kind === 'item' ? ledger.items.find(item => item.id === view.id) : undefined
  const openRow = view.kind === 'row' && openPkg !== undefined ? openPkg.rows.find(row => row.rowId === view.rowId) : undefined
  const openSection = view.kind === 'section' && activeSection !== undefined && activeSectionPkg === undefined
    ? { sectionId: activeSection.id, entryId: view.entryId }
    : undefined

  // Trigger initial version checks for unselected installed registry plugins so pending-update dots appear promptly.
  useEffect(() => {
    if (!loaded || state.status !== 'ready' || state.install.open) return
    for (const pkg of mine) {
      if (pkg.name !== openPkg?.name && pkg.installed && pkg.update === 'registry' && state.versions[pkg.name] === undefined) {
        props.ensureVersions(pkg.name)
      }
    }
  }, [loaded, state.status, state.install.open, state.versions, mine, openPkg?.name, props.ensureVersions])

  const contributedTab = onInstalled ? undefined : tabs.find(item => item.id === tab)
  const tabPage = view.kind === 'tabPage' && view.tab === tab ? view.page : undefined
  const returnTab = (view.kind === 'package' || view.kind === 'row') && 'returnTab' in view ? view.returnTab : undefined
  const validReturnTab = returnTab !== undefined && tabs.some(item => item.id === returnTab) ? returnTab : undefined

  const installedPanel = tabs.length === 0
    ? {}
    : { role: 'tabpanel', id: `${tabsId}-${INSTALLED_TAB}-panel`, 'aria-labelledby': `${tabsId}-${INSTALLED_TAB}` }
  const tabPanel = tabPage === undefined
    ? { role: 'tabpanel', id: `${tabsId}-${tab}-panel`, 'aria-labelledby': `${tabsId}-${tab}` }
    : {}

  const activationJump = useRef<string | null>(null)
  const activated = listed.find(pkg => pkg.name === activation && pkg.enabled && !state.busy.includes(pkg.name))
  useEffect(() => {
    if (activation === null) {
      activationJump.current = null
      return
    }
    if (!activated || state.install.open || !onInstalled || activationJump.current === activated.name) return
    activationJump.current = activated.name
    props.actions.setDetailTab(activated.name, 'settings')
    setView({ kind: 'package', name: activated.name })
    ;(pageBody.current as HTMLDivElement).scrollTop = 0
  }, [activation, activated, state.install.open, onInstalled, props.actions, setView])

  const setBundleEnabled = useCallback((name: string, enabled: boolean): void => {
    setActivation(enabled ? name : null)
    props.setEnabled(name, enabled)
  }, [props.setEnabled])
  const setRowEnabled = useCallback((row: PackageRow, enabled: boolean): void => {
    /* v8 ignore next -- a row without a live entry has its switch disabled */
    if (row.entryId !== undefined) props.setRowEnabled(row.entryId, enabled)
  }, [props.setRowEnabled])
  const configure = (pkg: PackageView): RowConfigure => ({
    has: row => ledger.rows.has(rowConfigKey(pkg.name, row.rowId)) || sectionsOf(pkg, row).length > 0,
    open: (row) => {
      // Cancel any pending activation jump so opening a row configuration is not overwritten when enable settles.
      activationJump.current = pkg.name
      setTab(INSTALLED_TAB)
      setView({ kind: 'row', name: pkg.name, rowId: row.rowId, ...returnTab === undefined ? {} : { returnTab } })
    },
  })

  const announcement = refreshAnnouncement(state.refreshProgress, t)
  const updatePkg = state.update === null ? undefined : state.packages.find(pkg => pkg.name === state.update?.packageName)
  const packageBusy = (pkg: PackageView): boolean => bundleBusy(state, pkg.name)

  const selectSectionEntry = useCallback((sectionId: string, entryId: string): void => {
    if (mineCompact) {
      mineListScroll.current = (pageBody.current as HTMLDivElement).scrollTop
      mineFocus.current = 'detail'
    }
    setMineMobileDetail(true)
    setActivation(null)
    setTab(INSTALLED_TAB)
    setView({ kind: 'section', sectionId, entryId })
  }, [mineCompact, setTab, setView])

  const rowIcons = useMemo(() => new Map(state.packages.flatMap(pkg =>
    pkg.rows.flatMap(row => row.meta?.icon ? [[row.rowId, row.meta.icon] as const] : []))), [state.packages])

  const packageEntry = (
    pkg: PackageView,
    prefix: 'package' | 'experimental',
    overrides?: { readonly label?: string; readonly iconSrc?: string | undefined },
  ) => {
    const { title } = packageText(pkg, resolveText)
    return {
      id: `${prefix}:${pkg.name}`,
      label: overrides?.label ?? title,
      packageName: pkg.name,
      searchTitles: localizedValues(pkg.meta?.title),
      enabled: pkg.enabled,
      needsInstall: needsInstallation(pkg),
      status: packageStatus(pkg),
      iconSrc: pkg.meta?.icon ?? overrides?.iconSrc,
      highlighted: state.highlight === pkg.name,
      hasUpdate: updateAvailable(pkg) || versionUpdate(state.versions[pkg.name]) !== undefined,
    }
  }

  const mineGroups = [
    {
      id: 'installed',
      label: t('bundlesTitle'),
      initiallyVisibleCount: 10,
      entries: installedMine.map(pkg => packageEntry(pkg, 'package')),
    },
    {
      id: 'builtin',
      label: t('basicTitle'),
      entries: ledger.items.map(item => ({
        id: `item:${item.id}`,
        label: item.label,
        itemId: item.id,
        iconSrc: rowIcons.get(item.id),
        iconKind: item.id,

      })),
    },
    ...sections.map((section) => {
      const { action, initiallyVisibleCount } = section.snapshot
      let headerAction: MyPluginGroup['headerAction']
      if (action !== undefined) {
        headerAction = action.items === undefined
          ? {
            label: action.label,
            active: openSection?.sectionId === section.id && openSection.entryId === action.entryId,
            onClick: () => { selectSectionEntry(section.id, action.entryId) },
          }
          : {
            label: action.label,
            items: action.items,
          }
      }
      return {
        id: section.id,
        label: section.snapshot.label,
        keepWhenEmpty: action !== undefined,
        ...(initiallyVisibleCount === undefined ? {} : { initiallyVisibleCount, pinEnabled: true }),
        ...(headerAction === undefined ? {} : { headerAction }),
        entries: section.snapshot.entries.map((entry) => {
          const pkg = entry.packageName === undefined ? undefined : listedByName.get(entry.packageName)
          if (pkg !== undefined) return packageEntry(pkg, 'package', { label: entry.label, iconSrc: entry.iconSrc })
          return {
            id: `section:${section.id}:${entry.id}`,
            label: entry.label,
            ...(entry.packageName === undefined ? {} : { packageName: entry.packageName }),
            ...(entry.enabled === undefined ? {} : { enabled: entry.enabled }),
            iconSrc: entry.iconSrc,
            customToggle: entry.toggle,
          }
        }),
      }
    }),
    {
      id: 'experimental',
      label: t('extensionsTitle'),
      initiallyVisibleIds: ordered.filter(pinnedToMainList).map(pkg => `experimental:${pkg.name}`),
      entries: ordered.map(pkg => packageEntry(pkg, 'experimental')),
    },
  ]

  let mineSelected: string | undefined
  if (openPkg !== undefined) mineSelected = `${openPkg.official ? 'experimental' : 'package'}:${openPkg.name}`
  else if (openItem !== undefined) mineSelected = `item:${openItem.id}`
  else if (openSection !== undefined) mineSelected = `section:${openSection.sectionId}:${openSection.entryId}`

  const selectMine = useCallback((id: string, section: 'overview' | 'settings' = 'settings'): void => {
    if (id.startsWith('section:')) {
      const rest = id.slice(8)
      const separator = rest.indexOf(':')
      selectSectionEntry(rest.slice(0, separator), rest.slice(separator + 1))
      return
    }
    if (mineCompact) {
      mineListScroll.current = (pageBody.current as HTMLDivElement).scrollTop
      mineFocus.current = 'detail'
    }
    setMineMobileDetail(true)
    setActivation(null)
    if (id.startsWith('item:')) {
      setTab(INSTALLED_TAB)
      setView({ kind: 'item', id: id.slice(5) })
      return
    }
    const separator = id.indexOf(':')
    const name = id.slice(separator + 1)
    props.actions.setDetailTab(name, section)
    setTab(INSTALLED_TAB)
    setView({ kind: 'package', name })
  }, [selectSectionEntry, mineCompact, props.actions, setTab, setView])

  const hasAnyEntries = installedMine.length > 0
    || ledger.items.length > 0
    || ordered.length > 0
    || sections.some(section => section.snapshot.entries.length > 0 || section.snapshot.action !== undefined)
  const sync = props.useClientSync(snapshot => snapshot)
  const showEmptyNotice = loaded && !hasAnyEntries && state.status !== 'error' && sync.failures.length === 0
  const leaveDetail = useCallback((): void => {
    if (returnTab !== undefined) {
      setTab(validReturnTab ?? INSTALLED_TAB)
      setView({ kind: 'list' })
      return
    }
    if (mineCompact) {
      mineFocus.current = 'list'
      setMineMobileDetail(false)
    }
  }, [returnTab, validReturnTab, mineCompact, setTab, setView])

  const onTabChange = useCallback((next: string): void => {
    if (next === INSTALLED_TAB) setMineMobileDetail(false)
    setTab(next)
  }, [setTab])
  const onCloseTabPage = useCallback((): void => { setView({ kind: 'list' }) }, [setView])
  const openPkgName = openPkg?.name ?? ''
  const onBackFromRow = useCallback((): void => {
    setView({ kind: 'package', name: openPkgName, ...returnTab === undefined ? {} : { returnTab } })
  }, [openPkgName, returnTab, setView])
  const isRowBusy = useCallback(
    (row: PackageRow): boolean => row.entryId !== undefined && state.busy.includes(rowKey(row.entryId)),
    [state.busy],
  )
  const onOpenPkgSection = useCallback(
    (nextSection: 'settings' | 'overview'): void => { props.actions.setDetailTab(openPkgName, nextSection) },
    [props.actions, openPkgName],
  )
  const onOpenPkgSetEnabled = useCallback(
    (enabled: boolean): void => { setBundleEnabled(openPkgName, enabled) },
    [setBundleEnabled, openPkgName],
  )
  const onOpenPkgUninstall = useCallback((): void => { props.uninstall(openPkgName) }, [props.uninstall, openPkgName])
  const onOpenPkgUpdate = useCallback((): void => { props.update(openPkgName) }, [props.update, openPkgName])
  const onOpenPkgCheckVersions = useCallback((): void => { props.checkVersions(openPkgName) }, [props.checkVersions, openPkgName])
  const onOpenPkgUpdateVersion = useCallback(
    (version: string): void => { props.openUpdate(openPkgName, version) },
    [props.openUpdate, openPkgName],
  )
  const onEnableInstalled = useCallback((): void => {
    setActivation(state.install.installed)
    props.enableInstalled()
  }, [state.install.installed, props.enableInstalled])

  let workspaceDetail: ReactNode = null
  if (showPendingLanding) {
    workspaceDetail = <WorkspaceEmptyState title={t('mineSelectTitle')} hint={t('mineSelectHint')} colorScheme={colorScheme} />
  } else if (!loaded) {
    if (state.status === 'loading') {
      workspaceDetail = <PluginDetailSkeleton label={t('loading')} />
    } else if (state.status === 'unavailable') {
      workspaceDetail = (
        <p className={`${css.status} ${css.statusWithDot}`} role="status">
          <StateDot state="idle" />{t('unavailable')}
        </p>
      )
    }
  } else if (openPkg !== undefined && openRow !== undefined) {
    workspaceDetail = (
      <RowDetail
        pkg={openPkg}
        row={openRow}
        form={formFor(openRow.rowId)}
        sections={sectionsOf(openPkg, openRow)}
        renderFactory={props.renderFactorySlot}
        t={t}
        resolveText={resolveText}
        renderSlot={renderSlot}
        onBack={onBackFromRow}
      />
    )
  } else if (openPkg !== undefined) {
    workspaceDetail = (
      <PackageDetail
        key={openPkg.name}
        pkg={openPkg}
        t={t}
        resolveText={resolveText}
        busy={packageBusy(openPkg)}
        rowBusy={isRowBusy}
        configured={ledger.bundles.has(openPkg.name)}
        configure={configure(openPkg)}
        sections={bundleSections(openPkg)}
        renderFactory={props.renderFactorySlot}
        renderSlot={renderSlot}
        section={detailTabs[openPkg.name] ?? 'settings'}
        onSection={onOpenPkgSection}
        returnCrumb={returnTab !== undefined}
        document={{
          name: openPkg.name,
          version: openPkg.version,
          fromNpm: openPkg.availability === 'missing',
          language,
          details: bundleDetails,
          t,
          load: props.loadDetail,
          retry: props.retryDetail,
          image: props.detailImage,
        }}
        onBack={leaveDetail}
        onSetEnabled={onOpenPkgSetEnabled}
        onUninstall={onOpenPkgUninstall}
        onUpdate={onOpenPkgUpdate}
        onSetRowEnabled={setRowEnabled}
        versions={state.versions[openPkg.name]}
        onEnsureVersions={props.ensureVersions}
        onCheckVersions={onOpenPkgCheckVersions}
        onUpdateVersion={onOpenPkgUpdateVersion}
      />
    )
  } else if (openItem !== undefined) {
    workspaceDetail = <ItemDetail icon={rowIcons.get(openItem.id)} form={formFor(openItem.id)} item={openItem} renderSlot={renderSlot} />
  } else if (openSection !== undefined) {
    workspaceDetail = (
      <div data-plugin-section-detail={openSection.sectionId}>
        {renderSlot('plugins.section.detail', {
          entryId: openSection.entryId,
          install: props.installFrom,
          openPackage: (name) => {
            props.actions.setDetailTab(name, 'settings')
            setTab(INSTALLED_TAB)
            setView({ kind: 'package', name })
          },
          selectEntry: (entryId) => { selectSectionEntry(openSection.sectionId, entryId) },
          clearSelection: () => { setView({ kind: 'empty' }) },
        }, { entryKey: openSection.sectionId })}
      </div>
    )
  } else if (showEmptyNotice) {
    workspaceDetail = <p className={css.empty}>{t('empty')}</p>
  } else {
    workspaceDetail = (
      <WorkspaceEmptyState
        title={t(hasAnyEntries ? 'mineSelectTitle' : 'mineEmptyTitle')}
        hint={t(hasAnyEntries ? 'mineSelectHint' : 'mineEmptyHint')}
        colorScheme={colorScheme}
      />
    )
  }

  return (
    <section className={css.page} data-plugin-panel aria-busy={state.status === 'loading' || refreshing}>
      <div
        className={css.pageBody}
        ref={pageBody}
        data-plugin-body
        onScroll={(event) => {
          if (onInstalled && !mineCompact) detailScrollRef.current = event.currentTarget.scrollTop
        }}
      >
        {tabPage === undefined && (
          <div
            className={`${css.pageBar} ${css.pageBarWorkspace}${tabs.length > 0 ? ` ${css.pageBarWithTabs}` : ''}`}
            data-plugin-bar
          >
            <header className={css.pageHead} data-window-drag>
              <div className={css.pageHeading}>
                <h1 className={css.pageTitle} data-plugin-header-part="title">{t('title')}</h1>
              </div>
              <div className={css.toolbar} data-plugin-toolbar data-plugin-header-part="toolbar" hidden={!onInstalled}>
                {announcement === undefined ? null : <span role="status" className={css.progressAnnouncement}>{announcement}</span>}
                <Tooltip label={t('refresh')} delayMs={500} focusDelayMs={500} side="bottom" portal disabled={!loaded || refreshing}>
                  <Button variant="outline" size="sm" className={css.addButton} aria-label={t('refresh')} aria-busy={refreshing}
                    disabled={!loaded || refreshing} onClick={props.refresh}
                    icon={refreshing ? <StateDot state="ongoing" size={13} /> : <IconRefreshOutlineRegular size={13} />}>
                    {state.refreshProgress?.phase === 'checking'
                      ? <span className={`${css.toolbarLabel} ${css.refreshCount}`}>{t('refreshCount', { current: String(state.refreshProgress.current), total: String(state.refreshProgress.total) })}</span>
                      : <span className={css.toolbarLabel}>{t('refresh')}</span>}
                  </Button>
                </Tooltip>
                {state.install.requestId === undefined
                  ? <AddPluginMenu t={t} disabled={!loaded} openInstall={props.openInstall} renderSlot={renderSlot} />
                  : (
                    <Tooltip label={t('installViewTask')} side="bottom" delayMs={500} focusDelayMs={500} portal disabled={!loaded}>
                      <Button variant="primary" size="sm" className={css.addButton} icon={<IconPlusOutlineRegular size={13} />}
                        aria-label={t('installViewTask')} disabled={!loaded} onClick={props.openInstall}>
                        <span className={css.toolbarLabel}>{t('installViewTask')}</span>
                      </Button>
                    </Tooltip>
                  )}
              </div>
              {tabs.length > 0 && (
                <div className={css.pageTabs} data-plugin-header-part="tabs">
                  <SegmentedTabs
                    className={css.pageTabList}
                    label={t('tabsLabel')}
                    value={tab}
                    onChange={onTabChange}
                    items={[
                      { value: INSTALLED_TAB, label: <span className={css.tabLabel} data-text={t('installedTab')}>{t('installedTab')}</span>, id: `${tabsId}-${INSTALLED_TAB}`, panelId: `${tabsId}-${INSTALLED_TAB}-panel` },
                      ...tabs.map(item => ({ value: item.id, label: <span className={css.tabLabel} data-text={item.label}>{item.label}</span>, id: `${tabsId}-${item.id}`, panelId: `${tabsId}-${item.id}-panel` })),
                    ]}
                  />
                </div>
              )}
            </header>
          </div>
        )}
        {contributedTab !== undefined && (
          <div className={tabPage === undefined ? css.tabPanel : css.tabPage} {...tabPanel}>
            {tabPage !== undefined && (
              <DetailTop
                crumbLabel={t('backToPackage', { name: contributedTab.label })}
                crumbText={contributedTab.label}
                onBack={onCloseTabPage}
              />
            )}
            {renderSlot('plugins.tab', {
              install: props.installFrom,
              update: props.openGitUpdate,
              openPackage: (name) => {
                props.actions.setDetailTab(name, 'settings')
                setTab(INSTALLED_TAB)
                setView({ kind: 'package', name, returnTab: tab })
              },
              page: tabPage,
              openPage: (page) => { setView({ kind: 'tabPage', tab, page }) },
              closePage: () => { setView({ kind: 'list' }) },
            }, { only: tab })}
          </div>
        )}
        {onInstalled && (
          <div
            ref={mineWorkspace}
            className={`${my.workspace} ${css.myWorkspace}`}
            data-compact={mineCompact || undefined}
            style={!mineCompact && sidebarWidth !== null
              ? { '--mine-sidebar-width': `${String(sidebarWidth)}px` } as CSSProperties
              : undefined}
            {...installedPanel}
          >
            {!showEmptyNotice && (
              <MyPluginsWorkspace
                loading={state.status === 'loading' && state.packages.length === 0}
                notices={(
                  <>
                    {(retrying || (state.status === 'error' && !refreshing)) && (
                      <FailureNotice className={css.readError} message={t('error')} retryLabel={t('retry')}
                        retryBusy={retrying} onRetry={props.refresh} />
                    )}
                    <ClientSyncNotice sync={sync} t={t} retry={props.retryClient} />
                  </>
                )}
                announceLoading={mineCompact || showPendingLanding}
                compact={mineCompact}
                hidden={mineCompact && mineMobileDetail}
                groups={mineGroups}
                selected={mineSelected}
                onSelect={selectMine}
                expandedGroups={expandedGroups}
                onToggleGroup={props.actions.toggleGroup}
                initialScrollTop={navScrollTop}
                onScrollTopChange={props.actions.setNavScrollTop}
                sidebarWidth={sidebarWidth}
                onResizeSidebar={props.actions.setSidebarWidth}
                t={t}
              />
            )}
            <div className={my.detailPane} hidden={mineCompact && !mineMobileDetail}>
              {mineCompact && (
                <div className={my.mobileBar}>
                  <button
                    ref={mineBack}
                    type="button"
                    className={my.back}
                    onClick={() => {
                      mineFocus.current = 'list'
                      setMineMobileDetail(false)
                    }}
                  >
                    <IconChevronLeftOutlineMedium size={18} aria-hidden="true" />
                    <span>{t('mineBackToList')}</span>
                  </button>
                </div>
              )}
              <div
                className={my.content}
                data-empty={showPendingLanding || (loaded && openPkg === undefined && openItem === undefined
                  && openSection === undefined && !showEmptyNotice) || undefined}
              >
                {workspaceDetail}
                {activated !== undefined && !state.install.open && (
                  renderSlot('plugins.bundle.activation', {
                    packageName: activated.name,
                    onDismiss: () => { setActivation(null) },
                    onOpenDetails: () => {
                      setActivation(null)
                      props.actions.setDetailTab(activated.name, 'settings')
                      setView({ kind: 'package', name: activated.name })
                    },
                  }, { entryKey: activated.name })
                )}
              </div>
            </div>
          </div>
        )}
        {state.notice !== null && noticeLine !== null && (
          <Toast
            key={state.notice.seq}
            text={noticeLine}
            icon={<IconWarningOutlineRegular />}
            {...detail === undefined ? {} : {
              actions: [{
                prefix: t('failureDetailsPrefix'),
                label: t('packageErrorShow'),
                onClick: () => {
                  setFailureDialog({ title: noticeLine, target: failure?.packageName, detail })
                  props.dismissNotice()
                },
              }],
            }}
            holdMs={toastHoldMs(noticeLine)}
            onDone={props.dismissNotice}
          />
        )}
      </div>
      {failureDialog && <ActionFailureDialog {...failureDialog} t={t} onClose={closeFailure} />}
      {state.update === null ? null : (
        <UpdateDialog
          update={state.update}
          title={updatePkg === undefined ? state.update.packageName : packageText(updatePkg, resolveText).title}
          t={t}
          onRun={props.runUpdate}
          onClose={props.closeUpdate}
          onToggleOutput={props.toggleUpdateOutput}
          onApproveBuilds={props.approveUpdateBuildsAndRetry}
        />
      )}
      <InstallDialog
        install={state.install}
        t={t}
        Portal={Portal}
        onClose={props.closeInstall}
        onEditSpec={props.editInstallSpec}
        onRun={props.runInstall}
        onCancel={props.cancelInstall}
        onReconcile={props.reconcileInstall}
        onToggleDetails={props.toggleInstallDetails}
        onEnableNow={onEnableInstalled}
        onApproveBuilds={props.approveBuildsAndRetry}
        onToggleRegistry={props.toggleRegistryOptions}
        onChooseRegistry={props.chooseRegistry}
        onChangeRegistry={props.changeRegistry}
        onUseGithubMirror={props.useGithubMirror}
      />
      {state.confirm === null ? null : (
        <ConfirmDialog
          name={packageText(
            state.packages.find(pkg => pkg.name === state.confirm?.packageName) ?? { name: state.confirm.packageName },
            resolveText,
          ).title}
          t={t}
          onConfirm={props.confirm}
          onCancel={props.cancelConfirm}
        />
      )}
    </section>
  )
}
