// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Tooltip, useModalLayer } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { SlotTestRuntime, bindSnapshotSelector, contextMenuHook, makeTranslate, responsiveHooks } from '@deepseek-ai/dsh-client-test-runtime'
import type { FactoryComponentPropsOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { en as commonEn } from '@deepseek-ai/dsh-client-locale/src/locales/en.ts'
import { EnvironmentSection } from '../src/client/EnvironmentSection.tsx'
import { PanelDetails, type PanelDetailsRenderProps } from '../src/client/PanelDetails.tsx'
import { PanelFold } from '../src/client/PanelFold.tsx'
import { ProjectEnvironmentRow } from '../src/client/ProjectEnvironmentRow.tsx'
import environmentRowStyles from '../src/client/ProjectEnvironmentRow.module.css'
import { ProjectRow } from '../src/client/ProjectRow.tsx'
import { SessionPanel } from '../src/client/SessionPanel.tsx'
import panelStyles from '../src/client/SessionPanel.module.css'
import folderRowStyles from '../src/client/ProjectRow.module.css'
import { SessionPanelToggle } from '../src/client/SessionPanelToggle.tsx'
import type {
  EnvironmentSectionProps, ProjectEnvironmentRowProps, ProjectRowProps,
  SessionPanelActivityItemActionsOwnerProps, SessionPanelActivityItemsBySession,
  SessionIsland, SessionIslandPart,
  SessionPanelDockable, SessionPanelProbes, SessionPanelProps, SessionPanelSection, SessionPanelSectionOwnerProps,
  SessionPanelToggleProps, SessionPanelVisibility,
} from '../src/client/slots.ts'
import {
  ActivitySection, formatActivityDuration, formatActivityRelativeTime, formatActivityTokens,
  groupActivityItems, selectAutoCollapsedSections,
} from '../src/client/ActivitySection.tsx'
import { ActivityStatusIcon } from '../src/client/ActivityStatusIcon.tsx'
import type { SessionPanelActivityItem } from '../src/client/activities.ts'
import { SessionPanelState } from '../src/client/visibility.ts'
import { en, zh } from '../src/client/locales.ts'

const SID = 'session-1' as SessionId
const t = makeTranslate(zh) as SessionPanelToggleProps['t']
const DOCKED: SessionPanelVisibility = { pinned: true, overlay: null }

function selectorOf<T>(value: T) {
  return <S,>(select: (current: T) => S): S => select(value)
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  })
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener() {}, removeEventListener() {} })))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** Whether a hovered anchor's tooltip shows before and at 500ms of hover. */
function tooltipAfterHover(anchor: Element): { readonly early: boolean; readonly at500: boolean } {
  vi.useFakeTimers()
  fireEvent.pointerEnter(anchor, { pointerType: 'mouse' })
  act(() => { vi.advanceTimersByTime(499) })
  const early = screen.queryByRole('tooltip', { hidden: true }) !== null
  act(() => { vi.advanceTimersByTime(1) })
  return { early, at500: screen.queryByRole('tooltip', { hidden: true }) !== null }
}

describe('SessionPanelToggle', () => {
  /** One source's island part. */
  function work(id: string, title: string, count?: number): SessionIslandPart {
    return { id, title, count }
  }

  function toggleProps(
    dockable: boolean | undefined, visibility: SessionPanelVisibility, toggle = vi.fn(), parts: readonly SessionIslandPart[] = [],
  ) {
    const entries: SessionPanelDockable = new Map(dockable === undefined ? [] : [[SID, dockable]])
    const island: SessionIsland = new Map(parts.length === 0 ? [] : [[SID, parts]])
    const watchIsland = vi.fn(() => () => {})
    const renderSlot = vi.fn<SessionPanelToggleProps['renderSlot']>((_slot, _input, opts) => (
      <svg data-glyph={opts?.entryKey} />
    ))
    const props = {
      ...responsiveHooks({ matches: () => false }),
      sessionId: SID, renderSlot, useDockable: selectorOf(entries), useVisibility: selectorOf(visibility),
      useIsland: selectorOf(island), watchIsland, toggle, t,
    } as SessionPanelToggleProps
    return { props, toggle, watchIsland, renderSlot }
  }

  /** Whether an element is on show: a collapsed stretch of the button takes no width. */
  function shown(element: Element): boolean {
    return element.closest('[data-collapsed]') === null
  }

  /** The source glyphs the button shows, in order. */
  function glyphs(button: HTMLElement): (string | null)[] {
    return [...button.querySelectorAll('[data-glyph]')].filter(shown).map(glyph => glyph.getAttribute('data-glyph'))
  }

  /** Whether the button shows the panel's own glyph. */
  function panelGlyph(button: HTMLElement): boolean {
    return shown(button.querySelector('svg:not([data-glyph])')!)
  }

  /** Whether the glow circles the button's border. */
  function glowing(button: HTMLElement): boolean {
    return button.hasAttribute('data-running')
  }

  it('shows each source with ongoing work as its icon and count, in order, while the panel is hidden', () => {
    const { props } = toggleProps(true, { pinned: false, overlay: null }, vi.fn(), [work('subagents', '子智能体', 3), work('jobs', '后台任务', 2)])
    render(<SessionPanelToggle {...props} />)
    const button = screen.getByRole('button', { name: '会话面板 子智能体 3，后台任务 2' })
    expect(glyphs(button)).toEqual(['subagents', 'jobs'])
    expect(panelGlyph(button)).toBe(false)
    expect(shown(screen.getByText('3'))).toBe(true)
    expect(shown(screen.getByText('2'))).toBe(true)
    // Two parts leave no room for titles; the accessible name alone carries them.
    expect(shown(screen.getByText('子智能体'))).toBe(false)
    expect(shown(screen.getByText('后台任务'))).toBe(false)
    expect(glowing(button)).toBe(true)
  })

  it('shows the title of a source whose work runs alone and collapses a source with nothing ongoing', () => {
    const { props } = toggleProps(true, { pinned: false, overlay: null }, vi.fn(), [work('subagents', '子智能体', 3), work('jobs', '后台任务', 0)])
    render(<SessionPanelToggle {...props} />)
    const button = screen.getByRole('button', { name: '会话面板 子智能体 3' })
    expect(glyphs(button)).toEqual(['subagents'])
    expect(shown(screen.getByText('子智能体'))).toBe(true)
    expect(shown(screen.getByText('后台任务'))).toBe(false)
  })

  it('keeps the title of a collapsed part open unless another source has ongoing work, so the part opens and leaves in one piece', () => {
    /** Whether the title's own stretch is open inside its part. */
    const titleOpen = (title: string): boolean => !screen.getByText(title).parentElement!.hasAttribute('data-collapsed')
    const idle = toggleProps(true, { pinned: false, overlay: null }, vi.fn(), [work('subagents', '子智能体', 0), work('jobs', '后台任务', 0)])
    const view = render(<SessionPanelToggle {...idle.props} />)
    expect([titleOpen('子智能体'), titleOpen('后台任务')]).toEqual([true, true])
    const solo = toggleProps(true, { pinned: false, overlay: null }, vi.fn(), [work('subagents', '子智能体', 3), work('jobs', '后台任务', 0)])
    view.rerender(<SessionPanelToggle {...solo.props} />)
    // The part that would join another one opens without its title.
    expect([titleOpen('子智能体'), titleOpen('后台任务')]).toEqual([true, false])
  })

  it('shows a source that reports no number as its icon and title, or its icon beside another part', () => {
    const solo = toggleProps(true, { pinned: false, overlay: null }, vi.fn(), [work('shell', '终端'), work('jobs', '后台任务', 0)])
    const view = render(<SessionPanelToggle {...solo.props} />)
    const button = screen.getByRole('button', { name: '会话面板 终端' })
    expect(glyphs(button)).toEqual(['shell'])
    // The accessible name carries the same text in an element of its own.
    const title = screen.getAllByText('终端').find(element => element.id === '')!
    expect(shown(title)).toBe(true)
    // The empty count box stays, so a number that arrives later widens the part.
    const box = button.querySelector('[style*="--digits"]') as HTMLElement
    expect([box.textContent, box.style.getPropertyValue('--digits')]).toEqual(['', '0'])
    expect(glowing(button)).toBe(true)
    const pair = toggleProps(true, { pinned: false, overlay: null }, vi.fn(), [work('shell', '终端'), work('jobs', '后台任务', 2)])
    view.rerender(<SessionPanelToggle {...pair.props} />)
    expect(screen.getByRole('button', { name: '会话面板 终端，后台任务 2' })).toBe(button)
    expect(glyphs(button)).toEqual(['shell', 'jobs'])
    expect(shown(title)).toBe(false)
    // When either source stops, its count box stays empty instead of flashing a 0 while the part collapses.
    const ended = toggleProps(true, { pinned: false, overlay: null }, vi.fn(), [work('shell', '终端', 0), work('jobs', '后台任务', 0)])
    view.rerender(<SessionPanelToggle {...ended.props} />)
    expect(glyphs(button)).toEqual([])
    const boxes = [...button.querySelectorAll<HTMLElement>('[style*="--digits"]')]
    expect(boxes.map(el => [el.textContent, el.style.getPropertyValue('--digits')])).toEqual([['', '0'], ['', '0']])
  })

  it('replaces a changed count, so its emphasis replays, and sizes the count by its digits', () => {
    const first = toggleProps(true, { pinned: false, overlay: null }, vi.fn(), [work('subagents', '子智能体', 9)])
    const view = render(<SessionPanelToggle {...first.props} />)
    const nine = screen.getByText('9')
    expect(nine.parentElement?.style.getPropertyValue('--digits')).toBe('1')
    view.rerender(<SessionPanelToggle {...first.props} />)
    expect(screen.getByText('9')).toBe(nine)
    const second = toggleProps(true, { pinned: false, overlay: null }, vi.fn(), [work('subagents', '子智能体', 10)])
    view.rerender(<SessionPanelToggle {...second.props} />)
    const ten = screen.getByText('10')
    expect(nine.isConnected).toBe(false)
    // The box that holds the count stays, so its width moves between the two sizes.
    expect(ten.parentElement?.style.getPropertyValue('--digits')).toBe('2')
  })

  it('keeps its glyph under the glow while the panel shows the work itself', () => {
    const { props } = toggleProps(true, DOCKED, vi.fn(), [work('subagents', '子智能体', 3)])
    render(<SessionPanelToggle {...props} />)
    const button = screen.getByRole('button', { name: '会话面板' })
    expect(glyphs(button)).toEqual([])
    expect(panelGlyph(button)).toBe(true)
    expect(glowing(button)).toBe(true)
  })

  it('holds the Session\'s activities while mounted and releases them on unmount', () => {
    const { props, watchIsland } = toggleProps(true, DOCKED)
    const release = vi.fn()
    watchIsland.mockReturnValueOnce(release)
    const view = render(<SessionPanelToggle {...props} />)
    expect(watchIsland).toHaveBeenCalledWith(SID)
    view.unmount()
    expect(release).toHaveBeenCalledOnce()
  })
  it('names the panel and reports the docked panel as expanded', () => {
    const { props } = toggleProps(true, DOCKED)
    render(<SessionPanelToggle {...props} />)
    const button = screen.getByRole('button', { name: '会话面板' })
    // Nothing runs, so no glow circles the border.
    expect(panelGlyph(button)).toBe(true)
    expect(glowing(button)).toBe(false)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.getAttribute('aria-controls')).toBe(`dsh-session-panel-${SID}`)
  })

  it('flips docking with room to dock and opens the overlay without it', () => {
    const wide = toggleProps(true, DOCKED)
    render(<SessionPanelToggle {...wide.props} />)
    fireEvent.click(screen.getByRole('button'))
    expect(wide.toggle).toHaveBeenCalledWith(SID)
    cleanup()
    const narrow = toggleProps(false, DOCKED)
    render(<SessionPanelToggle {...narrow.props} />)
    const button = screen.getByRole('button')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.hasAttribute('aria-controls')).toBe(false)
    fireEvent.click(button)
    expect(narrow.toggle).toHaveBeenCalledWith(SID)
  })

  it('reports an open overlay as expanded', () => {
    const { props } = toggleProps(false, { pinned: false, overlay: SID })
    render(<SessionPanelToggle {...props} />)
    expect(screen.getByRole('button').getAttribute('aria-expanded')).toBe('true')
  })

  it('shows its tooltip after 500ms of hover', () => {
    const { props } = toggleProps(true, DOCKED)
    render(<SessionPanelToggle {...props} />)
    expect(tooltipAfterHover(screen.getByRole('button'))).toEqual({ early: false, at500: true })
  })

  it('is unavailable and says why while no Chat View shows the Session', () => {
    const { props } = toggleProps(undefined, { pinned: true, overlay: SID })
    render(<SessionPanelToggle {...props} />)
    const button = screen.getByRole('button')
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.hasAttribute('aria-controls')).toBe(false)
    fireEvent.keyDown(document.body, { key: 'Tab' })
    fireEvent.focus(button)
    expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe('切换到「对话」视图后可显示会话面板')
  })

  it('keeps only its glyph under the glow while unavailable and work runs', () => {
    const { props } = toggleProps(undefined, { pinned: false, overlay: null }, vi.fn(), [work('subagents', '子智能体', 3)])
    render(<SessionPanelToggle {...props} />)
    const button = screen.getByRole('button', { name: '会话面板' })
    expect(button.getAttribute('aria-disabled')).toBe('true')
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(panelGlyph(button)).toBe(true)
    expect(glyphs(button)).toEqual([])
    expect(glowing(button)).toBe(true)
  })
})

describe('SessionPanel', () => {
  const SECTIONS: readonly SessionPanelSection[] = [
    { id: 'environment', label: '环境', kind: 'slot' },
    { id: 'change-requests', label: '变更请求', kind: 'slot' },
  ]

  /** Ids of the probes the rendered panels created, so a later props object answers for the mounted panel. */
  const probeIds = new Set<string>()
  /** Whether the page asks for reduced motion; each test starts with it asked. */
  let reducedMotion = true
  afterEach(() => {
    probeIds.clear()
    reducedMotion = true
  })

  /** Panel props whose dock probes all have, or all lack, room to dock. */
  /** Stands in for Chat, which holds the Conversation body and its scroll container; see {@link conversation}. */
  let mark: SessionPanelProps['markConversation'] = () => {}
  beforeEach(() => { mark = () => {} })

  function panelProps(
    dockable: boolean,
    visibility: SessionPanelVisibility,
    closeOverlay = vi.fn(),
    itemsByActivity: ReadonlyMap<string, readonly SessionPanelActivityItem[]> = new Map(),
  ) {
    const owners: SessionPanelSectionOwnerProps[] = []
    const watchActivityItems = vi.fn(() => () => {})
    const activityItems: SessionPanelActivityItemsBySession = new Map([[SID, itemsByActivity]])
    const renderSlot = ((key: string, owner: object, opts?: { only?: string; entryKey?: string; fallback?: ReactNode }): ReactNode => {
      if (key === 'conversation.session.panel.section.actions') {
        if (opts?.entryKey === 'change-requests') return <button type="button">刷新</button>
        return opts?.fallback ?? null
      }
      if (key === 'conversation.session.panel.activity.item.status') {
        return opts?.fallback ?? null
      }
      if (key === 'conversation.session.panel.activity.item.content') {
        const { itemId } = owner as { itemId: string }
        return <div data-expanded-body={itemId}>{`Expanded ${opts?.entryKey}:${itemId}`}</div>
      }
      owners.push(owner as SessionPanelSectionOwnerProps)
      return <p>{`${opts?.only ?? ''} body`}</p>
    }) as SessionPanelProps['renderSlot']
    const moveSection = vi.fn<(id: string, target: string, placement: 'before' | 'after') => void>()
    const attached = vi.fn<(element: HTMLElement | null) => void>()
    const createProbeRef = vi.fn((_sessionId: SessionId, probe: string) => {
      probeIds.add(probe)
      return attached
    })
    const props = {
      ...responsiveHooks({
        matches: query => (reducedMotion && query === '(prefers-reduced-motion: reduce)') || query === '(hover: hover)',
      }),
      sessionId: SID,
      useVisibility: selectorOf(visibility),
      useSections: selectorOf(SECTIONS),
      useProbes: <S,>(select: (probes: SessionPanelProbes) => S): S => select(new Map([...probeIds].map(id => [id, dockable]))),
      useActivityItems: selectorOf(activityItems),
      watchActivityItems,
      createProbeRef,
      closeOverlay,
      moveSection,
      markConversation: mark,
      renderSlot,
      useContextMenu: contextMenuHook(),
      t,
    } as SessionPanelProps
    return { props, owners, closeOverlay, createProbeRef, attached, moveSection, watchActivityItems }
  }

  it('attaches its dock probe through the injected ref once and detaches it on unmount', () => {
    const { props, createProbeRef, attached } = panelProps(true, DOCKED)
    const view = render(<SessionPanel {...props} />)
    const probe = view.container.querySelector('[data-session-panel-probe]')
    expect(probe).not.toBeNull()
    expect(createProbeRef.mock.calls).toEqual([[SID, expect.any(String)]])
    expect(attached.mock.calls).toEqual([[probe]])
    // A later render keeps the ref, so the probe is neither detached nor attached again.
    const next = panelProps(true, DOCKED)
    view.rerender(<SessionPanel {...next.props} />)
    expect(next.createProbeRef).not.toHaveBeenCalled()
    expect(attached).toHaveBeenCalledTimes(1)
    view.unmount()
    // React 19's development build detaches a callback ref with extra undefined arguments after null.
    expect(attached.mock.calls.at(-1)?.[0]).toBeNull()
  })

  it('renders again only when its dock probe flips', () => {
    const observed: { readonly element: Element; readonly callback: ResizeObserverCallback }[] = []
    vi.stubGlobal('ResizeObserver', class {
      private readonly callback: ResizeObserverCallback
      constructor(callback: ResizeObserverCallback) { this.callback = callback }
      observe(element: Element): void { observed.push({ element, callback: this.callback }) }
      unobserve(): void {}
      disconnect(): void {}
    })
    const state = new SessionPanelState()
    const base = panelProps(false, DOCKED)
    const props = {
      ...base.props,
      useProbes: bindSnapshotSelector(state.probes),
      createProbeRef: (sessionId: SessionId, probe: string) => state.createProbeRef(sessionId, probe),
    } as SessionPanelProps
    const view = render(<SessionPanel {...props} />)
    const resize = (width: number): void => {
      act(() => {
        for (const { element, callback } of observed) {
          callback([{ target: element, contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver)
        }
      })
    }
    expect(observed.map(entry => entry.element)).toEqual([view.container.querySelector('[data-session-panel-probe]')])
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(state.dockable.getSnapshot().get(SID)).toBe(false)
    resize(1)
    expect(screen.getByRole('complementary').getAttribute('data-session-panel')).toBe('docked')
    // CSS sizes the docked panel; no measured width reaches its style.
    expect(screen.getByRole('complementary').getAttribute('style')).toBeNull()
    const settled = base.owners.length
    resize(1)
    expect(base.owners).toHaveLength(settled)
    // A probe under 1px wide sits within a pixel below the gutter that docks the panel.
    resize(0.5)
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(state.dockable.getSnapshot().get(SID)).toBe(false)
    view.unmount()
    expect(state.dockable.getSnapshot().has(SID)).toBe(false)
  })

  it('renders only its dock probe while hidden', () => {
    const { props } = panelProps(true, { pinned: false, overlay: null })
    const view = render(<SessionPanel {...props} />)
    expect(view.container.querySelector('[data-session-panel]')).toBeNull()
    expect(view.container.children).toHaveLength(1)
    expect(view.container.firstElementChild?.hasAttribute('data-session-panel-probe')).toBe(true)
  })

  it('docks with one titled region per section in roster order and each section body', () => {
    const { props, owners } = panelProps(true, DOCKED)
    render(<SessionPanel {...props} />)
    const panel = screen.getByRole('complementary', { name: '会话面板' })
    expect(panel.getAttribute('data-session-panel')).toBe('docked')
    expect(panel.id).toBe(`dsh-session-panel-${SID}`)
    const regions = screen.getAllByRole('region')
    expect(regions.map(region => region.getAttribute('aria-labelledby'))).toEqual([
      `dsh-session-panel-${SID}-environment`, `dsh-session-panel-${SID}-change-requests`,
    ])
    expect(screen.getByRole('heading', { name: '变更请求' })).toBeTruthy()
    expect(screen.getByText('environment body')).toBeTruthy()
    expect(screen.getByRole('button', { name: '刷新' })).toBeTruthy()
    expect(owners.every(owner => owner.presentation === 'docked')).toBe(true)
  })

  it('closes the overlay on Escape from inside and returns focus to the toggle', () => {
    const { props, owners, closeOverlay } = panelProps(false, { pinned: true, overlay: SID })
    const toggle = document.createElement('button')
    toggle.id = `dsh-session-panel-toggle-${SID}`
    document.body.append(toggle)
    try {
      render(<SessionPanel {...props} />)
      const panel = screen.getByRole('complementary')
      expect(panel.getAttribute('data-session-panel')).toBe('overlay')
      fireEvent.keyDown(document, { key: 'Enter' })
      expect(closeOverlay).not.toHaveBeenCalled()
      screen.getByRole('button', { name: '刷新' }).focus()
      fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' })
      expect(closeOverlay).toHaveBeenCalledWith(SID)
      expect(document.activeElement).toBe(toggle)
      owners[0]?.dismissOverlay()
      expect(closeOverlay).toHaveBeenCalledTimes(2)
    } finally {
      toggle.remove()
    }
  })

  it('closes the overlay on Escape from the page without moving focus', () => {
    const { props, closeOverlay } = panelProps(false, { pinned: true, overlay: SID })
    render(<SessionPanel {...props} />)
    const outside = document.createElement('input')
    document.body.append(outside)
    try {
      outside.focus()
      fireEvent.keyDown(outside, { key: 'Escape' })
      expect(closeOverlay).toHaveBeenCalledWith(SID)
      expect(document.activeElement).toBe(outside)
    } finally {
      outside.remove()
    }
  })

  it('closes the overlay on an outside pointerdown but not on the panel, the toggle, or an open menu', () => {
    const { props, closeOverlay } = panelProps(false, { pinned: true, overlay: SID })
    const toggle = document.createElement('button')
    toggle.id = `dsh-session-panel-toggle-${SID}`
    const menu = document.createElement('div')
    menu.setAttribute('role', 'menu')
    const item = document.createElement('button')
    menu.append(item)
    document.body.append(toggle, menu)
    try {
      render(<SessionPanel {...props} />)
      fireEvent.pointerDown(screen.getByText('environment body'))
      fireEvent.pointerDown(toggle)
      fireEvent.pointerDown(item)
      expect(closeOverlay).not.toHaveBeenCalled()
      fireEvent.pointerDown(document.body)
      expect(closeOverlay).toHaveBeenCalledWith(SID)
    } finally {
      toggle.remove()
      menu.remove()
    }
  })

  it('leaves Escape to other handlers while docked, after another handler took it, or behind a modal', () => {
    const docked = panelProps(true, DOCKED)
    render(<SessionPanel {...docked.props} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    fireEvent.pointerDown(document.body)
    expect(docked.closeOverlay).not.toHaveBeenCalled()
    cleanup()
    const overlay = panelProps(false, { pinned: true, overlay: SID })
    render(<SessionPanel {...overlay.props} />)
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    event.preventDefault()
    document.dispatchEvent(event)
    expect(overlay.closeOverlay).not.toHaveBeenCalled()
    // A modal opened over the overlay registers its Escape after the panel's, so the panel sees it first.
    function Modal() {
      const dialog = useRef<HTMLDivElement>(null)
      useModalLayer(dialog, true, () => {})
      return <div ref={dialog} role="dialog" aria-modal="true" />
    }
    const modal = render(<Modal />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(overlay.closeOverlay).not.toHaveBeenCalled()
    modal.unmount()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(overlay.closeOverlay).toHaveBeenCalledWith(SID)
  })

  it('leaves Escape to an input method composing text, including the key that ends the composition', () => {
    const { props, closeOverlay } = panelProps(false, { pinned: true, overlay: SID })
    render(<SessionPanel {...props} />)
    fireEvent(document, new Event('compositionstart'))
    fireEvent.keyDown(document, { key: 'Escape', isComposing: true })
    fireEvent(document, new Event('compositionend'))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(closeOverlay).not.toHaveBeenCalled()
    fireEvent.keyUp(document, { key: 'Escape' })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(closeOverlay).toHaveBeenCalledWith(SID)
  })

  it('hands focus to the toggle when the panel hides with the keyboard inside it', () => {
    const toggle = document.createElement('button')
    toggle.id = `dsh-session-panel-toggle-${SID}`
    const outside = document.createElement('button')
    document.body.append(toggle, outside)
    try {
      const docked = panelProps(true, DOCKED)
      const view = render(<SessionPanel {...docked.props} />)
      const control = screen.getByRole('button', { name: '刷新' })
      control.focus()
      // Moves within the panel, and blurs that name no next target, keep the keyboard inside.
      fireEvent.focusOut(control, { relatedTarget: screen.getByRole('complementary') })
      fireEvent.focusOut(control, { relatedTarget: null })
      view.rerender(<SessionPanel {...panelProps(false, DOCKED).props} />)
      expect(document.activeElement).toBe(toggle)
      // Focus that already left the panel stays where it went.
      view.rerender(<SessionPanel {...docked.props} />)
      screen.getByRole('button', { name: '刷新' }).focus()
      outside.focus()
      view.rerender(<SessionPanel {...panelProps(false, DOCKED).props} />)
      expect(document.activeElement).toBe(outside)
      // A panel that hides without having held focus moves nothing.
      view.rerender(<SessionPanel {...docked.props} />)
      view.rerender(<SessionPanel {...panelProps(false, DOCKED).props} />)
      expect(document.activeElement).toBe(outside)
    } finally {
      toggle.remove()
      outside.remove()
    }
  })

  /** Give the panels rendered from now on a Conversation, and read the marks they set on it. */
  function conversation() {
    const elements = { body: document.createElement('div'), scroller: document.createElement('div') }
    mark = (target, name, on) => { elements[target].toggleAttribute(name, on) }
    return () => ({
      reserve: elements.body.hasAttribute('data-session-panel-reserve'), moving: elements.scroller.hasAttribute('data-session-panel-moving'),
    })
  }

  it('marks the Conversation body to ask for room while the docking preference is on, whether or not it shows', () => {
    const marks = conversation()
    const docked = render(<SessionPanel {...panelProps(true, DOCKED).props} />)
    expect(marks()).toEqual({ reserve: true, moving: false })
    // Without room the panel is hidden or an overlay, and the mark stays: the transcript makes room once it can.
    docked.rerender(<SessionPanel {...panelProps(false, DOCKED).props} />)
    expect(marks().reserve).toBe(true)
    // The toggle turned docking off: the transcript keeps its place.
    docked.rerender(<SessionPanel {...panelProps(true, { pinned: false, overlay: null }).props} />)
    expect(marks().reserve).toBe(false)
    docked.rerender(<SessionPanel {...panelProps(true, DOCKED).props} />)
    docked.unmount()
    expect(marks()).toEqual({ reserve: false, moving: false })
  })

  describe('motion', () => {
    const HIDDEN: SessionPanelVisibility = { pinned: false, overlay: null }
    const probeOf = (container: HTMLElement): Element => container.querySelector('[data-session-panel-probe]')!
    const panelOf = (): HTMLElement | null => screen.queryByRole('complementary')
    /**
     * End an element's animation. jsdom's style object has no unprefixed `animation`, so React listens for the
     * prefixed event name there; a browser delivers the unprefixed one.
     */
    const endAnimation = (element: Element): void => {
      for (const type of ['animationend', 'webkitAnimationEnd']) fireEvent(element, new Event(type, { bubbles: true }))
    }
    /** The page does not ask for reduced motion. */
    const allowMotion = (): void => { reducedMotion = false }

    it('plays the entrance when a press shows the panel, marks the probe meanwhile, and ends both with the animation', () => {
      allowMotion()
      const view = render(<SessionPanel {...panelProps(true, HIDDEN).props} />)
      expect(panelOf()).toBeNull()
      view.rerender(<SessionPanel {...panelProps(true, DOCKED).props} />)
      const panel = panelOf()!
      expect(panel.getAttribute('data-session-panel-motion')).toBe('enter')
      expect(probeOf(view.container).hasAttribute('data-session-panel-moving')).toBe(true)
      // A row's own animation ending inside the panel does not end the entrance.
      endAnimation(screen.getByText('environment body'))
      expect(panel.getAttribute('data-session-panel-motion')).toBe('enter')
      endAnimation(panel)
      expect(panelOf()).toBe(panel)
      expect(panel.hasAttribute('data-session-panel-motion')).toBe(false)
      expect(probeOf(view.container).hasAttribute('data-session-panel-moving')).toBe(false)
    })

    it('keeps a panel a press hid until its exit ends, with the presentation it had, and hands focus to the toggle at once', () => {
      allowMotion()
      const toggle = document.createElement('button')
      toggle.id = `dsh-session-panel-toggle-${SID}`
      document.body.append(toggle)
      try {
        const docked = panelProps(true, DOCKED)
        const view = render(<SessionPanel {...docked.props} />)
        const panel = panelOf()!
        expect(panel.hasAttribute('data-session-panel-motion')).toBe(false)
        screen.getByRole('button', { name: '刷新' }).focus()
        const hidden = panelProps(true, HIDDEN)
        view.rerender(<SessionPanel {...hidden.props} />)
        expect(panelOf()).toBe(panel)
        expect([panel.getAttribute('data-session-panel'), panel.getAttribute('data-session-panel-motion')]).toEqual(['docked', 'exit'])
        expect(hidden.owners.every(owner => owner.presentation === 'docked')).toBe(true)
        expect(probeOf(view.container).hasAttribute('data-session-panel-moving')).toBe(true)
        expect(document.activeElement).toBe(toggle)
        endAnimation(panel)
        expect(panelOf()).toBeNull()
        expect(probeOf(view.container).hasAttribute('data-session-panel-moving')).toBe(false)
      } finally {
        toggle.remove()
      }
    })

    it('marks the scrollport while the transcript moves, and never shows a layout effect the room changed without that mark', () => {
      allowMotion()
      const marks = conversation()
      const seen: ReturnType<typeof marks>[] = []
      // Rendered before the panel, so its layout effect runs first in the same commit, as another component's measurement does.
      const Measure = (): null => {
        useLayoutEffect(() => { seen.push(marks()) })
        return null
      }
      const show = (visibility: SessionPanelVisibility): ReactNode => (
        <><Measure /><SessionPanel {...panelProps(true, visibility).props} /></>
      )
      const view = render(show(HIDDEN))
      view.rerender(show(DOCKED))
      expect(marks()).toEqual({ reserve: true, moving: true })
      endAnimation(panelOf()!)
      expect(marks()).toEqual({ reserve: true, moving: false })
      seen.length = 0
      view.rerender(show(HIDDEN))
      expect(seen).toEqual([{ reserve: true, moving: false }])
      expect(marks()).toEqual({ reserve: false, moving: true })
      view.unmount()
      expect(marks()).toEqual({ reserve: false, moving: false })
    })

    it('plays the exit of a closed overlay without keeping its dismissal, and the entrance again when a press shows it meanwhile', () => {
      allowMotion()
      const open = panelProps(false, { pinned: true, overlay: SID })
      const view = render(<SessionPanel {...open.props} />)
      const panel = panelOf()!
      const closed = panelProps(false, DOCKED)
      view.rerender(<SessionPanel {...closed.props} />)
      expect([panel.getAttribute('data-session-panel'), panel.getAttribute('data-session-panel-motion')]).toEqual(['overlay', 'exit'])
      fireEvent.keyDown(document, { key: 'Escape' })
      fireEvent.pointerDown(document.body)
      expect(closed.closeOverlay).not.toHaveBeenCalled()
      view.rerender(<SessionPanel {...panelProps(false, { pinned: true, overlay: SID }).props} />)
      expect(panelOf()).toBe(panel)
      expect([panel.getAttribute('data-session-panel'), panel.getAttribute('data-session-panel-motion')]).toEqual(['overlay', 'enter'])
    })

    it('shows and hides at once when the room to dock changes, as on a mount, a Session switch, or a resized window', () => {
      allowMotion()
      const view = render(<SessionPanel {...panelProps(false, DOCKED).props} />)
      expect(panelOf()).toBeNull()
      view.rerender(<SessionPanel {...panelProps(true, DOCKED).props} />)
      expect(panelOf()!.hasAttribute('data-session-panel-motion')).toBe(false)
      expect(probeOf(view.container).hasAttribute('data-session-panel-moving')).toBe(false)
      view.rerender(<SessionPanel {...panelProps(false, DOCKED).props} />)
      expect(panelOf()).toBeNull()
      // A change of the room while the panel stays hidden changes nothing either.
      view.rerender(<SessionPanel {...panelProps(true, HIDDEN).props} />)
      view.rerender(<SessionPanel {...panelProps(false, HIDDEN).props} />)
      expect(panelOf()).toBeNull()
    })

    it('plays nothing for a reader who asked for reduced motion', () => {
      const view = render(<SessionPanel {...panelProps(true, HIDDEN).props} />)
      view.rerender(<SessionPanel {...panelProps(true, DOCKED).props} />)
      expect(panelOf()!.hasAttribute('data-session-panel-motion')).toBe(false)
      view.rerender(<SessionPanel {...panelProps(true, HIDDEN).props} />)
      expect(panelOf()).toBeNull()
      expect(probeOf(view.container).hasAttribute('data-session-panel-moving')).toBe(false)
    })
  })

  describe('section order', () => {
    const THREE: readonly SessionPanelSection[] = [...SECTIONS, { id: 'jobs', label: '后台任务', kind: 'slot' }]
    const sectionOf = (id: string): HTMLElement => document.querySelector<HTMLElement>(`[data-session-panel-section="${id}"]`)!
    const headOf = (id: string): HTMLElement => sectionOf(id).firstElementChild as HTMLElement
    const gripOf = (id: string): HTMLElement | null => headOf(id).querySelector<HTMLElement>('[data-session-panel-grip]')
    const transfer = () => ({
      setData: vi.fn(), effectAllowed: '', dropEffect: '',
      setDragImage: vi.fn<(image: HTMLElement, x: number, y: number) => void>(),
    })
    /** Give a section a box from `top` down, 40px tall and 300px wide; jsdom lays nothing out. */
    const place = (id: string, top: number): void => {
      vi.spyOn(sectionOf(id), 'getBoundingClientRect').mockReturnValue({
        top, bottom: top + 40, left: 0, right: 300, width: 300, height: 40, x: 0, y: top, toJSON: () => ({}),
      })
    }
    /** jsdom's DragEvent fallback drops pointer coordinates from event options. */
    const drag = (
      target: HTMLElement, kind: 'dragOver' | 'dragLeave' | 'drop', point: { x?: number; y: number }, dataTransfer = transfer(),
    ) => {
      const event = createEvent[kind](target)
      Object.defineProperties(event, {
        clientX: { value: point.x ?? 150 }, clientY: { value: point.y }, dataTransfer: { value: dataTransfer },
      })
      fireEvent(target, event)
      return { event, dataTransfer }
    }
    const marks = (): (string | null)[][] => ['environment', 'change-requests', 'jobs'].map(id => [
      sectionOf(id).getAttribute('data-dragging'), sectionOf(id).getAttribute('data-drop-target'),
    ])
    const NONE = [[null, null], [null, null], [null, null]]
    function threeSections() {
      const base = panelProps(true, DOCKED)
      return { ...base, props: { ...base.props, useSections: selectorOf(THREE) } as SessionPanelProps }
    }

    it('makes every drag handle but Environment a drag source, keeps the title row non-draggable, and lets clicking the title collapse the section', () => {
      const { props } = threeSections()
      render(<SessionPanel {...props} />)
      for (const id of ['change-requests', 'jobs']) {
        expect(headOf(id).draggable).toBe(false)
        const grip = gripOf(id)!
        expect(headOf(id).lastElementChild).toBe(grip)
        expect([grip.tagName, grip.draggable, grip.getAttribute('aria-hidden')]).toEqual(['SPAN', true, 'true'])
      }
      // Each section title carries a collapse toggle, plus the section's own action button.
      expect(screen.getAllByRole('button').map(button => button.getAttribute('aria-label') ?? button.textContent))
        .toEqual(['环境', '变更请求', '刷新', '后台任务'])
      // Environment keeps its place: neither its title row nor a handle is draggable.
      expect(headOf('environment').draggable).toBe(false)
      expect(gripOf('environment')).toBeNull()
      const dataTransfer = transfer()
      fireEvent.dragStart(headOf('environment'), { dataTransfer })
      expect(dataTransfer.setData).not.toHaveBeenCalled()
      expect(marks()).toEqual(NONE)

      // Clicking a section title collapses its body to title-only and flips aria-expanded; clicking again restores it.
      const jobsToggle = headOf('jobs').querySelector<HTMLButtonElement>('[data-section-collapse]')!
      const jobsBody = sectionOf('jobs').lastElementChild as HTMLElement
      expect(jobsToggle.getAttribute('aria-expanded')).toBe('true')
      expect(sectionOf('jobs').hasAttribute('data-section-collapsed')).toBe(false)
      expect(jobsBody.hidden).toBe(false)
      expect(headOf('jobs').querySelector('[data-section-fold-icon]')).not.toBeNull()
      fireEvent.click(jobsToggle)
      expect(jobsToggle.getAttribute('aria-expanded')).toBe('false')
      expect(sectionOf('jobs').hasAttribute('data-section-collapsed')).toBe(true)
      expect(jobsBody.hidden).toBe(true)
      // Clicking the drag handle does not toggle collapse.
      fireEvent.click(gripOf('jobs')!)
      expect(sectionOf('jobs').hasAttribute('data-section-collapsed')).toBe(true)
      fireEvent.click(jobsToggle)
      expect(jobsToggle.getAttribute('aria-expanded')).toBe('true')
      expect(sectionOf('jobs').hasAttribute('data-section-collapsed')).toBe(false)
      expect(jobsBody.hidden).toBe(false)
    })

    it.each([
      { rows: 'absent', movable: false, shown: ['text'] },
      { rows: 'empty', movable: false, shown: ['text'] },
      { rows: 'folder', movable: false, shown: ['environment', 'text'] },
      { rows: 'folder', movable: true, shown: ['environment', 'text', 'zero', 'element'] },
      { rows: 'text fallback', movable: false, shown: ['environment', 'text'] },
    ])('shows titles and starts drags only for populated sections (rows: $rows, reorder: $movable)', async ({ rows: content, movable, shown: ids }) => {
      const sheet = document.createElement('style')
      // Vitest supplies the CSS Module class names but does not install their stylesheet in jsdom.
      sheet.textContent = readFileSync(resolve(import.meta.dirname, '../src/client/SessionPanel.module.css'), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '').replaceAll(':global(', ':is(').replace(/'[^']*'|"[^"]*"|\.([a-zA-Z][\w-]*)/g, (token, local: string | undefined) =>
          local === undefined ? token : `.${panelStyles[local]}`)
      document.head.append(sheet)
      onTestFinished(() => { sheet.remove() })
      const runtime = await SlotTestRuntime.create()
      onTestFinished(() => runtime.dispose())
      await runtime.declare({ 'conversation.chat.aside': { kind: 'single', scope: 'session' } })
      await runtime.sessions.add({ id: SID })
      const session = runtime.sessions.retain(SID)
      onTestFinished(() => { cleanup(); session.release() })
      await session.ready
      const body = 'conversation.session.panel.section'
      const actions = 'conversation.session.panel.section.actions'
      const rows = 'conversation.session.panel.environment.row'
      const sections: readonly SessionPanelSection[] = ['environment', 'missing', 'jobs', 'text', 'zero', 'element'].map(id => ({ id, label: id, kind: 'slot' }))
      const { props } = panelProps(true, DOCKED)
      runtime.slots.register({ name: 'conversation.chat.aside', children: {
        [body]: { kind: 'list', scope: 'session' }, [actions]: { kind: 'keyed', scope: 'session' },
      } }, ({ renderSlot }) => <SessionPanel {...props} useSections={selectorOf(sections)} renderSlot={renderSlot} />)
      const environment = { name: body, id: 'environment', children: { [rows]: { kind: 'list', scope: 'session' } } } as const
      if (content === 'text fallback') {
        runtime.slots.register(environment, ({ renderSlot, presentation, dismissOverlay }) =>
          renderSlot(rows, { presentation, dismissOverlay }, { fallback: 'No configured rows' }))
      } else {
        runtime.slots.register(environment, EnvironmentSection)
      }
      if (content === 'empty' || content === 'folder') {
        runtime.slots.register({ name: rows, id: 'a' }, () => null)
        runtime.slots.register({ name: rows, id: 'b' }, () => null)
      }
      if (content === 'folder') runtime.slots.register({ name: rows, id: 'folder' }, () => <span />)
      runtime.slots.register({ name: body, id: 'jobs' }, () => null)
      runtime.slots.register({ name: actions, key: 'jobs' }, () => <b>Count</b>)
      runtime.slots.register({ name: body, id: 'text' }, () => 'Text only')
      if (movable) {
        runtime.slots.register({ name: body, id: 'zero' }, () => 0)
        runtime.slots.register({ name: body, id: 'element' }, () => <span />)
      }
      runtime.renderSlot('conversation.chat.aside', { markConversation: () => {} }, { session })
      const shown = screen.getAllByRole('region')
      expect(shown.map(region => region.dataset.sessionPanelSection)).toEqual(ids)
      const grip = gripOf('text')!
      const start = createEvent.dragStart(grip)
      Object.defineProperty(start, 'dataTransfer', { value: transfer() })
      fireEvent(grip, start)
      expect(start.defaultPrevented).toBe(!movable)
      fireEvent.dragEnd(grip)
    })

    it('starts no drag while only one shown section can move, since it could land nowhere else', () => {
      const { props, moveSection } = threeSections()
      render(<SessionPanel {...props} />)
      // CSS hides a section whose body rendered nothing; here, the other movable one.
      sectionOf('change-requests').style.display = 'none'
      const dataTransfer = transfer()
      const grip = gripOf('jobs')!
      const start = createEvent.dragStart(grip)
      Object.defineProperty(start, 'dataTransfer', { value: dataTransfer })
      fireEvent(grip, start)
      expect(start.defaultPrevented).toBe(true)
      expect(dataTransfer.setData).not.toHaveBeenCalled()
      expect(marks()).toEqual(NONE)
      expect(moveSection).not.toHaveBeenCalled()
      // With both shown the drag starts from the drag handle.
      sectionOf('change-requests').style.display = ''
      fireEvent.dragStart(grip, { dataTransfer })
      expect(dataTransfer.setData).toHaveBeenCalledWith('application/x-dsh-session-panel-section', 'jobs')
    })

    it('marks the dragged section and the edge it would land at, and moves it on the drop', () => {
      const { props, moveSection } = threeSections()
      render(<SessionPanel {...props} />)
      place('environment', 100)
      place('change-requests', 140)
      place('jobs', 180)
      const dataTransfer = transfer()
      const grip = gripOf('jobs')!
      fireEvent.dragStart(grip, { dataTransfer })
      expect(dataTransfer.setData).toHaveBeenCalledWith('application/x-dsh-session-panel-section', 'jobs')
      expect(dataTransfer.effectAllowed).toBe('move')
      // The drag image is a copy of the title row.
      expect(dataTransfer.setDragImage).toHaveBeenCalledTimes(1)
      expect(dataTransfer.setDragImage.mock.calls[0]?.[0].textContent).toContain('后台任务')
      expect(marks()).toEqual([[null, null], [null, null], ['', null]])

      const over = drag(sectionOf('change-requests'), 'dragOver', { y: 150 })
      expect(over.event.defaultPrevented).toBe(true)
      expect(over.dataTransfer.dropEffect).toBe('move')
      expect(marks()).toEqual([[null, null], [null, 'before'], ['', null]])
      drag(sectionOf('change-requests'), 'dragOver', { y: 150 })
      drag(sectionOf('change-requests'), 'dragOver', { y: 170 })
      expect(marks()).toEqual([[null, null], [null, 'after'], ['', null]])
      // A leave for a child of the same section keeps the mark; one whose pointer is outside the section clears it.
      drag(sectionOf('change-requests'), 'dragLeave', { y: 160 })
      expect(marks()[1]).toEqual([null, 'after'])
      // Another section's leave does not clear this one's mark.
      drag(sectionOf('environment'), 'dragLeave', { y: 300 })
      expect(marks()[1]).toEqual([null, 'after'])
      for (const outside of [{ y: 139 }, { y: 180 }, { x: -1, y: 160 }, { x: 300, y: 160 }]) {
        drag(sectionOf('change-requests'), 'dragOver', { y: 170 })
        drag(sectionOf('change-requests'), 'dragLeave', outside)
        expect(marks()[1]).toEqual([null, null])
      }
      // Over the dragged section itself there is nowhere to land.
      drag(sectionOf('change-requests'), 'dragOver', { y: 150 })
      expect(drag(sectionOf('jobs'), 'dragOver', { y: 190 }).event.defaultPrevented).toBe(true)
      expect(marks()).toEqual([[null, null], [null, null], ['', null]])

      drag(sectionOf('change-requests'), 'dragOver', { y: 150 })
      const drop = drag(sectionOf('change-requests'), 'drop', { y: 150 })
      expect(drop.event.defaultPrevented).toBe(true)
      expect(moveSection.mock.calls).toEqual([['jobs', 'change-requests', 'before']])
      expect(marks()).toEqual(NONE)
      fireEvent.dragEnd(grip)
      expect(marks()).toEqual(NONE)
    })

    it('lands a section after Environment whichever half of it the pointer is over', () => {
      const { props, moveSection } = threeSections()
      render(<SessionPanel {...props} />)
      place('environment', 100)
      fireEvent.dragStart(gripOf('jobs')!, { dataTransfer: transfer() })
      drag(sectionOf('environment'), 'dragOver', { y: 105 })
      expect(marks()[0]).toEqual([null, 'after'])
      drag(sectionOf('environment'), 'dragOver', { y: 135 })
      expect(marks()[0]).toEqual([null, 'after'])
      drag(sectionOf('environment'), 'drop', { y: 105 })
      expect(moveSection.mock.calls).toEqual([['jobs', 'environment', 'after']])
    })

    it('clears the marks when the drag ends without a drop', () => {
      const { props, moveSection } = threeSections()
      render(<SessionPanel {...props} />)
      place('change-requests', 140)
      const grip = gripOf('jobs')!
      fireEvent.dragStart(grip, { dataTransfer: transfer() })
      drag(sectionOf('change-requests'), 'dragOver', { y: 170 })
      fireEvent.dragEnd(grip)
      expect(marks()).toEqual(NONE)
      expect(moveSection).not.toHaveBeenCalled()
      // A drag end that this panel did not start changes nothing.
      fireEvent.dragEnd(grip)
      expect(marks()).toEqual(NONE)
    })

    it('ignores a drag that did not start on one of its title rows', () => {
      const { props, moveSection } = threeSections()
      render(<SessionPanel {...props} />)
      place('change-requests', 140)
      expect(drag(sectionOf('change-requests'), 'dragOver', { y: 150 }).event.defaultPrevented).toBe(false)
      expect(drag(sectionOf('change-requests'), 'drop', { y: 150 }).event.defaultPrevented).toBe(false)
      expect(marks()).toEqual(NONE)
      expect(moveSection).not.toHaveBeenCalled()
    })
  })

  it('omits empty activity sections in SessionPanel and renders populated ones with [attention][total] badges and weighted auto-collapse', () => {
    const sections: readonly SessionPanelSection[] = [
      { id: 'environment', label: '环境', kind: 'slot' },
      { id: 'empty-act', label: '空活动', kind: 'activity' },
      { id: 'absent-act', label: '未报告', kind: 'activity' },
      { id: 'jobs', label: '后台任务', kind: 'activity' },
      { id: 'team', label: '协作团队', kind: 'activity' },
    ]
    const items = new Map<string, readonly SessionPanelActivityItem[]>([
      ['empty-act', []],
      ['jobs', [
        { id: 'j0', status: 'attention', text: 'approve' },
        { id: 'j1', status: 'running', text: 'pnpm test', time: Date.now() - 5_000 },
        { id: 'j2', status: 'waiting', text: 'wait trigger' },
        { id: 'j3', status: 'done', text: 'pnpm build', time: Date.now() - 65_000 },
      ]],
      ['team', [
        { id: 't1', status: 'waiting', text: 'waiting task' },
      ]],
    ])
    const base = panelProps(true, DOCKED, vi.fn(), items)
    const view = render(
      <SessionPanel {...base.props} useSections={selectorOf(sections)} />,
    )
    expect(base.watchActivityItems).toHaveBeenCalledWith(SID)
    expect(view.container.querySelector('[data-session-panel-section="empty-act"]')).toBeNull()
    const jobsSection = view.container.querySelector('[data-session-panel-section="jobs"]')!
    expect(jobsSection).not.toBeNull()
    expect(jobsSection.querySelector('[data-activity-badge="attention"]')).toBeNull()
    const totalBadge = jobsSection.querySelector('[data-activity-badge="total"]')!
    expect(totalBadge.hasAttribute('aria-label')).toBe(false)
    expect(totalBadge.querySelector('[aria-hidden="true"]')?.textContent).toBe('4')
    expect(totalBadge.textContent).toContain('共 4 项')
    // The fold icon sits directly after the count badge inside the title row.
    expect(totalBadge.parentElement?.nextElementSibling?.hasAttribute('data-section-fold-icon')).toBe(true)
    expect(jobsSection.querySelector('[data-activity-badge="running"]')).toBeNull()
    expect(jobsSection.querySelector('[data-activity-badge="rest"]')).toBeNull()
    expect(jobsSection.querySelector('[data-session-panel-activities="jobs"]')).not.toBeNull()
    const teamSection = view.container.querySelector('[data-session-panel-section="team"]')!
    expect(teamSection.querySelector('[data-activity-badge="attention"]')).toBeNull()
    expect(teamSection.querySelector('[data-activity-badge="total"] [aria-hidden="true"]')?.textContent).toBe('1')

    // With <= 10 total activity items across all sections, every section expands with no fold controls.
    expect(jobsSection.querySelectorAll('[data-activity-row]')).toHaveLength(4)
    expect(view.container.querySelector('[data-activity-fold]')).toBeNull()

    // Past 10 total items, only the lowest-collapsed-weight section collapses (jobs: 3 hidden, weight 3 < team: 4 hidden, weight 4),
    // showing at most 4 active rows (8 <= 10 visible), leaving team expanded, and retaining jobs expansion across hide/show.
    const manyItems = new Map<string, readonly SessionPanelActivityItem[]>([
      ['jobs', [
        ...Array.from({ length: 6 }, (_, i): SessionPanelActivityItem => ({
          id: `jr${i}`, status: 'running', text: `run ${i}`, time: Date.now() - (i + 1) * 1_000,
        })),
        { id: 'jd0', status: 'done', text: 'done 0', time: Date.now() - 65_000 },
      ]],
      ['team', Array.from({ length: 4 }, (_, i): SessionPanelActivityItem => ({ id: `t${i}`, status: 'done', text: `task ${i}` }))],
    ])
    const crowded = panelProps(true, DOCKED, vi.fn(), manyItems)
    view.rerender(<SessionPanel {...crowded.props} useSections={selectorOf(sections)} />)
    const jobsNow = view.container.querySelector('[data-session-panel-section="jobs"]')!
    const teamNow = view.container.querySelector('[data-session-panel-section="team"]')!
    expect(jobsNow.querySelectorAll('[data-activity-row]')).toHaveLength(4)
    expect(teamNow.querySelectorAll('[data-activity-row]')).toHaveLength(4)
    expect(teamNow.querySelector('[data-activity-fold]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开（后台任务）' }))
    expect(jobsNow.querySelectorAll('[data-activity-row]')).toHaveLength(7)
    const hidden = panelProps(true, { pinned: false, overlay: null }, vi.fn(), manyItems)
    view.rerender(<SessionPanel {...hidden.props} useSections={selectorOf(sections)} />)
    expect(view.container.querySelector('[data-session-panel-section="jobs"]')).toBeNull()
    view.rerender(<SessionPanel {...crowded.props} useSections={selectorOf(sections)} />)
    expect(view.container.querySelector('[data-session-panel-section="jobs"]')?.querySelectorAll('[data-activity-row]')).toHaveLength(7)

    // Manually expanding a fold neither pushes other sections to fold (team stayed open at 4 rows above)
    // nor unfolds other auto-collapsed sections: with 7 jobs (manually expanded) + 7 team (14 > 10),
    // both remain auto-collapsed so jobs shows all 7 rows with its Collapse toggle while team stays folded.
    const heavyBoth = new Map<string, readonly SessionPanelActivityItem[]>([
      ['jobs', manyItems.get('jobs')!],
      ['team', Array.from({ length: 7 }, (_, i): SessionPanelActivityItem => ({ id: `th${i}`, status: 'done', text: `task ${i}` }))],
    ])
    view.rerender(<SessionPanel {...panelProps(true, DOCKED, vi.fn(), heavyBoth).props} useSections={selectorOf(sections)} />)
    expect(view.container.querySelector('[data-session-panel-section="jobs"]')?.querySelectorAll('[data-activity-row]')).toHaveLength(7)
    expect(view.container.querySelector('[data-session-panel-section="jobs"] [data-activity-fold]')).not.toBeNull()
    expect(view.container.querySelector('[data-session-panel-section="team"]')?.querySelectorAll('[data-activity-row]')).toHaveLength(0)
    expect(view.container.querySelector('[data-session-panel-section="team"] [data-activity-fold]')).not.toBeNull()
    // Closing the manually opened fold collapses jobs back to 4 active rows while team stays folded.
    fireEvent.click(screen.getByRole('button', { name: '收起（后台任务）' }))
    expect(view.container.querySelector('[data-session-panel-section="jobs"]')?.querySelectorAll('[data-activity-row]')).toHaveLength(4)
    expect(view.container.querySelector('[data-session-panel-section="team"]')?.querySelectorAll('[data-activity-row]')).toHaveLength(0)
    // Collapsing jobs via its section title excludes its 7 items from the budget, so team expands (7 <= 10).
    fireEvent.click(view.container.querySelector('[data-session-panel-section="jobs"] [data-section-collapse]')!)
    expect(view.container.querySelector('[data-session-panel-section="team"]')?.querySelectorAll('[data-activity-row]')).toHaveLength(7)
    expect(view.container.querySelector('[data-session-panel-section="team"] [data-activity-fold]')).toBeNull()
    expect(view.container.querySelectorAll('[data-session-panel-section="jobs"] [data-activity-row]')).toHaveLength(7)
  })
})

describe('EnvironmentSection', () => {
  it('renders its rows straight into the section body with the section owner values', () => {
    const renderSlot = vi.fn(() => <span>row</span>)
    const dismissOverlay = vi.fn<() => void>()
    render(<>{EnvironmentSection({ presentation: 'overlay', dismissOverlay, renderSlot } as Pick<EnvironmentSectionProps,
      'presentation' | 'dismissOverlay' | 'renderSlot'> as EnvironmentSectionProps)}</>)
    expect(renderSlot).toHaveBeenCalledWith('conversation.session.panel.environment.row', { presentation: 'overlay', dismissOverlay })
    expect(screen.getByText('row')).toBeTruthy()
  })
})

/**
 * Install the package's stylesheets the way a page with a hovering pointer applies them, in the given order.
 * Vitest supplies the CSS Module class names but does not install their stylesheets in jsdom, and jsdom
 * applies no media query that names a feature, so the hover query is replaced by one that always matches.
 * @param sheets - each stylesheet's file under `src/client` with its class-name map.
 */
function installStyles(sheets: readonly (readonly [file: string, classes: Record<string, string>])[]): void {
  for (const [file, classes] of sheets) {
    const sheet = document.createElement('style')
    sheet.textContent = readFileSync(resolve(import.meta.dirname, '../src/client', file), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replaceAll('@media (hover: hover)', '@media all')
      .replace(/'[^']*'|"[^"]*"|\.([a-zA-Z][\w-]*)/g, (token, local: string | undefined) =>
        local === undefined ? token : `.${classes[local]}`)
    document.head.append(sheet)
    onTestFinished(() => { sheet.remove() })
  }
}

describe('ProjectRow', () => {
  function rowProps(over: {
    /** What the working directory projection answers: `null` records none, `undefined` has not arrived. */
    workingDirectory?: string | null | undefined
    workspacePath?: string
    cwd?: string
    home?: string
    /** Folders of the listing Workspace's environment, the main folder first; none delivers no environment. */
    folders?: readonly string[]
    /** Folders the Host last reported unavailable; none unless a case names them. */
    unavailable?: readonly string[]
    /** Whether the reader may ask the Host about folders, as the owner may unless a case refuses. */
    mayCheck?: boolean
  }, open = vi.fn()) {
    const checkFolders = vi.fn<ProjectRowProps['checkFolders']>()
    const renderFactorySlot = vi.fn((_name: string, input: { label: string }) => <button type="button">{input.label}</button>)
    const props = {
      sessionId: SID,
      useProjection: (key: string) => key === 'workingDirectory' ? over.workingDirectory : undefined,
      useWorkspaces: selectorOf({
        items: over.workspacePath === undefined ? [] : [{ path: over.workspacePath, sessionIds: [SID], defaultEnvironmentId: 'env-1' }],
      }),
      useEnvironments: selectorOf(over.folders === undefined
        ? []
        : [{ environmentId: 'env-other', resources: [{ kind: 'dir', path: '/srv/unrelated' }] }, { environmentId: 'env-1', resources: over.folders.map(path => ({ kind: 'dir', path })) }]),
      useSessions: selectorOf({ byId: over.cwd === undefined ? {} : { [SID]: { cwd: over.cwd } } }),
      useHost: selectorOf({ home: over.home, isLoopback: true }),
      useUnavailableDirectories: selectorOf<ReadonlySet<string>>(new Set(over.unavailable ?? [])),
      useRemoteAccess: (action: string) => action === 'workspace/checkResources' && over.mayCheck !== false,
      useContextMenu: contextMenuHook(open),
      renderFactorySlot,
      checkFolders,
      t,
    } as ProjectRowProps
    return { props, renderFactorySlot, open, checkFolders }
  }

  function folderOf(container: HTMLElement): { name: string | null; parent: string | null } {
    const folder = container.querySelector('[data-session-panel-project] [tabindex="0"]') as HTMLElement
    const [name, parent] = [...folder.children]
    return { name: name?.textContent ?? null, parent: parent?.textContent ?? null }
  }

  it('shows the folder the Session was created in as its name and parent folder, with the label and full path in the tooltip', () => {
    const { props, renderFactorySlot } = rowProps({
      cwd: '/Users/me/projects/app',
      workingDirectory: '/Users/me/projects/app/.worktrees/fix',
      workspacePath: '/Users/me/projects/moved',
      home: '/Users/me',
    })
    const view = render(<ProjectRow {...props} />)
    // A Session that moved to a worktree still names the folder it started from, in one row.
    expect(view.container.querySelectorAll('[data-session-panel-row]')).toHaveLength(1)
    expect(folderOf(view.container)).toEqual({ name: 'app', parent: '~/projects' })
    fireEvent.keyDown(document.body, { key: 'Tab' })
    fireEvent.focus(view.container.querySelector('[data-session-panel-project] [tabindex="0"]') as HTMLElement)
    expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe('主目录\n~/projects/app')
    fireEvent.blur(view.container.querySelector('[data-session-panel-project] [tabindex="0"]') as HTMLElement)
    expect(tooltipAfterHover(view.container.querySelector('[data-session-panel-project] [tabindex="0"]') as HTMLElement))
      .toEqual({ early: false, at500: true })
    expect(renderFactorySlot).toHaveBeenCalledExactlyOnceWith('contextMenu.button', expect.objectContaining({
      target: { kind: 'directory', value: { sessionId: SID, path: '/Users/me/projects/app' } },
      label: '主目录操作',
    }))
    expect(renderFactorySlot.mock.calls[0]?.[1]).not.toHaveProperty('size')
    expect(screen.getByRole('button', { name: '主目录操作' })).toBeTruthy()
  })

  it('marks its parts for the panel\'s row rules: icon and folder in the body, then the More button as the row menu', () => {
    const view = render(<ProjectRow {...rowProps({ cwd: '/srv/app' }).props} />)
    const row = view.container.querySelector('[data-session-panel-row]') as HTMLElement
    expect(row.hasAttribute('data-session-panel-project')).toBe(true)
    expect([...row.children].map(part => part.getAttribute('data-row-part'))).toEqual(['body', 'menu'])
    const [body, menu] = [...row.children] as [HTMLElement, HTMLElement]
    expect(body.tagName).toBe('SPAN')
    expect([...body.children].map(part => part.getAttribute('data-row-part'))).toEqual(['icon', 'content'])
    expect(body.children[0]?.getAttribute('aria-hidden')).toBe('true')
    expect(body.children[1]?.textContent).toBe('app/srv')
    expect(menu.querySelector('button')?.textContent).toBe('主目录操作')
  })

  it('falls back to the current working directory while the Session list holds no directory, and opens its menu on right-click', () => {
    const { props, open } = rowProps({ workingDirectory: '/srv/app', workspacePath: '/srv' })
    const view = render(<ProjectRow {...props} />)
    expect(folderOf(view.container)).toEqual({ name: 'app', parent: '/srv' })
    fireEvent.contextMenu(view.container.querySelector('[data-session-panel-project]') as HTMLElement)
    expect(open).toHaveBeenCalledWith({ kind: 'directory', value: { sessionId: SID, path: '/srv/app' } }, expect.anything())
  })

  it.each([
    ['records no working directory', null],
    ['has not delivered the working directory', undefined],
  ] as const)('falls back to the listing Workspace when the log %s, keeping a root parent', (_case, workingDirectory) => {
    const view = render(<ProjectRow {...rowProps({ workingDirectory, workspacePath: '/srv' }).props} />)
    expect(folderOf(view.container)).toEqual({ name: 'srv', parent: '/' })
  })

  it('names the account home as ~ without a parent', () => {
    const view = render(<ProjectRow {...rowProps({ cwd: '/Users/me', home: '/Users/me' }).props} />)
    expect(folderOf(view.container)).toEqual({ name: '~', parent: null })
  })

  it('renders nothing before the Session directory is known', () => {
    const { props } = rowProps({})
    const view = render(<ProjectRow {...props} />)
    expect(view.container.innerHTML).toBe('')
  })

  describe('with other folders in the Workspace\'s environment', () => {
    const several = { cwd: '/Users/me/projects/app', workspacePath: '/Users/me/projects/app', home: '/Users/me' }
    const folders = ['/Users/me/projects/app', '/Users/me/projects/api', '/srv/shared']
    const rowsOf = (container: HTMLElement): HTMLElement[] => [...container.querySelectorAll<HTMLElement>('[data-session-panel-row]')]
    const mainButton = (container: HTMLElement): HTMLElement => container.querySelector('[data-session-panel-project] > button[data-row-part="body"]') as HTMLElement

    it('shows their count in place of the parent folder, in a row that is one button', () => {
      const view = render(<ProjectRow {...rowProps({ ...several, folders }).props} />)
      expect(rowsOf(view.container)).toHaveLength(1)
      const [row] = rowsOf(view.container) as [HTMLElement]
      // The button is the tab stop; the row keeps the context menu and stays out of the tab order.
      expect(row.getAttribute('tabindex')).toBe('-1')
      expect([...row.children].map(part => `${part.tagName}:${part.getAttribute('data-row-part')}`)).toEqual(['BUTTON:body', 'SPAN:menu'])
      const button = mainButton(view.container)
      expect(button.getAttribute('aria-expanded')).toBe('false')
      expect(button.getAttribute('aria-label')).toBe('主目录 app，另有 2 个目录')
      expect([...button.querySelector('[data-row-part="content"]')!.firstElementChild!.children].map(part => part.textContent)).toEqual(['app', '+2'])
      // The tooltip is the button's: its hit area covers the row.
      fireEvent.keyDown(document.body, { key: 'Tab' })
      fireEvent.focus(button)
      expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe('主目录\n~/projects/app')
    })

    it('lists them as indented rows once clicked, each with its own tooltip and directory menu, and hides them on the next click', () => {
      const { props, renderFactorySlot, open } = rowProps({ ...several, folders })
      const view = render(<ProjectRow {...props} />)
      fireEvent.click(mainButton(view.container))
      expect(mainButton(view.container).getAttribute('aria-expanded')).toBe('true')
      const [, api, shared] = rowsOf(view.container) as [HTMLElement, HTMLElement, HTMLElement]
      expect(rowsOf(view.container)).toHaveLength(3)
      for (const child of [api, shared]) {
        expect(child.hasAttribute('data-session-panel-folder')).toBe(true)
        expect(child.hasAttribute('data-session-panel-project')).toBe(false)
        expect(child.className).not.toBe('')
        expect([...child.children].map(part => `${part.tagName}:${part.getAttribute('data-row-part')}`)).toEqual(['SPAN:body', 'SPAN:menu'])
      }
      const texts = (row: HTMLElement): (string | null)[] => [...row.querySelector('[tabindex="0"]')!.children].map(part => part.textContent)
      expect(texts(api)).toEqual(['api', '~/projects'])
      expect(texts(shared)).toEqual(['shared', '/srv'])
      expect(renderFactorySlot.mock.calls.map(([, input]) => input)).toEqual(expect.arrayContaining([
        expect.objectContaining({ target: { kind: 'directory', value: { sessionId: SID, path: '/Users/me/projects/app' } }, label: '主目录操作' }),
        expect.objectContaining({ target: { kind: 'directory', value: { sessionId: SID, path: '/Users/me/projects/api' } }, label: 'api 操作' }),
        expect.objectContaining({ target: { kind: 'directory', value: { sessionId: SID, path: '/srv/shared' } }, label: 'shared 操作' }),
      ]))
      fireEvent.keyDown(document.body, { key: 'Tab' })
      fireEvent.focus(api.querySelector('[tabindex="0"]') as HTMLElement)
      expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe('目录\n~/projects/api')
      fireEvent.contextMenu(shared)
      expect(open).toHaveBeenLastCalledWith({ kind: 'directory', value: { sessionId: SID, path: '/srv/shared' } }, expect.anything())
      fireEvent.contextMenu(rowsOf(view.container)[0] as HTMLElement)
      expect(open).toHaveBeenLastCalledWith({ kind: 'directory', value: { sessionId: SID, path: '/Users/me/projects/app' } }, expect.anything())
      fireEvent.click(mainButton(view.container))
      expect(rowsOf(view.container)).toHaveLength(1)
      expect(mainButton(view.container).getAttribute('aria-expanded')).toBe('false')
    })

    it('counts every folder but the Session\'s main folder, also when the environment no longer lists that folder', () => {
      const view = render(<ProjectRow {...rowProps({ cwd: '/srv/old', workspacePath: '/srv/a', folders: ['/srv/a', '/srv/b'] }).props} />)
      expect(mainButton(view.container).textContent).toBe('old+2')
      fireEvent.click(mainButton(view.container))
      expect(rowsOf(view.container).slice(1).map(row => row.querySelector('[tabindex="0"]')?.firstElementChild?.textContent)).toEqual(['a', 'b'])
    })

    it('keeps the one-folder row when the environment holds the main folder alone, or is not delivered', () => {
      const alone = render(<ProjectRow {...rowProps({ ...several, folders: ['/Users/me/projects/app'] }).props} />)
      expect(folderOf(alone.container)).toEqual({ name: 'app', parent: '~/projects' })
      expect(alone.container.querySelector('button[data-row-part="body"]')).toBeNull()
      alone.unmount()
      const missing = render(<ProjectRow {...rowProps(several).props} />)
      expect(folderOf(missing.container)).toEqual({ name: 'app', parent: '~/projects' })
    })

    it('starts collapsed again when it mounts anew', () => {
      const { props } = rowProps({ ...several, folders })
      const first = render(<ProjectRow {...props} />)
      fireEvent.click(mainButton(first.container))
      expect(rowsOf(first.container)).toHaveLength(3)
      first.unmount()
      const second = render(<ProjectRow {...props} />)
      expect(rowsOf(second.container)).toHaveLength(1)
    })

    it('names the count, the other folders and their More buttons in the reader\'s language', () => {
      const { props } = rowProps({ cwd: '/srv/app', workspacePath: '/srv/app', folders: ['/srv/app', '/srv/api'] })
      const view = render(<ProjectRow {...props} t={makeTranslate(en) as ProjectRowProps['t']} />)
      expect(mainButton(view.container).getAttribute('aria-label')).toBe('Main folder app, and 1 more')
      fireEvent.click(mainButton(view.container))
      expect(screen.getByRole('button', { name: 'Actions for api' })).toBeTruthy()
      fireEvent.keyDown(document.body, { key: 'Tab' })
      fireEvent.focus(view.container.querySelector('[data-session-panel-folder] [tabindex="0"]') as HTMLElement)
      expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe('Folder\n/srv/api')
    })
  })

  describe('a folder the Host does not have', () => {
    const TAG = '不可用'
    const WARNING = 'dsw-icon-warning-triangle-outline-regular'
    const FOLDER = 'dsw-icon-folder-close-regular'
    const dirs = (...paths: string[]) => paths.map(path => ({ kind: 'dir', path }))
    const several = { cwd: '/Users/me/projects/app', workspacePath: '/Users/me/projects/app', home: '/Users/me' }
    const folders = ['/Users/me/projects/app', '/Users/me/projects/api', '/srv/shared']
    const rowsOf = (container: HTMLElement): HTMLElement[] => [...container.querySelectorAll<HTMLElement>('[data-session-panel-row]')]
    const mainButton = (container: HTMLElement): HTMLElement => container.querySelector('[data-session-panel-project] > button[data-row-part="body"]') as HTMLElement
    /** One row as a reader sees it: whether it is marked, its glyph, and its texts in order. */
    const shownOf = (row: HTMLElement) => ({
      marked: row.hasAttribute('data-unavailable'),
      icon: row.querySelector('[data-row-part="icon"] svg')?.getAttribute('data-icon'),
      texts: [...row.querySelector('[data-row-part="content"]')!.firstElementChild!.children].map(part => part.textContent),
    })
    const tooltipOf = (anchor: HTMLElement): string | null => {
      fireEvent.keyDown(document.body, { key: 'Tab' })
      fireEvent.focus(anchor)
      const text = screen.getByRole('tooltip', { hidden: true }).textContent
      fireEvent.blur(anchor)
      return text
    }

    it('asks the Host about the shown folders when the rows mount, when their list changes, and when the window comes back to the front', () => {
      const { props, checkFolders } = rowProps({ ...several, folders })
      const view = render(<ProjectRow {...props} />)
      // Every shown folder is asked about, also the ones behind the collapsed count.
      expect(checkFolders.mock.calls).toEqual([[dirs(...folders)]])
      fireEvent.focus(window)
      expect(checkFolders.mock.calls).toEqual([[dirs(...folders)], [dirs(...folders)]])
      // Expanding shows no new folder, so it asks nothing.
      fireEvent.click(mainButton(view.container))
      expect(checkFolders).toHaveBeenCalledTimes(2)
      view.rerender(<ProjectRow {...rowProps({ ...several, folders: folders.slice(0, 2) }).props} checkFolders={checkFolders} />)
      expect(checkFolders).toHaveBeenLastCalledWith(dirs(...folders.slice(0, 2)))
      expect(checkFolders).toHaveBeenCalledTimes(3)
      // The listener leaves with the rows.
      view.unmount()
      fireEvent.focus(window)
      expect(checkFolders).toHaveBeenCalledTimes(3)
    })

    it('asks about the main folder alone when the Workspace has no other folder, and about nothing before the directory is known', () => {
      const alone = rowProps({ cwd: '/srv/app' })
      render(<ProjectRow {...alone.props} />).unmount()
      expect(alone.checkFolders.mock.calls).toEqual([[dirs('/srv/app')]])
      const unknown = rowProps({})
      render(<ProjectRow {...unknown.props} />)
      fireEvent.focus(window)
      expect(unknown.checkFolders).not.toHaveBeenCalled()
    })

    it('asks nothing for a reader who may not ask the Host about folders', () => {
      const { props, checkFolders } = rowProps({ ...several, folders, mayCheck: false })
      render(<ProjectRow {...props} />)
      fireEvent.focus(window)
      expect(checkFolders).not.toHaveBeenCalled()
    })

    it('marks an unavailable main folder: the warning glyph, a tag in place of the parent folder, and the state in the tooltip', () => {
      const view = render(<ProjectRow {...rowProps({ ...several, unavailable: [several.cwd] }).props} />)
      const [row] = rowsOf(view.container) as [HTMLElement]
      expect(shownOf(row)).toEqual({ marked: true, icon: WARNING, texts: ['app', TAG] })
      expect(tooltipOf(row.querySelector('[tabindex="0"]') as HTMLElement)).toBe('主目录不可用\n~/projects/app')
      // The row keeps its directory menu.
      expect(screen.getByRole('button', { name: '主目录操作' })).toBeTruthy()
      view.unmount()
      const available = render(<ProjectRow {...rowProps(several).props} />)
      expect(shownOf(rowsOf(available.container)[0] as HTMLElement)).toEqual({ marked: false, icon: FOLDER, texts: ['app', '~/projects'] })
    })

    it('puts the tag of an unavailable main folder before the count, and reads it as the button\'s description', () => {
      const view = render(<ProjectRow {...rowProps({ ...several, folders, unavailable: [several.cwd] }).props} />)
      const [row] = rowsOf(view.container) as [HTMLElement]
      expect(shownOf(row)).toEqual({ marked: true, icon: WARNING, texts: ['app', TAG, '+2'] })
      const button = mainButton(view.container)
      expect(button.getAttribute('aria-label')).toBe('主目录 app，另有 2 个目录')
      expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent).toBe(TAG)
      expect(tooltipOf(button)).toBe('主目录不可用\n~/projects/app')
      // The other folders are not marked for it.
      fireEvent.click(button)
      expect(rowsOf(view.container).slice(1).map(shownOf)).toEqual([
        { marked: false, icon: FOLDER, texts: ['api', '~/projects'] },
        { marked: false, icon: FOLDER, texts: ['shared', '/srv'] },
      ])
    })

    /** Whether an element carries a class of a stylesheet; a CSS Module types its class names as optional. */
    const has = (element: Element, name: string | undefined): boolean => name !== undefined && element.classList.contains(name)
    /** The tone of one of the panel's badges, or `none` for an element that is not such a badge. */
    const toneOf = (element: Element): 'attention' | 'total' | 'none' => {
      if (!has(element, panelStyles.badge)) return 'none'
      if (has(element, panelStyles.badgeAttention)) return 'attention'
      return has(element, panelStyles.badgeTotal) ? 'total' : 'none'
    }
    /** The count badge of the main folder row: its text, its tone, and whether it is marked as asking for attention. */
    const countOf = (container: HTMLElement) => {
      const badge = container.querySelector('[data-session-panel-project] [data-folder-badge="count"]') as HTMLElement
      return { text: badge.textContent, attention: badge.hasAttribute('data-attention'), tone: toneOf(badge) }
    }

    it('opens the list and turns the count to the attention badge while another folder is unavailable', () => {
      const view = render(<ProjectRow {...rowProps({ ...several, folders, unavailable: ['/srv/shared'] }).props} />)
      // Nobody pressed the row: the list is open because one of the other folders is unavailable.
      const [row, api, shared] = rowsOf(view.container) as [HTMLElement, HTMLElement, HTMLElement]
      expect(rowsOf(view.container)).toHaveLength(3)
      expect(mainButton(view.container).getAttribute('aria-expanded')).toBe('true')
      // The main folder itself is available; its count says that another folder is not, also in the button's name.
      expect(shownOf(row)).toEqual({ marked: false, icon: FOLDER, texts: ['app', '+2'] })
      expect(countOf(view.container)).toEqual({ text: '+2', attention: true, tone: 'attention' })
      expect(mainButton(view.container).getAttribute('aria-label')).toBe('主目录 app，另有 2 个目录，其中 1 个不可用')
      expect(mainButton(view.container).hasAttribute('aria-describedby')).toBe(false)
      expect(tooltipOf(mainButton(view.container))).toBe('主目录\n~/projects/app')
      expect(shownOf(api)).toEqual({ marked: false, icon: FOLDER, texts: ['api', '~/projects'] })
      expect(shownOf(shared)).toEqual({ marked: true, icon: WARNING, texts: ['shared', TAG] })
      expect(toneOf(shared.querySelector('[data-folder-badge="unavailable"]')!)).toBe('attention')
      expect(tooltipOf(shared.querySelector('[tabindex="0"]') as HTMLElement)).toBe('目录不可用\n/srv/shared')
      // An unavailable folder keeps its directory menu.
      expect(screen.getByRole('button', { name: 'shared 操作' })).toBeTruthy()
      // The reader closes the list: the count still asks for attention.
      fireEvent.click(mainButton(view.container))
      expect(rowsOf(view.container)).toHaveLength(1)
      expect(countOf(view.container).attention).toBe(true)
    })

    it('follows the Host\'s answers until the reader presses the row, and the reader\'s choice from then on', () => {
      const shownWith = (unavailable: readonly string[]) => <ProjectRow {...rowProps({ ...several, folders, unavailable }).props} />
      const view = render(shownWith([]))
      expect(rowsOf(view.container)).toHaveLength(1)
      expect(countOf(view.container)).toMatchObject({ attention: false, tone: 'total' })
      // The answer arrives after the rows mounted and opens the list; the folder returns and it closes.
      view.rerender(shownWith(['/srv/shared']))
      expect(rowsOf(view.container)).toHaveLength(3)
      view.rerender(shownWith([]))
      expect(rowsOf(view.container)).toHaveLength(1)
      expect(mainButton(view.container).getAttribute('aria-label')).toBe('主目录 app，另有 2 个目录')
      // The reader opens it and then closes it: no later answer moves it.
      fireEvent.click(mainButton(view.container))
      expect(rowsOf(view.container)).toHaveLength(3)
      fireEvent.click(mainButton(view.container))
      view.rerender(shownWith(['/srv/shared', '/Users/me/projects/api']))
      expect(rowsOf(view.container)).toHaveLength(1)
      expect(countOf(view.container).attention).toBe(true)
      expect(mainButton(view.container).getAttribute('aria-label')).toBe('主目录 app，另有 2 个目录，其中 2 个不可用')
      // Rows that mount anew follow the answers again.
      view.unmount()
      const again = render(shownWith(['/srv/shared']))
      expect(rowsOf(again.container)).toHaveLength(3)
    })

    it('keeps the count plain and the list closed while only the main folder is unavailable', () => {
      const view = render(<ProjectRow {...rowProps({ ...several, folders, unavailable: [several.cwd] }).props} />)
      expect(rowsOf(view.container)).toHaveLength(1)
      expect(countOf(view.container)).toEqual({ text: '+2', attention: false, tone: 'total' })
      expect(mainButton(view.container).getAttribute('aria-label')).toBe('主目录 app，另有 2 个目录')
    })

    it('draws the other folders on a tree line that ends at the last one', () => {
      const view = render(<ProjectRow {...rowProps({ ...several, folders }).props} />)
      fireEvent.click(mainButton(view.container))
      const [main, api, shared] = rowsOf(view.container) as [HTMLElement, HTMLElement, HTMLElement]
      expect(has(main, folderRowStyles.child)).toBe(false)
      expect([api, shared].map(row => has(row, folderRowStyles.child))).toEqual([true, true])
      expect([api, shared].map(row => has(row, folderRowStyles.last))).toEqual([false, true])
      // A single other folder is both the first and the last.
      view.unmount()
      const one = render(<ProjectRow {...rowProps({ ...several, folders: folders.slice(0, 2) }).props} />)
      fireEvent.click(mainButton(one.container))
      expect(has(rowsOf(one.container)[1] as HTMLElement, folderRowStyles.last)).toBe(true)
    })

    it('names the tag and the state in the reader\'s language', () => {
      const { props } = rowProps({ cwd: '/srv/app', workspacePath: '/srv/app', folders: ['/srv/app', '/srv/api'], unavailable: ['/srv/app', '/srv/api'] })
      const view = render(<ProjectRow {...props} t={makeTranslate(en) as ProjectRowProps['t']} />)
      expect(shownOf(rowsOf(view.container)[0] as HTMLElement).texts).toEqual(['app', 'Unavailable', '+1'])
      expect(mainButton(view.container).getAttribute('aria-label')).toBe('Main folder app, and 1 more, 1 unavailable')
      expect(tooltipOf(mainButton(view.container))).toBe('Main folder unavailable\n/srv/app')
      const api = rowsOf(view.container)[1] as HTMLElement
      expect(shownOf(api).texts).toEqual(['api', 'Unavailable'])
      expect(tooltipOf(api.querySelector('[tabindex="0"]') as HTMLElement)).toBe('Folder unavailable\n/srv/api')
    })
  })

  it('names the row and its More button in the reader\'s language', () => {
    const { props } = rowProps({ cwd: '/srv/app' })
    const view = render(<ProjectRow {...props} t={makeTranslate(en) as ProjectRowProps['t']} />)
    expect(screen.getByRole('button', { name: 'Main folder actions' })).toBeTruthy()
    fireEvent.keyDown(document.body, { key: 'Tab' })
    fireEvent.focus(view.container.querySelector('[data-session-panel-project] [tabindex="0"]') as HTMLElement)
    expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe('Main folder\n/srv/app')
  })
})

describe('ProjectEnvironmentRow', () => {
  const wid = (id: string) => id as WorkspaceId
  const translate = makeTranslate(zh, commonZh) as ProjectEnvironmentRowProps['t']

  /**
   * Props of the row for the test Session.
   * @param listedIn - id and stored title of the Workspace that lists the Session; undefined when none does.
   * @param renamable - whether the reader may rename a Workspace, as the owner may unless a case refuses.
   */
  function environmentProps(listedIn: { id: string; title: string } | undefined, renamable = true) {
    const editProject = vi.fn<ProjectEnvironmentRowProps['editProject']>()
    const useWorkspaceAccess = vi.fn<ProjectEnvironmentRowProps['useWorkspaceAccess']>(() => renamable)
    const props = {
      sessionId: SID,
      useWorkspaces: selectorOf({
        items: [
          { workspaceId: wid('other'), title: 'Other', sessionIds: ['session-2' as SessionId] },
          ...listedIn === undefined
            ? []
            : [{ workspaceId: wid(listedIn.id), title: listedIn.title, sessionIds: ['session-3' as SessionId, SID] }],
        ],
      }),
      useWorkspaceAccess,
      editProject,
      t: translate,
    } as ProjectEnvironmentRowProps
    return { props, editProject, useWorkspaceAccess }
  }
  const nameOf = (container: HTMLElement): HTMLElement | null =>
    container.querySelector<HTMLElement>('[data-session-panel-environment] [tabindex="0"]')

  it('names the Workspace that lists the Session, with the label and the name in the tooltip', () => {
    const view = render(<ProjectEnvironmentRow {...environmentProps({ id: 'w1', title: 'Backend services' }).props} />)
    const name = nameOf(view.container)!
    expect(name.textContent).toBe('Backend services')
    fireEvent.keyDown(document.body, { key: 'Tab' })
    fireEvent.focus(name)
    expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe('工作区环境\nBackend services')
    fireEvent.blur(name)
    expect(tooltipAfterHover(name)).toEqual({ early: false, at500: true })
  })

  it('names an automatically titled Workspace in the reader\'s language, and any other title verbatim', () => {
    const firstUse = environmentProps({ id: 'w1', title: 'default-workspace' })
    const view = render(<ProjectEnvironmentRow {...firstUse.props} />)
    expect(nameOf(view.container)?.textContent).toBe('默认工作区')
    fireEvent.keyDown(document.body, { key: 'Tab' })
    fireEvent.focus(nameOf(view.container)!)
    expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe('工作区环境\n默认工作区')
    fireEvent.blur(nameOf(view.container)!)
    view.rerender(<ProjectEnvironmentRow {...firstUse.props} t={makeTranslate(en, commonEn)} />)
    expect(nameOf(view.container)?.textContent).toBe('Default workspace')
    expect(screen.getByRole('button', { name: 'Edit workspace' })).toBeTruthy()
    fireEvent.focus(nameOf(view.container)!)
    expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe('Workspace environment\nDefault workspace')
    view.rerender(<ProjectEnvironmentRow {...environmentProps({ id: 'w1', title: 'default-workspace backup' }).props} />)
    expect(nameOf(view.container)?.textContent).toBe('default-workspace backup')
  })

  it('marks its parts for the panel\'s row rules: cube icon and name in the body, then the edit button as the row menu', () => {
    const view = render(<ProjectEnvironmentRow {...environmentProps({ id: 'w1', title: 'Alpha' }).props} />)
    const row = view.container.querySelector('[data-session-panel-row]') as HTMLElement
    expect(row.hasAttribute('data-session-panel-environment')).toBe(true)
    expect([...row.children].map(part => part.getAttribute('data-row-part'))).toEqual(['body', 'menu'])
    const [body, menu] = [...row.children] as [HTMLElement, HTMLElement]
    expect(body.tagName).toBe('SPAN')
    expect([...body.children].map(part => part.getAttribute('data-row-part'))).toEqual(['icon', 'content'])
    expect(body.children[0]?.getAttribute('aria-hidden')).toBe('true')
    expect(body.children[0]?.querySelector('svg')).not.toBeNull()
    expect(body.children[1]?.textContent).toBe('Alpha')
    expect(menu.querySelectorAll('button')).toHaveLength(1)
  })

  it('opens the Edit workspace dialog of that Workspace from its edit button, which explains itself after 500ms of hover', () => {
    const { props, editProject, useWorkspaceAccess } = environmentProps({ id: 'w1', title: 'Alpha' })
    render(<ProjectEnvironmentRow {...props} />)
    const edit = screen.getByRole('button', { name: '编辑工作区' })
    expect(edit.getAttribute('type')).toBe('button')
    expect(edit.querySelector('svg')).not.toBeNull()
    // The Host decides the dialog's save on that Workspace: its rename is the answer asked for.
    expect(useWorkspaceAccess).toHaveBeenCalledWith('w1', 'workspace/rename')
    fireEvent.click(edit)
    expect(editProject).toHaveBeenCalledExactlyOnceWith('w1')
    expect(tooltipAfterHover(edit)).toEqual({ early: false, at500: true })
    expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe('编辑工作区')
  })

  it('names the Workspace without an edit button for a reader who may not rename the Workspace', () => {
    const { props, editProject } = environmentProps({ id: 'w1', title: 'Alpha' }, false)
    const view = render(<ProjectEnvironmentRow {...props} />)
    const row = view.container.querySelector('[data-session-panel-row]') as HTMLElement
    // The menu part and its button are absent, not disabled.
    expect([...row.children].map(part => part.getAttribute('data-row-part'))).toEqual(['body'])
    expect(row.textContent).toBe('Alpha')
    expect(screen.queryByRole('button')).toBeNull()
    expect(editProject).not.toHaveBeenCalled()
  })

  it('renders nothing for a Session no Workspace lists, without asking for access', () => {
    const { props, useWorkspaceAccess } = environmentProps(undefined)
    const view = render(<ProjectEnvironmentRow {...props} />)
    expect(view.container.innerHTML).toBe('')
    expect(useWorkspaceAccess).not.toHaveBeenCalled()
  })

  it('follows a rename of the Workspace and the Session to the Workspace that lists it', () => {
    const view = render(<ProjectEnvironmentRow {...environmentProps({ id: 'w1', title: 'Alpha' }).props} />)
    view.rerender(<ProjectEnvironmentRow {...environmentProps({ id: 'w1', title: 'Renamed' }).props} />)
    expect(nameOf(view.container)?.textContent).toBe('Renamed')
    const moved = environmentProps({ id: 'w2', title: 'Beta' })
    view.rerender(<ProjectEnvironmentRow {...moved.props} />)
    expect(nameOf(view.container)?.textContent).toBe('Beta')
    fireEvent.click(screen.getByRole('button', { name: '编辑工作区' }))
    expect(moved.editProject).toHaveBeenCalledExactlyOnceWith('w2')
    view.rerender(<ProjectEnvironmentRow {...environmentProps(undefined).props} />)
    expect(view.container.innerHTML).toBe('')
  })

  it('keeps its edit button shown on a hovering device, where the main folder row hides its More button until hover or focus', () => {
    // The panel's stylesheet comes first, as the plugin's bundle installs it.
    installStyles([['SessionPanel.module.css', panelStyles], ['ProjectEnvironmentRow.module.css', environmentRowStyles]])
    const view = render(
      <aside className={panelStyles.panel}>
        <ProjectEnvironmentRow {...environmentProps({ id: 'w1', title: 'Alpha' }).props} />
        <div data-session-panel-row="" data-session-panel-project="">
          <span data-row-part="body">app</span>
          <span data-row-part="menu"><button type="button">More</button></span>
        </div>
      </aside>,
    )
    const menuOf = (row: string): HTMLElement => view.container.querySelector<HTMLElement>(`[${row}] > [data-row-part="menu"]`)!
    expect(getComputedStyle(menuOf('data-session-panel-environment')).opacity).toBe('1')
    expect(getComputedStyle(menuOf('data-session-panel-project')).opacity).toBe('0')
  })
})

describe('PanelFold', () => {
  type FoldProps = FactoryComponentPropsOf<'conversation.session.panel.fold'>

  /** Render the control with the props a list passes; the renderer's standard seats are left out, as the control reads none. */
  function fold(expanded: boolean) {
    const onToggle = vi.fn<() => void>()
    const props = {
      expanded, onToggle,
      label: expanded ? 'Show less' : 'Show 14 more',
      name: expanded ? 'Show less (subagents)' : 'Show 14 more (subagents)',
    } as Pick<FoldProps, 'expanded' | 'label' | 'name' | 'onToggle'> as FoldProps
    const view = render(<PanelFold {...props} />)
    return { onToggle, row: view.container.firstElementChild as HTMLElement }
  }

  it('is a panel row whose body is the button, with a down chevron in the icon part while rows are held back', () => {
    const { row, onToggle } = fold(false)
    expect(row.getAttribute('data-session-panel-row')).toBe('fold')
    expect([...row.children].map(part => `${part.tagName}:${part.getAttribute('data-row-part') ?? ''}`)).toEqual(['BUTTON:body'])
    const button = screen.getByRole('button', { name: 'Show 14 more (subagents)' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect([...button.children].map(part => part.getAttribute('data-row-part'))).toEqual(['icon', 'content'])
    expect(button.children[0]?.getAttribute('aria-hidden')).toBe('true')
    expect(button.querySelector('svg')?.getAttribute('data-icon')).toBe('dsw-icon-chevron-down-outline-regular')
    expect(button.children[1]?.textContent).toBe('Show 14 more')
    fireEvent.click(button)
    expect(onToggle).toHaveBeenCalledOnce()
  })

  it('points the chevron up and reports expanded once the list shows every row', () => {
    const { row } = fold(true)
    const button = screen.getByRole('button', { name: 'Show less (subagents)' })
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(row.querySelector('svg')?.getAttribute('data-icon')).toBe('dsw-icon-chevron-up-outline-regular')
    expect(row.querySelector('[data-row-part="content"]')?.textContent).toBe('Show less')
  })
})

describe('PanelDetails', () => {
  /** Render the details with the props a row passes; the renderer's standard seats are left out, as the details read none. */
  function details(input: PanelDetailsRenderProps): HTMLElement {
    const view = render(<PanelDetails {...input as PanelDetailsRenderProps & FactoryComponentPropsOf<'conversation.session.panel.details'>} />)
    return view.container.querySelector('[data-session-panel-details]') as HTMLElement
  }

  it('stacks the title, state (icon, label, time), description lines, and usage measures in order', () => {
    const root = details({
      title: 'Survey open-source harnesses',
      status: { state: 'done', label: 'Completed', time: '5min' },
      lines: ['Owner: open-source-arch'],
      facts: [{ kind: 'tokens', label: '3.3M tok' }, { kind: 'duration', label: '6m 56s' }],
    })
    expect([...root.children].map(child => child.textContent))
      .toEqual(['Survey open-source harnesses', 'Completed·5min', 'Owner: open-source-arch', '3.3M tok6m 56s'])
    expect(root.children[1]?.querySelector('[data-state="done"]')).not.toBeNull()
    const facts = [...(root.children[3] as HTMLElement).children]
    expect(facts.map(fact => [fact.getAttribute('data-fact'), fact.querySelector('svg')?.getAttribute('data-icon')])).toEqual([
      ['tokens', 'dsw-icon-database-outline-regular'],
      ['duration', 'dsw-icon-clock-outline-regular'],
    ])
    expect(facts.every(fact => fact.firstElementChild?.getAttribute('aria-hidden') === 'true')).toBe(true)
  })

  it('renders a custom status icon or omits the icon when neither icon nor state is supplied', () => {
    const withCustom = details({
      title: 'Task',
      status: { label: 'Needs attention' },
      statusIcon: <span data-custom-icon="" />,
    })
    expect(withCustom.querySelector('[data-custom-icon]')).not.toBeNull()
    cleanup()
    const textOnly = details({ status: { label: 'Plain status' } })
    expect(textOnly.querySelector('[data-panel-details-status]')?.textContent).toBe('Plain status')
  })

  it('renders only the title when nothing else is given', () => {
    expect(details({ title: 'sleep 30' }).children).toHaveLength(1)
  })

  it('starts with the state row before description lines when the title is omitted', () => {
    const root = details({ lines: ['bash'], status: { state: 'ongoing', label: 'running' } })
    expect([...root.children].map(child => child.textContent)).toEqual(['running', 'bash'])
  })
})

describe('ActivityStatusIcon', () => {
  it('renders StateDot ongoing for running and distinct circle-framed glyphs for all six other states', () => {
    const runningView = render(<ActivityStatusIcon status="running" />)
    expect(runningView.container.querySelector('[data-state="ongoing"]')).not.toBeNull()
    runningView.unmount()

    for (const status of ['attention', 'waiting', 'done', 'failed', 'canceled', 'inactive'] as const) {
      const view = render(<ActivityStatusIcon status={status} />)
      expect(view.container.querySelector(`[data-activity-icon="${status}"]`)).not.toBeNull()
      view.unmount()
    }
  })
})

describe('ActivitySection', () => {
  const renderSlot = ((key: string, owner: object, opts?: { entryKey?: string; fallback?: ReactNode }): ReactNode => {
    if (key === 'conversation.session.panel.activity.item.status') {
      if (opts?.entryKey === 'custom-status') {
        const { itemId } = owner as { itemId: string }
        return <span data-custom-status={itemId}>★</span>
      }
      return opts?.fallback ?? null
    }
    if (key === 'conversation.session.panel.activity.item.details') {
      if (opts?.entryKey === 'demo') {
        const { itemId } = owner as { itemId: string }
        return <code data-hover-body={itemId}>{`Hover:${itemId}`}</code>
      }
      return null
    }
    if (key === 'conversation.session.panel.activity.item.content') {
      const { itemId } = owner as { itemId: string }
      return <div data-expanded-body={itemId}>{`Content:${opts?.entryKey}:${itemId}`}</div>
    }
    if (key === 'conversation.session.panel.activity.item.actions') {
      if (opts?.entryKey === 'with-actions') {
        const { itemId, status, dismissOverlay } = owner as SessionPanelActivityItemActionsOwnerProps
        if (itemId === 'bare') return null
        return (
          <Tooltip label="Open elsewhere" delayMs={500} side="bottom" align="end" portal>
            <button type="button" data-row-action={itemId} aria-label={`Open ${itemId} elsewhere`} onClick={dismissOverlay}>
              {status}
            </button>
          </Tooltip>
        )
      }
      return opts?.fallback ?? null
    }
    return null
  }) as SessionPanelProps['renderSlot']

  it('orders active items as attention -> running -> waiting, sorts settled newest-first, computes badges, durations, and relative times', () => {
    const grouped = groupActivityItems([
      { id: 'w1', status: 'waiting', text: 'wait 1', time: 10 },
      { id: 'w2', status: 'waiting', text: 'wait 2', time: 20 },
      { id: 'r1', status: 'running', text: 'run 1', time: 5 },
      { id: 'r2', status: 'running', text: 'run 2', time: 15 },
      { id: 'a1', status: 'attention', text: 'att 1', time: 1 },
      { id: 'i1', status: 'inactive', text: 'idle 1' },
      { id: 'd1', status: 'done', text: 'done 1', time: 10 },
      { id: 'c1', status: 'canceled', text: 'cancel 1', time: 25 },
      { id: 'f1', status: 'failed', text: 'fail 1', time: 30 },
      { id: 'i2', status: 'inactive', text: 'idle 2' },
    ])
    expect(grouped.ongoing.map(a => a.id)).toEqual(['a1', 'r2', 'r1', 'w2', 'w1'])
    expect(grouped.settled.map(a => a.id)).toEqual(['f1', 'c1', 'd1', 'i1', 'i2'])
    expect(formatActivityDuration(5_000, t)).toBe('5秒')
    expect(formatActivityDuration(125_000, t)).toBe('2分5秒')
    expect(formatActivityDuration(3_720_000, t)).toBe('1小时2分')
    expect(formatActivityDuration(90_000_000, t)).toBe('1天1小时')
    const base = 1_000_000_000_000
    expect(formatActivityRelativeTime(base - 10_000, base, t)).toBe('刚刚')
    expect(formatActivityRelativeTime(base - 5 * 60_000, base, t)).toBe('5分钟前')
    expect(formatActivityRelativeTime(base - 3 * 3_600_000, base, t)).toBe('3小时前')
    expect(formatActivityRelativeTime(base - 4 * 86_400_000, base, t)).toBe('4天前')
    expect(formatActivityRelativeTime(base - 60 * 86_400_000, base, t)).toBe('2个月前')
    expect(formatActivityRelativeTime(base - 400 * 86_400_000, base, t)).toBe('1年前')
    const enT = makeTranslate(en) as SessionPanelToggleProps['t']
    expect(formatActivityRelativeTime(base - 10_000, base, enT)).toBe('now')
    expect(formatActivityRelativeTime(base - 5 * 60_000, base, enT)).toBe('5m ago')
    expect(formatActivityRelativeTime(base - 3 * 3_600_000, base, enT)).toBe('3h ago')
    expect(formatActivityRelativeTime(base - 4 * 86_400_000, base, enT)).toBe('4d ago')
    expect(formatActivityRelativeTime(base - 60 * 86_400_000, base, enT)).toBe('2mo ago')
    expect(formatActivityRelativeTime(base - 400 * 86_400_000, base, enT)).toBe('1y ago')
    expect(formatActivityTokens(-5, enT)).toBe('0 tok')
    expect(formatActivityTokens(517, enT)).toBe('517 tok')
    expect(formatActivityTokens(2_500, enT)).toBe('2.5K tok')
    expect(formatActivityTokens(517_000, enT)).toBe('517K tok')
    expect(formatActivityTokens(1_230_000, enT)).toBe('1.2M tok')
    expect(formatActivityTokens(123_000_000, enT)).toBe('123M tok')
    expect(en['activity.status.attention']).toBe('Action required')
  })

  it('renders status icons, automatic running/stopped times, goto vs expand actions, hover templates, and custom status overrides', () => {
    vi.useFakeTimers()
    vi.setSystemTime(200_000)
    const onGoto = vi.fn()
    const onContextMenu = vi.fn()
    const dismissOverlay = vi.fn()
    const gotoTarget = { kind: 'session' as const, value: { sessionId: SID, displayTitle: 'Running subagent' } }
    const staticTarget = { kind: 'session' as const, value: { sessionId: SID, displayTitle: 'Needs approval' } }
    const items: readonly SessionPanelActivityItem[] = [
      {
        id: 'goto-row',
        status: 'running',
        text: 'Running subagent',
        time: 195_000,
        action: { kind: 'goto', onClick: onGoto },
        contextMenu: gotoTarget,
        details: { description: ['worker'], usage: { tokens: 2_000, durationMs: 9_000 } },
      },
      {
        id: 'expand-row',
        status: 'waiting',
        text: 'Expandable task',
        time: 190_000,
        action: { kind: 'expand' },
        details: { title: 'Custom title', statusText: 'Blocked' },
      },
      {
        id: 'static-row',
        status: 'attention',
        text: 'Needs approval',
        time: 190_000,
        contextMenu: staticTarget,
      },
      {
        id: 'done-row',
        status: 'done',
        text: 'Finished build',
        time: 80_000,
        action: { kind: 'expand' },
        details: { title: null, usage: { durationMs: 12_000 } },
      },
      {
        id: 'failed-row',
        status: 'failed',
        text: 'Failed job',
        time: 80_000,
      },
      {
        id: 'canceled-row',
        status: 'canceled',
        text: 'Canceled job',
        time: 80_000,
      },
    ]
    const view = render(
      <ActivitySection
        activityId="demo"
        sectionTitle="Demo"
        items={items}
        dismissOverlay={dismissOverlay}
        renderSlot={renderSlot}
        useContextMenu={contextMenuHook(onContextMenu)}
        t={t}
      />,
    )
    // Running ticks every second; waiting/attention/null omit time; status slot exposes accessible status.
    expect(view.container.querySelector('[data-activity-row="goto-row"] [data-state="ongoing"]')).not.toBeNull()
    expect(view.container.querySelector('[data-activity-row="goto-row"] [data-activity-status-slot]')?.getAttribute('role')).toBe('img')
    expect(view.container.querySelector('[data-activity-row="goto-row"] [data-activity-status-slot]')?.getAttribute('aria-label')).toBe('运行中')
    expect(view.container.querySelector('[data-activity-row="expand-row"] [data-activity-status-slot]')?.getAttribute('aria-label')).toBe('Blocked')
    expect(view.container.querySelector('[data-activity-row="goto-row"] [data-activity-action="goto"]')).not.toBeNull()
    expect(view.container.querySelector('[data-activity-row="goto-row"] [data-activity-time]')?.textContent).toBe('5秒')
    expect(view.container.querySelector('[data-activity-row="expand-row"] [data-activity-time]')).toBeNull()
    expect(view.container.querySelector('[data-activity-row="static-row"] [data-activity-time]')).toBeNull()
    act(() => { vi.advanceTimersByTime(2_000) })
    expect(view.container.querySelector('[data-activity-row="goto-row"] [data-activity-time]')?.textContent).toBe('7秒')

    // Hover card for running row omits stopped-only durationMs but shows full name, state+time, description, and tokens.
    const gotoText = view.container.querySelector('[data-activity-row="goto-row"] [data-activity-text]')!
    expect(gotoText.children).toHaveLength(0)
    expect(gotoText.hasAttribute('data-marquee')).toBe(false)
    const gotoAnchor = view.container.querySelector('[data-activity-row="goto-row"]')!
    fireEvent.pointerEnter(gotoAnchor, { pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(500) })
    expect(document.querySelector('[data-session-panel-details]')?.textContent).toContain('Running subagent')
    expect(document.querySelector('[data-session-panel-details] [data-hover-body="goto-row"]')?.textContent).toBe('Hover:goto-row')
    expect(document.querySelector('[data-session-panel-details] [data-panel-details-status]')?.textContent).toBe('运行中·7秒')
    expect(document.querySelector('[data-session-panel-details] [data-fact="tokens"]')?.textContent).toBe('2K tok')
    expect(document.querySelector('[data-session-panel-details] [data-fact="duration"]')).toBeNull()
    fireEvent.pointerLeave(gotoAnchor, { pointerType: 'mouse' })

    // Items without explicit details still render a hover card displaying their full name and status.
    const staticAnchor = view.container.querySelector('[data-activity-row="static-row"]')!
    fireEvent.pointerEnter(staticAnchor, { pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(500) })
    expect(document.querySelector('[data-session-panel-details]')?.textContent).toContain('Needs approval')
    expect(document.querySelector('[data-session-panel-details] [data-panel-details-status]')?.textContent).toBe('需要处理')
    fireEvent.pointerLeave(staticAnchor, { pointerType: 'mouse' })

    // Goto action invokes callback and dismisses overlay; right-click opens its contextMenu target without nesting tabIndex.
    const gotoButton = view.container.querySelector('[data-activity-row="goto-row"] button')!
    expect(view.container.querySelector('[data-activity-row="goto-row"]')?.hasAttribute('tabindex')).toBe(false)
    fireEvent.contextMenu(gotoButton)
    expect(onContextMenu).toHaveBeenCalledWith(gotoTarget, expect.anything())
    fireEvent.click(gotoButton)
    expect(onGoto).toHaveBeenCalledOnce()
    expect(dismissOverlay).toHaveBeenCalledOnce()

    // Expand action exposes inner status + text (no overriding aria-label) and toggles aria-expanded; static row has no button.
    const expandButton = view.container.querySelector<HTMLButtonElement>('[data-activity-row="expand-row"] button')!
    expect(expandButton.hasAttribute('aria-label')).toBe(false)
    expect(expandButton.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(expandButton)
    expect(expandButton.getAttribute('aria-expanded')).toBe('true')
    expect(view.container.querySelector('[data-expanded-body="expand-row"]')?.textContent).toBe('Content:demo:expand-row')
    fireEvent.click(expandButton)
    expect(expandButton.getAttribute('aria-expanded')).toBe('false')
    expect(view.container.querySelector('[data-expanded-body="expand-row"]')).toBeNull()
    expect(view.container.querySelector('[data-activity-row="static-row"] button')).toBeNull()
    fireEvent.contextMenu(view.container.querySelector('[data-activity-row="static-row"]')!)
    expect(onContextMenu).toHaveBeenCalledWith(staticTarget, expect.anything())
    // Rows without contextMenu keep native contextmenu untouched.
    fireEvent.contextMenu(expandButton)
    expect(onContextMenu).toHaveBeenCalledTimes(2)

    // Settled rows sit behind Expand when 2+ are hidden; expanding shows relative time with ago and stopped duration.
    fireEvent.click(screen.getByRole('button', { name: '展开（Demo）' }))
    expect(view.container.querySelector('[data-activity-row="done-row"] [data-activity-time]')?.textContent).toBe('2分钟前')
    const doneAnchor = view.container.querySelector('[data-activity-row="done-row"]')!
    fireEvent.pointerEnter(doneAnchor, { pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(500) })
    // `details.title: null` suppresses the hover-card title instead of falling back to row text.
    expect(document.querySelector('[data-session-panel-details]')?.textContent).not.toContain('Finished build')
    expect(document.querySelector('[data-session-panel-details] [data-fact="duration"]')?.textContent).toBe('12秒')
    fireEvent.pointerLeave(doneAnchor, { pointerType: 'mouse' })

    // Relative-only timer ticks every 30s when no running row is visible: 40s ago ("刚刚") advances to 70s ago ("1分钟前").
    // Literal string time displays directly in the time slot and hover card without triggering a 1s timer.
    vi.setSystemTime(200_000)
    view.rerender(
      <ActivitySection
        activityId="custom-status"
        sectionTitle="Custom"
        items={[
          { id: 'c1', status: 'done', text: 'Custom', time: 160_000 },
          { id: 'void-run', status: 'running', text: 'Untimed task', time: null },
          { id: 'label-wait', status: 'waiting', text: 'Scheduled task', time: 'in 5m' },
        ]}
        dismissOverlay={dismissOverlay}
        renderSlot={renderSlot}
        useContextMenu={contextMenuHook()}
        t={t}
      />,
    )
    expect(view.container.querySelector('[data-custom-status="c1"]')).not.toBeNull()
    expect(view.container.querySelector('[data-activity-row="void-run"] [data-activity-time]')).toBeNull()
    expect(view.container.querySelector('[data-activity-row="label-wait"] [data-activity-time]')?.textContent).toBe('in 5m')
    expect(view.container.querySelector('[data-activity-row="c1"] [data-activity-time]')?.textContent).toBe('刚刚')
    const labelAnchor = view.container.querySelector('[data-activity-row="label-wait"]')!
    fireEvent.pointerEnter(labelAnchor, { pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(500) })
    expect(document.querySelector('[data-session-panel-details] [data-panel-details-status]')?.textContent).toBe('★等待中·in 5m')
    fireEvent.pointerLeave(labelAnchor, { pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(30_000) })
    expect(view.container.querySelector('[data-activity-row="c1"] [data-activity-time]')?.textContent).toBe('1分钟前')
  })

  it('puts an activity\'s row-end controls in place of the goto arrow after the stop button and before the expand chevron', () => {
    vi.useFakeTimers()
    const dismissOverlay = vi.fn()
    const onGoto = vi.fn()
    const items: readonly SessionPanelActivityItem[] = [
      { id: 'nav', status: 'running', text: 'Navigates', time: null, action: { kind: 'goto', onClick: onGoto }, onStop: vi.fn() },
      { id: 'drawer', status: 'done', text: 'Expands', time: null, action: { kind: 'expand' } },
      { id: 'bare', status: 'inactive', text: 'No controls', time: null, action: { kind: 'goto', onClick: onGoto } },
    ]
    const view = render(
      <ActivitySection
        activityId="with-actions"
        sectionTitle="Actions"
        items={items}
        fold={false}
        dismissOverlay={dismissOverlay}
        renderSlot={renderSlot}
        useContextMenu={contextMenuHook()}
        t={t}
      />,
    )
    const row = (id: string) => view.container.querySelector<HTMLElement>(`[data-activity-row="${id}"]`)!
    const follows = (earlier: Element, later: Element) => (earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    // An occupied key takes the arrow's place in every row, also where its entry renders nothing.
    expect(view.container.querySelector('[data-activity-action="goto"]')).toBeNull()
    expect(row('bare').querySelector('[data-activity-actions]')?.childElementCount).toBe(0)
    const control = row('nav').querySelector('[data-row-action="nav"]')!
    expect(follows(row('nav').querySelector('[data-stop-state]')!, control)).toBe(true)
    expect(follows(row('drawer').querySelector('[data-row-action="drawer"]')!, row('drawer').querySelector('[data-activity-action="expand"]')!))
      .toBe(true)

    // The entry receives the item's status and the overlay dismissal, and pressing it does not press the row.
    expect(control.textContent).toBe('running')
    fireEvent.click(control)
    expect(dismissOverlay).toHaveBeenCalledOnce()
    expect(onGoto).not.toHaveBeenCalled()

    // Hovering a row-end control shows only its own tooltip; moving directly from it to the row body
    // inside the same anchor restarts the hover-card dwell without leaving the row.
    const rowBody = row('nav').querySelector<HTMLElement>('[data-activity-text]')!.parentElement!
    fireEvent.pointerEnter(control, { pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(500) })
    expect(document.querySelector('[data-session-panel-details]')).toBeNull()
    expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe('Open elsewhere')
    fireEvent.pointerLeave(control, { pointerType: 'mouse', relatedTarget: rowBody })
    expect(screen.queryByRole('tooltip', { hidden: true })).toBeNull()
    act(() => { vi.advanceTimersByTime(499) })
    expect(document.querySelector('[data-session-panel-details]')).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(document.querySelector('[data-session-panel-details]')?.textContent).toContain('Navigates')

    // Moving back onto the control dismisses the hover card and restores the exclusive button tooltip;
    // leaving from the control to outside the row does not reopen the hover card.
    fireEvent.pointerLeave(rowBody, { pointerType: 'mouse', relatedTarget: control })
    fireEvent.pointerEnter(control, { pointerType: 'mouse', relatedTarget: rowBody })
    expect(document.querySelector('[data-session-panel-details]')).toBeNull()
    act(() => { vi.advanceTimersByTime(500) })
    expect(document.querySelector('[data-session-panel-details]')).toBeNull()
    expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe('Open elsewhere')
    fireEvent.pointerLeave(control, { pointerType: 'mouse', relatedTarget: document.body })
    expect(screen.queryByRole('tooltip', { hidden: true })).toBeNull()
    act(() => { vi.advanceTimersByTime(500) })
    expect(document.querySelector('[data-session-panel-details]')).toBeNull()
  })

  it('handles stop confirmation, async stopping state in the duration slot (even when untimed), concurrent stops, sync callbacks, failure/rejection, and status reset', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(200_000)
    const onStop = vi.fn<NonNullable<SessionPanelActivityItem['onStop']>>()
    const onStop2 = vi.fn<NonNullable<SessionPanelActivityItem['onStop']>>()
    const baseRow: SessionPanelActivityItem = {
      id: 'j1',
      status: 'running',
      text: 'sleep 30',
      time: 195_000,
      onStop,
      details: { title: 'sleep 30' },
    }
    const untimedRow: SessionPanelActivityItem = {
      id: 'j2',
      status: 'waiting',
      text: 'queued task',
      time: null,
      onStop: onStop2,
    }
    const view = render(
      <ActivitySection
        activityId="jobs"
        sectionTitle="Jobs"
        items={[baseRow, untimedRow]}
        canHover
        dismissOverlay={vi.fn()}
        renderSlot={renderSlot}
        useContextMenu={contextMenuHook()}
        t={t}
      />,
    )
    const rowEl = (id: string) => view.container.querySelector<HTMLElement>(`[data-activity-row="${id}"]`)!
    const stopBtn = (id = 'j1') => view.container.querySelector<HTMLButtonElement>(`[data-activity-row="${id}"] [data-stop-state]`)
    const timeEl = (id = 'j1') => view.container.querySelector<HTMLElement>(`[data-activity-row="${id}"] [data-activity-time]`)
    // Hover enter/leave suppresses hover card while over stop button; blur while idle is a no-op.
    fireEvent.pointerEnter(stopBtn()!)
    fireEvent.pointerLeave(stopBtn()!)
    fireEvent.blur(stopBtn()!)
    // First click arms into text-only Stop pill (no SVG icon) and stays armed on desktop until pointer leaves or blurs.
    fireEvent.click(stopBtn()!)
    expect(stopBtn()!.getAttribute('data-stop-state')).toBe('armed')
    expect(stopBtn()!.textContent).toBe('停止')
    expect(stopBtn()!.querySelector('svg')).toBeNull()
    act(() => { vi.advanceTimersByTime(5_000) })
    expect(stopBtn()!.getAttribute('data-stop-state')).toBe('armed')
    // Touch pointerleave does not disarm; mouse pointerleave disarms and releases pointer-triggered focus.
    fireEvent.pointerLeave(rowEl('j1'), { pointerType: 'touch' })
    expect(stopBtn()!.getAttribute('data-stop-state')).toBe('armed')
    stopBtn()!.focus()
    expect(document.activeElement).toBe(stopBtn())
    fireEvent.pointerLeave(rowEl('j1'), { pointerType: 'mouse' })
    expect(stopBtn()!.getAttribute('data-stop-state')).toBe('idle')
    expect(document.activeElement).not.toBe(stopBtn())
    // Blur also disarms keyboard-armed stop on hover-capable screens.
    fireEvent.click(stopBtn()!)
    fireEvent.blur(stopBtn()!)
    expect(stopBtn()!.getAttribute('data-stop-state')).toBe('idle')

    // On non-hover/touch screens, blur does not disarm; armed stop auto-disarms after 4 seconds.
    view.rerender(
      <ActivitySection
        activityId="jobs"
        sectionTitle="Jobs"
        items={[baseRow, untimedRow]}
        canHover={false}
        dismissOverlay={vi.fn()}
        renderSlot={renderSlot}
        useContextMenu={contextMenuHook()}
        t={t}
      />,
    )
    fireEvent.click(stopBtn()!)
    fireEvent.blur(stopBtn()!)
    expect(stopBtn()!.getAttribute('data-stop-state')).toBe('armed')
    act(() => { vi.advanceTimersByTime(4_000) })
    expect(stopBtn()!.getAttribute('data-stop-state')).toBe('idle')

    // Pending Promise renders "正在停止" in the duration slot (even when untimed/invisible), hides the stop button,
    // stays stopping past 5s until resolved, and updates status label + hover card.
    expect(timeEl('j2')).toBeNull()
    const stop1 = Promise.withResolvers<undefined>()
    const stop2 = Promise.withResolvers<boolean>()
    onStop.mockReturnValueOnce(stop1.promise)
    onStop2.mockReturnValueOnce(stop2.promise)
    fireEvent.click(stopBtn('j1')!)
    fireEvent.click(stopBtn('j1')!)
    expect(rowEl('j1').getAttribute('data-activity-stopping')).toBe('true')
    expect(rowEl('j1').hasAttribute('data-stop-capable')).toBe(false)
    expect(stopBtn('j1')).toBeNull()
    expect(timeEl('j1')?.textContent).toBe('正在停止')
    expect(rowEl('j1').querySelector('[data-activity-status-slot]')?.getAttribute('aria-label')).toBe('正在停止')

    // Second row (untimed waiting item with time: null) also shows "正在停止" concurrently without clearing j1.
    fireEvent.click(stopBtn('j2')!)
    fireEvent.click(stopBtn('j2')!)
    expect(rowEl('j1').getAttribute('data-activity-stopping')).toBe('true')
    expect(rowEl('j2').getAttribute('data-activity-stopping')).toBe('true')
    expect(timeEl('j2')?.textContent).toBe('正在停止')
    expect(stopBtn('j2')).toBeNull()
    // Stopping persists across arbitrary wait duration until the Promise actually settles.
    act(() => { vi.advanceTimersByTime(10_000) })
    expect(timeEl('j1')?.textContent).toBe('正在停止')
    expect(timeEl('j2')?.textContent).toBe('正在停止')

    // Resolving stop1 (void/true) ends stopping on j1 while j2 keeps stopping; resolving stop2 with false transitions j2 to failed.
    await act(async () => {
      stop1.resolve(undefined)
      await Promise.resolve()
    })
    expect(rowEl('j1').hasAttribute('data-activity-stopping')).toBe(false)
    expect(stopBtn('j1')?.getAttribute('data-stop-state')).toBe('idle')
    expect(timeEl('j1')?.textContent).not.toBe('正在停止')
    expect(rowEl('j2').getAttribute('data-activity-stopping')).toBe('true')

    await act(async () => {
      stop2.resolve(false)
      await Promise.resolve()
    })
    expect(rowEl('j2').hasAttribute('data-activity-stopping')).toBe(false)
    expect(timeEl('j2')).toBeNull()
    expect(stopBtn('j2')?.getAttribute('data-stop-state')).toBe('failed')
    expect(stopBtn('j2')?.textContent).toBe('无法停止')
    expect(stopBtn('j2')?.querySelector('svg')).toBeNull()
    act(() => { vi.advanceTimersByTime(4_000) })
    expect(stopBtn('j2')?.getAttribute('data-stop-state')).toBe('idle')

    // While j1 is stopping and j2 is armed, a late rejection on j1 ends j1's stopping without clobbering j2's armed state.
    const lateReject = Promise.withResolvers<boolean>()
    onStop.mockReturnValueOnce(lateReject.promise)
    fireEvent.click(stopBtn('j1')!)
    fireEvent.click(stopBtn('j1')!)
    fireEvent.click(stopBtn('j2')!)
    expect(stopBtn('j2')?.getAttribute('data-stop-state')).toBe('armed')
    await act(async () => {
      lateReject.reject(new Error('late'))
      await Promise.resolve()
    })
    expect(rowEl('j1').hasAttribute('data-activity-stopping')).toBe(false)
    expect(stopBtn('j2')?.getAttribute('data-stop-state')).toBe('armed')
    act(() => { vi.advanceTimersByTime(4_000) })

    // Rejection when nothing else is armed transitions to failed.
    onStop.mockRejectedValueOnce(new Error('network'))
    fireEvent.click(stopBtn('j1')!)
    fireEvent.click(stopBtn('j1')!)
    await act(async () => { await Promise.resolve() })
    expect(stopBtn('j1')?.getAttribute('data-stop-state')).toBe('failed')
    act(() => { vi.advanceTimersByTime(4_000) })

    // Synchronous onStop callbacks: true/undefined returns to idle immediately; false or sync throw enters failed.
    onStop.mockReturnValueOnce(undefined)
    fireEvent.click(stopBtn('j1')!)
    fireEvent.click(stopBtn('j1')!)
    expect(rowEl('j1').hasAttribute('data-activity-stopping')).toBe(false)
    expect(stopBtn('j1')?.getAttribute('data-stop-state')).toBe('idle')

    onStop.mockReturnValueOnce(false)
    fireEvent.click(stopBtn('j1')!)
    fireEvent.click(stopBtn('j1')!)
    expect(stopBtn('j1')?.getAttribute('data-stop-state')).toBe('failed')
    act(() => { vi.advanceTimersByTime(4_000) })

    onStop.mockImplementationOnce(() => { throw new Error('sync boom') })
    fireEvent.click(stopBtn('j1')!)
    fireEvent.click(stopBtn('j1')!)
    expect(stopBtn('j1')?.getAttribute('data-stop-state')).toBe('failed')

    // Leaving active status while failed clears phase; leaving active while stopping clears stopping and ignores late settlement.
    const abandoned1 = Promise.withResolvers<boolean>()
    const keep2 = Promise.withResolvers<boolean>()
    onStop.mockReturnValueOnce(abandoned1.promise)
    onStop2.mockReturnValueOnce(keep2.promise)
    view.rerender(
      <ActivitySection
        activityId="jobs"
        sectionTitle="Jobs"
        items={[{ ...baseRow, status: 'canceled' }, untimedRow]}
        dismissOverlay={vi.fn()}
        renderSlot={renderSlot}
        useContextMenu={contextMenuHook()}
        t={t}
      />,
    )
    expect(stopBtn('j1')).toBeNull()
    view.rerender(
      <ActivitySection
        activityId="jobs"
        sectionTitle="Jobs"
        items={[baseRow, untimedRow]}
        dismissOverlay={vi.fn()}
        renderSlot={renderSlot}
        useContextMenu={contextMenuHook()}
        t={t}
      />,
    )
    expect(stopBtn('j1')?.getAttribute('data-stop-state')).toBe('idle')
    fireEvent.click(stopBtn('j1')!)
    fireEvent.click(stopBtn('j1')!)
    fireEvent.click(stopBtn('j2')!)
    fireEvent.click(stopBtn('j2')!)
    expect(rowEl('j1').getAttribute('data-activity-stopping')).toBe('true')
    expect(rowEl('j2').getAttribute('data-activity-stopping')).toBe('true')
    view.rerender(
      <ActivitySection
        activityId="jobs"
        sectionTitle="Jobs"
        items={[{ ...baseRow, status: 'canceled' }, untimedRow]}
        dismissOverlay={vi.fn()}
        renderSlot={renderSlot}
        useContextMenu={contextMenuHook()}
        t={t}
      />,
    )
    expect(rowEl('j1').hasAttribute('data-activity-stopping')).toBe(false)
    expect(rowEl('j2').getAttribute('data-activity-stopping')).toBe('true')
    await act(async () => {
      abandoned1.resolve(false)
      keep2.resolve(true)
      await Promise.resolve()
    })
    expect(rowEl('j2').hasAttribute('data-activity-stopping')).toBe(false)
    expect(stopBtn('j2')?.getAttribute('data-stop-state')).toBe('idle')
  })

  it('selects sections to auto-collapse by lowest collapsed weight and breaks ties lower in the panel first', () => {
    const mk = (id: string, status: SessionPanelActivityItem['status'], weight?: number): SessionPanelActivityItem =>
      ({ id, status, text: id, weight })

    // At or below 10 total items, nothing collapses.
    expect([...selectAutoCollapsedSections([
      { id: 'top', items: Array.from({ length: 6 }, (_, i) => mk(`r${i}`, 'running')) },
      { id: 'bottom', items: Array.from({ length: 4 }, (_, i) => mk(`d${i}`, 'done')) },
    ])]).toEqual([])

    // Item weights default to 1 when unspecified and are used verbatim with no active-item adjustment.
    // top: 6 running (weight 0.1 each) => 2 collapsible items (shows 4), total collapsed weight 0.2.
    // mid: 3 done (weight 0.2 each) => 3 collapsible items, total collapsed weight 0.6.
    // bottom: 2 done (weight 0, weight 0.5) => 2 collapsible items, total collapsed weight 0.5.
    // Total = 11 > 10. top collapses first (weight 0.2, hides 2 -> visible 9 <= 10) and loop stops.
    expect([...selectAutoCollapsedSections([
      { id: 'top', items: Array.from({ length: 6 }, (_, i) => mk(`tr${i}`, 'running', 0.1)) },
      { id: 'mid', items: Array.from({ length: 3 }, (_, i) => mk(`md${i}`, 'done', 0.2)) },
      { id: 'bottom', items: [mk('bd0', 'done', 0), mk('bd1', 'done', 0.5)] },
    ])]).toEqual(['top'])

    // Tie on collapsed weight: lower section in the panel (larger index) collapses first.
    // top: 6 active (2 hidden, default weight 2); bottom: 5 active + 1 done (2 hidden, default weight 2). Total = 12 > 10.
    // Collapsing bottom hides 2 -> visible = 10 <= 10, so only bottom collapses.
    expect([...selectAutoCollapsedSections([
      { id: 'top', items: Array.from({ length: 6 }, (_, i) => mk(`tr${i}`, 'running')) },
      { id: 'bottom', items: [...Array.from({ length: 5 }, (_, i) => mk(`br${i}`, 'waiting')), mk('bd0', 'done')] },
    ])]).toEqual(['bottom'])

    // Tie when collapsing both is needed: bottom collapses first, then top.
    expect([...selectAutoCollapsedSections([
      { id: 'top', items: Array.from({ length: 6 }, (_, i) => mk(`tr${i}`, 'running')) },
      { id: 'mid', items: Array.from({ length: 3 }, (_, i) => mk(`mr${i}`, 'running')) },
      { id: 'bottom', items: [...Array.from({ length: 4 }, (_, i) => mk(`br${i}`, 'attention')), mk('bd0', 'done'), mk('bd1', 'done')] },
    ])]).toEqual(['bottom', 'top'])

    // Sections that would hide fewer than 2 items (<= 5 active with 0 settled, or <= 4 active with 1 settled) are ineligible.
    expect([...selectAutoCollapsedSections([
      { id: 'a', items: Array.from({ length: 5 }, (_, i) => mk(`a${i}`, 'running')) },
      { id: 'b', items: [...Array.from({ length: 4 }, (_, i) => mk(`b${i}`, 'running')), mk('bd', 'done')] },
      { id: 'c', items: [mk('c0', 'running'), mk('cd', 'done')] },
    ])]).toEqual([])
  })

  it('keeps the >5 active threshold, folds to at most 4 active rows when >= 2 rows hide, and expands everything when fold is false', () => {
    // Up to 5 active rows with 0 settled rows do not fold (only 1 row past 4, keeping the >5 active threshold).
    const fiveOngoing = Array.from({ length: 5 }, (_, i): SessionPanelActivityItem => ({ id: `f-r${i}`, status: 'running', text: `Run ${i}`, time: i }))
    const fiveView = render(
      <ActivitySection
        activityId="jobs"
        sectionTitle="后台任务"
        items={fiveOngoing}
        dismissOverlay={vi.fn()}
        renderSlot={renderSlot}
        useContextMenu={contextMenuHook()}
        t={t}
      />,
    )
    expect(fiveView.container.querySelectorAll('[data-activity-row]')).toHaveLength(5)
    expect(fiveView.container.querySelector('[data-activity-fold]')).toBeNull()
    fiveView.unmount()

    // 6 active rows fold to 4 active rows (2 hidden) + compact toggle outside the list with a leading fold chevron (not a row).
    const sixOngoing = Array.from({ length: 6 }, (_, i): SessionPanelActivityItem => ({ id: `s-r${i}`, status: 'running', text: `Run ${i}`, time: i }))
    const sixView = render(
      <ActivitySection
        activityId="jobs"
        sectionTitle="后台任务"
        items={sixOngoing}
        dismissOverlay={vi.fn()}
        renderSlot={renderSlot}
        useContextMenu={contextMenuHook()}
        t={t}
      />,
    )
    expect(sixView.container.querySelectorAll('[data-activity-row]')).toHaveLength(4)
    const sixFold = sixView.container.querySelector('[data-activity-fold]')!
    expect(sixFold).not.toBeNull()
    expect(sixFold.closest('ul')).toBeNull()
    expect(sixFold.querySelector('svg')).not.toBeNull()
    expect(sixView.container.querySelector('[data-session-panel-row="fold"]')).toBeNull()
    fireEvent.click(sixFold)
    expect(sixView.container.querySelectorAll('[data-activity-row]')).toHaveLength(6)
    sixView.unmount()

    // A single settled row does not fold (avoids replacing 1 row with 1 toggle).
    const singleSettled = render(
      <ActivitySection
        activityId="jobs"
        sectionTitle="后台任务"
        items={[{ id: 'd0', status: 'done', text: 'Done 0', time: 1 }]}
        dismissOverlay={vi.fn()}
        renderSlot={renderSlot}
        useContextMenu={contextMenuHook()}
        t={t}
      />,
    )
    expect(singleSettled.container.querySelectorAll('[data-activity-row]')).toHaveLength(1)
    expect(singleSettled.container.querySelector('[data-activity-fold]')).toBeNull()
    singleSettled.unmount()

    // Settled-only section with 2+ items shows 0 rows (no empty list) + "Expand" toggle until expanded.
    const settled = Array.from({ length: 7 }, (_, i): SessionPanelActivityItem => ({ id: `d${i}`, status: 'done', text: `Done ${i}`, time: i }))
    const settledOnly = render(
      <ActivitySection
        activityId="jobs"
        sectionTitle="后台任务"
        items={settled}
        dismissOverlay={vi.fn()}
        renderSlot={renderSlot}
        useContextMenu={contextMenuHook()}
        t={t}
      />,
    )
    expect(settledOnly.container.querySelectorAll('[data-activity-row]')).toHaveLength(0)
    expect(settledOnly.container.querySelector('ul')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开（后台任务）' }))
    expect(settledOnly.container.querySelectorAll('[data-activity-row]')).toHaveLength(7)
    expect(screen.getByRole('button', { name: '收起（后台任务）' }).getAttribute('aria-expanded')).toBe('true')
    settledOnly.unmount()

    // Mixed section (7 active + 7 settled): shows first 4 active + "Expand"; expanding shows remaining active then settled.
    const ongoing = Array.from({ length: 7 }, (_, i): SessionPanelActivityItem => ({ id: `r${i}`, status: 'running', text: `Run ${i}`, time: i }))
    const view = render(
      <ActivitySection
        activityId="jobs"
        sectionTitle="后台任务"
        items={[...ongoing, ...settled]}
        dismissOverlay={vi.fn()}
        renderSlot={renderSlot}
        useContextMenu={contextMenuHook()}
        t={t}
      />,
    )
    expect(view.container.querySelectorAll('[data-activity-row]')).toHaveLength(4)
    fireEvent.click(screen.getByRole('button', { name: '展开（后台任务）' }))
    const rows = [...view.container.querySelectorAll('[data-activity-row]')]
    expect(rows).toHaveLength(14)
    expect(rows.slice(0, 7).every(r => r.getAttribute('data-activity-status') === 'running')).toBe(true)
    expect(rows.slice(7).every(r => r.getAttribute('data-activity-status') === 'done')).toBe(true)

    // With fold={false}, all rows render expanded and no fold control appears.
    view.rerender(
      <ActivitySection
        activityId="jobs"
        sectionTitle="后台任务"
        items={[...ongoing, ...settled]}
        fold={false}
        dismissOverlay={vi.fn()}
        renderSlot={renderSlot}
        useContextMenu={contextMenuHook()}
        t={t}
      />,
    )
    expect(view.container.querySelectorAll('[data-activity-row]')).toHaveLength(14)
    expect(view.container.querySelector('[data-activity-fold]')).toBeNull()
  })

  it('retains fold expansion across remounts when lifted expanded state is supplied', () => {
    const ongoing = Array.from({ length: 7 }, (_, i): SessionPanelActivityItem => ({ id: `r${i}`, status: 'running', text: `Run ${i}` }))
    const settled = Array.from({ length: 7 }, (_, i): SessionPanelActivityItem => ({ id: `d${i}`, status: 'done', text: `Done ${i}` }))
    let lifted = false
    const renderControlled = () => (
      <ActivitySection
        activityId="jobs"
        sectionTitle="后台任务"
        items={[...ongoing, ...settled]}
        dismissOverlay={vi.fn()}
        expanded={lifted}
        onExpandedChange={(_id, next) => { lifted = next }}
        renderSlot={renderSlot}
        useContextMenu={contextMenuHook()}
        t={t}
      />
    )
    const first = render(renderControlled())
    expect(first.container.querySelectorAll('[data-activity-row]')).toHaveLength(4)
    fireEvent.click(screen.getByRole('button', { name: '展开（后台任务）' }))
    expect(lifted).toBe(true)
    first.unmount()

    const reopened = render(renderControlled())
    expect(reopened.container.querySelectorAll('[data-activity-row]')).toHaveLength(14)
    expect(screen.getByRole('button', { name: '收起（后台任务）' }).getAttribute('aria-expanded')).toBe('true')
  })

  it('renders a custom item icon when provided, falls back to ActivityStatusIcon when omitted, and omits duplicate hover status time', () => {
    vi.useFakeTimers()
    vi.setSystemTime(200_000)
    const view = render(
      <ActivitySection
        activityId="apps"
        sectionTitle="自动电脑操作"
        items={[
          {
            id: 'a1',
            status: 'running',
            text: 'Notes',
            icon: 'data:image/png;base64,AAAA',
            time: '操作中',
            details: { statusText: '操作中' },
          },
          {
            id: 'a2',
            status: 'done',
            text: 'Safari',
            time: 140_000,
            details: { statusText: '空闲' },
          },
        ]}
        dismissOverlay={vi.fn()}
        renderSlot={renderSlot}
        useContextMenu={contextMenuHook()}
        t={t}
      />,
    )
    const iconRow = view.container.querySelector('[data-activity-row="a1"]')!
    const customImg = iconRow.querySelector<HTMLImageElement>('img[data-activity-item-icon]')
    expect(customImg?.getAttribute('src')).toBe('data:image/png;base64,AAAA')

    const fallbackRow = view.container.querySelector('[data-activity-row="a2"]')!
    expect(fallbackRow.querySelector('img[data-activity-item-icon]')).toBeNull()
    expect(fallbackRow.querySelector('[data-activity-icon="done"]')).not.toBeNull()

    // Hovering a row whose statusText equals its trailing time label suppresses the duplicate `· time` suffix.
    fireEvent.pointerEnter(iconRow, { pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(500) })
    expect(document.querySelector('[data-session-panel-details] [data-panel-details-status]')?.textContent).toBe('操作中')
    fireEvent.pointerLeave(iconRow, { pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(500) })

    // Hovering a row with distinct statusText and relative time shows both (`空闲·1分钟前`).
    fireEvent.pointerEnter(fallbackRow, { pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(500) })
    expect(document.querySelector('[data-session-panel-details] [data-panel-details-status]')?.textContent).toBe('空闲·1分钟前')
    fireEvent.pointerLeave(fallbackRow, { pointerType: 'mouse' })
  })
})

describe('dictionaries', () => {
  it('keeps the English dictionary key-identical to the Chinese source of truth', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(zh).sort())
  })
})
