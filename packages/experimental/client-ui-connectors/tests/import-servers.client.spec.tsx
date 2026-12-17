// @vitest-environment jsdom
/**
 * The import dialog lists the servers found in other tools' configuration files by name, one tool at a time, takes
 * the picks, asks about the local commands among them in a second dialog, and shows the outcomes of an import that
 * did not write every pick; the import action opens it.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { CustomServersState } from '../src/client/custom-servers-store.ts'
import type { ImportPreview, ImportState, OpenImportState } from '../src/client/import-store.ts'
import { ImportServersOverlay, type ImportServersOverlayProps } from '../src/client/ImportServersAction.tsx'
import { ImportServersDialog } from '../src/client/ImportServersDialog.tsx'
import { en, type ConnectorsLocaleKey } from '../src/client/locales.ts'
import css from '../src/client/ImportServers.module.css'
import type { ImportBlock, ImportItem, ImportResult, ImportSource } from '../src/types.ts'

afterEach(cleanup)

/** The behavior of the last scroll that `scrollTo` made. */
let scrolledAs: ScrollBehavior | undefined
// jsdom has no `scrollTo` on an element; this one moves `scrollLeft`, which `layOut` measures.
Object.defineProperty(Element.prototype, 'scrollTo', {
  value(this: Element, to: ScrollToOptions): void {
    scrolledAs = to.behavior
    this.scrollLeft = to.left as number
  },
})

const t = ((key: ConnectorsLocaleKey, params?: Record<string, string>): string =>
  Object.entries(params ?? {}).reduce<string>((text, [name, value]) => text.replaceAll(`{${name}}`, value), en[key])) as ImportServersOverlayProps['t']

const CODEX_PATH = '/home/u/.codex/config.toml'
const CLAUDE_PATH = '/home/u/.claude.json'

const remote = (name: string, change: Partial<ImportItem> = {}): ImportItem =>
  ({ id: `id:${name}`, digest: `digest:${name}`, name, disabled: false, ...change })
const local = (name: string, change: Partial<ImportItem> = {}): ImportItem => remote(name, { command: `npx ${name}`, ...change })
const blocked = (name: string, block: ImportBlock, change: Partial<ImportItem> = {}): ImportItem =>
  remote(name, { blocked: block, ...change })
const codex = (...servers: ImportItem[]): ImportSource => ({ kind: 'codex', path: CODEX_PATH, state: 'read', servers, held: 0 })
const claude = (...servers: ImportItem[]): ImportSource => ({ kind: 'claude-code', path: CLAUDE_PATH, state: 'read', servers, held: 0 })
/** A file whose list is empty because the tab's servers already hold each of its `held` servers. */
const heldIn = (kind: ImportSource['kind'], held: number): ImportSource =>
  ({ kind, path: kind === 'codex' ? CODEX_PATH : CLAUDE_PATH, state: 'read', servers: [], held })
const preview = (sources: readonly ImportSource[], change: Partial<ImportPreview> = {}): ImportPreview =>
  ({ phase: 'preview', scan: 1, sources, stale: false, importing: false, failure: undefined, ...change })
const pickOf = (name: string): { id: string; digest: string } => ({ id: `id:${name}`, digest: `digest:${name}` })

function renderDialog(state: OpenImportState) {
  const onRetry = vi.fn(), onImport = vi.fn(), onClose = vi.fn()
  const element = (next: OpenImportState) =>
    <ImportServersDialog state={next} t={t} onRetry={onRetry} onImport={onImport} onClose={onClose} />
  const view = render(element(state))
  return { onRetry, onImport, onClose, show: (next: OpenImportState): void => { view.rerender(element(next)) } }
}

const CODEX = en['import.source.codex']
const CLAUDE = en['import.source.claude-code']
const KIMI = en['import.source.kimi-code']
const ZCODE = en['import.source.zcode']
const ANTIGRAVITY = en['import.source.antigravity']

/** The five files of a scan, the first with a server. */
const fiveSources = (): ImportSource[] => [
  codex(remote('docs')), claude(),
  { kind: 'kimi-code', path: '/home/u/.kimi-code/mcp.json', state: 'read', servers: [local('notes')], held: 0 },
  { kind: 'zcode', path: '/home/u/.zcode/cli/config.json', state: 'read', servers: [remote('maps')], held: 0 },
  { kind: 'antigravity', path: '/home/u/.gemini/config/mcp_config.json', state: 'read', servers: [remote('search')], held: 0 },
]

/** The width a browser gives each source button. */
const BUTTON_WIDTHS: Readonly<Record<string, number>> = { [CODEX]: 65, [CLAUDE]: 105, [KIMI]: 88, [ZCODE]: 66, [ANTIGRAVITY]: 93 }

/**
 * Lay the source buttons out as a browser does, since jsdom lays out nothing: on one line after the track's 4 pixel
 * padding, 2 pixels apart, in a track of the given width that scrolls no further than its content.
 * @returns the track's width, which a test changes.
 */
function layOut(width: number): { width: number } {
  const room = { width }
  let scrolled = 0
  const widthOf = (element: Element): number => BUTTON_WIDTHS[element.textContent] ?? 0
  const isTrack = (element: Element): boolean => element.classList.contains(css.track as string)
  const content = 4 + Object.values(BUTTON_WIDTHS).reduce((sum, each) => sum + each + 2, -2) + 4
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return widthOf(this) })
  vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
    let left = 4
    for (let before = this.previousElementSibling; before !== null; before = before.previousElementSibling) {
      if (before instanceof HTMLButtonElement) left += widthOf(before) + 2
    }
    return left
  })
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) { return isTrack(this) ? room.width : 0 })
  vi.spyOn(Element.prototype, 'scrollLeft', 'get').mockImplementation(function (this: Element) { return isTrack(this) ? scrolled : 0 })
  vi.spyOn(Element.prototype, 'scrollLeft', 'set').mockImplementation(function (this: Element, to: number) {
    if (isTrack(this)) scrolled = Math.max(0, Math.min(to, content - room.width))
  })
  onTestFinished(() => { vi.restoreAllMocks() })
  return room
}

/**
 * Stand in for the browser's `ResizeObserver`, which jsdom lacks.
 * @returns the observers that the renders create, each with what it observes and the call that reports a changed width.
 */
function watchWidths(): { resized: () => void; observed: Element[] }[] {
  const observers: { resized: () => void; observed: Element[] }[] = []
  vi.stubGlobal('ResizeObserver', class {
    private readonly observed: Element[] = []
    constructor(callback: () => void) { observers.push({ resized: callback, observed: this.observed }) }
    observe(element: Element): void { this.observed.push(element) }
    disconnect(): void { this.observed.length = 0 }
  })
  onTestFinished(() => { vi.unstubAllGlobals() })
  return observers
}

/** Move focus to a button as the Tab key does. jsdom matches `:focus-visible` on no element, so the button answers. */
function tabTo(button: HTMLElement): void {
  const matches = button.matches.bind(button)
  vi.spyOn(button, 'matches').mockImplementation(selector => selector === ':focus-visible' || matches(selector))
  act(() => { button.focus() })
}
const BLOCKED = en['import.tag.blocked']
const project = (folder: string): string => t('import.project', { project: folder })

const dialog = (): HTMLElement => screen.getByRole('dialog', { name: en['import.action'] })
/** The row of buttons that choose the list that shows. */
const toolButtons = (): HTMLElement => within(dialog()).getByRole('group', { name: en['import.sources'] })
const toolButton = (tool: string): HTMLElement => within(toolButtons()).getByRole('button', { name: tool })
/** The tool whose list shows. */
const shown = (): string => within(toolButtons()).getByRole('button', { pressed: true }).textContent
/** The track that holds the source buttons on one line. */
const track = (): HTMLElement => toolButtons().firstElementChild as HTMLElement
/** Where the thumb lies in the track, and whether it slides there. */
function thumb(): { left: string; width: string; slides: boolean } {
  const mark = track().querySelector('span[aria-hidden="true"]') as HTMLElement
  return {
    left: mark.style.getPropertyValue('--dsh-thumb-left'), width: mark.style.getPropertyValue('--dsh-thumb-width'),
    slides: mark.classList.contains(css.slides as string),
  }
}
/** The edges of the track that fade. */
const faded = (): string[] => [['start', css.cutStart], ['end', css.cutEnd]].flatMap(([edge, name]) =>
  track().classList.contains(name as string) ? [edge as string] : [])
/** The list that shows, which its tool's button names. */
const panel = (): HTMLElement => within(dialog()).getByRole('group', { name: shown() })
/** Every list of the dialog, in the scan's order, with those that do not show. */
const panels = (): HTMLElement[] => within(dialog()).getAllByRole('group', { hidden: true }).filter(group => group !== toolButtons())
/** The names in the list that shows, in its order. */
const names = (): (string | null)[] => within(panel()).getAllByRole('checkbox').map(box => box.closest('label')?.textContent ?? null)
const pick = (name: string): HTMLElement => within(panel()).getByRole('checkbox', { name })
const row = (name: string): HTMLElement => pick(name).closest('li') as HTMLElement
const button = (name: string): HTMLElement => within(dialog()).getByRole('button', { name })
/** The Import button, which the number of picks in every list describes. */
const importButton = (count: number): HTMLElement =>
  within(dialog()).getByRole('button', { name: en['import.confirm'], description: t('import.picked', { count: String(count) }) })
/** The second dialog, which asks about the picked local commands. */
const question = (title: 'stdio.title' | 'import.riskTitle'): HTMLElement => screen.getByRole('dialog', { name: en[title] })
const asked = (title: 'stdio.title' | 'import.riskTitle'): boolean => screen.queryByRole('dialog', { name: en[title] }) !== null
/** The tags beside the server's name, each as its tone and text. */
const tags = (name: string): (string | null)[][] =>
  Array.from(row(name).querySelectorAll('[data-tone]'), tag => [tag.getAttribute('data-tone'), tag.textContent])

/** What a press on the tag shows as the tag's description; a second press withdraws it. */
function hint(name: string, tag: string): string | null {
  const anchor = within(row(name)).getByRole('button', { name: tag })
  fireEvent.click(anchor)
  const bubble = screen.getByRole('tooltip')
  expect(anchor.getAttribute('aria-describedby')).toBe(bubble.id)
  const text = bubble.textContent
  fireEvent.click(anchor)
  expect(screen.queryByRole('tooltip')).toBeNull()
  return text
}

describe('ImportServersDialog', () => {
  it('says that it reads the configuration files, and closes from Cancel', () => {
    const { onClose } = renderDialog({ phase: 'scanning' })
    const status = within(dialog()).getByRole('status')
    expect(status.textContent).toBe(en['import.scanning'])
    expect(status.querySelector('[data-state="ongoing"]')).not.toBeNull()
    expect(within(dialog()).queryByRole('checkbox')).toBeNull()
    expect(within(dialog()).queryByRole('group', { name: en['import.sources'] })).toBeNull()
    expect(within(dialog()).queryByText(en['import.intro'])).toBeNull()
    fireEvent.click(button(en['form.cancel']))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('reports a scan the Host refused with a retry', () => {
    const { onRetry, onClose } = renderDialog({ phase: 'failed', message: 'The profile is read-only.', stale: false })
    const alert = within(dialog()).getByRole('alert')
    expect(alert.textContent).toContain(t('import.scanFailed', { message: 'The profile is read-only.' }))
    fireEvent.click(within(alert).getByRole('button', { name: en.retry }))
    expect(onRetry).toHaveBeenCalledOnce()
    // The card's close button and the footer's.
    for (const close of within(dialog()).getAllByRole('button', { name: en.close })) fireEvent.click(close)
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('lists the servers of one tool at a time, by name alone, with those of a Claude Code project under the project\'s folder', () => {
    renderDialog(preview([
      codex(remote('docs'), local('files')),
      claude(
        remote('wiki'), remote('site', { project: '/work/site' }), local('build', { project: '/work/site' }),
        remote('api', { project: 'C:\\work\\api' }), remote('root', { project: '/' }),
      ),
    ]))
    expect(within(dialog()).getByText(en['import.intro'])).toBeTruthy()
    expect(within(toolButtons()).getAllByRole('button').map(item => item.textContent)).toEqual([CODEX, CLAUDE])
    expect(shown()).toBe(CODEX)
    expect(toolButton(CODEX).getAttribute('aria-controls')).toBe(panel().id)
    // Neither a URL nor a command shows.
    expect(panel().textContent).toBe('docsfiles')
    expect(within(panel()).queryByRole('heading')).toBeNull()
    // The list that does not show stays mounted, hidden and inert, so the dialog keeps one height.
    const [first, second] = panels()
    expect(first).toBe(panel())
    expect([second?.getAttribute('aria-hidden'), second?.hasAttribute('inert')]).toEqual(['true', true])
    expect([first?.getAttribute('aria-hidden'), first?.hasAttribute('inert')]).toEqual([null, false])

    fireEvent.click(toolButton(CLAUDE))
    expect(shown()).toBe(CLAUDE)
    expect(panel()).toBe(second)
    expect(toolButton(CLAUDE).getAttribute('aria-controls')).toBe(panel().id)
    expect(names()).toEqual(['wiki', 'site', 'build', 'api', 'root'])
    expect(within(panel()).getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)).toEqual([
      project('site'), project('api'), project('/'),
    ])
    const site = within(panel()).getByRole('region', { name: project('site') })
    expect(within(site).getAllByRole('checkbox').map(box => box.closest('label')?.textContent)).toEqual(['site', 'build'])
    expect(panel().textContent).toBe(`wiki${project('site')}sitebuild${project('api')}api${project('/')}root`)
  })

  it('shows a button for every file of the scan, in the scan\'s order, with its tool\'s name', () => {
    renderDialog(preview([
      codex(), claude(),
      { kind: 'kimi-code', path: '/home/u/.kimi-code/mcp.json', state: 'read', servers: [local('notes')], held: 0 },
      { kind: 'zcode', path: '/home/u/.zcode/cli/config.json', state: 'read', servers: [remote('maps')], held: 0 },
      { kind: 'antigravity', path: '/home/u/.gemini/config/mcp_config.json', state: 'read', servers: [remote('search')], held: 0 },
    ]))
    expect(within(toolButtons()).getAllByRole('button').map(item => item.textContent)).toEqual([CODEX, CLAUDE, KIMI, ZCODE, ANTIGRAVITY])
    // The dialog opens on the first file that holds a server.
    expect(shown()).toBe(KIMI)
    expect(names()).toEqual(['notes'])
    fireEvent.click(toolButton(ZCODE))
    expect(names()).toEqual(['maps'])
    fireEvent.click(toolButton(ANTIGRAVITY))
    expect(names()).toEqual(['search'])
    expect(panels()).toHaveLength(5)
  })

  it('lays the thumb under the pressed button when it opens, and slides it to the button a press chooses', () => {
    layOut(500)
    renderDialog(preview(fiveSources()))
    // The buttons take 433 of the track's 500 pixels, so no edge fades.
    expect(thumb()).toEqual({ left: '4px', width: '65px', slides: false })
    expect(faded()).toEqual([])
    fireEvent.click(toolButton(KIMI))
    expect(thumb()).toEqual({ left: '178px', width: '88px', slides: true })
    expect(track().scrollLeft).toBe(0)
    expect(faded()).toEqual([])
  })

  it('keeps the buttons on one line in a track too narrow for them, fades an edge past which a button lies, and brings the pressed button to the middle', () => {
    layOut(294)
    renderDialog(preview(fiveSources()))
    // The first button is pressed: the track rests at its start, and the buttons that do not fit lie past its end.
    expect([track().scrollLeft, faded()]).toEqual([0, ['end']])
    fireEvent.click(toolButton(KIMI))
    expect([track().scrollLeft, faded()]).toEqual([75, ['start', 'end']])
    fireEvent.click(toolButton(ANTIGRAVITY))
    expect(thumb()).toEqual({ left: '336px', width: '93px', slides: true })
    expect([track().scrollLeft, faded()]).toEqual([139, ['start']])
    // A scroll by hand changes the edges that fade, and leaves the thumb with its button.
    track().scrollLeft = 2
    fireEvent.scroll(track())
    expect(faded()).toEqual(['end'])
    expect(thumb()).toEqual({ left: '336px', width: '93px', slides: true })
  })

  it('moves the thumb without a slide, and brings the pressed button back to the middle, when a width changes', () => {
    const observers = watchWidths()
    const room = layOut(500)
    const { onClose } = renderDialog(preview(fiveSources()))
    const [observer] = observers.filter(({ observed }) => observed.includes(track()))
    expect(observer?.observed).toEqual([track(), ...within(toolButtons()).getAllByRole('button')])
    fireEvent.click(toolButton(ANTIGRAVITY))
    expect([thumb(), track().scrollLeft, faded()]).toEqual([{ left: '336px', width: '93px', slides: true }, 0, []])

    room.width = 294
    act(() => { observer?.resized() })
    expect([thumb(), track().scrollLeft, faded()]).toEqual([{ left: '336px', width: '93px', slides: false }, 139, ['start']])
    // The dialog stops watching the widths when it closes.
    cleanup()
    expect(observer?.observed).toEqual([])
    expect(onClose).not.toHaveBeenCalled()
  })

  it('brings a button to the middle of a narrow track at once when it takes keyboard focus, and leaves the thumb with the pressed button', () => {
    layOut(294)
    renderDialog(preview(fiveSources()))
    // A pointer focuses the button it presses before the click: the track stays until the press.
    act(() => { toolButton(ANTIGRAVITY).focus() })
    expect([track().scrollLeft, scrolledAs]).toEqual([0, 'auto'])
    tabTo(toolButton(KIMI))
    expect([shown(), thumb(), track().scrollLeft, scrolledAs]).toEqual([CODEX, { left: '4px', width: '65px', slides: false }, 75, 'instant'])
    // A press scrolls as the stylesheet says, which is a smooth scroll where motion is not reduced.
    fireEvent.click(toolButton(KIMI))
    expect([shown(), track().scrollLeft, scrolledAs]).toEqual([KIMI, 75, 'auto'])
  })

  it('keeps the button that shows keyboard focus in the middle, and the thumb with the pressed button, when a width changes', () => {
    const observers = watchWidths()
    const room = layOut(500)
    renderDialog(preview(fiveSources()))
    const [observer] = observers.filter(({ observed }) => observed.includes(track()))
    tabTo(toolButton(ANTIGRAVITY))
    expect(track().scrollLeft).toBe(0)

    room.width = 294
    act(() => { observer?.resized() })
    expect([shown(), thumb(), track().scrollLeft]).toEqual([CODEX, { left: '4px', width: '65px', slides: false }, 139])
  })

  it('opens on the first file that holds a server, and says in a list\'s place why its file lists none', () => {
    const unread = (state: object): ImportSource => ({ kind: 'codex', path: CODEX_PATH, ...state } as ImportSource)
    const { show } = renderDialog(preview([unread({ state: 'missing' }), claude(remote('wiki'))]))
    expect(shown()).toBe(CLAUDE)
    expect(names()).toEqual(['wiki'])

    fireEvent.click(toolButton(CODEX))
    expect(panel().textContent).toBe(t('import.file.missing', { path: CODEX_PATH }))
    // The chosen tool stays through a list that is read again.
    show(preview([unread({ state: 'unreadable', reason: 'access' }), claude(remote('wiki'))], { scan: 2 }))
    expect(shown()).toBe(CODEX)
    expect(panel().textContent).toBe(t('import.file.access', { path: CODEX_PATH }))
    show(preview([unread({ state: 'unreadable', reason: 'syntax' }), claude(remote('wiki'))], { scan: 3 }))
    expect(panel().textContent).toBe(t('import.file.syntax', { path: CODEX_PATH }))
    show(preview([codex(), claude(remote('wiki'))], { scan: 4 }))
    expect(panel().textContent).toBe(en['import.file.empty'])
    expect(importButton(1)).toHaveProperty('disabled', false)
  })

  it('opens on the first file while neither file holds a server, and only closes', () => {
    const { onImport, onClose } = renderDialog(preview([codex(), { kind: 'claude-code', path: CLAUDE_PATH, state: 'missing' }]))
    expect(shown()).toBe(CODEX)
    expect(panel().textContent).toBe(en['import.file.empty'])
    fireEvent.click(toolButton(CLAUDE))
    expect(panel().textContent).toBe(t('import.file.missing', { path: CLAUDE_PATH }))
    expect(within(dialog()).queryByText(en['import.intro'])).toBeNull()
    expect(within(dialog()).queryByRole('button', { name: en['form.cancel'] })).toBeNull()
    // The card's close button and the footer's.
    for (const close of within(dialog()).getAllByRole('button', { name: en.close })) fireEvent.click(close)
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(onImport).not.toHaveBeenCalled()
  })

  it('opens past a file whose servers the tab all holds, says so in its list\'s place, and only closes while no list holds a server', () => {
    const { show, onImport } = renderDialog(preview([heldIn('codex', 2), claude(remote('wiki'))]))
    expect(shown()).toBe(CLAUDE)
    fireEvent.click(toolButton(CODEX))
    expect(panel().textContent).toBe(en['import.file.held'])
    expect(importButton(1)).toHaveProperty('disabled', false)

    show(preview([heldIn('codex', 2), heldIn('claude-code', 1)], { scan: 2 }))
    fireEvent.click(toolButton(CLAUDE))
    expect(panel().textContent).toBe(en['import.file.held'])
    expect(within(dialog()).queryByText(en['import.intro'])).toBeNull()
    expect(within(dialog()).queryByRole('button', { name: en['form.cancel'] })).toBeNull()
    expect(within(dialog()).getAllByRole('button', { name: en.close })).toHaveLength(2)
    expect(onImport).not.toHaveBeenCalled()
  })

  it('shows one button for each file of the scan, in the scan\'s order', () => {
    renderDialog(preview([claude(), codex(remote('docs'))]))
    expect(within(toolButtons()).getAllByRole('button').map(item => item.textContent)).toEqual([CLAUDE, CODEX])
    expect(shown()).toBe(CODEX)
    expect(names()).toEqual(['docs'])
  })

  it('says that there is no server while the scan names no file, and only closes', () => {
    const { onClose } = renderDialog(preview([]))
    expect(within(dialog()).getByText(en['import.file.empty'])).toBeTruthy()
    expect(within(dialog()).queryByRole('group', { name: en['import.sources'] })).toBeNull()
    expect(within(dialog()).queryByText(en['import.intro'])).toBeNull()
    expect(within(dialog()).queryByRole('button', { name: en['form.cancel'] })).toBeNull()
    fireEvent.click(within(dialog()).getAllByRole('button', { name: en.close }).at(-1) as HTMLElement)
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('starts with each importable server picked, except one of a project, one switched off in its source, and a later one of a taken name', () => {
    const { onImport } = renderDialog(preview([
      codex(remote('docs'), remote('off', { disabled: true }), blocked('node_repl', { kind: 'app-entry' })),
      claude(remote('Docs', { id: 'id:claude-docs' }), remote('wiki'), remote('site', { project: '/work/site' })),
    ]))
    expect(within(panel()).getAllByRole('checkbox').map(box => [box.closest('label')?.textContent, (box as HTMLInputElement).checked]))
      .toEqual([['docs', true], ['off', false], ['node_repl', false]])
    expect(pick('node_repl')).toHaveProperty('disabled', true)
    expect(pick('off')).toHaveProperty('disabled', false)
    fireEvent.click(toolButton(CLAUDE))
    expect(pick('Docs')).toHaveProperty('checked', false)
    expect(pick('wiki')).toHaveProperty('checked', true)
    expect(pick('site')).toHaveProperty('checked', false)
    // The button counts the picks of both lists.
    fireEvent.click(importButton(2))
    expect(onImport).toHaveBeenCalledExactlyOnceWith([pickOf('docs'), pickOf('wiki')])
  })

  it('takes one pick among the servers of one name, in whichever list they are, and imports the picks in the lists\' order', () => {
    const { onImport } = renderDialog(preview([
      codex(remote('docs'), remote('search')),
      claude(remote('Docs', { id: 'id:claude-docs', digest: 'digest:claude-docs' }), remote('wiki')),
    ]))
    fireEvent.click(toolButton(CLAUDE))
    fireEvent.click(pick('Docs'))
    expect(pick('Docs')).toHaveProperty('checked', true)
    fireEvent.click(toolButton(CODEX))
    expect(pick('docs')).toHaveProperty('checked', false)
    expect(pick('search')).toHaveProperty('checked', true)
    fireEvent.click(pick('search'))
    fireEvent.click(importButton(2))
    expect(onImport).toHaveBeenCalledExactlyOnceWith([{ id: 'id:claude-docs', digest: 'digest:claude-docs' }, pickOf('wiki')])

    fireEvent.click(pick('docs'))
    fireEvent.click(toolButton(CLAUDE))
    expect(pick('Docs')).toHaveProperty('checked', false)
  })

  it('imports nothing while no server is picked', () => {
    const { onImport } = renderDialog(preview([codex(remote('docs'))]))
    fireEvent.click(pick('docs'))
    expect(importButton(0)).toHaveProperty('disabled', true)
    fireEvent.click(importButton(0))
    expect(onImport).not.toHaveBeenCalled()
  })

  it('tags a server that its source has switched off or that shares its name, and explains a tag that is pressed', () => {
    renderDialog(preview([
      codex(remote('docs'), remote('off', { disabled: true }), remote('DOCS', { id: 'id:docs-2', disabled: true })),
    ]))
    expect(tags('docs')).toEqual([['neutral', en['import.tag.sameName']]])
    expect(tags('off')).toEqual([['neutral', en['import.tag.disabled']]])
    expect(tags('DOCS')).toEqual([['neutral', en['import.tag.disabled']], ['neutral', en['import.tag.sameName']]])
    expect(hint('off', en['import.tag.disabled'])).toBe(en['import.disabled'])
    expect(hint('docs', en['import.tag.sameName'])).toBe(en['import.sameName'])
  })

  it('shows no tag beside a server that is imported as its source holds it', () => {
    renderDialog(preview([codex(remote('docs'), local('files'))]))
    expect(tags('docs')).toEqual([])
    expect(within(panel()).queryByRole('button')).toBeNull()
  })

  it.each<[string, ImportBlock, string, string?]>([
    ['an entry of the Codex application', { kind: 'app-entry' }, en['import.blocked.app-entry']],
    ['an expression', { kind: 'template' }, en['import.blocked.template']],
    ['a project directory that is gone', { kind: 'directory' }, en['import.blocked.directory']],
    ['another transport', { kind: 'transport', detail: 'sse' }, t('import.blocked.transport', { detail: 'sse' })],
    ['another environment', { kind: 'environment', detail: 'devbox' }, t('import.blocked.environment', { detail: 'devbox' })],
    ['a field the import cannot read', { kind: 'entry', detail: 'args' }, t('import.blocked.entry', { detail: 'args' })],
    ['a taken name', { kind: 'name-taken', detail: 'Docs' }, t('import.blocked.name-taken', { detail: 'Docs' }), en['import.tag.nameTaken']],
    [
      'values the server form refuses', { kind: 'draft', problems: ['name-invalid', 'url-invalid'] },
      [en['import.blocked.draft'], en['problem.name-invalid'], en['problem.url-invalid']].join('\n'),
    ],
  ])('lists a server with %s without a pick, tagged with the reason', (_case, block, reason, tag = BLOCKED) => {
    // A server that cannot be imported takes no other tag.
    const { onImport } = renderDialog(preview([codex(remote('docs'), blocked('feed', block, { disabled: true }))]))
    expect(names()).toEqual(['docs', 'feed'])
    expect(pick('feed')).toHaveProperty('checked', false)
    expect(pick('feed')).toHaveProperty('disabled', true)
    expect(tags('feed')).toEqual([['neutral', tag]])
    expect(hint('feed', tag)).toBe(reason)
    fireEvent.click(importButton(1))
    expect(onImport).toHaveBeenCalledExactlyOnceWith([pickOf('docs')])
  })

  it('lists the servers of a file none of which can be imported, and only closes', () => {
    const { onClose } = renderDialog(preview([
      codex(blocked('node_repl', { kind: 'app-entry' }), blocked('feed', { kind: 'transport', detail: 'ws' })),
      { kind: 'claude-code', path: CLAUDE_PATH, state: 'missing' },
    ]))
    expect(names()).toEqual(['node_repl', 'feed'])
    expect(within(dialog()).queryByText(en['import.intro'])).toBeNull()
    expect(within(dialog()).queryByRole('button', { name: en['form.cancel'] })).toBeNull()
    fireEvent.click(within(dialog()).getAllByRole('button', { name: en.close }).at(-1) as HTMLElement)
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('says that the list was read again, and that the Host refused an import', () => {
    const sources = [codex(remote('docs'))]
    const { show } = renderDialog(preview(sources, { stale: true }))
    expect(within(dialog()).getAllByRole('alert').map(alert => alert.textContent)).toEqual([en['import.stale']])
    show(preview(sources, { failure: 'The configuration file changed.' }))
    expect(within(dialog()).getAllByRole('alert').map(alert => alert.textContent)).toEqual([
      t('import.refused', { message: 'The configuration file changed.' }),
    ])
    show(preview(sources))
    expect(within(dialog()).queryByRole('alert')).toBeNull()
  })

  it('asks about a picked local command in a second dialog, and imports once the risk is acknowledged', () => {
    const { onImport, onClose } = renderDialog(preview([codex(remote('docs'), local('files'))]))
    expect(asked('stdio.title')).toBe(false)
    importButton(2).focus()
    fireEvent.click(importButton(2))
    expect(onImport).not.toHaveBeenCalled()
    const second = question('stdio.title')
    expect(within(second).getByText(t('import.risk', { commands: 'npx files' }))).toBeTruthy()
    const acknowledgement = within(second).getByRole('checkbox', { name: en['stdio.acknowledge'] })
    expect(acknowledgement).toHaveProperty('checked', false)
    expect(document.activeElement).toBe(acknowledgement)
    const confirm = within(second).getByRole('button', { name: en['import.confirm'] })
    expect(confirm).toHaveProperty('disabled', true)
    fireEvent.click(confirm)
    expect(onImport).not.toHaveBeenCalled()

    fireEvent.click(acknowledgement)
    expect(acknowledgement).toHaveProperty('checked', true)
    expect(confirm).toHaveProperty('disabled', false)
    fireEvent.click(confirm)
    expect(onImport).toHaveBeenCalledExactlyOnceWith([pickOf('docs'), pickOf('files')])
    expect(asked('stdio.title')).toBe(false)
    // Focus returns to the button that asked.
    expect(document.activeElement).toBe(importButton(2))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('names the picked local commands of both lists in the second dialog, which closes alone and leaves the picks', () => {
    const sources = [codex(remote('docs'), local('files')), claude(local('tools'))]
    const { onImport, onClose, show } = renderDialog(preview(sources))
    ;(document.activeElement as HTMLElement).blur()
    fireEvent.click(importButton(3))
    const second = question('import.riskTitle')
    expect(within(second).getByText(t('import.risk', { commands: `npx files${en['import.riskSeparator']}npx tools` }))).toBeTruthy()
    fireEvent.click(within(second).getByRole('checkbox', { name: en['import.acknowledge'] }))
    fireEvent.click(within(second).getByRole('button', { name: en['form.cancel'] }))
    expect(asked('import.riskTitle')).toBe(false)
    expect(onImport).not.toHaveBeenCalled()
    expect(pick('files')).toHaveProperty('checked', true)
    // Without a control to return to, focus goes to the import dialog.
    expect(document.activeElement).toBe(dialog())

    // The question starts again without the acknowledgement.
    fireEvent.click(importButton(3))
    expect(within(question('import.riskTitle')).getByRole('checkbox', { name: en['import.acknowledge'] })).toHaveProperty('checked', false)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(asked('import.riskTitle')).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
    expect(pick('files')).toHaveProperty('checked', true)

    // One command is left, and the question names it alone.
    fireEvent.click(toolButton(CLAUDE))
    fireEvent.click(pick('tools'))
    fireEvent.click(importButton(2))
    expect(within(question('stdio.title')).getByText(t('import.risk', { commands: 'npx files' }))).toBeTruthy()
    // A list read later closes the question.
    show(preview(sources, { scan: 2, stale: true }))
    expect(asked('stdio.title')).toBe(false)
    expect(asked('import.riskTitle')).toBe(false)
    expect(pick('tools')).toHaveProperty('checked', true)
    expect(onImport).not.toHaveBeenCalled()
  })

  it('keeps the picks and the shown list through an import, and starts from the picks of a list read later', () => {
    const sources = [codex(remote('docs'), remote('search'), remote('wiki')), claude(remote('notes'))]
    const { show } = renderDialog(preview(sources))
    fireEvent.click(pick('search'))

    show(preview(sources, { importing: true }))
    expect(pick('search')).toHaveProperty('checked', false)
    for (const box of within(dialog()).getAllByRole('checkbox')) expect(box).toHaveProperty('disabled', true)
    for (const item of within(toolButtons()).getAllByRole('button')) expect(item).toHaveProperty('disabled', true)
    expect(shown()).toBe(CODEX)
    expect(button(en['form.cancel'])).toHaveProperty('disabled', true)
    const running = button(en['import.importing'])
    expect(running).toHaveProperty('disabled', true)
    expect(running.getAttribute('aria-busy')).toBe('true')
    expect(running.querySelector('[data-state="ongoing"]')).not.toBeNull()

    show(preview(sources, { failure: 'The configuration file changed.' }))
    expect(pick('search')).toHaveProperty('checked', false)
    expect(toolButton(CLAUDE)).toHaveProperty('disabled', false)
    expect(importButton(3).getAttribute('aria-busy')).toBe('false')
    expect(importButton(3)).toHaveProperty('disabled', false)

    show(preview(sources, { scan: 2, stale: true }))
    expect(pick('search')).toHaveProperty('checked', true)
    expect(importButton(4)).toHaveProperty('disabled', false)
  })

  it('shows what became of each picked server once an import did not write every pick', () => {
    const sources = [
      codex(remote('docs'), remote('unpicked')),
      claude(local('files'), remote('wiki', { project: '/work/site' })),
    ]
    const results: readonly ImportResult[] = [
      { id: 'id:files', status: 'skipped' }, { id: 'id:docs', status: 'imported' },
      { id: 'id:wiki', status: 'failed', message: 'The profile patch is read-only.' },
    ]
    const { onClose } = renderDialog({ phase: 'done', sources, results })
    expect(within(dialog()).queryByRole('checkbox')).toBeNull()
    expect(within(dialog()).queryByRole('group', { name: en['import.sources'] })).toBeNull()
    expect(within(dialog()).queryByText(en['import.intro'])).toBeNull()
    expect(within(dialog()).getAllByRole('listitem').map(line => [line.querySelector('[data-state]')?.getAttribute('data-state'), line.textContent])).toEqual([
      ['done', `docs${en['import.outcome.imported']}`],
      ['idle', `files${en['import.outcome.skipped']}`],
      ['error', `wiki${t('import.outcome.failed', { message: 'The profile patch is read-only.' })}`],
    ])
    fireEvent.click(button(en['import.done']))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('moves focus to Done, which the outcomes describe, once the results take the place of the focused Import button', () => {
    const sources = [codex(remote('docs'), remote('search'))]
    const { show } = renderDialog(preview(sources))
    importButton(2).focus()
    show(preview(sources, { importing: true }))
    show({ phase: 'done', sources, results: [{ id: 'id:docs', status: 'imported' }, { id: 'id:search', status: 'skipped' }] })
    const done = button(en['import.done'])
    expect(document.activeElement).toBe(done)
    expect(document.getElementById(done.getAttribute('aria-describedby') ?? '')?.textContent)
      .toBe(`docs${en['import.outcome.imported']}search${en['import.outcome.skipped']}`)
  })

  it('moves focus that rests on the dialog itself to Done once the results show', () => {
    const sources = [codex(remote('docs'))]
    const { show } = renderDialog(preview(sources))
    dialog().focus()
    show(preview(sources, { importing: true }))
    expect(document.activeElement).toBe(dialog())
    show({ phase: 'done', sources, results: [{ id: 'id:docs', status: 'skipped' }] })
    expect(document.activeElement).toBe(button(en['import.done']))
  })

  it('moves focus to the dialog once a phase removes the focused control, and leaves focus that stays on a control in the dialog', () => {
    const sources = [codex(remote('docs'))]
    const { show } = renderDialog({ phase: 'failed', message: 'The profile is read-only.', stale: false })
    button(en.retry).focus()
    show({ phase: 'scanning' })
    expect(document.activeElement).toBe(dialog())
    show(preview(sources))
    expect(document.activeElement).toBe(dialog())

    const [cardClose] = within(dialog()).getAllByRole('button', { name: en.close })
    cardClose?.focus()
    show({ phase: 'done', sources, results: [{ id: 'id:docs', status: 'skipped' }] })
    expect(document.activeElement).toBe(cardClose)
  })
})

const READY: CustomServersState = { status: 'ready', revision: 'r1', servers: [], saving: false, failure: undefined, probes: {}, pendingEnable: null }

function renderOverlay(status: CustomServersState['status'], phase: ImportState = { phase: 'closed' }) {
  const customServers = createSnapshotStore<CustomServersState>({ ...READY, status })
  const imports = createSnapshotStore<ImportState>(phase)
  const actions = { openImport: vi.fn(), retryScan: vi.fn(), importPicked: vi.fn(), closeImport: vi.fn() }
  const props = {
    t, ...actions, useCustomServers: bindSnapshotSelector(customServers), useImports: bindSnapshotSelector(imports),
  } as ImportServersOverlayProps
  const view = render(<ImportServersOverlay {...props} />)
  return {
    actions, view,
    setStatus: (next: CustomServersState['status']): void => { act(() => { customServers.set({ ...READY, status: next }) }) },
    show: (next: ImportState): void => { act(() => { imports.set(next) }) },
  }
}

describe('ImportServersOverlay', () => {
  it('shows the import dialog while open, before the servers are read as well, and hides it when closed', () => {
    const { actions, show } = renderOverlay('idle')
    expect(screen.queryByRole('dialog')).toBeNull()

    show({ phase: 'failed', message: 'The profile is read-only.', stale: false })
    fireEvent.click(button(en.retry))
    expect(actions.retryScan).toHaveBeenCalledOnce()
    show(preview([codex(remote('docs'))]))
    fireEvent.click(importButton(1))
    expect(actions.importPicked).toHaveBeenCalledExactlyOnceWith([pickOf('docs')])
    fireEvent.click(button(en['form.cancel']))
    expect(actions.closeImport).toHaveBeenCalledOnce()

    show({ phase: 'closed' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows nothing while the profile cannot hold custom servers', () => {
    const { view, setStatus } = renderOverlay('unavailable', { phase: 'scanning' })
    expect(view.container.innerHTML).toBe('')
    expect(screen.queryByRole('dialog')).toBeNull()
    setStatus('ready')
    expect(dialog()).toBeTruthy()
  })
})
