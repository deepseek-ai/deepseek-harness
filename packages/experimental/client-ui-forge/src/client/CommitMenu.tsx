/**
 * Commit picker of the changes header: every commit, or one commit, or with Shift a run of consecutive commits of a
 * change request or of the local `branch` scope, listed oldest first like the code host's commit list. A run is
 * accepted only when each of its commits has the one listed before it as its first parent.
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  Button, IconCheckOutlineRegular, IconChevronDownOutlineRegular, Menu, MenuItemButton, StateDot, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ForgeCommit, ForgeCommitList } from '@deepseek-ai/dsh-experimental-forge/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { rangeStart } from '../commit-range.ts'
import type { ForgeChangeCommits, ForgeCommitRange, ForgeLocalCommits } from '../types.ts'
import { formatAgo } from './format.ts'
import type { NS } from './locales.ts'
import css from './CommitMenu.module.css'

/** Characters of a commit object name the picker shows. */
const SHORT = 7

/** Props of the commit picker. */
export interface CommitMenuProps extends PropsLocale<typeof NS> {
  /** Commits shown, or null for all of them. The owner of a change request view may show its changes up to one commit. */
  readonly chosen: ForgeChangeCommits | null
  /** Whether the owning tab is visible; a hidden tab keeps the menu closed. */
  readonly visible: boolean
  /** Read the commits; null means the source cannot show single commits. `signal` aborts the read. */
  readonly list: (signal: AbortSignal) => Promise<RemoteResult<ForgeCommitList | ForgeLocalCommits | null>>
  /** Which commits a truncated list keeps: a change request lists its oldest ones, the local branch its newest ones. */
  readonly kept: 'oldest' | 'newest'
  /** Changes when the commits may have changed, such as a new head commit or a refresh; the commits are read once per value. */
  readonly version: string
  /** Show consecutive commits, or every commit for null. */
  readonly choose: (commits: ForgeCommitRange | null) => void
}

/**
 * Name the shown commits on the trigger.
 * @param chosen - the shown commits, or null for all of them.
 * @param t - forge panel copy.
 * @returns the label.
 */
export function commitsLabel(chosen: ForgeChangeCommits | null, t: PropsLocale<typeof NS>['t']): string {
  if (chosen === null) return t('commits.all')
  // Changes up to a commit read as that commit, as one commit shown alone does.
  if ('upTo' in chosen) return chosen.upTo.slice(0, SHORT)
  if (chosen.from === chosen.to) return chosen.from.slice(0, SHORT)
  return t('commits.range', { from: chosen.from.slice(0, SHORT), to: chosen.to.slice(0, SHORT) })
}

/** Name the shown commits in the trigger's attribute: empty for all of them, `..sha` up to a commit, else `from..to`. */
function commitsAttribute(chosen: ForgeChangeCommits | null): string {
  if (chosen === null) return ''
  return 'upTo' in chosen ? `..${chosen.upTo}` : `${chosen.from}..${chosen.to}`
}

/** One commit row of the picker: its short object name, its title, when it was authored, and the mark of the shown run. */
function CommitRow({ commit, selected, ago, onPick }: {
  readonly commit: ForgeCommit
  readonly selected: boolean
  readonly ago: string
  readonly onPick: (sha: string) => void
}) {
  const sha = commit.sha
  const pick = useCallback((): void => { onPick(sha) }, [onPick, sha])
  return (
    <MenuItemButton current={selected} onSelect={pick}>
      <span className={css.option} data-forge-commit={sha}>
        <span className={css.sha}>{sha.slice(0, SHORT)}</span>
        <span className={css.title}>{commit.title}</span>
        <span className={css.meta}>{ago}</span>
        <span className={clsx(css.check, !selected && css.unchecked)}><IconCheckOutlineRegular size={14} /></span>
      </span>
    </MenuItemButton>
  )
}

/**
 * Render the trigger and, while open, the commit list. A click shows one commit; a Shift click shows the commits up to
 * the clicked one, from the one commit shown, wherever it was chosen, or else from the last commit clicked without Shift.
 * Changes up to a commit, which only the view's owner chooses, have a row of their own above the list, since the list
 * may no longer hold that commit.
 * @param props - the shown commits, the listing read, the choose action, and copy.
 * @returns the trigger with its portalled menu, or nothing when the source cannot show single commits and shows all of
 * them.
 */
export function CommitMenu({ chosen, visible, list, kept, version, choose, t }: CommitMenuProps): ReactNode {
  const [open, setOpen] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [rejected, setRejected] = useState(false)
  const [listing, setListing] = useState<{
    readonly key: string
    readonly result: RemoteResult<ForgeCommitList | ForgeLocalCommits | null>
  } | null>(null)
  const shift = useRef(false)
  const range = chosen !== null && 'from' in chosen ? chosen : null
  const upTo = chosen !== null && 'upTo' in chosen ? chosen.upTo : null
  const anchor = useRef<string | null>(range?.from ?? null)
  const loaded = useRef<string | null>(null)
  const shown = visible && open
  const key = `${version}\n${String(attempt)}`
  const current = listing?.key === key ? listing.result : null
  // The list is read once per version, which also tells whether the source has commits to pick, and again on a retry.
  useEffect(() => {
    if (!visible || loaded.current === key) return
    const controller = new AbortController()
    void list(controller.signal).then((result) => {
      if (controller.signal.aborted) return
      loaded.current = key
      setListing({ key, result })
    })
    return () => { controller.abort() }
  }, [visible, key, list])
  const commits = current?.ok === true && current.value !== null ? current.value : null
  const close = useCallback((): void => {
    setOpen(false)
    setRejected(false)
  }, [])
  const pick = useCallback((sha: string | null): void => {
    if (sha === null || commits === null) {
      close()
      anchor.current = null
      if (chosen !== null) choose(null)
      return
    }
    const order = commits.commits.map(commit => commit.sha)
    // One commit shown alone starts the run, also when the view's owner chose it and not a click here.
    const held = range !== null && range.from === range.to ? range.from : anchor.current
    const start = shift.current && held !== null && order.includes(held) ? held : sha
    const [from, to] = order.indexOf(start) <= order.indexOf(sha) ? [start, sha] : [sha, start]
    // Two ends cannot name a run that leaves the first-parent line, so the menu stays open and says why.
    if (rangeStart(commits.commits, { from, to }) === 'not-linear') {
      setRejected(true)
      return
    }
    close()
    if (!shift.current || start === sha) anchor.current = sha
    if (from !== range?.from || to !== range.to) choose({ from, to })
  }, [choose, chosen, close, commits, range])
  const chooseAll = useCallback((): void => { pick(null) }, [pick])
  const retryListing = useCallback((): void => { setAttempt(count => count + 1) }, [])
  // Changes up to a commit keep the picker, which is the way back to all commits.
  if (current?.ok === true && current.value === null && upTo === null) return null
  const inChosen = (index: number): boolean => {
    if (range === null || commits === null) return false
    const order = commits.commits.map(commit => commit.sha)
    return index >= order.indexOf(range.from) && index <= order.indexOf(range.to) && order.includes(range.from)
  }

  let body: ReactNode
  if (current === null) {
    body = <div className={css.status} role="status"><StateDot state="ongoing" />{t('commits.loading')}</div>
  } else if (!current.ok) {
    body = (
      <div className={css.status} role="status">
        <span>{t('commits.failed')}</span>
        <Button size="sm" variant="outline" onClick={retryListing}>{t('retry')}</Button>
      </div>
    )
  } else {
    const now = Date.now()
    const rows = commits?.commits ?? []
    body = <>
      <MenuItemButton current={chosen === null} onSelect={chooseAll}>
        <span className={css.option}>
          <span className={css.allTitle}>{t('commits.all')}</span>
          {commits !== null && <span className={css.meta}>{t('commits.count', { count: commits.commits.length })}</span>}
          {chosen === null && <IconCheckOutlineRegular size={14} className={css.check} />}
        </span>
      </MenuItemButton>
      {upTo !== null && (
        <MenuItemButton current onSelect={close}>
          <span className={css.option} data-forge-commit-up-to={upTo}>
            <span className={css.sha}>{upTo.slice(0, SHORT)}</span>
            <span className={css.title}>{t('commits.threadCommit')}</span>
            <span className={css.check}><IconCheckOutlineRegular size={14} /></span>
          </span>
        </MenuItemButton>
      )}
      {rows.length > 0 && <div className={css.label} role="presentation">{t('commits.shiftHint')}</div>}
      {rows.map((commit, index) => (
        <CommitRow key={commit.sha} commit={commit} selected={inChosen(index)}
          ago={formatAgo(commit.authoredAt, now, t) ?? ''} onPick={pick} />
      ))}
      {commits?.truncated === true && (
        <div className={css.note}>
          {t(kept === 'oldest' ? 'commits.truncatedOldest' : 'commits.truncatedNewest', { count: rows.length })}
        </div>
      )}
    </>
  }

  const label = commitsLabel(chosen, t)
  return (
    <Menu
      open={shown}
      portal
      dense
      align="end"
      className={css.anchor}
      listClassName={css.menu}
      onClose={close}
      anchor={(
        <Tooltip label={t('commits.aria', { commits: label })} side="bottom" portal delayMs={500}>
          <button type="button" className={clsx(css.trigger, chosen !== null && css.chosen)} aria-haspopup="menu" aria-expanded={shown}
            aria-label={t('commits.aria', { commits: label })}
            data-forge-commits={commitsAttribute(chosen)}
            onClick={() => { setOpen(value => !value); setRejected(false) }}>
            <span className={css.triggerName}>{label}</span>
            <IconChevronDownOutlineRegular size={12} />
          </button>
        </Tooltip>
      )}
    >
      {/* Rows report activation without the event, so the modifier is read while the click or key travels to them. */}
      <div className={css.rows} data-forge-commit-menu=""
        onClickCapture={(event) => { shift.current = event.shiftKey }}
        onKeyDownCapture={(event) => { shift.current = event.shiftKey }}>
        {body}
      </div>
      {rejected && <div className={css.rejected} role="status">{t('commits.notLinear')}</div>}
    </Menu>
  )
}
