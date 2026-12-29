/** Native permission status, runtime preferences, and revocable application consent on the existing plugin page. */
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react'
import { Button, IconLayersOutlineRegular, IconSettingsOutlineRegular, IconWarningOutlineRegular, Modal, Switch, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { assertNever } from '@deepseek-ai/dsh-util-values'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { CuaApplicationGrant, CuaSystemPermissionState } from '../access-types.ts'
import type { PermissionFace, PermissionView } from './controller.ts'
import type { CuaPermissionLocaleKey, NS } from './locales.ts'
import css from './PermissionPanel.module.css'

/** Renderer-bound permission observation and localized controls. */
export type PermissionProps = InjectFace<PermissionFace> & PropsLocale<typeof NS>

/** Navigation and dismissal for the permissions required on first use. */
export type PermissionSetupProps = PermissionProps & { onDismiss: () => void; onOpenDetails: () => void }

/** Fields of the ui-cua profile entry that the permission page edits. */
export interface CuaPreferences {
  enabled: boolean
  blockSystemInput: boolean
  blockPreview: boolean
  blockAnimations: boolean
}

/** The permission page lets the user toggle live previews, operation animations, and system input requests. */
export type PermissionPanelProps = PermissionProps & InjectFace<{
  hooks: { cuaInputPreference: ConfigForm<CuaPreferences> }
  /** Whether this Client runs in the Desktop application, the only place live previews are cast. */
  desktopApp: boolean
  setSystemInputBlocked: (blocked: boolean) => Promise<boolean>
  setPreviewBlocked: (blocked: boolean) => Promise<boolean>
  setAnimationsBlocked: (blocked: boolean) => Promise<boolean>
}>

/** One preference write: whether it is pending, and the failure a refused or failed write leaves. */
function usePreferenceWrite(write: (blocked: boolean) => Promise<boolean>, t: PermissionProps['t']) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = useCallback(async (blocked: boolean) => {
    setSaving(true)
    setError(null)
    try { if (!await write(blocked)) setError(t('inputNotSaved')) }
    catch (error) { setError(error instanceof Error ? error.message : String(error)) }
    finally { setSaving(false) }
  }, [write, t])
  return { saving, error, save }
}

/** Unsupported system input has no setting; an unanswered query keeps its place. */
function systemInputShown(state: PermissionView): boolean {
  return state.systemInput.value?.blocked !== null
}

/** A visual preference applies only while a loaded plugin provides it; an unanswered query keeps its place. */
function featureShown(query: PermissionView['previewAvailable']): boolean {
  return query.value ?? query.error === null
}

function IntroParagraph({ t }: Pick<PermissionProps, 't'>) {
  const [before, after] = t('intro').split('{caution}')
  return <p>{before}<strong className={css.introCaution}>{t('introCaution')}</strong>{after}</p>
}

function TogglePreference({
  t, useCuaPermissions, useCuaInputPreference, availability, field, titleKey, bodyKey, write,
}: PermissionPanelProps & {
  availability: 'previewAvailable' | 'animationsAvailable'
  field: 'blockPreview' | 'blockAnimations'
  titleKey: CuaPermissionLocaleKey
  bodyKey: CuaPermissionLocaleKey
  write: (blocked: boolean) => Promise<boolean>
}) {
  const state = useCuaPermissions(value => value)
  const form = useCuaInputPreference(value => value)
  const { saving, error, save } = usePreferenceWrite(write, t)
  const saveVisible = useCallback((visible: boolean) => { void save(!visible) }, [save])
  const descriptionId = useId()
  const query = state[availability]
  return <div>
    <div className={css.permission}>
      <div><strong>{t(titleKey)}</strong><p id={descriptionId}>{t(bodyKey)}</p></div>
      <Switch checked={form.value?.[field] !== true} label={t(titleKey)} describedBy={descriptionId}
        className={query.value === null ? css.pendingHint : undefined}
        disabled={form.status !== 'ready' || !form.writable || query.value === null || state.changing || saving}
        onChange={saveVisible} />
    </div>
    {error !== null && <div className={css.notice} role="alert">
      <span className={css.error}>{t('settingFailed', { message: error })}</span>
    </div>}
  </div>
}

function SystemInputSetting({ t, useCuaPermissions, useCuaInputPreference, setSystemInputBlocked, refresh }: PermissionPanelProps) {
  const state = useCuaPermissions(value => value)
  const { systemInput, changing } = state
  const form = useCuaInputPreference(value => value)
  const { saving, error, save } = usePreferenceWrite(setSystemInputBlocked, t)
  const saveAllowed = useCallback((allowed: boolean) => { void save(!allowed) }, [save])
  if (!systemInputShown(state)) return null
  const failure = systemInput.error ?? error
  return <div>
    <div className={css.permission}>
      <div><strong>{t('allowInputTitle')}</strong><p>{t('allowInputBody')}</p></div>
      <Switch checked={systemInput.value?.blocked === false} label={t('allowInputTitle')}
        className={systemInput.value === null ? css.pendingHint : undefined}
        disabled={form.status !== 'ready' || !form.writable || !systemInput.value?.writable || changing || saving || systemInput.busy || systemInput.error !== null}
        onChange={saveAllowed} />
    </div>
    {failure !== null && <div className={css.notice} role="alert">
      <span className={css.error}>{t('settingFailed', { message: failure })}</span>
      {systemInput.error !== null && <Button size="sm" variant="outline" onClick={refresh}>{t('retry')}</Button>}
    </div>}
  </div>
}

function PreferencesSection(props: PermissionPanelProps) {
  const state = props.useCuaPermissions(value => value)
  const showPreview = props.desktopApp && featureShown(state.previewAvailable)
  const showAnimations = featureShown(state.animationsAvailable)
  if (!showPreview && !showAnimations && !systemInputShown(state)) return null
  return <section className={css.panel} aria-label={props.t('preferencesTitle')}>
    <h3>{props.t('preferencesTitle')}</h3>
    <div className={css.card}>
      {showPreview && <TogglePreference {...props} availability="previewAvailable" field="blockPreview"
        titleKey="showPreviewTitle" bodyKey="showPreviewBody" write={props.setPreviewBlocked} />}
      {showAnimations && <TogglePreference {...props} availability="animationsAvailable" field="blockAnimations"
        titleKey="showAnimationsTitle" bodyKey="showAnimationsBody" write={props.setAnimationsBlocked} />}
      <SystemInputSetting {...props} />
    </div>
  </section>
}

function ApplicationIcon({ app, icons, iconsBusy, iconsFailed }: {
  app: CuaApplicationGrant
  icons: Record<string, string> | null
  iconsBusy: boolean
  iconsFailed: boolean
}) {
  const iconPath = app.iconPath ?? app.executablePath
  const icon = iconPath === undefined ? undefined : icons?.[iconPath]
  if (icon !== undefined) return <img src={icon} alt="" width={32} height={32} draggable={false} data-cua-app-icon="resolved" />
  // A retained map can predate the record during a refresh, so missing artwork is unavailable only once the icon query settles.
  if (iconPath === undefined || iconsFailed || (icons !== null && !iconsBusy)) {
    return <span className={css.iconUnavailable} aria-hidden data-cua-app-icon="unavailable"><IconWarningOutlineRegular size={22} /></span>
  }
  return <span className={css.iconPlaceholder} aria-hidden data-cua-app-icon="placeholder"><IconLayersOutlineRegular size={24} /></span>
}

/** One application's revocation button, bound to that application. */
function AppAction({ app, disabled, label, onAction }: {
  readonly app: CuaApplicationGrant
  readonly disabled: boolean
  readonly label: string
  readonly onAction: PermissionProps['revoke']
}) {
  const act = useCallback((): void => { onAction(app.id) }, [app.id, onAction])
  return <Button size="sm" variant="outline" disabled={disabled} onClick={act}>{label}</Button>
}

function Applications({ title, apps, icons, iconsBusy, iconsFailed, onAction, label, disabled }: {
  title: string
  apps: readonly CuaApplicationGrant[]
  icons: Record<string, string> | null
  iconsBusy: boolean
  iconsFailed: boolean
  disabled: boolean
  label: string
  onAction: PermissionProps['revoke']
}) {
  return <section className={css.group}>
    <h4>{title}</h4>
    <ul className={css.apps}>{apps.map(app => <li key={app.id}>
      <div className={css.application} title={app.executablePath}>
        <ApplicationIcon app={app} icons={icons} iconsBusy={iconsBusy} iconsFailed={iconsFailed} />
        <strong>{app.name}</strong>
      </div>
      <AppAction app={app} disabled={disabled} label={label} onAction={onAction} />
    </li>)}</ul>
  </section>
}

function PermissionDescription({ application, permission, loading = false, t }: Pick<PermissionProps, 't'> & {
  application: Extract<CuaSystemPermissionState, { platform: 'darwin' }>['launchApplication']
  permission: 'accessibility' | 'screenRecording'
  loading?: boolean
}) {
  if (application === undefined && !loading) return <p>{t(permission === 'accessibility' ? 'accessibilityUse' : 'screenRecordingUse')}</p>
  const [before, after] = t(permission === 'accessibility' ? 'accessibilityPermission' : 'screenRecordingPermission').split('{application}')
  return <p>
    {before}
    <span className={css.applicationBadge}>
      {application === undefined ? <span className={css.appPlaceholder} /> : <>
        {application.icon !== undefined && <img src={application.icon} alt="" width={20} height={20} draggable={false} />}
        <span>{application.name}</span>
      </>}
    </span>
    {after}
  </p>
}

function PermissionAction({ permission, granted, busy, request, openSettings, t }: Pick<PermissionProps, 'request' | 'openSettings' | 't'> & {
  permission: 'accessibility' | 'screenRecording'
  granted: boolean | null
  busy: boolean
}) {
  const requestPermission = useCallback(() => { request(permission) }, [permission, request])
  const openPermissionSettings = useCallback(() => { openSettings(permission) }, [openSettings, permission])
  if (granted === false) return <Button size="sm" variant="primary" className={css.permissionAction} disabled={busy}
    onClick={requestPermission}>{t('request')}</Button>
  return <Button size="sm" variant="outline" className={css.permissionAction} disabled={busy}
    title={t('settings')} onClick={openPermissionSettings}>
    {t(granted === true ? 'granted' : 'unknown')}<IconSettingsOutlineRegular size={14} aria-hidden="true" />
  </Button>
}

function UnknownStatus({ loading, t }: Pick<PermissionProps, 't'> & { loading: boolean }) {
  return (['accessibility', 'screenRecording'] as const).map((permission) => {
    const use = t(permission === 'accessibility' ? 'accessibilityUse' : 'screenRecordingUse')
    return <div className={css.permission} key={permission} role="group" aria-label={use}>
      {loading ? <div className={css.skeletonCopy} aria-hidden="true">
        <strong>{t(permission)}</strong>
        <PermissionDescription application={undefined} permission={permission} loading t={t} />
      </div> : <div><strong>{use}</strong></div>}
      {loading ? <span className={css.buttonPlaceholder} aria-hidden /> : <span>{t('unknown')}</span>}
    </div>
  })
}

function NoticeBox({ tone, role, title, body, action }: {
  tone: 'warn' | 'danger'
  role: 'note' | 'alert'
  title: string
  body: string
  action?: ReactNode
}) {
  const danger = tone === 'danger'
  return <div className={danger ? css.dangerNotice : css.caution} role={role}>
    <div className={css.noticeMain}>
      <span className={danger ? css.dangerIcon : css.cautionIcon} aria-hidden="true"><IconWarningOutlineRegular size={14} /></span>
      <div className={css.cautionBody}>
        <p className={css.cautionTitle}>{title}</p>
        <p>{body}</p>
      </div>
    </div>
    {action}
  </div>
}

function WindowsGuidance({ system, error, busy, refresh, t }: Pick<PermissionProps, 'refresh' | 't'> & {
  system: Extract<CuaSystemPermissionState, { platform: 'windows' }> | null
  error: string | null
  busy: boolean
}) {
  return <div className={css.guidance} data-cua-guidance>
    {error !== null && <NoticeBox tone="danger" role="alert"
      title={t('windowsHelperFailed', { message: error })} body={t('queryFailedHint')}
      action={<Button size="sm" variant="outline" disabled={busy} onClick={refresh}>{t('retry')}</Button>} />}
    {/* Standing desktop conditions are notes so that opening the page does not interrupt assistive technology. */}
    {error === null && system !== null && <>
      {system.sessionLocked === true && <NoticeBox tone="danger" role="note"
        title={t('windowsLockedTitle')} body={t('windowsLockedBody')} />}
      {system.sessionLocked === null && <NoticeBox tone="danger" role="note"
        title={t('windowsSessionUnknownTitle')} body={t('windowsSessionUnknown')} />}
      {system.sessionLocked === false && !system.captureAvailable && <NoticeBox tone="warn" role="note"
        title={t('windowsCaptureUnavailableTitle')} body={t('windowsCaptureUnavailableNotice')} />}
    </>}
    <IntroParagraph t={t} />
    <p>{t('windowsInstructions')}</p>
    {error === null && system !== null && !system.elevated && <p>{t('standardPrivileges')}</p>}
    <p>{t('agentModeRecommendation')}</p>
  </div>
}

function systemReady(system: CuaSystemPermissionState): boolean {
  switch (system.platform) {
    case 'darwin': return system.accessibility && system.screenRecording
    case 'windows': return system.sessionLocked === false && system.captureAvailable
    /* v8 ignore next -- Native permission responses validate the closed platform union. */
    default: return assertNever(system)
  }
}

/** @param props Host observation and explicit user actions. @returns Permission controls without automatic system prompts. */
export function PermissionPanel(props: PermissionPanelProps) {
  const { t, refresh } = props
  const state = props.useCuaPermissions(value => value)
  const observed = state.system.value
  const windows = observed?.platform === 'windows' || (observed === null && state.windowsProvider.value === true)
  const apps = state.applications.value
  const transitioning = state.changing
  const busy = transitioning || state.system.busy
  const appsBusy = transitioning || state.applications.busy
  // A failed native query leaves the platform unknown until the Host inventory says whether a Windows provider is enabled.
  const platformPending = observed === null && state.system.error !== null
    && state.windowsProvider.value === null && state.windowsProvider.error === null
  const loading = observed === null && (state.system.error === null || platformPending)
  const mac = observed?.platform === 'darwin' ? observed : null
  const win = observed?.platform === 'windows' ? observed : null
  const application = state.system.error !== null ? undefined : mac?.launchApplication
  // An unidentified platform outranks the native query failure because the page cannot tell which guidance applies.
  const providerError = observed === null ? state.windowsProvider.error : null
  useEffect(() => {
    refresh()
    window.addEventListener('focus', refresh)
    return () => { window.removeEventListener('focus', refresh) }
  }, [refresh])
  return <div className={css.panels} data-cua-settings aria-busy={transitioning || state.busy || loading}>
    {windows && <WindowsGuidance system={win} error={state.system.error} busy={busy} refresh={refresh} t={t} />}
    {!windows && <>
      <div className={css.guidance} data-cua-guidance>
        <IntroParagraph t={t} />
        <p>{t('agentModeRecommendation')}</p>
      </div>
      <section className={css.panel} aria-label={t('title')}>
        <h3>{t('title')}</h3>
        {state.system.error !== null && !platformPending && <NoticeBox tone="danger" role="alert"
          title={providerError === null
            ? t('queryFailed', { message: state.system.error })
            : t('providerLookupFailed', { message: providerError })}
          body={t('queryFailedHint')}
          action={<Button size="sm" variant="outline" disabled={busy} onClick={refresh}>{t('retry')}</Button>} />}
        {(observed !== null || loading) && <p
          className={observed === null ? css.pendingHint : undefined}
          aria-hidden={observed === null || undefined}
        >
          {t('permissionsIntro')}
        </p>}
        <div className={css.card}>
          {mac === null ? <UnknownStatus loading={loading} t={t} />
            : (['accessibility', 'screenRecording'] as const).map(permission => <div className={css.permission} key={permission}
              role="group" aria-label={t(permission)}>
              <div>
                <strong>{t(permission)}</strong>
                <PermissionDescription application={application} permission={permission} t={t} />
              </div>
              <PermissionAction permission={permission}
                granted={state.system.error !== null ? null : mac[permission]}
                busy={busy} request={props.request} openSettings={props.openSettings} t={t} />
            </div>)}
        </div>
      </section>
    </>}
    <PreferencesSection {...props} />
    <section className={css.panel} aria-label={t('applicationsTitle')}>
      <h3>{t('applicationsTitle')}</h3>
      <div className={css.card}>
        {(['applications', 'icons'] as const).map(key => state[key].error !== null && <div className={css.notice} role="alert" key={key}>
          <span className={css.error}>{t(key === 'applications' ? 'applicationsFailed' : 'iconsFailed', { message: state[key].error })}</span>
          <Button size="sm" variant="outline" disabled={transitioning || state[key].busy} onClick={refresh}>{t('retry')}</Button>
        </div>)}
        {apps === null ? <p className={css.emptyState}><span className={css.appsPlaceholder} aria-hidden>{t('noApps')}</span></p> : <>
          {apps.allowedApps.length === 0 && apps.blockedApps.length === 0 && <p className={css.emptyState}>{t('noApps')}</p>}
          {apps.allowedApps.length > 0 && <Applications title={t('allowedApps')} apps={apps.allowedApps} icons={state.icons.value}
            iconsBusy={state.icons.busy} iconsFailed={state.icons.error !== null}
            onAction={props.revoke} label={t('revoke')} disabled={appsBusy || !apps.persistentAvailable} />}
          {apps.blockedApps.length > 0 && <Applications title={t('blockedApps')} apps={apps.blockedApps} icons={state.icons.value}
            iconsBusy={state.icons.busy} iconsFailed={state.icons.error !== null}
            onAction={props.retryApproval} label={t('retryApproval')} disabled={appsBusy} />}
        </>}
      </div>
    </section>
  </div>
}

/**
 * @param props Permission observation and activation navigation callbacks.
 * @returns Setup guidance when system permissions need attention.
 */
export function PermissionSetup({ t, refresh, useCuaPermissions, onDismiss, onOpenDetails }: PermissionSetupProps) {
  const state = useCuaPermissions(value => value.system)
  useEffect(() => { refresh() }, [refresh])
  const ready = state.value !== null && state.error === null
    && systemReady(state.value)
  useEffect(() => { if (ready && !state.busy) onDismiss() }, [ready, state.busy, onDismiss])
  return <Modal open={!ready && (state.value !== null || (!state.busy && state.error !== null))}
    title={t(state.value?.platform === 'windows' ? 'windowsSetupTitle' : 'setupTitle')} closeLabel={t('close')} onClose={onDismiss}
    footer={<>
      <Button variant="ghost" onClick={onDismiss}>{t('later')}</Button>
      <Button variant="primary" data-modal-autofocus onClick={onOpenDetails}>{t('openSetup')}</Button>
    </>}>
    <p>{t(state.error !== null ? 'setupQueryFailed' : state.value?.platform !== 'windows' ? 'setupBody'
      : state.value.sessionLocked === null ? 'windowsSessionUnknown'
        : state.value.sessionLocked ? 'windowsSetupBody' : 'windowsCaptureUnavailable')}</p>
  </Modal>
}

/** @param props Shared operation outcome, independent of page lifetime. @returns The existing global toast presentation. */
export function PermissionToast(props: PermissionProps) {
  const toast = props.useCuaPermissions(value => value.toast)
  if (!toast) return null
  return <Toast key={toast.id} text={toast.kind === 'failed' ? props.t('failed', { message: toast.message }) : props.t(toast.kind)}
    {...toast.kind === 'revoked' ? { tone: 'success' as const } : {}} onDone={props.dismissToast} />
}
