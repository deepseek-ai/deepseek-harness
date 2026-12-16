/**
 * New Session option: the execution host and directory the Session's tool calls run on, chosen from the
 * execution hosts the Host lists. The menu picks the host; the directory browser Component Factory picks its directory.
 */

import { useCallback, useRef, useState, type ReactNode } from 'react'
import {
  IconChevronDownOutlineRegular, IconHubOutlineRegular, Menu, Tooltip, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots/client'
// Type-only: the generic dialog Factory's input props and listing contract.
import type { DirectoryBrowserListing } from '@deepseek-ai/dsh-client-ui-directory-picker-browse/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { ExecHostOptionHost, ExecHostOptionListing, ExecHostOptionRefusedReason, ExecHostOptionState } from '../types.ts'
import type { ExecHostFace } from './controller.ts'
import { ExecHostConnectDialog } from './ExecHostConnectDialog.tsx'
import { useHostConnection } from './host-connection.ts'
import type { ExecHostLocaleKey, NS } from './locales.ts'
import css from './ExecHostOption.module.css'

/** Row id of the local machine. */
const LOCAL = 'local'
/** Prefix of an execution host row's id. */
const HOST = 'host:'
/** Code of the Client-local failure handed to the directory browser dialog. */
const DIRECTORY_READ_FAILED = 'EXEC_HOST_DIRECTORY_READ_FAILED'
/** Copy key for each reason the Host refuses a selection. */
const REFUSED_COPY = {
  sessionLocked: 'refusedUse',
  invalidSelection: 'invalidSelection',
  aliasConflict: 'aliasConflict',
} as const satisfies Record<ExecHostOptionRefusedReason, ExecHostLocaleKey>

/** The selection the chip shows: the Host's committed execution host and directory, with the name the option gives it. */
interface Chosen {
  /** Display name of the execution host, or the copy that marks one the Host no longer lists. */
  readonly name: string
  /** Execution host handle from the selection. */
  readonly handle: string
  /** Absolute directory on that execution host. */
  readonly cwd: string
}

/** A selection call the Host refused, which stays pinned under the chip until another call replaces it. */
type Refusal =
  | { readonly kind: 'use'; readonly host: string; readonly failure: RemoteFailure }
  | { readonly kind: 'local'; readonly failure: RemoteFailure }

/** Full props of the option. */
export type ExecHostOptionProps = InjectFace<ExecHostFace> & PropsLocale<typeof NS> & PropsRenderFactories

type Translate = ExecHostOptionProps['t']

/** The execution-host glyph shared by the option and its rows. */
const hostIcon = <IconHubOutlineRegular size={14} />

/**
 * The listing the browser dialog navigates, from one read of an execution host directory. The dialog joins no path
 * segments, so the Host reports the ancestry and the hidden flag with the entries.
 * @param listing - what the execution host reported.
 * @returns the level, its ancestry, and its child directories.
 */
function browserListing(listing: ExecHostOptionListing): DirectoryBrowserListing {
  return {
    path: listing.path,
    home: listing.home,
    crumbs: listing.crumbs,
    entries: listing.directories,
    truncated: listing.truncated,
  }
}

/**
 * The chip's tooltip: where tool calls run now, in the words of the state it is in.
 * @param chosen - the committed selection, or undefined while it runs here.
 * @param listed - the execution host that selection names, when the Host still lists it.
 * @param t - copy of this option.
 * @returns the sentence to show beside the chip.
 */
function tipOf(chosen: Chosen | undefined, listed: ExecHostOptionHost | undefined, t: Translate): string {
  if (chosen === undefined) return t('tipLocal')
  if (listed === undefined) return t('tipStale', { handle: chosen.handle, cwd: chosen.cwd })
  return t('tipHost', { host: chosen.name, cwd: chosen.cwd })
}

/**
 * The localized notice for a refused selection, with recovery instructions for known setup failures.
 * @param refusal - the refused call and the execution host it named.
 * @param t - copy of this option.
 * @returns the sentence to pin under the chip.
 */
function refusalTextOf(refusal: Refusal, t: Translate): string {
  const { failure } = refusal
  if (failure.code === 'execHostOption/refused') {
    if (refusal.kind === 'local') return t('refusedLocal')
    return t(REFUSED_COPY[failure.details.reason], { host: refusal.host })
  }
  if (failure.code === 'execHostOption/unavailable') {
    if (refusal.kind === 'local') return t('localUnavailable')
    return t(failure.details.reason ?? 'switchFailed', { host: refusal.host })
  }
  if (refusal.kind === 'local') return t('localFailed')
  if (failure.code === 'execHostOption/unknown-host') return t('invalidSelection', { host: refusal.host })
  return t('switchFailed', { host: refusal.host })
}

/** The localized directory notice consumed by the shared browser dialog. */
function listingFailureText(failure: RemoteFailure, path: string | undefined, host: string, t: Translate): string {
  if (failure.code === 'execHostOption/not-a-directory') {
    return t('missingDirectory', { path: failure.details.path })
  }
  if (failure.code === 'execHostOption/unknown-host') return t('invalidSelection', { host })
  if (failure.code === 'execHostOption/unavailable' && failure.details.reason !== undefined) {
    return t(failure.details.reason, { host })
  }
  return path === undefined ? t('hostReadFailed', { host }) : t('directoryReadFailed', { path, host })
}

/** Props of the option once the Host has described the Session and there is something to choose. */
type ReadyOptionProps = Pick<ExecHostOptionProps, 'connect' | 'listDirectories' | 'select' | 'clear' | 't' | 'renderFactorySlot'> & {
  /** The Host's execution hosts and the Session's selection. */
  readonly state: ExecHostOptionState
}

/**
 * Render the New Session option: where the Session's tool calls run, over the generated `execHostOption` Remote.
 * The menu states where calls run now and lists the local machine and the registered execution hosts; choosing
 * one closes it, opens that host's connection, with a progress dialog when the open is slow or fails, and then opens
 * the directory browser Factory on that host, starting at that host's home directory.
 * Confirming a directory records the selection, cancelling keeps the previous one, and a refused selection stays pinned
 * under the chip with its reason. The option shows nothing until the Host describes the Session — nor once it has no
 * execution host to offer and none selected to return from.
 * @param props - option state, the Remote calls, and copy.
 * @returns the option, or nothing when it has nothing to offer.
 */
export function ExecHostOption({
  useExecHost, ensure, connect, listDirectories, select, clear, t, renderFactorySlot,
}: ExecHostOptionProps): ReactNode {
  const snapshot = useExecHost(value => value)
  ensure()
  if (snapshot.status !== 'ready') return null
  // A Host with nothing to choose offers no control, and no dead chip whose only action fails.
  if (snapshot.state.selection === null && snapshot.state.hosts.length === 0) return null
  return (
    <ReadyOption
      state={snapshot.state}
      connect={connect}
      listDirectories={listDirectories}
      select={select}
      clear={clear}
      t={t}
      renderFactorySlot={renderFactorySlot}
    />
  )
}

/**
 * Render the option's chip, menu, refusal, and directory browser over a described Session.
 * @param props - the Session's execution-host state, the Remote calls, and copy.
 * @returns the option.
 */
function ReadyOption({ state, connect, listDirectories, select, clear, t, renderFactorySlot }: ReadyOptionProps): ReactNode {
  const { hosts, selection } = state
  const [open, setOpen] = useState(false)
  const [browsing, setBrowsing] = useState<ExecHostOptionHost | undefined>(undefined)
  const [refusal, setRefusal] = useState<Refusal | undefined>(undefined)
  const [working, setWorking] = useState(false)
  const reading = useRef<AbortController | undefined>(undefined)
  const { opening, start, retry, cancel } = useHostConnection(connect, setBrowsing)

  /** Withdraw the menu, abandon any read it started, and forget the last refusal. */
  const close = useCallback((): void => {
    reading.current?.abort()
    setOpen(false)
    setRefusal(undefined)
  }, [])
  /** List one level of the browsed execution host, abandoning the read the dialog already started. */
  const listDirectory = useCallback(async (path: string | undefined, signal?: AbortSignal): Promise<DirectoryBrowserListing> => {
    reading.current?.abort()
    const controller = new AbortController()
    reading.current = controller
    /* v8 ignore next -- the dialog always passes its own cancellation, so only the fallback covers a caller without one. */
    const call = AbortSignal.any(signal === undefined ? [controller.signal] : [signal, controller.signal])
    /* v8 ignore next -- the dialog only renders for a chosen execution host */
    if (browsing === undefined) throw new Error('no execution host is being browsed')
    const answer = await listDirectories(browsing.handle, path, call)
    if (!answer.ok) {
      const message = listingFailureText(answer.error, path, browsing.displayName, t)
      throw new HarnessError(message, DIRECTORY_READ_FAILED, { cause: answer.error })
    }
    return browserListing(answer.value)
  }, [browsing, listDirectories, t])
  /** Run one selection call: the dialog closes when the Host committed it, and the reason stays pinned when it refused. */
  const settle = useCallback((call: Promise<RemoteResult<unknown>>, refused: (failure: RemoteFailure) => Refusal): void => {
    setWorking(true)
    setRefusal(undefined)
    void call.then((answer) => {
      setWorking(false)
      if (answer.ok) { setBrowsing(undefined); close(); return }
      setRefusal(refused(answer.error))
    })
  }, [close])
  /** Return to the local machine, or open the chosen execution host and then its directory browser. */
  const choose = useCallback((id: string): void => {
    if (id === LOCAL) {
      cancel()
      settle(clear(), failure => ({ kind: 'local', failure }))
      return
    }
    const host = hosts.find(entry => `${HOST}${entry.handle}` === id)
    /* v8 ignore next -- row ids come from the entries this render built */
    if (host === undefined) return
    setRefusal(undefined)
    setOpen(false)
    start(host)
  }, [cancel, clear, hosts, settle, start])
  /** Record the directory the browser opened on the browsed execution host. */
  const openDirectory = useCallback((path: string): void => {
    /* v8 ignore next -- the dialog only renders for a chosen execution host */
    if (browsing === undefined) return
    settle(select(browsing.handle, path), failure => ({ kind: 'use', host: browsing.displayName, failure }))
  }, [browsing, select, settle])
  /** Close the browser and abandon its read, keeping the previous selection. */
  const closeBrowser = useCallback((): void => {
    reading.current?.abort()
    setBrowsing(undefined)
  }, [])

  const listed = selection === null ? undefined : hosts.find(host => host.handle === selection.host)
  const chosen = selection === null
    ? undefined
    : { name: listed?.displayName ?? t('stale'), handle: selection.host, cwd: selection.cwd }
  const tip = tipOf(chosen, listed, t)
  const entries: MenuEntry[] = [
    { type: 'label', id: 'current', text: chosen === undefined ? t('tipLocal') : t('current', { host: chosen.name, cwd: chosen.cwd }) },
    { id: LOCAL, label: t('label'), icon: hostIcon, disabled: working },
  ]
  if (hosts.length > 0) {
    entries.push({ type: 'separator', id: 'hosts' })
    for (const host of hosts) {
      entries.push({ id: `${HOST}${host.handle}`, label: host.displayName, icon: hostIcon, disabled: working })
    }
  }
  const refusing = refusal === undefined ? null : (
    <span className={css.refusal} role="status">{refusalTextOf(refusal, t)}</span>
  )
  return (
    <span className={css.root} data-exec-host="">
      <Menu
        open={open}
        anchor={(
          <Tooltip label={tip} side="bottom" portal delayMs={500}>
            <button type="button" className={css.option} aria-haspopup="menu"
              aria-expanded={open} aria-label={tip} disabled={working}
              data-selected={selection === null ? undefined : ''} data-open={open ? '' : undefined}
              onClick={() => { if (open) close(); else setOpen(true) }}>
              {hostIcon}
              <span className={css.name}>{chosen === undefined ? t('label') : chosen.name}</span>
              {chosen === undefined ? null : <span className={css.directory}>{` · ${chosen.cwd}`}</span>}
              <IconChevronDownOutlineRegular size={12} className={css.chevron} />
            </button>
          </Tooltip>
        )}
        items={entries}
        onSelect={choose}
        onClose={close}
        className={css.anchor}
        listClassName={css.menu}
        side="bottom"
        align="end"
        portal
        dense
        maxVisibleRows={8}
        selectedId={selection === null ? LOCAL : `${HOST}${selection.host}`}
      />
      {refusing}
      {opening === undefined ? null : <ExecHostConnectDialog opening={opening} onRetry={retry} onCancel={cancel} t={t} />}
      {browsing === undefined ? null : renderFactorySlot('directory.browser.dialog', {
        open: true,
        busy: working,
        listDirectory,
        onOpen: openDirectory,
        onClose: closeBrowser,
      }, { fallback: null })}
    </span>
  )
}
