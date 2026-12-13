/** New Session option: start the Session in a new worktree, on a chosen or generated branch, from a local or remote branch. */

import { useCallback, useEffect, useState, type ReactNode } from 'react'
import clsx from 'clsx'
import {
  IconBranchOutlineRegular, IconCheckOutlineRegular, IconChevronDownOutlineRegular, IconEditOutlineRegular, IconPlusOutlineRegular,
  Menu, MenuItemButton, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { HostObservable, InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { WorktreeBaseBranch } from '@deepseek-ai/dsh-experimental-worktree/types'
import type { WorktreeUiBases, WorktreeUiBlocker, WorktreeUiState } from '../types.ts'
import { BaseListStatus, useBaseList } from './base-list.tsx'
import { branchLabel, LOCAL_REF_PREFIX, REMOTE_REF_PREFIX } from './branch-name.ts'
import type { NS } from './locales.ts'
import type { WorktreeSnapshot } from './source.ts'
import { WorktreeNameDialog, type WorktreePrefixChoice, type WorktreeRequestResult } from './WorktreeNameDialog.tsx'
import css from './WorktreeToggle.module.css'

/** Business face of the New Session option. */
export interface WorktreeToggleInjected {
  /** Worktree snapshot of the Session; the renderer binds it as `useWorktree`. */
  readonly hooks: { readonly worktree: HostObservable<WorktreeSnapshot> }
  /**
   * Request a worktree from a base on a branch name, replacing an open request.
   * @param from - full name of a local or remote-tracking base branch, or null for HEAD.
   * @param name - new branch name, or null for a generated one.
   * @returns the outcome; a failure other than a refused name is already reported.
   */
  readonly request: (from: string | null, name: string | null) => Promise<WorktreeRequestResult>
  /**
   * Request a worktree on a generated branch name from the branch the checkout has checked out, which the Host
   * reads for the request.
   * @returns whether the Host accepted it; a failure is already reported.
   */
  readonly requestCurrent: () => Promise<boolean>
  /** Ask the Host to read the checkout again, which picks up a branch switched outside the Session. */
  readonly refresh: () => void
  /** Whether the naming dialog starts a new name with the prefix, as the browser last chose. */
  readonly prefixChoice: WorktreePrefixChoice
  /**
   * Withdraw the open request.
   * @returns whether the Host accepted it.
   */
  readonly cancel: () => Promise<boolean>
  /**
   * List the branches a worktree of the Session's checkout can start from whose names contain `query`.
   * @param query - search text; empty for every branch.
   * @param signal - aborts the read.
   * @returns the branches, or the failure the menu shows.
   */
  readonly bases: (query: string, signal: AbortSignal) => Promise<RemoteResult<WorktreeUiBases>>
}

/** Full props of the New Session option. */
export type WorktreeToggleProps = InjectFace<WorktreeToggleInjected> & PropsLocale<typeof NS>

type Translate = WorktreeToggleProps['t']

/** One selectable branch row: the branch, the remote it belongs to, and the tag that names a pinned row. */
interface BaseRow {
  readonly branch: WorktreeBaseBranch
  readonly remote?: string
  readonly tag?: string
}

/** What the option says about a request's base. */
function baseTextOf(from: string | null, t: Translate): string {
  return from === null ? t('worktree.baseHead') : t('worktree.base', { branch: branchLabel(from) })
}

/** What the option says about a request that names its branch. */
function namedTipOf(name: string, from: string | null, t: Translate): string {
  return from === null ? t('worktree.namedTipHead', { name }) : t('worktree.namedTip', { name, branch: branchLabel(from) })
}

/** The full name of a request's base; earlier panels recorded local branches by their short names. */
function refOf(from: string | null): string | null {
  return from === null || from.startsWith('refs/') ? from : `${LOCAL_REF_PREFIX}${from}`
}

/** A branch name split into a remote's prefix and the rest; local branches have no prefix. */
function nameParts(branch: WorktreeBaseBranch, remote: string | undefined): { readonly prefix: string; readonly rest: string } {
  return remote !== undefined && branch.ref.startsWith(REMOTE_REF_PREFIX)
    ? { prefix: `${remote}/`, rest: branch.name.slice(remote.length + 1) }
    : { prefix: '', rest: branch.name }
}

/** Id of the footer row that opens the naming dialog. */
const NAME_ENTRY = 'name'

/** One branch row of the worktree menu: the branch with its remote prefix and tag, choosing it as the request's base. */
function BranchRowButton({ branch, remote, tag, selected, onPick }: {
  readonly branch: WorktreeBaseBranch
  readonly remote: string | undefined
  readonly tag: string | undefined
  readonly selected: boolean
  readonly onPick: (ref: string) => void
}) {
  const parts = nameParts(branch, remote)
  const ref = branch.ref
  const pick = useCallback((): void => { onPick(ref) }, [onPick, ref])
  return (
    <MenuItemButton icon={<IconBranchOutlineRegular size={14} />} current={selected} onSelect={pick}>
      <span className={css.option} data-forge-worktree-base={ref}>
        <span className={css.optionName}>
          {parts.prefix !== '' && <span className={css.remotePrefix}>{parts.prefix}</span>}
          {parts.rest}
        </span>
        {tag !== undefined && <span className={css.tag}>{tag}</span>}
        {selected && <IconCheckOutlineRegular size={14} className={css.check} />}
      </span>
    </MenuItemButton>
  )
}

function BranchRows({ rows, chosen, pick }: {
  readonly rows: readonly BaseRow[]
  readonly chosen: string | null
  readonly pick: (ref: string) => void
}): ReactNode {
  return rows.map(({ branch, remote, tag }) => (
    <BranchRowButton key={branch.ref} branch={branch} remote={remote} tag={tag} selected={branch.ref === chosen} onPick={pick} />
  ))
}

function WorktreeMenu({ from, name, held, bases, choose, nameBranch, t }: {
  readonly from: string | null
  readonly name: string | null
  /** Whether the worktree is being created, which freezes the request. */
  readonly held: boolean
  readonly bases: WorktreeToggleInjected['bases']
  readonly choose: (ref: string) => void
  readonly nameBranch: () => void
  readonly t: Translate
}): ReactNode {
  const [open, setOpen] = useState(false)
  const { query, setQuery, listing, retry, reset } = useBaseList(open, bases)
  const chosen = refOf(from)
  const close = useCallback((): void => {
    setOpen(false)
    reset()
  }, [reset])
  const pick = useCallback((ref: string): void => {
    close()
    if (ref !== chosen) choose(ref)
  }, [choose, chosen, close])
  const openNaming = useCallback((): void => {
    close()
    nameBranch()
  }, [close, nameBranch])
  const value = listing?.ok === true ? listing.value : null
  const needle = query.trim().toLowerCase()
  const matches = (branch: WorktreeBaseBranch): boolean => branch.name.toLowerCase().includes(needle)
  const pinned: BaseRow[] = value === null ? [] : [
    ...value.current === null ? [] : [{ branch: value.current, tag: t('worktree.currentBranch') }],
    ...value.defaults.map(({ remote, ...branch }) => ({ branch, remote, tag: t('worktree.remoteDefault') })),
  ].filter(row => matches(row.branch))
  const local = (value?.local ?? []).filter(matches).map(branch => ({ branch }))
  const remotes = (value?.remotes ?? []).map(remote => ({
    ...remote, rows: remote.branches.filter(matches).map(branch => ({ branch, remote: remote.name })),
  }))
    .filter(remote => remote.rows.length > 0)
  const empty = pinned.length === 0 && local.length === 0 && remotes.length === 0

  const listed = listing?.ok === true && !empty
  const body: ReactNode = !listed ? <BaseListStatus listing={listing} retry={retry} className={css.status} t={t} /> : <>
    {pinned.length > 0 && <div role="group" aria-label={t('worktree.pinned')}><BranchRows rows={pinned} chosen={chosen} pick={pick} /></div>}
    {local.length > 0 && (
      <div role="group" aria-label={t('bases.local')}>
        <div className={css.groupLabel} role="presentation">{t('bases.local')}</div>
        <BranchRows rows={local} chosen={chosen} pick={pick} />
      </div>
    )}
    {remotes.map(remote => (
      <div key={remote.name} role="group" aria-label={t('worktree.remoteGroup', { remote: remote.name })}>
        <div className={css.groupLabel} role="presentation">
          <span className={css.groupName}>{t('worktree.remoteGroup', { remote: remote.name })}</span>
          {remote.repository !== null && <span className={css.groupRepository}>{remote.repository}</span>}
        </div>
        <BranchRows rows={remote.rows} chosen={chosen} pick={pick} />
      </div>
    ))}
  </>

  const baseText = baseTextOf(from, t)
  const label = name === null ? baseText : namedTipOf(name, from, t)
  return (
    <Menu
      open={open}
      side="bottom"
      align="end"
      portal
      dense
      className={css.anchor}
      listClassName={css.menu}
      onClose={close}
      search={{ label: t('bases.search'), value: query, onChange: setQuery, skipAutoFocusOnTouch: true }}
      footer={[{
        id: NAME_ENTRY,
        icon: name === null ? <IconPlusOutlineRegular size={14} /> : <IconEditOutlineRegular size={14} />,
        label: (
          <span className={css.option} data-forge-worktree-name-entry="">
            <span className={css.footerLabel}>{t(name === null ? 'worktree.name.add' : 'worktree.name.label')}</span>
            <span className={clsx(css.footerValue, name !== null && css.footerName)}>{name ?? t('worktree.name.auto')}</span>
          </span>
        ),
      }]}
      onSelect={openNaming}
      anchor={
        <Tooltip label={label} side="bottom" portal delayMs={500}>
          <button type="button" className={clsx(css.base, name !== null && css.named)} aria-haspopup="menu" aria-expanded={open} aria-label={label}
            data-forge-base-branch="" disabled={held} onClick={() => { if (open) close(); else setOpen(true) }}>
            {name === null
              ? <span className={css.baseLabel}>{baseText}</span>
              : <><span className={css.nameLabel}>{name}</span><span className={css.fromLabel}>{` · ${baseText}`}</span></>}
            <IconChevronDownOutlineRegular size={12} className={clsx(css.chevron, open && css.chevronOpen)} />
          </button>
        </Tooltip>
      }
    >
      <div className={css.menuRoot} data-forge-worktree-menu="">
        <div className={css.rows}>{body}</div>
      </div>
    </Menu>
  )
}

/** The branch the option shows while no worktree is requested, or the base a request would start from. */
function CurrentBranchButton({ tip, text, requested }: {
  readonly tip: string
  readonly text: string
  readonly requested: boolean
}) {
  return (
    <Tooltip label={tip} side="bottom" portal openOnClick>
      <button type="button" className={css.current} aria-label={tip}
        data-forge-current-branch={requested ? undefined : ''} data-forge-base-branch={requested ? '' : undefined}>
        <IconBranchOutlineRegular size={14} />
        <span className={css.baseLabel}>{text}</span>
      </button>
    </Tooltip>
  )
}

/** What the option shows for a worktree state, or undefined while it stays hidden. */
function optionOf(state: WorktreeUiState | null): {
  readonly blocker: Exclude<WorktreeUiBlocker, 'not-git'> | null
  readonly current: string | null
  readonly commit: string | null
} | undefined {
  if (state === null || !state.worktree.editable) return undefined
  const blocker = state.worktree.blocker
  if (blocker === 'not-git') return undefined
  const checkout = state.checkout
  if (checkout.state !== 'ready') return undefined
  return { blocker, current: checkout.checkout.branch, commit: checkout.checkout.commit }
}

/**
 * Render the worktree option while the Session can still start in a worktree:
 * the current branch, or the base and branch name menu once requested, then the
 * checkbox. The menu searches local branches and each remote's branches and
 * opens the naming dialog. A blocked request keeps its selected base visible
 * without a menu; the checkbox only withdraws it. Branch details support
 * pointer, touch, and keyboard access. The request stays fixed while the
 * worktree is being created. While mounted, the option asks for a fresh read
 * of the checkout each time the window regains focus or the page shows again,
 * and checking it requests the branch the Host reads at that moment.
 * @param props - worktree snapshot hook, request and refresh actions, the remembered prefix choice, the base listing, and copy.
 * @returns the option, or nothing outside a known Git checkout, once a turn started
 * or the request settled, and before the Host's first state.
 */
export function WorktreeToggle({
  useWorktree, request, requestCurrent, refresh, prefixChoice, cancel, bases, t,
}: WorktreeToggleProps): ReactNode {
  const state = useWorktree(snapshot => snapshot.state)
  const [pending, setPending] = useState<boolean | null>(null)
  const [naming, setNaming] = useState(false)
  const option = optionOf(state)
  const currentRef = option === undefined || option.current === null ? null : `${LOCAL_REF_PREFIX}${option.current}`
  const from = state === null || state.worktree.request === null ? currentRef : state.worktree.request.from
  const name = state?.worktree.request?.name ?? null
  const submitName = useCallback((next: string | null): Promise<WorktreeRequestResult> => request(from, next), [from, request])
  const closeNaming = useCallback((): void => { setNaming(false) }, [])
  const chooseBase = useCallback((ref: string): void => { void request(ref, name) }, [name, request])
  const openNaming = useCallback((): void => { setNaming(true) }, [])
  useEffect(() => {
    const mounted = new AbortController()
    const shown = (): void => { if (document.visibilityState === 'visible') refresh() }
    window.addEventListener('focus', shown, { signal: mounted.signal })
    document.addEventListener('visibilitychange', shown, { signal: mounted.signal })
    return () => { mounted.abort() }
  }, [refresh])
  if (state === null || option === undefined) return null
  const held = state.worktree.creation !== null
  const requested = pending ?? state.worktree.request !== null
  const usable = option.blocker === null
  const disabled = held || pending !== null || (!usable && !requested)
  const current = option.current ?? (option.commit === null ? t('worktree.detached') : t('worktree.detachedTip', { commit: option.commit }))
  const requestedText = name === null ? baseTextOf(from, t) : namedTipOf(name, from, t)
  const branchText = requested ? requestedText : current
  const branchTip = requested || option.current === null ? branchText : t('worktree.currentBranchTip', { branch: option.current })
  const change = (checked: boolean): void => {
    setPending(checked)
    void (checked ? requestCurrent() : cancel()).then(() => { setPending(null) })
  }
  return (
    <span className={css.root} data-forge-worktree="">
      {requested && usable ? (
        <WorktreeMenu from={from} name={name} held={held} bases={bases} t={t}
          choose={chooseBase} nameBranch={openNaming} />
      ) : (
        <CurrentBranchButton tip={branchTip} text={branchText} requested={requested} />
      )}
      <Tooltip label={option.blocker === null ? t('worktree.hint') : t(`worktree.blocked.${option.blocker}`)} side="bottom" delayMs={500}>
        <label className={css.toggle} data-disabled={disabled ? '' : undefined}>
          <input
            type="checkbox"
            className={css.checkbox}
            checked={requested}
            disabled={disabled}
            onChange={(event) => { change(event.currentTarget.checked) }}
          />
          {t('worktree.label')}
        </label>
      </Tooltip>
      {naming && requested && (
        <WorktreeNameDialog mode="name" initial={name} prefix={state.worktree.namePrefix} prefixChoice={prefixChoice} from={from}
          named={name !== null} submit={submitName} close={closeNaming} t={t} />
      )}
    </span>
  )
}
