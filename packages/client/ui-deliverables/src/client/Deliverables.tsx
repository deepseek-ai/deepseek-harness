/** The changed-files card, shown only while the Host serves the turn's summary, and explicitly declared files for a closing turn. */
import { resolveWorkingDirectory, resolveWorkspacePath } from '@deepseek-ai/dsh-util-workspace-path'
import type {} from '@deepseek-ai/dsh-working-directory/types'
import { useCallback, useEffect, useState } from 'react'
import type { TurnTailOwnerProps } from '@deepseek-ai/dsh-client-ui-chat/client'
import { Button, IconChevronDownOutlineRegular, IconChevronUpOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { GlobalStandardProps, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, SessionStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { PresentedOpenController } from './present-open.ts'
import type { ChangesDiffStore } from './changes-diff.ts'
import type { ChangesSummaryStore } from './changes-summary.ts'
import { ChangedFiles } from './ChangedFiles.tsx'
import { changesForClosing, presentedForClosing, type ChangesTurnData, type PresentedPath } from './turn-deliverables.ts'
import type { NS } from './locales.ts'
import { changesSummaryUrl, type ChangesReviewCoordinates, type ChangesSummary } from '../changes.ts'
import { presentedFileUrl } from '../presented.ts'
import { PresentedFileCard } from './PresentedFileCard.tsx'
import css from './Deliverables.module.css'

interface DeliverablesMatch { changes: ChangesTurnData | null; presented: readonly PresentedPath[] }

const COLLAPSED_PRESENTED_COUNT = 4

/** Summary reads, native-open callbacks, and shared gesture status supplied by the plugin. */
export interface DeliverablesInjected {
  hooks: {
    changesDiff: ObservableSnapshot<ReturnType<ChangesDiffStore['state']['getSnapshot']>>
    showCodeDiff: ObservableSnapshot<boolean>
    presentedOpen: ObservableSnapshot<ReturnType<PresentedOpenController['state']['getSnapshot']>>
    presentedHost: ObservableSnapshot<ReturnType<PresentedOpenController['host']['getSnapshot']>>
    changesSummary: ObservableSnapshot<ReturnType<ChangesSummaryStore['state']['getSnapshot']>>
  }
  reloadPresentedHost: PresentedOpenController['loadHost']
  loadChangesDiff: ChangesDiffStore['load']
  loadChangesSummary: ChangesSummaryStore['load']
  openPresented: PresentedOpenController['open']
  openChanged: PresentedOpenController['openChanged']
  /** Open one turn's review in the right Sidebar on the file at an index. */
  openChangesReview: (coordinates: ChangesReviewCoordinates, index: number) => void
}

/** One turn's changed-files card, with its review opener bound to that turn's coordinates. */
function TurnChangedFiles({ changes, t, sessionId, useChangesDiff, loadChangesDiff, openChangesReview }:
  Pick<Parameters<typeof ChangedFiles>[0], 't' | 'sessionId' | 'useChangesDiff' | 'loadChangesDiff'> & {
    readonly changes: ChangesTurnData & ChangesSummary
    readonly openChangesReview: DeliverablesInjected['openChangesReview']
  }) {
  const openReview = useCallback((index: number): void => {
    openChangesReview({ sessionId, seq: changes.seq, turn: changes.turn }, index)
  }, [changes.seq, changes.turn, openChangesReview, sessionId])
  return <ChangedFiles changes={changes} openReview={openReview} t={t} sessionId={sessionId}
    useChangesDiff={useChangesDiff} loadChangesDiff={loadChangesDiff} />
}

/** One declared file row, with its preview bound to that file's path. */
function PresentedFileRow({ file, openFile, ...rest }:
  Pick<Parameters<typeof PresentedFileCard>[0], 'cwd' | 'phase' | 'host' | 'contextMenuProps' | 'actions' | 't'> & {
    readonly file: PresentedPath
    readonly openFile: TurnTailOwnerProps['openFile']
  }) {
  const preview = useCallback((): void => { openFile(file.path) }, [file.path, openFile])
  return <PresentedFileCard file={file} onPreview={preview} {...rest} />
}

/**
 * Claim turns with a change announcement or declared files.
 * @param owner - closing turn.
 * @returns matched announcement and deliveries, or null for a turn with neither.
 */
export function selectDeliverables(owner: TurnTailOwnerProps): DeliverablesMatch | null {
  const changes = changesForClosing(owner)
  const presented = presentedForClosing(owner)
  return changes === null && presented.length === 0 ? null : { changes, presented }
}

/**
 * Contribute file deliveries alongside other completed-Turn artifacts.
 * @param props - closing Turn, file actions, and localized copy.
 * @returns file rows, or null when the Turn declares none.
 */
export function DeliverablesTail(props: PropsRuntime<'conversation.chat.turnTail'> & PropsLocale<typeof NS> & InjectFace<DeliverablesInjected> & PropsRenderSlots<'deliverables.file.actions'>) {
  const matched = selectDeliverables(props)
  return matched === null ? null : <Deliverables {...props} matched={matched} />
}

/**
 * Render the changed-files card, once the Host has served the announced
 * summary and it lists a file, and shared native opening controls for declared
 * files. A summary the Host no longer serves leaves no card.
 * @param props - matched announcement and files, workspace opener, and localized copy.
 * @returns the closing turn's file rows.
 */
export function Deliverables({
  matched, openFile, useContextMenu, t, sessionId, useSession, useProjection,
  openPresented, openChangesReview, usePresentedOpen, usePresentedHost,
  useChangesDiff, loadChangesDiff, useChangesSummary, reloadPresentedHost, loadChangesSummary, useShowCodeDiff, renderSlot,
}: Pick<TurnTailOwnerProps, 'openFile'> & {
  matched: DeliverablesMatch
} & PropsLocale<typeof NS> & Pick<SessionStandardProps, 'sessionId' | 'useSession' | 'useProjection'>
  & Pick<GlobalStandardProps, 'useContextMenu'> & InjectFace<DeliverablesInjected> & PropsRenderSlots<'deliverables.file.actions'>) {
  const { getTriggerProps } = useContextMenu()
  const [expanded, setExpanded] = useState(false)
  const showCodeDiff = useShowCodeDiff(value => value)
  const projectedCwd = useProjection('workingDirectory')
  const execHost = useProjection('workingDirectoryHost') ?? undefined
  const hostId = execHost?.id
  const sessionCwd = useSession(s => s.cwd)
  const cwd = execHost?.cwd ?? resolveWorkingDirectory(projectedCwd, sessionCwd)
  const states = usePresentedOpen(value => value)
  const host = usePresentedHost(value => value)
  const announced = showCodeDiff ? matched.changes : null
  const summary = useChangesSummary(value => announced === null ? undefined : value[changesSummaryUrl(sessionId, announced.seq)])
  useEffect(() => {
    if (announced !== null && summary === undefined) void loadChangesSummary(sessionId, announced.seq)
  }, [announced, summary, sessionId, loadChangesSummary])
  const changes = announced !== null && typeof summary === 'object' && summary.files.length > 0
    ? { seq: announced.seq, ...summary }
    : null
  const collapsible = matched.presented.length > COLLAPSED_PRESENTED_COUNT
  const presented = collapsible && !expanded
    ? matched.presented.slice(0, COLLAPSED_PRESENTED_COUNT)
    : matched.presented
  useEffect(() => {
    if (host === null) void reloadPresentedHost()
  }, [host, reloadPresentedHost])
  const retryPresentedHost = useCallback((): void => { void reloadPresentedHost() }, [reloadPresentedHost])
  return <>
    {changes !== null && <TurnChangedFiles changes={changes} t={t} sessionId={sessionId}
      useChangesDiff={useChangesDiff} loadChangesDiff={loadChangesDiff} openChangesReview={openChangesReview} />}
    {matched.presented.length > 0 && <div
      className={css.root}
      data-turn-card
      data-after-changes={changes !== null || undefined}
    >
      {host === 'error' && <div className={css.hostStatus}>
        <span>{t('presented.hostError')}</span>
        <Button size="sm" onClick={retryPresentedHost}>{t('presented.retry')}</Button>
      </div>}
      {host !== null && host !== 'error' && !host.available && <span className={css.hostStatus}>{t('presented.unavailable')}</span>}
      <div className={css.presented} data-presented-files-row data-single={matched.presented.length === 1 ? true : undefined}>
        {presented.map(file => <PresentedFileRow key={`${file.seq}:${file.index}`} file={file} cwd={cwd}
          phase={states[presentedFileUrl(sessionId, file.seq, file.index)]}
          host={host === 'error' ? null : host} t={t} openFile={openFile}
          contextMenuProps={getTriggerProps({
            kind: 'file',
            value: {
              sessionId,
              path: resolveWorkspacePath(cwd, file.path),
              ...(hostId === undefined ? {} : { hostId }),
            },
          })}
          actions={renderSlot('deliverables.file.actions', {
            actionUrl: presentedFileUrl(sessionId, file.seq, file.index),
            available: hostId === undefined && host !== null && host !== 'error' && host.available,
            pending: states[presentedFileUrl(sessionId, file.seq, file.index)] === 'opening'
              || states[presentedFileUrl(sessionId, file.seq, file.index)] === 'revealing',
            onAction: (action, application) => openPresented(sessionId, file.seq, file.index, action, application),
          })} />)}
      </div>
      {collapsible && <button type="button" className={css.toggle}
        aria-expanded={expanded}
        aria-label={t(expanded ? 'presented.collapseAria' : 'presented.expandAria', { count: matched.presented.length })}
        onClick={() => { setExpanded(value => !value) }}>
        <span>{t(expanded ? 'presented.collapse' : 'presented.all', { count: matched.presented.length })}</span>
        {expanded ? <IconChevronUpOutlineRegular /> : <IconChevronDownOutlineRegular />}
      </button>}
    </div>}
  </>
}
