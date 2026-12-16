/** New Session workspace control: the mark that names the execution host the Session's tool calls run on. */

import { useCallback, useRef } from 'react'
import type { ReactNode } from 'react'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import { IconHubOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-working-directory/types'
import type { ExecHostOptionHost } from '../types.ts'
import type { ExecHostListStatus } from './hosts.ts'
import type { NS } from './locales.ts'
import css from './ExecHostMark.module.css'

/** The face the mark injects. */
export interface ExecHostMarkFace {
  readonly hooks: {
    /** The execution hosts the Host lists, bound by the renderer as `useExecHosts`. */
    readonly execHosts: SnapshotStore<readonly ExecHostOptionHost[]>
    /** Whether that list is known, bound by the renderer as `useExecHostsStatus`. */
    readonly execHostsStatus: SnapshotStore<ExecHostListStatus>
  }
}

/** Full props of the mark. */
export type ExecHostMarkProps =
  PropsRuntime<'conversation.hero.workspace.mark'>
  & InjectFace<ExecHostMarkFace>
  & PropsLocale<typeof NS>


/**
 * What the shared Tooltip gives its anchor: the callback that takes the element it measures, and the handlers that
 * raise and withdraw its bubble.
 */
interface ControlAnchorProps {
  ref?: (element: HTMLElement | null) => void
  onPointerEnter?: (event: PointerEvent) => void
  onPointerLeave?: (event: PointerEvent) => void
  onPointerDown?: (event: PointerEvent) => void
  onClick?: (event: MouseEvent) => void
  onFocus?: (event: FocusEvent) => void
  onBlur?: (event: FocusEvent) => void
  children: ReactNode
}

/**
 * The mark's root element as the anchor of a Tooltip that belongs to the control around it. The mark is content of
 * the control's button, which is the element a pointer rests on and the keyboard focuses, so the Tooltip measures
 * that button and follows its pointer, press and focus events instead of the mark's own. A mark that stands in no
 * button is its own anchor. While the control's menu is open, a pointer that enters the control raises no bubble.
 * @param props - the ref and handlers the Tooltip supplies, and the mark's content.
 * @returns the mark's root element.
 */
function ControlAnchor({ ref, children, ...handlers }: ControlAnchorProps): ReactNode {
  // The Tooltip supplies new handlers with each render; the listeners below stay attached and call the latest.
  const latest = useRef(handlers)
  latest.current = handlers
  const attach = useCallback((mark: HTMLSpanElement) => {
    const control: HTMLElement = mark.closest('button') ?? mark
    const attached = new AbortController()
    const listen = { signal: attached.signal }
    control.addEventListener('pointerenter', (event) => {
      if (control.getAttribute('aria-expanded') !== 'true') latest.current.onPointerEnter?.(event)
    }, listen)
    control.addEventListener('pointerleave', (event) => { latest.current.onPointerLeave?.(event) }, listen)
    control.addEventListener('pointerdown', (event) => { latest.current.onPointerDown?.(event) }, listen)
    control.addEventListener('click', (event) => { latest.current.onClick?.(event) }, listen)
    control.addEventListener('focus', (event) => { latest.current.onFocus?.(event) }, listen)
    control.addEventListener('blur', (event) => { latest.current.onBlur?.(event) }, listen)
    ref?.(control)
    return () => {
      attached.abort()
      ref?.(null)
    }
  }, [ref])
  return <span ref={attach} className={css.mark} data-exec-host-mark="">{children}</span>
}

/**
 * Render the execution host of a Session inside the New Session workspace control, before the workspace's folder
 * and title: the host's icon, its display name, and a separator. The host comes from the Session's log and its
 * name from the hosts the Host lists, so the mark asks the Host nothing. Until the Host has sent that list the mark
 * is the icon alone, without a name for assistive technology or a tooltip; a host the list does not hold, and every
 * host once the list's stream failed, is named by its handle. The visible name may be shortened or gone in a row
 * short of room, so the mark states the host to assistive technology in text of its own, which starts the control's
 * accessible name, and the control shows a tooltip with the host and the folder on it while a pointer rests on the
 * control or the keyboard focuses it. A Session that runs on this machine shows no mark.
 * @param props - the Session's execution-host projection, the listed execution hosts, and copy.
 * @returns the mark, or null when the Session runs on this machine.
 */
export function ExecHostMark({ useProjection, useExecHosts, useExecHostsStatus, t }: ExecHostMarkProps): ReactNode {
  const selection = useProjection('workingDirectoryHost')
  const hosts = useExecHosts(value => value)
  const status = useExecHostsStatus(value => value)
  if (selection == null) return null
  const listed = hosts.find(host => host.handle === selection.id)
  const name = listed?.displayName ?? selection.id
  const named = status !== 'pending'
  // Only a list the Host sent can say that it no longer holds the host.
  const tip = status === 'listed' && listed === undefined
    ? t('tipStale', { handle: selection.id, cwd: selection.cwd })
    : t('tipHost', { host: name, cwd: selection.cwd })
  return (
    // Above the control, where the bubble cannot cover the menu that opens below it; under the body, outside the
    // button; and no wider than the widest control without a mark, so two sentences do not span the page.
    <Tooltip label={tip} side="top" delayMs={500} maxWidth={360} portal disabled={!named}>
      <ControlAnchor>
        <span className={css.host} aria-hidden="true">
          <span className={css.glyph}><IconHubOutlineRegular size={16} /></span>
          {named && <span className={css.name}>{name}</span>}
        </span>
        {named && <span className={css.spoken}>{t('markLabel', { host: name })}</span>}
        <span className={css.separator} />
      </ControlAnchor>
    </Tooltip>
  )
}
