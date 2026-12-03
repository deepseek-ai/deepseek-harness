/**
 * New Session option: the execution environment and directory the Session's tool calls run in, chosen from the
 * environments the Host lists. The menu picks the environment; the shared directory browser picks its directory.
 */

import { useCallback, useRef, useState, type ReactNode } from 'react'
import {
  DirectoryBrowser, IconChevronDownOutlineRegular, IconHubOutlineRegular, Menu, Tooltip,
  type DirectoryBrowserLabels, type DirectoryBrowserListing, type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { RemoteFailure, RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { EnvironmentHost, EnvironmentListing, EnvironmentState } from '../types.ts'
import type { EnvironmentFace } from './controller.ts'
import type { NS } from './locales.ts'
import css from './EnvironmentOption.module.css'

/** Row id of the local machine. */
const LOCAL = 'local'
/** Prefix of an environment row's id. */
const HOST = 'host:'

/** The selection the chip shows: the Host's committed environment and directory, with the name the option gives it. */
interface Chosen {
  /** Display name of the execution environment, or the copy that marks one the Host no longer lists. */
  readonly name: string
  /** Environment handle from the selection. */
  readonly handle: string
  /** Absolute directory in that environment. */
  readonly cwd: string
}

/** A selection call the Host refused, which stays pinned under the chip until another call replaces it. */
type Refusal =
  | { readonly kind: 'use'; readonly host: string; readonly failure: RemoteFailure }
  | { readonly kind: 'local'; readonly failure: RemoteFailure }

/** Full props of the option. */
export type EnvironmentOptionProps = InjectFace<EnvironmentFace> & PropsLocale<typeof NS>

type Translate = EnvironmentOptionProps['t']

/** The environment glyph shared by the option and its rows. */
const hostIcon = <IconHubOutlineRegular size={14} />

/**
 * The listing the browser dialog navigates, from one read of an environment directory. The dialog joins no path
 * segments, so the Host reports the ancestry and the hidden flag with the entries.
 * @param listing - what the environment reported.
 * @returns the level, its ancestry, and its child directories.
 */
function browserListing(listing: EnvironmentListing): DirectoryBrowserListing {
  return {
    path: listing.path,
    crumbs: listing.crumbs,
    entries: listing.directories,
    truncated: listing.truncated,
  }
}

/**
 * The browser dialog's copy, from this option's namespace. The option offers no folder creation, so the dialog shows no
 * copy of the create dialog.
 * @param t - copy of this option.
 * @returns every label the dialog shows.
 */
function browserLabels(t: Translate): DirectoryBrowserLabels {
  return {
    title: t('browser.title'),
    home: t('browser.home'),
    cancel: t('browser.cancel'),
    open: t('browser.open'),
    editPath: t('browser.editPath'),
    loading: t('browser.loading'),
    truncated: t('browser.truncated'),
    showHidden: t('browser.showHidden'),
  }
}

/**
 * The chip's tooltip: where tool calls run now, in the words of the state it is in.
 * @param chosen - the committed selection, or undefined while it runs here.
 * @param listed - the environment that selection names, when the Host still lists it.
 * @param t - copy of this option.
 * @returns the sentence to show beside the chip.
 */
function tipOf(chosen: Chosen | undefined, listed: EnvironmentHost | undefined, t: Translate): string {
  if (chosen === undefined) return t('tipLocal')
  if (listed === undefined) return t('tipStale', { handle: chosen.handle, cwd: chosen.cwd })
  return t('tipHost', { host: chosen.name, cwd: chosen.cwd })
}

/**
 * The sentence a refused selection shows. A refusal the Session cannot undo says so in this option's own words; only a
 * failure that names no environment-specific cause keeps the Host's diagnostic.
 * @param refusal - the refused call and the environment it named.
 * @param t - copy of this option.
 * @returns the sentence to pin under the chip.
 */
function refusalTextOf(refusal: Refusal, t: Translate): string {
  const { failure } = refusal
  if (failure.code === 'environmentOption/refused') {
    return refusal.kind === 'use' ? t('refusedUse', { host: refusal.host }) : t('refusedLocal')
  }
  if (failure.code === 'environmentOption/unavailable') {
    return refusal.kind === 'use' ? t('unreachable', { host: refusal.host }) : t('localUnavailable')
  }
  return refusal.kind === 'use'
    ? t('switchFailed', { host: refusal.host, message: failure.message })
    : t('localFailed', { message: failure.message })
}

/** Props of the option once the Host has described the Session and there is something to choose. */
type ReadyOptionProps = Pick<EnvironmentOptionProps, 'listDirectories' | 'select' | 'clear' | 't'> & {
  /** The Host's environments, the Session's selection, and the directory browsing starts at. */
  readonly state: EnvironmentState
}

/**
 * Render the New Session option: where the Session's tool calls run, over the generated `environmentOption` Remote.
 * The menu states where calls run now and lists the local machine and the registered execution environments; choosing
 * one closes it and opens the shared directory browser on that environment, starting at the Session's local directory.
 * Confirming a directory records the selection, cancelling keeps the previous one, and a refused selection stays pinned
 * under the chip with its reason. The option shows nothing until the Host describes the Session — nor once it has no
 * environment to offer and none selected to return from.
 * @param props - option state, the Remote calls, and copy.
 * @returns the option, or nothing when it has nothing to offer.
 */
export function EnvironmentOption({
  useEnvironment, ensure, listDirectories, select, clear, t,
}: EnvironmentOptionProps): ReactNode {
  const snapshot = useEnvironment(value => value)
  ensure()
  if (snapshot.status !== 'ready') return null
  // A Host with nothing to choose offers no control, and no dead chip whose only action fails.
  if (snapshot.state.selection === null && snapshot.state.hosts.length === 0) return null
  return (
    <ReadyOption state={snapshot.state} listDirectories={listDirectories} select={select} clear={clear} t={t} />
  )
}

/**
 * Render the option's chip, menu, refusal, and directory browser over a described Session.
 * @param props - the Session's environment state, the Remote calls, and copy.
 * @returns the option.
 */
function ReadyOption({ state, listDirectories, select, clear, t }: ReadyOptionProps): ReactNode {
  const { hosts, selection, startDirectory } = state
  const [open, setOpen] = useState(false)
  const [browsing, setBrowsing] = useState<EnvironmentHost | undefined>(undefined)
  const [refusal, setRefusal] = useState<Refusal | undefined>(undefined)
  const [working, setWorking] = useState(false)
  const reading = useRef<AbortController | undefined>(undefined)

  /** Withdraw the menu, abandon any read it started, and forget the last refusal. */
  const close = useCallback((): void => {
    reading.current?.abort()
    setOpen(false)
    setRefusal(undefined)
  }, [])
  /** List one level of the browsed environment, abandoning the read the dialog already started. */
  const listDirectory = useCallback(async (path: string | undefined, signal?: AbortSignal): Promise<DirectoryBrowserListing> => {
    reading.current?.abort()
    const controller = new AbortController()
    reading.current = controller
    /* v8 ignore next -- the dialog always passes its own cancellation, so only the fallback covers a caller without one. */
    const call = AbortSignal.any(signal === undefined ? [controller.signal] : [signal, controller.signal])
    /* v8 ignore next -- the dialog only renders for a chosen environment */
    if (browsing === undefined) throw new Error('no environment is being browsed')
    const answer = await listDirectories(browsing.handle, path ?? startDirectory, call)
    // The dialog prefers this Host business message over an ordinary error's text.
    if (!answer.ok) throw Object.assign(new Error(answer.error.message), { rpcError: { message: answer.error.message } })
    return browserListing(answer.value)
  }, [browsing, listDirectories, startDirectory])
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
  /** Return to the local machine, or open the browser on the chosen environment. */
  const choose = useCallback((id: string): void => {
    if (id === LOCAL) {
      settle(clear(), failure => ({ kind: 'local', failure }))
      return
    }
    const host = hosts.find(entry => `${HOST}${entry.handle}` === id)
    /* v8 ignore next -- row ids come from the entries this render built */
    if (host === undefined) return
    setRefusal(undefined)
    setOpen(false)
    setBrowsing(host)
  }, [clear, hosts, settle])
  /** Record the directory the browser opened in the browsed environment. */
  const openDirectory = useCallback((path: string): void => {
    /* v8 ignore next -- the dialog only renders for a chosen environment */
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
    <span className={css.root} data-environment="">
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
        maxVisibleRows={12}
        selectedId={selection === null ? LOCAL : `${HOST}${selection.host}`}
      />
      {refusing}
      {browsing === undefined ? null : (
        <DirectoryBrowser
          open
          busy={working}
          listDirectory={listDirectory}
          onOpen={openDirectory}
          onClose={closeBrowser}
          labels={browserLabels(t)}
        />
      )}
    </span>
  )
}
