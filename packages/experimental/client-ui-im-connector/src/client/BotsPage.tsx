/** The IM bots page: the bot list with its states, switches and row actions, and the Add bot dialog. */
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  Button, IconChecklistOutlineRegular, IconEditOutlineRegular, IconEllipsisOutlineRegular, IconPaperPlaneOutlineRegular,
  IconPlusOutlineRegular, IconShieldOutlineRegular, IconTrashOutlineRegular, Menu, MenuItemButton, StateDot, Switch, Tag, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { ImBotId, ImBotView } from '../types.ts'
import type { BotsPageInjected } from './actions.ts'
import { AddBotDialog } from './AddBotDialog.tsx'
import { CheckBotDialog, EditBotDialog, RemoveBotDialog, SecretDialog } from './BotDialogs.tsx'
import { accessText, agentText, botPlatformName, stateText, type Translate } from './copy.ts'
import type { WorkspaceChoice } from './DispatchFields.tsx'
import type { NS } from './locales.ts'
import { BotAvatar } from './PlatformIcon.tsx'
import { useReadinessCheck } from './Readiness.tsx'
import css from './BotsPage.module.css'

/** Props the `main` slot renders the page with. */
export type BotsPageProps = PropsRuntime<'main'> & PropsLocale<typeof NS> & InjectFace<BotsPageInjected>

/** A row action of the overflow menu. */
type RowAction = 'edit' | 'check' | 'secret' | 'remove'

/** The dialog the page shows. */
type Dialog =
  | { readonly kind: 'add' }
  | { readonly kind: RowAction; readonly id: ImBotId }

/** One overflow menu row. */
interface RowActionItem {
  readonly action: RowAction
  readonly labelKey: 'edit' | 'check' | 'replaceSecret' | 'remove'
  readonly icon: ReactNode
}

/** The overflow menu's rows, in display order; Remove starts its own group. */
const ROW_ACTIONS: readonly RowActionItem[] = [
  { action: 'edit', labelKey: 'edit', icon: <IconEditOutlineRegular size={14} /> },
  { action: 'check', labelKey: 'check', icon: <IconChecklistOutlineRegular size={14} /> },
  { action: 'secret', labelKey: 'replaceSecret', icon: <IconShieldOutlineRegular size={14} /> },
  { action: 'remove', labelKey: 'remove', icon: <IconTrashOutlineRegular size={14} /> },
]

/** One stored bot as a list row: its avatar or platform mark, name, product, state and summary, switch and overflow menu. */
function BotRow({ t, bot, defaultDispatch, onAction, setEnabled }: {
  readonly t: Translate
  readonly bot: ImBotView
  readonly defaultDispatch: boolean
  readonly onAction: (action: RowAction) => void
  readonly setEnabled: (enabled: boolean) => Promise<void>
}) {
  const [menu, setMenu] = useState(false)
  const [pending, setPending] = useState<boolean | undefined>()
  const state = stateText(bot.state, t)
  return (
    <li className={css.card} data-bot-id={bot.id}>
      <div className={css.cardHead}>
        <span className={css.cardIcon} aria-hidden="true">
          <BotAvatar platform={bot.platform} avatar={bot.state.kind === 'running' ? bot.state.avatar : undefined} size={28}
            className={css.avatar} />
        </span>
        <div className={css.cardMain}>
          <div className={css.titleRow}>
            <button type="button" className={css.cardOpen} aria-label={t('openEdit', { name: bot.label })}
              onClick={() => { onAction('edit') }}>{bot.label}</button>
            <Tag tone="neutral" className={css.statusTag}>{botPlatformName(bot, t)}</Tag>
          </div>
          <span className={css.cardDesc}>
            <span className={css.state}><StateDot state={state.dot} />{state.label}</span>
            <span className={css.metadata}>{accessText(bot, t)}</span>
            <span className={css.metadata}>{agentText(bot, defaultDispatch, t)}</span>
          </span>
          {bot.state.kind === 'failed' ? <p className={css.reason}>{t('failedReason', { error: bot.state.error })}</p> : null}
        </div>
        <div className={css.cardEnd}>
          <Switch label={t('enableBot', { name: bot.label })} checked={pending ?? bot.enabled} disabled={pending !== undefined}
            onChange={(enabled) => {
              setPending(enabled)
              void setEnabled(enabled).finally(() => { setPending(undefined) })
            }} />
          <Menu open={menu} onClose={() => { setMenu(false) }} align="end" portal autoFocus
            anchor={(
              <Tooltip label={t('moreActions')} side="bottom" portal disabled={menu}>
                <Button className={css.moreButton} aria-label={t('moreActionsFor', { name: bot.label })} aria-haspopup="menu"
                  aria-expanded={menu} onClick={() => { setMenu(open => !open) }}>
                  <IconEllipsisOutlineRegular size={16} />
                </Button>
              </Tooltip>
            )}>
            {ROW_ACTIONS.map(({ action, labelKey, icon }) => (
              <MenuItemButton key={action} icon={icon} danger={action === 'remove'} separatorBefore={action === 'remove'}
                onSelect={() => { setMenu(false); onAction(action) }}>{t(labelKey)}</MenuItemButton>
            ))}
          </Menu>
        </div>
      </div>
    </li>
  )
}

/** First-read placeholders in the row layout. */
function ListSkeleton({ label }: { readonly label: string }) {
  return (
    <ul className={css.cards} role="status" aria-label={label}>
      {[0, 1, 2].map(index => (
        <li key={index} className={css.card} aria-hidden="true">
          <div className={css.cardHead}>
            <span className={`${css.cardIcon} ${css.skeletonFill} ${css.skeletonIcon}`} />
            <div className={css.cardMain}>
              <span className={`${css.skeletonText} ${css.skeletonTitle}`}><span className={`${css.skeletonFill} ${css.skeletonBar}`} /></span>
              <span className={`${css.skeletonText} ${css.skeletonDescription}`}><span className={`${css.skeletonFill} ${css.skeletonBar}`} /></span>
            </div>
            <div className={css.skeletonActions} />
          </div>
        </li>
      ))}
    </ul>
  )
}

/**
 * List the stored bots and add, edit, check, re-key and remove them; the list refreshes while the page is open.
 * @param props - the translator, the Workspaces, the bot state and the page callbacks.
 * @returns the page.
 */
export function BotsPage(props: BotsPageProps) {
  const { t, useImBots, useWorkspaces, watch, refresh, setEnabled, save, replaceSecret, remove } = props
  const { create, provision, check, dispatchChoices } = props
  const { phase, snapshot } = useImBots(value => value)
  const workspaceItems = useWorkspaces(value => value.items)
  const workspaces = useMemo<WorkspaceChoice[]>(
    () => workspaceItems.map(workspace => ({ path: workspace.path, title: workspace.title })),
    [workspaceItems],
  )
  const [dialog, setDialog] = useState<Dialog | undefined>()
  const [readiness, startCheck] = useReadinessCheck(check)
  useEffect(() => watch(), [watch])
  const platforms = snapshot?.platforms ?? []
  const bots = snapshot?.bots ?? []
  const defaultDispatch = snapshot?.defaultDispatch ?? false
  const target = dialog === undefined || dialog.kind === 'add' ? undefined : bots.find(bot => bot.id === dialog.id)
  const close = (): void => { setDialog(undefined) }
  const addBot = (): void => { setDialog({ kind: 'add' }) }
  const canAdd = platforms.length > 0

  const body = (() => {
    if (snapshot === undefined) {
      if (phase === 'loading') return <ListSkeleton label={t('loading')} />
      return (
        <div className={css.empty} role="alert">
          <h2>{t('loadFailed')}</h2>
          <Button variant="outline" className={css.emptyAction} onClick={() => { void refresh() }}>{t('retry')}</Button>
        </div>
      )
    }
    if (bots.length === 0) {
      return (
        <div className={css.empty} role="status">
          <IconPaperPlaneOutlineRegular size={24} className={css.emptyGlyph} />
          <h2>{t('emptyTitle')}</h2>
          <p>{t('emptyDescription')}</p>
          <Button variant="outline" className={css.emptyAction} disabled={!canAdd} onClick={addBot}>{t('addBot')}</Button>
        </div>
      )
    }
    return (
      <ul className={css.cards} aria-label={t('list')}>
        {bots.map(bot => (
          <BotRow key={bot.id} t={t} bot={bot} defaultDispatch={defaultDispatch}
            setEnabled={enabled => setEnabled(bot.id, enabled)}
            onAction={(action) => {
              if (action === 'check') startCheck(bot.id)
              setDialog({ kind: action, id: bot.id })
            }} />
        ))}
      </ul>
    )
  })()

  return (
    <section className={css.page} aria-label={t('title')}>
      <div className={css.pageScroll}>
        <div className={css.pageContent}>
          <div className={css.pageHeading}>
            <div className={css.headingText}>
              <h1>{t('title')}</h1>
              <p className={css.intro}>{t('intro')}</p>
            </div>
            <Button variant="primary" size="sm" className={css.headerAction} icon={<IconPlusOutlineRegular size={13} />}
              disabled={!canAdd} onClick={addBot}>{t('addBot')}</Button>
          </div>
          {snapshot !== undefined && !canAdd ? <div className={css.notice} role="status"><p>{t('noPlatforms')}</p></div> : null}
          {snapshot !== undefined && phase === 'failed'
            ? (
              <div className={css.notice} role="alert">
                <p>{t('loadFailed')}</p>
                <Button variant="outline" size="sm" onClick={() => { void refresh() }}>{t('retry')}</Button>
              </div>
            )
            : null}
          {body}
        </div>
      </div>
      {dialog?.kind === 'add'
        ? <AddBotDialog t={t} actions={{ create, provision, check, dispatchChoices }} platforms={platforms}
          defaultDispatch={defaultDispatch} workspaces={workspaces} onClose={close} />
        : null}
      {target !== undefined && dialog?.kind === 'edit'
        ? <EditBotDialog key={target.id} t={t} bot={target} onClose={close} save={save} loadChoices={dispatchChoices}
          defaultDispatch={defaultDispatch} workspaces={workspaces} />
        : null}
      {target !== undefined && dialog?.kind === 'check' && readiness !== undefined
        ? <CheckBotDialog t={t} bot={target} onClose={close} check={readiness} onRetry={() => { startCheck(target.id) }} />
        : null}
      {target !== undefined && dialog?.kind === 'secret'
        ? <SecretDialog key={target.id} t={t} bot={target} onClose={close} replaceSecret={replaceSecret} />
        : null}
      {target !== undefined && dialog?.kind === 'remove'
        ? <RemoveBotDialog t={t} bot={target} onClose={close} onConfirm={() => { void remove(target.id) }} />
        : null}
    </section>
  )
}
