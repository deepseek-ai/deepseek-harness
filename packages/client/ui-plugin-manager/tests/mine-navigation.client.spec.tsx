// @vitest-environment jsdom
/** Sidebar grouped navigation, label/package-name search, group folding, and row status indicators. */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MyPluginsWorkspace } from '../src/client/MyPluginsWorkspace.tsx'
import { useDetailInformation } from '../src/client/use-detail-information.ts'
import { en, type PluginManagerLocaleKey } from '../src/client/locales.ts'
import type { Translate } from '../src/client/presentation.ts'

const t = ((key: PluginManagerLocaleKey, params?: Record<string, string>): string =>
  Object.entries(params ?? {}).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, value), en[key])) as Translate

const groups = [{
  id: 'installed',
  label: 'Installed plugins',
  entries: [
    { id: 'a', label: 'Alpha', packageName: 'dsh-alpha', enabled: true, hasUpdate: true },
    { id: 'b', label: 'Beta', packageName: 'dsh-beta', enabled: false },
  ],
}]

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

describe('Mine navigation', () => {
  it('opens section actions without navigating and closes the menu after a choice or Escape', () => {
    const onSelect = vi.fn(), add = vi.fn(), importing = vi.fn()
    render(<MyPluginsWorkspace groups={[{ ...groups[0]!, headerAction: { label: 'Add MCP server',
      items: [{ id: 'add', label: 'Add MCP server', onSelect: add }, { id: 'import', label: 'Import MCP servers', onSelect: importing }] } }]}
    selected="a" onSelect={onSelect} t={t} compact={false} hidden={false} loading={false} />)
    const trigger = screen.getByRole('button', { name: 'Add MCP server' })
    fireEvent.click(trigger)
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Add MCP server', 'Import MCP servers'])
    expect(onSelect).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Import MCP servers' }))
    expect(importing).toHaveBeenCalledOnce()
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(trigger)
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Add MCP server' }), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(add).not.toHaveBeenCalled()
  })
  it('replaces initial placeholders with grouped entries without replacing the navigation container', () => {
    const props = { groups, selected: undefined, onSelect: vi.fn(), t, compact: false, hidden: false }
    const view = render(<MyPluginsWorkspace {...props} loading />)
    const list = screen.getByRole('navigation')
    const shell = list.parentElement
    expect(list.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole('status', { name: en.loading })).toBeTruthy()
    expect(screen.getByRole('searchbox', { name: en.mineSearchNames }).hasAttribute('disabled')).toBe(true)
    view.rerender(<MyPluginsWorkspace {...props} loading={false} />)
    expect(screen.getByRole('navigation')).toBe(list)
    expect(list.parentElement).toBe(shell)
    expect(list.getAttribute('aria-busy')).toBe('false')
    expect(screen.queryByRole('status', { name: en.loading })).toBeNull()
    expect(screen.getByRole('img', { name: en.statusUpdateAvailable })).toBeTruthy()
    expect(document.querySelector('[data-plugin-package="dsh-beta"]')?.getAttribute('data-enabled')).toBe('false')
    view.rerender(<MyPluginsWorkspace {...props} groups={[]} loading={false} />)
    expect(screen.getByRole('navigation')).toBe(list)
  })

  it('can suppress duplicate loading status announcements when paired with detail skeleton', () => {
    render(
      <MyPluginsWorkspace
        groups={[]} selected={undefined} onSelect={vi.fn()} t={t}
        compact={false} hidden={false} loading announceLoading={false}
      />,
    )
    expect(screen.queryByRole('status', { name: en.loading })).toBeNull()
  })

  it('keeps the list mounted while mobile details are visible', () => {
    const props = { groups, selected: 'a', onSelect: vi.fn(), t }
    const view = render(<MyPluginsWorkspace loading={false} {...props} compact hidden={false} />)
    const list = screen.getByRole('navigation')
    fireEvent.click(screen.getByRole('button', { name: 'Beta' }))
    expect(props.onSelect).toHaveBeenCalledWith('b')
    view.rerender(<MyPluginsWorkspace loading={false} {...props} compact hidden />)
    expect(screen.queryByRole('navigation')).toBeNull()
    expect(list.isConnected).toBe(true)
    view.rerender(<MyPluginsWorkspace loading={false} {...props} compact hidden={false} />)
    expect(screen.getByRole('navigation')).toBe(list)
  })

  it('hides idle scrollbars two seconds after leaving and cancels hiding on re-entry', () => {
    vi.useFakeTimers()
    const view = render(<MyPluginsWorkspace loading={false} hidden={false} compact={false} groups={groups} selected="a" onSelect={vi.fn()} t={t} />)
    const list = screen.getByRole('navigation')
    expect(list.hasAttribute('data-quiet-bars')).toBe(true)
    fireEvent.pointerEnter(list, { pointerType: 'touch' })
    expect(list.hasAttribute('data-quiet-bars')).toBe(true)
    fireEvent.pointerEnter(list, { pointerType: 'mouse' })
    expect(list.hasAttribute('data-quiet-bars')).toBe(false)
    fireEvent.pointerLeave(list, { pointerType: 'touch' })
    expect(list.hasAttribute('data-quiet-bars')).toBe(false)
    fireEvent.pointerLeave(list, { pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(1999) })
    expect(list.hasAttribute('data-quiet-bars')).toBe(false)
    fireEvent.pointerEnter(list, { pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(1) })
    expect(list.hasAttribute('data-quiet-bars')).toBe(false)
    fireEvent.pointerLeave(list, { pointerType: 'mouse' })
    act(() => { vi.advanceTimersByTime(2000) })
    expect(list.hasAttribute('data-quiet-bars')).toBe(true)
    view.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('caps installed rows at ten, retains the selected row, and expands each group independently', () => {
    const entries = Array.from({ length: 13 }, (_, index) => ({ id: `installed-${index}`, label: `Plugin ${index + 1}` }))
    const grouped = [
      { id: 'installed', label: 'Installed', entries, initiallyVisibleCount: 10 },
      {
        id: 'experimental',
        label: 'Experimental',
        entries: [{ id: 'one', label: 'First experiment' }, { id: 'two', label: 'Hidden experiment' }],
        initiallyVisibleIds: ['one'],
      },
    ]
    const props = { loading: false, hidden: false, compact: false, groups: grouped, selected: undefined, onSelect: vi.fn(), t }
    const view = render(<MyPluginsWorkspace {...props} />)
    const installed = within(document.querySelector('[data-mine-group="installed"]') as HTMLElement)
    const experimental = within(document.querySelector('[data-mine-group="experimental"]') as HTMLElement)
    expect(installed.getAllByRole('button')).toHaveLength(11)
    expect(installed.queryByRole('button', { name: 'Plugin 11' })).toBeNull()
    fireEvent.click(installed.getByRole('button', { name: t('mineExpandMore', { count: '3' }) }))
    expect(installed.getByRole('button', { name: 'Plugin 13' })).toBeTruthy()
    expect(experimental.queryByRole('button', { name: 'Hidden experiment' })).toBeNull()
    fireEvent.click(experimental.getByRole('button', { name: t('mineExpandMore', { count: '1' }) }))
    expect(experimental.getByRole('button', { name: 'Hidden experiment' })).toBeTruthy()
    view.rerender(<MyPluginsWorkspace {...props} selected="installed-12" />)
    fireEvent.click(installed.getByRole('button', { name: t('mineCollapse') }))
    expect(installed.getAllByRole('button')).toHaveLength(11)
    expect(installed.getByRole('button', { name: 'Plugin 13' }).getAttribute('aria-current')).toBe('page')
    expect(installed.queryByRole('button', { name: 'Plugin 10' })).toBeNull()
    expect(experimental.getByRole('button', { name: 'Hidden experiment' })).toBeTruthy()
  })

  it('folds pinEnabled groups past their cap while keeping enabled entries and placing a hidden selected entry last', () => {
    const makeEntries = (enabledIndexes: ReadonlySet<number>, count = 7) =>
      Array.from({ length: count }, (_, index) => ({
        id: `conn-${index + 1}`,
        label: `Connector ${index + 1}`,
        enabled: enabledIndexes.has(index),
      }))
    const labels = () =>
      [...document.querySelectorAll('[data-mine-group="connectors"] [data-enabled] button')].map(el => el.textContent)
    const renderConnectors = (enabledIndexes: ReadonlySet<number>, selected?: string, count = 7) => render(
      <MyPluginsWorkspace
        loading={false} hidden={false} compact={false} selected={selected} onSelect={vi.fn()} t={t}
        groups={[{ id: 'connectors', label: 'Connectors', entries: makeEntries(enabledIndexes, count), initiallyVisibleCount: 6, pinEnabled: true }]}
      />,
    )

    // 6 entries do not fold; 7 disabled entries fold the 7th.
    const view = renderConnectors(new Set(), undefined, 6)
    expect(labels()).toEqual(['Connector 1', 'Connector 2', 'Connector 3', 'Connector 4', 'Connector 5', 'Connector 6'])
    expect(screen.queryByRole('button', { name: /Show more/ })).toBeNull()

    view.rerender(
      <MyPluginsWorkspace
        loading={false} hidden={false} compact={false} selected={undefined} onSelect={vi.fn()} t={t}
        groups={[{ id: 'connectors', label: 'Connectors', entries: makeEntries(new Set()), initiallyVisibleCount: 6, pinEnabled: true }]}
      />,
    )
    expect(labels()).toEqual(['Connector 1', 'Connector 2', 'Connector 3', 'Connector 4', 'Connector 5', 'Connector 6'])
    expect(screen.getByRole('button', { name: t('mineExpandMore', { count: '1' }) })).toBeTruthy()

    // An enabled 7th entry stays visible; selecting a folded 6th entry places it last without folding the enabled 7th.
    view.rerender(
      <MyPluginsWorkspace
        loading={false} hidden={false} compact={false} selected={undefined} onSelect={vi.fn()} t={t}
        groups={[{ id: 'connectors', label: 'Connectors', entries: makeEntries(new Set([6])), initiallyVisibleCount: 6, pinEnabled: true }]}
      />,
    )
    expect(labels()).toEqual(['Connector 1', 'Connector 2', 'Connector 3', 'Connector 4', 'Connector 5', 'Connector 7'])
    view.rerender(
      <MyPluginsWorkspace
        loading={false} hidden={false} compact={false} selected="conn-6" onSelect={vi.fn()} t={t}
        groups={[{ id: 'connectors', label: 'Connectors', entries: makeEntries(new Set([6])), initiallyVisibleCount: 6, pinEnabled: true }]}
      />,
    )
    expect(labels()).toEqual(['Connector 1', 'Connector 2', 'Connector 3', 'Connector 4', 'Connector 7', 'Connector 6'])

    // When 6+ entries are enabled, none are folded even when a hidden 7th entry is selected (placed last).
    view.rerender(
      <MyPluginsWorkspace
        loading={false} hidden={false} compact={false} selected="conn-7" onSelect={vi.fn()} t={t}
        groups={[{
          id: 'connectors',
          label: 'Connectors',
          entries: makeEntries(new Set([0, 1, 2, 3, 4, 5]), 8),
          initiallyVisibleCount: 6,
          pinEnabled: true,
        }]}
      />,
    )
    expect(labels()).toEqual([
      'Connector 1', 'Connector 2', 'Connector 3', 'Connector 4', 'Connector 5', 'Connector 6', 'Connector 7',
    ])
    expect(screen.getByRole('button', { name: t('mineExpandMore', { count: '1' }) })).toBeTruthy()
  })
})

describe('Mine entry artwork', () => {
  const workspace = (iconSrc?: string, iconKind?: string, onSelect = vi.fn()) => (
    <MyPluginsWorkspace
      groups={[{ id: 'installed', label: 'Installed', entries: [{ id: 'artwork', label: 'Artwork plugin', iconSrc, iconKind }] }]}
      selected={undefined} onSelect={onSelect} t={t} compact={false} hidden={false} loading={false}
    />
  )
  const button = () => screen.getByRole('button', { name: 'Artwork plugin' })
  const image = () => {
    const element = button().querySelector('img')
    expect(element).not.toBeNull()
    return element as HTMLImageElement
  }
  const skeleton = () => button().querySelector('[data-plugin-icon-skeleton]')

  it.each([
    { complete: false, naturalWidth: 22 },
    { complete: false, naturalWidth: 0 },
  ])('keeps only the icon pending until load when complete=$complete and naturalWidth=$naturalWidth', ({ complete, naturalWidth }) => {
    vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(complete)
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(naturalWidth)
    try {
      const onSelect = vi.fn()
      render(workspace('/cold-icon.svg', undefined, onSelect))
      const entryButton = button()
      const pendingImage = image()
      const pendingSkeleton = skeleton()
      expect(pendingSkeleton?.tagName).toBe('SPAN')
      expect(pendingSkeleton?.closest('[aria-hidden="true"]')).toBe(pendingImage.parentElement)
      expect(pendingSkeleton?.parentElement).toBe(pendingImage.parentElement)
      expect(pendingImage.getAttribute('src')).toBe('/cold-icon.svg')
      expect(pendingImage.width).toBe(22)
      expect(pendingImage.height).toBe(22)
      expect(pendingImage.hidden).toBe(false)
      expect(pendingImage.parentElement?.getAttribute('data-icon-loading')).toBe('true')
      expect(getComputedStyle(entryButton).visibility).toBe('visible')
      expect(entryButton.textContent).toBe('Artwork plugin')
      expect(entryButton.hasAttribute('disabled')).toBe(false)
      expect(screen.getByRole('navigation').getAttribute('aria-busy')).toBe('false')
      expect(screen.queryByRole('status')).toBeNull()
      fireEvent.click(entryButton)
      expect(onSelect).toHaveBeenCalledWith('artwork')

      fireEvent.load(pendingImage)
      expect(skeleton()).toBeNull()
      expect(image()).toBe(pendingImage)
      expect(pendingImage.parentElement?.hasAttribute('data-icon-loading')).toBe(false)
      expect(button()).toBe(entryButton)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('shows the fallback synchronously for a complete image without decoded pixels', () => {
    vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true)
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(0)
    try {
      render(workspace('/cached-broken-icon.svg'))
      expect(skeleton()).toBeNull()
      expect(button().querySelector('img')).toBeNull()
      expect(button().querySelector('svg')).not.toBeNull()
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('replaces a failed image with the existing fallback without retaining a skeleton', () => {
    render(workspace('/broken-icon.svg'))
    expect(skeleton()).not.toBeNull()
    fireEvent.error(image())
    expect(skeleton()).toBeNull()
    expect(button().querySelector('img')).toBeNull()
    expect(button().querySelector('svg')).not.toBeNull()
    expect(button().textContent).toBe('Artwork plugin')
  })

  it.each(['load', 'error'] as const)('isolates a new source from the old source late %s event', (lateEvent) => {
    const view = render(workspace('/first-icon.svg'))
    const firstImage = image()
    fireEvent.load(firstImage)
    expect(skeleton()).toBeNull()

    view.rerender(workspace('/second-icon.svg'))
    const secondImage = image()
    expect(secondImage.getAttribute('src')).toBe('/second-icon.svg')
    expect(skeleton()).not.toBeNull()
    expect(secondImage.parentElement?.getAttribute('data-icon-loading')).toBe('true')
    fireEvent[lateEvent](firstImage)
    expect(image()).toBe(secondImage)
    expect(skeleton()).not.toBeNull()
    fireEvent.error(secondImage)
    expect(skeleton()).toBeNull()
    expect(button().querySelector('img')).toBeNull()

    view.rerender(workspace('/third-icon.svg'))
    const thirdImage = image()
    expect(thirdImage.getAttribute('src')).toBe('/third-icon.svg')
    expect(skeleton()).not.toBeNull()
    fireEvent[lateEvent](secondImage)
    expect(image()).toBe(thirdImage)
    expect(skeleton()).not.toBeNull()
    fireEvent.load(thirdImage)
    expect(skeleton()).toBeNull()
    expect(thirdImage.parentElement?.hasAttribute('data-icon-loading')).toBe(false)

    view.rerender(workspace('/first-icon.svg'))
    expect(image().getAttribute('src')).toBe('/first-icon.svg')
    expect(skeleton()).not.toBeNull()
  })

  it('shows complete decoded cache hits synchronously on first mount, source change, and remount', () => {
    const complete = vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false)
    const naturalWidth = vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(0)
    try {
      const view = render(workspace('/cold-icon.svg'))
      expect(skeleton()).not.toBeNull()
      complete.mockReturnValue(true)
      naturalWidth.mockReturnValue(22)
      view.rerender(workspace('/cached-icon.svg'))
      expect(skeleton()).toBeNull()
      expect(image().parentElement?.hasAttribute('data-icon-loading')).toBe(false)
      view.unmount()

      const firstMount = render(workspace('/cached-icon.svg'))
      expect(skeleton()).toBeNull()
      expect(image().parentElement?.hasAttribute('data-icon-loading')).toBe(false)
      firstMount.unmount()
      render(workspace('/cached-icon.svg'))
      expect(skeleton()).toBeNull()
      expect(image().parentElement?.hasAttribute('data-icon-loading')).toBe(false)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it.each([undefined, 'subagent', 'unrecognized'])('shows artwork immediately without an icon source for kind %s', (iconKind) => {
    const view = render(workspace(undefined, iconKind))
    expect(skeleton()).toBeNull()
    expect(button().querySelector('img')).toBeNull()
    expect(button().querySelector('svg')).not.toBeNull()
    view.rerender(workspace('/removed-icon.svg', iconKind))
    expect(skeleton()).not.toBeNull()
    view.rerender(workspace(undefined, iconKind))
    expect(skeleton()).toBeNull()
    expect(button().querySelector('img')).toBeNull()
    expect(button().querySelector('svg')).not.toBeNull()
  })
})

describe('Mine name search', () => {
  const namedGroups = [{
    id: 'installed',
    label: 'Installed',
    entries: [
      { id: 'qq', label: 'QQ 机器人', packageName: '@tencent-connect/dsh-qqbot', enabled: false },
      { id: 'board', label: '会话看板', packageName: 'dsh-session-board', enabled: true },
    ],
  }, {
    id: 'builtin',
    label: 'Built-in settings',
    entries: [{ id: 'subagent', label: '子智能体', itemId: 'subagent' }],
  }]
  const search = () => screen.getByRole('searchbox', { name: t('mineSearchNames') })
  const enter = (value: string) => { fireEvent.change(search(), { target: { value } }) }

  it('matches displayed and package names across terms case-insensitively without changing selection', () => {
    const onSelect = vi.fn()
    render(<MyPluginsWorkspace groups={namedGroups} selected="board" onSelect={onSelect} t={t} compact={false} hidden={false} loading={false} />)
    enter('qq')
    expect(screen.getByRole('button', { name: 'QQ 机器人' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '会话看板' })).toBeNull()
    enter(' @TENCENT-CONNECT/DSH-QQBOT ')
    expect(screen.getByRole('button', { name: 'QQ 机器人' })).toBeTruthy()
    enter('qq 机器人')
    expect(screen.getByRole('button', { name: 'QQ 机器人' })).toBeTruthy()
    for (const value of ['Built-in settings', 'nonexistent']) {
      enter(value)
      expect(screen.queryByRole('button', { name: 'QQ 机器人' })).toBeNull()
      expect(screen.getByRole('status').textContent).toBe(t('mineSearchEmpty'))
    }
    enter('子智能体')
    expect(screen.getByRole('button', { name: '子智能体' })).toBeTruthy()
    expect(document.querySelector('[data-plugin-item="subagent"]')).not.toBeNull()
    enter('')
    expect(screen.getByRole('button', { name: '会话看板' }).getAttribute('aria-current')).toBe('page')
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('reveals matches in collapsed groups and restores their previous expansion state after clearing', () => {
    const entries = Array.from({ length: 13 }, (_, index) => ({ id: `p-${index}`, label: `Plugin ${index + 1}` }))
    render(<MyPluginsWorkspace groups={[{ id: 'installed', label: 'Installed', initiallyVisibleCount: 10, entries }]}
      selected={undefined} onSelect={vi.fn()} t={t} compact={false} hidden={false} loading={false} />)
    expect(screen.queryByRole('button', { name: 'Plugin 13' })).toBeNull()
    enter('Plugin 13')
    expect(screen.getByRole('button', { name: 'Plugin 13' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: t('mineCollapse') })).toBeNull()
    enter('')
    expect(screen.queryByRole('button', { name: 'Plugin 13' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: t('mineExpandMore', { count: '3' }) }))
    enter('Plugin 13')
    enter('')
    expect(screen.getByRole('button', { name: 'Plugin 13' })).toBeTruthy()
    expect(screen.getByRole('button', { name: t('mineCollapse') })).toBeTruthy()
  })

  it('clears with the sidebar close icon and Escape without losing input focus', () => {
    render(<MyPluginsWorkspace groups={namedGroups} selected="board" onSelect={vi.fn()} t={t} compact={false} hidden={false} loading={false} />)
    const field = search()
    field.focus()
    enter('qq')
    const clear = screen.getByRole('button', { name: t('mineSearchClear') })
    fireEvent.mouseDown(clear)
    fireEvent.click(clear)
    expect((field as HTMLInputElement).value).toBe('')
    expect(document.activeElement).toBe(field)
    expect(screen.getByRole('button', { name: '会话看板' })).toBeTruthy()
    enter('qq')
    fireEvent.keyDown(field, { key: 'a' })
    expect((field as HTMLInputElement).value).toBe('qq')
    fireEvent.keyDown(field, { key: 'Escape' })
    expect((field as HTMLInputElement).value).toBe('')
    expect(document.activeElement).toBe(field)
  })

  it('uses TextSearchIndex for diacritic-insensitive, word-start fuzzy, and multilingual title search', () => {
    const multilingualGroups = [{
      id: 'builtin',
      label: 'Built-in',
      entries: [
        { id: 'web', label: 'Recherche et récupération web', itemId: 'web-search' },
        { id: 'compact', label: 'Compact summary', packageName: '@deepseek-ai/dsh-compact', searchTitles: ['上下文压缩'] },
      ],
    }]
    render(
      <MyPluginsWorkspace
        groups={multilingualGroups}
        selected={undefined}
        onSelect={vi.fn()}
        t={t}
        compact={false}
        hidden={false}
        loading={false}
      />,
    )
    enter('recuperation')
    expect(screen.getByRole('button', { name: 'Recherche et récupération web' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Compact summary' })).toBeNull()
    enter('cpt')
    expect(screen.getByRole('button', { name: 'Compact summary' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Recherche et récupération web' })).toBeNull()
    enter('上下文压缩')
    expect(screen.getByRole('button', { name: 'Compact summary' })).toBeTruthy()
  })

  it('handles detached detail information layout when ResizeObserver is unavailable', () => {
    const onSection = vi.fn()
    const originalResize = globalThis.ResizeObserver
    Object.defineProperty(globalThis, 'ResizeObserver', { value: undefined, configurable: true })
    try {
      let current: ReturnType<typeof useDetailInformation> | undefined
      function Probe({ attach }: { readonly attach: boolean }) {
        const info = useDetailInformation('settings', onSection)
        current = info
        return attach ? <div ref={info.navigationRef} /> : <div />
      }
      const view = render(<Probe attach={false} />)
      expect(current?.value).toBe('settings')
      view.unmount()
      render(<Probe attach />)
      act(() => { current?.select('overview') })
      expect(onSection).toHaveBeenCalledWith('overview')
      act(() => { current?.select('settings') })
      expect(onSection).toHaveBeenCalledWith('settings')
    } finally {
      Object.defineProperty(globalThis, 'ResizeObserver', { value: originalResize, configurable: true })
    }
  })

  it('resizes the desktop sidebar through pointer dragging and keyboard shortcuts', () => {
    const onResize = vi.fn<(width: number) => void>()
    const rafCallbacks: FrameRequestCallback[] = []
    const cancelRaf = vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation(() => {})
    vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
      rafCallbacks.push(callback)
      return rafCallbacks.length
    })
    const view = render(
      <MyPluginsWorkspace
        loading={false} hidden={false} compact={false} groups={groups} selected="a"
        onSelect={vi.fn()} sidebarWidth={240} onResizeSidebar={onResize} t={t}
      />,
    )
    const handle = screen.getByRole('separator', { name: en.mineResizeSidebar })
    expect(handle.getAttribute('aria-valuemin')).toBe('228')
    expect(handle.getAttribute('aria-valuemax')).toBe('320')
    expect(handle.getAttribute('aria-valuenow')).toBe('240')

    let capturedId: number | null = null
    handle.setPointerCapture = vi.fn((id: number) => { capturedId = id })
    handle.hasPointerCapture = vi.fn((id: number) => capturedId === id)
    handle.releasePointerCapture = vi.fn(() => { capturedId = null })

    // Keyboard resizing adjusts by step or jumps to min/max and ignores unrelated keys.
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    fireEvent.keyDown(handle, { key: 'Home' })
    fireEvent.keyDown(handle, { key: 'End' })
    fireEvent.keyDown(handle, { key: 'Escape' })
    expect(onResize.mock.calls.map(call => call[0])).toEqual([256, 224, 228, 320])
    onResize.mockClear()

    // Non-primary pointer presses and unmatched pointer events are ignored.
    fireEvent.pointerDown(handle, { button: 2, pointerId: 1, clientX: 240 })
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 260 })
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 260 })
    fireEvent.pointerCancel(handle, { pointerId: 1 })
    expect(onResize).not.toHaveBeenCalled()

    // Drag uses the measured shell width when available, coalesces moves via rAF, and commits on pointer up.
    const shell = handle.parentElement as HTMLDivElement
    const rectSpy = vi.spyOn(shell, 'getBoundingClientRect').mockReturnValue({
      width: 250, height: 600, top: 0, left: 0, right: 250, bottom: 600, x: 0, y: 0, toJSON: () => ({}),
    })
    fireEvent.pointerDown(handle, { button: 0, pointerId: 3, clientX: 250 })
    expect(handle.getAttribute('data-dragging')).toBe('true')
    // Duplicate pointer down while active and events from another pointer are ignored.
    fireEvent.pointerDown(handle, { button: 0, pointerId: 4, clientX: 250 })
    fireEvent.pointerMove(handle, { pointerId: 4, clientX: 300 })
    fireEvent.pointerMove(handle, { pointerId: 3, clientX: 270 })
    fireEvent.pointerMove(handle, { pointerId: 3, clientX: 290 })
    expect(rafCallbacks).toHaveLength(1)
    act(() => { rafCallbacks.shift()!(16) })
    expect(onResize).toHaveBeenCalledWith(290)
    fireEvent.pointerUp(handle, { pointerId: 3, clientX: 305 })
    expect(onResize).toHaveBeenLastCalledWith(305)
    expect(handle.getAttribute('data-dragging')).toBeNull()

    // Fallback width (when measured width is 0), pointerup without movement, and unmount while dragging with pending rAF.
    rectSpy.mockReturnValue({ width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) })
    onResize.mockClear()
    fireEvent.pointerDown(handle, { button: 0, pointerId: 5, clientX: 240 })
    fireEvent.pointerUp(handle, { pointerId: 5, clientX: 240 })
    expect(onResize).not.toHaveBeenCalled()

    fireEvent.pointerDown(handle, { button: 0, pointerId: 6, clientX: 240 })
    fireEvent.pointerMove(handle, { pointerId: 6, clientX: 280 })
    handle.hasPointerCapture = vi.fn(() => false)
    fireEvent.pointerCancel(handle, { pointerId: 6 })
    expect(cancelRaf).toHaveBeenCalled()
    expect(handle.getAttribute('data-dragging')).toBeNull()

    view.unmount()
  })
})
