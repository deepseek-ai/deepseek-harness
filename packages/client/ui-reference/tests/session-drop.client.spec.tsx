// @vitest-environment jsdom
/** Session rows dropped on a composer insert Session references through the Session's real draft editor. */
import { cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { ComposerBlockRegistry } from '@deepseek-ai/dsh-client-ui-conversation/src/client/input/blocks.ts'
import { SessionInputShell } from '@deepseek-ai/dsh-client-ui-conversation/src/client/input/facade.ts'
import { createDocumentPortal } from '@deepseek-ai/dsh-client-ui-renderer/src/client/document-portal.tsx'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { en, zh } from '../src/client/locales.ts'
import { registerSessionDrop, trackSessionDrops } from '../src/client/session-drop.ts'
import {
  ComposerDrop, SessionDropZone,
  type ComposerDropInjected, type ComposerDropProps, type SessionDrag, type SessionDropZoneInjected, type SessionDropZoneProps,
} from '../src/client/SessionDrop.tsx'

/** The renderer's portal into this test document, as a mounted Slot receives it. */
const Portal = createDocumentPortal(document)

const MAIN = 'main' as SessionId
const ASIDE = 'aside' as SessionId
const OTHER = 'other' as SessionId
const OTHER_MENTION = '@[Research](dsh-session:Im90aGVyIg)'

afterEach(() => { cleanup() })

/** jsdom lacks DragEvent; attach the transfer a browser would supply. */
function dispatchDrag(type: string, data: Record<string, string> = {}): void {
  const event = new Event(type, { bubbles: true })
  Object.defineProperty(event, 'dataTransfer', { value: { getData: (format: string) => data[format] ?? '' } })
  document.body.dispatchEvent(event)
}

const dragOther = (): void => { dispatchDrag('dragstart', { 'application/x-dsh-session': OTHER }) }

/** A composer card laid out at a viewport rectangle, showing its draft editor editable unless told otherwise. */
function card(rect: { left: number; top: number; width: number; height: number }, editable = true): HTMLElement {
  const element = document.createElement('div')
  element.getBoundingClientRect = () => rect as DOMRect
  const input = document.createElement('div')
  input.setAttribute('data-composer-input', '')
  input.setAttribute('contenteditable', String(editable))
  element.append(input)
  document.body.append(element)
  onTestFinished(() => { element.remove() })
  return element
}

/** jsdom has no layout: answer hit tests with the elements a browser would report at that point, topmost first. */
function hitTest(resolve: (x: number, y: number) => Element[]): void {
  document.elementsFromPoint = resolve
  onTestFinished(() => { Reflect.deleteProperty(document, 'elementsFromPoint') })
}

describe('Session drop tracking', () => {
  it('offers the composers on screen that accept the dragged Session until the drag ends', () => {
    const accepts = vi.fn((composer: SessionId) => composer !== ('locked' as SessionId))
    const drops = trackSessionDrops(accepts)
    // No composer is registered, so no document listener is installed.
    dragOther()
    expect(drops.source.getSnapshot()).toBeUndefined()

    const main = { left: 520.5, top: 770, width: 912, height: 100 }
    const mainCard = card(main)
    const editor = document.createElement('span')
    mainCard.append(editor)
    // A drop target already covers the main card; a mask covers the second card.
    const otherZone = document.createElement('div')
    otherZone.setAttribute('data-drop-zone', '')
    const zoneLabel = document.createElement('span')
    otherZone.append(zoneLabel)
    const mask = document.createElement('div')
    const covered = card({ left: 0, top: 0, width: 600, height: 100 })
    const twin = card({ left: 0, top: 100, width: 600, height: 100 })
    const own = card({ left: 0, top: 200, width: 600, height: 100 })
    const locked = card({ left: 0, top: 400, width: 600, height: 100 })
    // The Workspace picker stands in for the draft editor of a blank Session whose Workspace was removed.
    const picker = card({ left: 0, top: 500, width: 600, height: 100 }, false)
    hitTest((x, y) => {
      if (x === 976.5 && y === 820) return [zoneLabel, otherZone, editor, mainCard]
      if (y === 50) return [mask, covered]
      if (y === 150) return [twin]
      if (y === 250) return [own]
      if (y === 450) return [locked]
      return y === 550 ? [picker] : []
    })
    const offMain = drops.register(mainCard, MAIN)
    const disposers = [
      // A covered composer, one that is off screen or inert, a second composer of the main Session, the dragged
      // Session's own, one whose draft cannot be edited, and one that shows no editable draft.
      drops.register(covered, ASIDE),
      drops.register(card({ left: 1697, top: 770, width: 716, height: 100 }), ASIDE),
      drops.register(twin, MAIN),
      drops.register(own, OTHER),
      drops.register(locked, 'locked' as SessionId),
      drops.register(picker, 'pickerless' as SessionId),
    ]
    const offered = { sessionId: OTHER, targets: [{ sessionId: MAIN, ...main }] }
    dragOther()
    expect(drops.source.getSnapshot()).toEqual(offered)
    expect(accepts.mock.calls).toEqual([[MAIN, OTHER], ['locked', OTHER]])
    expect([drops.editable(MAIN), drops.editable('pickerless' as SessionId), drops.editable('unknown' as SessionId)])
      .toEqual([true, false, false])
    dispatchDrag('dragend')
    expect(drops.source.getSnapshot()).toBeUndefined()

    dragOther()
    dispatchDrag('drop')
    expect(drops.source.getSnapshot()).toBeUndefined()

    // A row unmounted mid-drag never delivers dragend; the next button-free mouse move ends the drag.
    dragOther()
    document.body.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 1 }))
    expect(drops.source.getSnapshot()).toEqual(offered)
    document.body.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 0 }))
    expect(drops.source.getSnapshot()).toBeUndefined()

    // A drag without Session data offers nothing; the main Session itself is offered to the other Session's composer.
    dispatchDrag('dragstart', { 'text/plain': OTHER })
    expect(drops.source.getSnapshot()).toBeUndefined()
    dispatchDrag('dragstart', { 'application/x-dsh-session': MAIN })
    expect(drops.source.getSnapshot()).toEqual({
      sessionId: MAIN, targets: [{ sessionId: OTHER, left: 0, top: 200, width: 600, height: 100 }],
    })
    // Without its first composer, the main Session is offered through its second one.
    offMain()
    dragOther()
    expect(drops.source.getSnapshot()).toEqual({
      sessionId: OTHER, targets: [{ sessionId: MAIN, left: 0, top: 100, width: 600, height: 100 }],
    })

    // Withdrawing the last composer ends the drag in flight and stops listening.
    for (const dispose of disposers) dispose()
    expect(drops.source.getSnapshot()).toBeUndefined()
    dragOther()
    expect(drops.source.getSnapshot()).toBeUndefined()
  })

  it('forgets its composers and stops listening when disposed', () => {
    const drops = trackSessionDrops(() => true)
    const element = card({ left: 0, top: 0, width: 600, height: 100 })
    hitTest(() => [element])
    const withdraw = drops.register(element, MAIN)
    dragOther()
    expect(drops.source.getSnapshot()?.targets).toHaveLength(1)

    drops.dispose()
    expect(drops.source.getSnapshot()).toBeUndefined()
    dragOther()
    expect(drops.source.getSnapshot()).toBeUndefined()
    // A composer that unmounts afterwards withdraws without effect, and a later one starts tracking again.
    withdraw()
    onTestFinished(drops.register(element, MAIN))
    dragOther()
    expect(drops.source.getSnapshot()?.targets).toHaveLength(1)
  })
})

describe('Composer drop targets', () => {
  it('offers the composer card the entry renders in while it is mounted', () => {
    const withdraw = vi.fn()
    const registerComposer = vi.fn<ComposerDropInjected['registerComposer']>(() => withdraw)
    const props = (sessionId: SessionId) => ({ sessionId, registerComposer }) as Partial<ComposerDropProps> as ComposerDropProps
    const view = render(<div data-composer-card="" data-testid="card"><ComposerDrop {...props(MAIN)} /></div>)
    expect(registerComposer).toHaveBeenCalledExactlyOnceWith(screen.getByTestId('card'), MAIN)

    view.rerender(<div data-composer-card="" data-testid="card"><ComposerDrop {...props(ASIDE)} /></div>)
    expect(withdraw).toHaveBeenCalledOnce()
    expect(registerComposer).toHaveBeenLastCalledWith(screen.getByTestId('card'), ASIDE)
    view.unmount()
    expect(withdraw).toHaveBeenCalledTimes(2)

    // Outside a composer card there is nothing to offer.
    render(<ComposerDrop {...props(MAIN)} />)
    expect(registerComposer).toHaveBeenCalledTimes(2)
  })

  it('shows one quiet target per composer during a Session drag and references the dropped Session there', () => {
    let current: SessionDrag | undefined
    const reference = vi.fn<SessionDropZoneInjected['reference']>()
    const source: HostObservable<SessionDrag | undefined> = { getSnapshot: () => current, subscribe: () => () => {} }
    const props = {
      useSessionDrag: <T,>(select: (value: SessionDrag | undefined) => T) => select(source.getSnapshot()),
      reference,
      t: (key: string) => key === 'drop.reference' ? en['drop.reference'] : key,
      useDocumentPortal: () => Portal,
    } as Partial<SessionDropZoneProps> as SessionDropZoneProps
    const view = render(<SessionDropZone {...props} />)
    expect(document.querySelector('[data-drop-zone]')).toBeNull()

    current = { sessionId: OTHER, targets: [
      { sessionId: MAIN, left: 296, top: 770, width: 605, height: 100 },
      { sessionId: ASIDE, left: 941, top: 770, width: 716, height: 100 },
    ] }
    view.rerender(<SessionDropZone {...props} />)
    const zones = [...document.querySelectorAll<HTMLElement>('[data-drop-zone]')]
    expect(zones.map(zone => [zone.style.left, zone.textContent])).toEqual([
      ['296px', 'Reference this session'], ['941px', 'Reference this session'],
    ])
    // The targets portal to the body and stack above the right Sidebar's target, which can cover a composer.
    expect(zones.every(zone => !view.container.contains(zone) && zone.hasAttribute('data-quiet') && zone.hasAttribute('data-raised'))).toBe(true)

    const drop = createEvent.drop(zones[1]!)
    Object.defineProperty(drop, 'dataTransfer', { value: { dropEffect: 'none' } })
    fireEvent(zones[1]!, drop)
    expect(reference).toHaveBeenCalledExactlyOnceWith(ASIDE, OTHER)

    current = undefined
    view.rerender(<SessionDropZone {...props} />)
    expect(document.querySelector('[data-drop-zone]')).toBeNull()
  })
})

describe('Session drop registration', () => {
  async function bench() {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.ctx.effect(() => locale.register('reference', { en, zh }))
    locale.setLocale('en')
    await runtime.declare({
      'conversation.input.overlay': { kind: 'list', scope: 'session' },
      'shell.overlay': { kind: 'list', scope: 'root' },
    })
    await runtime.sessions.add({ id: MAIN })
    await runtime.sessions.add({ id: OTHER, summary: { title: 'Research' } })
    const owner = runtime.sessions.retain(MAIN)
    onTestFinished(() => { owner.release() })
    const binding = runtime.sessions.binding(MAIN)!
    const blocks = new ComposerBlockRegistry()
    const shell = new SessionInputShell({
      actx: binding.ctx, defaultSink: async () => ({ kind: 'success' as const }),
      commandAttachments: { serialize: async () => [], release: () => {}, unsupportedNotice: token => token },
      session: () => binding.session.getSnapshot(),
      composerBlock: () => blocks.storeFor(MAIN).getSnapshot(),
    })
    onTestFinished(() => { shell.dispose() })
    const focus = vi.spyOn(shell, 'focus').mockImplementation(() => {})
    const resolveInput = vi.fn(() => shell)
    runtime.ctx.provide('conversation', { input: { for: resolveInput } })
    const fiber = runtime.ctx.plugin({
      inject: ['slots', 'sessions', 'conversation', 'locale'],
      apply: (ctx) => { registerSessionDrop(ctx, locale.bind('reference')) },
    })
    await fiber.await()
    const entry = (slot: 'conversation.input.overlay' | 'shell.overlay') => runtime.ctx.slots.entries(slot)[0]
    // Each entry injects one face into its component.
    const overlayInject = entry('conversation.input.overlay')!.inject
    const composerOf: () => ComposerDropInjected = overlayInject as NonNullable<typeof overlayInject> & (() => ComposerDropInjected)
    const composer = composerOf()
    const shellInject = entry('shell.overlay')!.inject
    const zoneOf: () => SessionDropZoneInjected = shellInject as NonNullable<typeof shellInject> & (() => SessionDropZoneInjected)
    const zone = zoneOf()
    const offered = (): SessionDrag | undefined => zone.hooks.sessionDrag.getSnapshot()
    return { runtime, owner, binding, blocks, shell, focus, resolveInput, fiber, entry, composer, zone, offered }
  }

  /** Offer the main Session's composer, on top at its own center. */
  const offerMain = (b: Awaited<ReturnType<typeof bench>>): HTMLElement => {
    const element = card({ left: 520, top: 770, width: 912, height: 100 })
    hitTest(() => [element])
    onTestFinished(b.composer.registerComposer(element, MAIN))
    return element
  }

  it('inserts the dropped Session as a reference after the draft text and returns the keyboard', async () => {
    const b = await bench()
    expect([b.entry('conversation.input.overlay')?.options.id, b.entry('shell.overlay')?.options.id])
      .toEqual(['reference.session-drop', 'reference.session-drop'])
    expect(b.entry('shell.overlay')?.locale).toBe('reference')
    offerMain(b)
    const addReferences = vi.spyOn(b.shell, 'addReferences')
    b.shell.setDraft('Compare with')
    dragOther()
    expect(b.offered()?.targets.map(target => target.sessionId)).toEqual([MAIN])

    b.zone.reference(MAIN, OTHER)
    expect(b.resolveInput).toHaveBeenLastCalledWith(b.binding.ctx)
    expect(b.shell.snapshot.draft).toBe(`Compare with ${OTHER_MENTION} `)
    expect(b.shell.snapshot.occurrences).toMatchObject([{
      source: 'reference', ref: OTHER_MENTION, label: 'Research', appearance: 'session', clipboardText: OTHER_MENTION,
    }])
    // The keyboard returns before the edit, so the reference lands at the draft's own caret.
    expect(b.focus).toHaveBeenCalledOnce()
    expect(b.focus.mock.invocationCallOrder[0]).toBeLessThan(addReferences.mock.invocationCallOrder[0]!)
    expect(b.shell.notices.getSnapshot()).toBeNull()
  })

  it('labels a Session without a title with its id', async () => {
    const b = await bench()
    offerMain(b)
    await b.runtime.sessions.add({ id: 'untitled', summary: { displayTitle: 'workspace' } })
    b.zone.reference(MAIN, 'untitled' as SessionId)
    expect(b.shell.snapshot.occurrences).toMatchObject([{ label: 'untitled', ref: '@[untitled](dsh-session:InVudGl0bGVkIg)' }])
  })

  it('offers no target for a Session the list does not carry, a draft that cannot be edited, or one that is not shown', async () => {
    const b = await bench()
    const element = offerMain(b)
    dragOther()
    expect(b.offered()).toBeDefined()
    dispatchDrag('dragstart', { 'application/x-dsh-session': 'unlisted' })
    expect(b.offered()).toBeUndefined()
    b.blocks.set(MAIN, { reason: 'unavailable' })
    dragOther()
    expect(b.offered()).toBeUndefined()
    b.blocks.set(MAIN, undefined)
    element.querySelector('[data-composer-input]')!.setAttribute('contenteditable', 'false')
    dragOther()
    expect(b.offered()).toBeUndefined()
    element.querySelector('[data-composer-input]')!.setAttribute('contenteditable', 'true')
    b.owner.release()
    dragOther()
    expect(b.offered()).toBeUndefined()
  })

  it('reports a drop it cannot insert on the composer and leaves the draft and focus alone', async () => {
    const b = await bench()
    const element = offerMain(b)
    b.shell.setDraft('Compare with')
    b.zone.reference(MAIN, 'unlisted' as SessionId)
    expect(b.shell.notices.getSnapshot()).toMatchObject({ level: 'error', text: en['drop.referenceFailed'] })
    b.blocks.set(MAIN, { reason: 'unavailable' })
    b.zone.reference(MAIN, OTHER)
    expect(b.shell.notices.getSnapshot()).toMatchObject({ level: 'error', text: en['drop.referenceFailed'], seq: 2 })
    // The Workspace picker replaced the draft editor during the drag: the draft is editable but not shown.
    b.blocks.set(MAIN, undefined)
    element.querySelector('[data-composer-input]')!.setAttribute('contenteditable', 'false')
    b.zone.reference(MAIN, OTHER)
    expect(b.shell.notices.getSnapshot()).toMatchObject({ seq: 3 })
    expect(b.shell.snapshot.draft).toBe('Compare with')
    expect(b.focus).not.toHaveBeenCalled()

    // An editable, shown draft whose editor still refuses the reference reports the same failure.
    element.querySelector('[data-composer-input]')!.setAttribute('contenteditable', 'true')
    vi.spyOn(b.shell, 'addReferences').mockReturnValue(false)
    b.zone.reference(MAIN, OTHER)
    expect(b.shell.notices.getSnapshot()).toMatchObject({ seq: 4 })

    // A composer whose Session was released during the drag has no draft to report into.
    b.owner.release()
    b.zone.reference(MAIN, OTHER)
    expect(b.shell.notices.getSnapshot()).toMatchObject({ seq: 4 })
  })

  it('withdraws both entries and stops tracking with the plugin', async () => {
    const b = await bench()
    offerMain(b)
    dragOther()
    expect(b.offered()).toBeDefined()
    await b.fiber.dispose()
    expect(b.offered()).toBeUndefined()
    dragOther()
    expect(b.offered()).toBeUndefined()
    expect(b.entry('conversation.input.overlay')).toBeUndefined()
    expect(b.entry('shell.overlay')).toBeUndefined()
  })
})
