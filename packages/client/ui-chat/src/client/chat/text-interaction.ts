/** Area-local text gestures, action ownership, dismissal, and content-relative placement. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { readTextSelection, selectedText, selectionSources, sliceRangeToSource } from './text-selection.ts'
import type { MarkdownDelegateProviderProps } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ReadMarkdown, TextSelection } from './text-selection.ts'

import type {
  TextInteractionGesture, TextInteractionSurface, TextInteractionTrigger,
} from '@deepseek-ai/dsh-client-ui-conversation/client'

/** Current area-owned surface and its actions. */
export interface TextInteractionBinding extends Omit<TextInteractionSurface, 'trigger'> {
  /** Attach to the Markdown provider rendering this area's messages. */
  readonly selectionRef: NonNullable<MarkdownDelegateProviderProps['selectionRef']>
  readonly active: { readonly id: string; readonly trigger: TextInteractionTrigger } | null
}

type Target = {
  readonly source: HTMLElement
  readonly text: string | null
  readonly backward: boolean
  verifiedVersion: number
} & (
  | { readonly point: null; readonly selection: TextSelection }
  | { readonly point: { readonly x: number; readonly y: number }; readonly selection: TextSelection | null }
)

interface Bounds { left: number; top: number; right: number; bottom: number }

function rectBounds(rect: DOMRect): Bounds {
  return { left: rect.left, top: rect.top, right: rect.left + rect.width, bottom: rect.top + rect.height }
}

function intersects(a: Bounds, b: Bounds): boolean {
  return a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom
}

function sameLine(a: Bounds, b: Bounds): boolean {
  const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
  return overlap * 2 > Math.max(a.bottom - a.top, b.bottom - b.top)
}

function coversFragment(outer: Bounds, inner: Bounds): boolean {
  if (outer.left > inner.left + 1 || outer.right < inner.right - 1) return false
  const overlap = Math.min(outer.bottom, inner.bottom) - Math.max(outer.top, inner.top)
  return overlap * 2 > inner.bottom - inner.top
}

function endpointLine(rects: readonly DOMRect[], backward: boolean): Bounds | undefined {
  const boxes = rects.filter(rect => rect.width > 0 && rect.height > 0).map(rectBounds)
  if (boxes.length === 0) return undefined
  const byLeft = [...boxes].sort((a, b) => a.left - b.left)

  // A range also returns bounding boxes for fully selected block or multiline elements;
  // drop any box enclosing a narrower fragment or spanning fragments across distinct lines.
  const isWrapperBox = (outer: Bounds): boolean => {
    let lo = 0
    let hi = byLeft.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      /* v8 ignore next -- mid is strictly within [0, byLeft.length). */
      const left = byLeft[mid]?.left ?? 0
      if (left < outer.left - 1) lo = mid + 1
      else hi = mid
    }
    let minBottomBox: Bounds | undefined
    let maxTopBox: Bounds | undefined
    for (let i = lo; i < byLeft.length; i++) {
      const inner = byLeft[i]
      /* v8 ignore if -- i is strictly within [0, byLeft.length). */
      if (inner === undefined) break
      if (inner.left > outer.right + 1) break
      if (inner === outer || !coversFragment(outer, inner)) continue
      if (outer.right - outer.left > inner.right - inner.left + 2) return true
      if (minBottomBox === undefined || inner.bottom < minBottomBox.bottom) minBottomBox = inner
      if (maxTopBox === undefined || inner.top > maxTopBox.top) maxTopBox = inner
      if (!sameLine(minBottomBox, inner) || !sameLine(maxTopBox, inner)) return true
    }
    return false
  }

  const seed = backward
    ? boxes.find(box => !isWrapperBox(box))
    : [...boxes].reverse().find(box => !isWrapperBox(box))
  /* v8 ignore if -- A non-empty finite set of boxes always has a minimal non-wrapper element. */
  if (seed === undefined) return undefined
  const line = { ...seed }
  for (const fragment of boxes) {
    if (!sameLine(fragment, seed) || isWrapperBox(fragment)) continue
    line.left = Math.min(line.left, fragment.left)
    line.right = Math.max(line.right, fragment.right)
    line.top = Math.min(line.top, fragment.top)
    line.bottom = Math.max(line.bottom, fragment.bottom)
  }
  return line
}

function isBackwardSelection(domSelection: Selection | null, selection: TextSelection | null): boolean {
  if (domSelection === null || selection === null) return false
  const raw = domSelection.getRangeAt(0)
  return domSelection.focusNode === raw.startContainer
    && domSelection.focusOffset === raw.startOffset
}

function sameRange(a: Range | null, b: Range | null): boolean {
  return a === b || (a !== null && b !== null && a.startContainer === b.startContainer
    && a.startOffset === b.startOffset && a.endContainer === b.endContainer && a.endOffset === b.endOffset)
}

function lastSourceOf(sources: readonly [HTMLElement, ...HTMLElement[]]): HTMLElement {
  let last = sources[0]
  for (const source of sources) last = source
  return last
}

function isSourceVisible(root: HTMLElement, source: HTMLElement, requireSourceAttr: boolean, view: Window): boolean {
  if (!root.isConnected || !root.contains(source)
    || (requireSourceAttr && !source.hasAttribute('data-text-interaction-source'))) {
    return false
  }
  for (let node: HTMLElement | null = source; node !== null; node = node.parentElement) {
    const style = view.getComputedStyle(node)
    if (node.hidden || node.inert || node.hasAttribute('data-text-interaction-exclude')
      || style.display === 'none' || style.visibility === 'hidden') return false
  }
  return true
}

function mutationAffectsSelection(selection: TextSelection, node: Node): boolean {
  const sources = selectionSources(selection)
  const first = sources[0]
  const last = lastSourceOf(sources)
  if (first.contains(node) || last.contains(node) || node.contains(first) || node.contains(last)) {
    return true
  }
  if (first === last) return false
  return (first.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    && (last.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING) !== 0
}

function available(
  root: HTMLElement, target: Target, currentVersion: number, forceRecheckText: boolean, readMarkdown: ReadMarkdown,
): boolean {
  const view = root.ownerDocument.defaultView
  /* v8 ignore if -- Mounted browser content always has an owner window. */
  if (view === null) return false
  if (target.selection === null) return isSourceVisible(root, target.source, true, view)
  const requireSourceAttr = target.selection.mode !== 'detail'
  const sources = selectionSources(target.selection)
  if (
    !sources.every(source => isSourceVisible(root, source, requireSourceAttr, view))
    || !sources[0].contains(target.selection.range.startContainer)
    || !lastSourceOf(sources).contains(target.selection.range.endContainer)
  ) {
    return false
  }
  if (!forceRecheckText && target.verifiedVersion === currentVersion) {
    return true
  }
  const live = view.getSelection()
  /* v8 ignore if -- Mounted browser windows always provide a Selection object. */
  if (live === null) return false
  const range = target.selection.range
  const revalidated = readTextSelection(root, new Proxy(live, {
    get(_target, prop) {
      if (prop === 'rangeCount') return 1
      if (prop === 'isCollapsed') return range.collapsed
      if (prop === 'toString') return () => live.toString()
      return () => range
    },
  }), readMarkdown)
  if (revalidated === null || selectedText(revalidated, readMarkdown) !== target.text) return false
  target.verifiedVersion = currentVersion
  return true
}

function composerSeat(root: HTMLElement): HTMLElement | null {
  return root.closest('[data-conversation-scroll]')?.querySelector<HTMLElement>('[data-composer-seat]') ?? null
}

function visibleBounds(root: HTMLElement, source: HTMLElement, view: Window): Bounds {
  const rootRect = rectBounds(root.getBoundingClientRect())
  const bounds: Bounds = {
    left: Math.max(0, rootRect.left), right: Math.min(view.innerWidth, rootRect.right), top: 0, bottom: view.innerHeight,
  }
  for (let node: HTMLElement | null = source; node !== null; node = node.parentElement) {
    const style = view.getComputedStyle(node)
    const rect = rectBounds(node.getBoundingClientRect())
    if (/(auto|scroll|hidden|clip)/u.test(style.overflowX)) {
      bounds.left = Math.max(bounds.left, rect.left)
      bounds.right = Math.min(bounds.right, rect.right)
    }
    if (/(auto|scroll|hidden|clip)/u.test(style.overflowY)) {
      bounds.top = Math.max(bounds.top, rect.top)
      bounds.bottom = Math.min(bounds.bottom, rect.bottom)
    }
  }
  const composer = composerSeat(root)?.getBoundingClientRect()
  if (composer !== undefined && composer.height > 0
    && composer.right > bounds.left && composer.left < bounds.right) {
    bounds.bottom = Math.min(bounds.bottom, composer.top)
  }
  return bounds
}

function clipToInnerScrollers(
  anchor: Bounds,
  anchorElement: HTMLElement,
  source: HTMLElement,
  view: Window,
): Bounds | null {
  const clipped = { ...anchor }
  for (let node: HTMLElement | null = anchorElement; node !== null && node !== source; node = node.parentElement) {
    const style = view.getComputedStyle(node)
    const rect = rectBounds(node.getBoundingClientRect())
    if (/(auto|scroll|hidden|clip)/u.test(style.overflowX)) {
      if (clipped.right <= rect.left || clipped.left >= rect.right) return null
      clipped.left = Math.max(clipped.left, rect.left)
      clipped.right = Math.min(clipped.right, rect.right)
    }
    if (/(auto|scroll|hidden|clip)/u.test(style.overflowY)) {
      if (clipped.bottom <= rect.top || clipped.top >= rect.bottom) return null
      clipped.top = Math.max(clipped.top, rect.top)
      clipped.bottom = Math.min(clipped.bottom, rect.bottom)
    }
  }
  return clipped
}

function elementOfEndpoint(node: Node, fallback: HTMLElement): HTMLElement {
  if (node.nodeType === Node.ELEMENT_NODE) return node as HTMLElement
  /* v8 ignore next -- Endpoints inside a mounted source always have an Element parent. */
  return node.parentElement ?? fallback
}

/**
 * Own text interactions for one positioned content area and its local surface.
 * @param rootRef - existing content element with position: relative.
 * @param surfaceRef - absolute surface inside that element; only the selected Slot consumer is mounted.
 * @param dispatchInteraction - framework-injected plugin gesture dispatch.
 * @param registeredIds - live registered owners used to dismiss removed plugins.
 * @returns current owner and area-local selection actions.
 */
export function useTextInteraction(
  rootRef: RefObject<HTMLElement | null>, surfaceRef: RefObject<HTMLElement | null>,
  dispatchInteraction: (gesture: TextInteractionGesture) => string | null,
  registeredIds: readonly string[],
): TextInteractionBinding {
  const selectionRef = useRef<TextInteractionBinding['selectionRef']['current']>(null)
  const readMarkdown = useCallback<ReadMarkdown>((source, range) =>
    selectionRef.current?.readText(source, range) ?? null, [])
  const target = useRef<Target | null>(null)
  const domVersion = useRef(0)
  const [active, setActive] = useState<TextInteractionBinding['active']>(null)
  const dismiss = useCallback(() => {
    target.current = null
    if (surfaceRef.current !== null) surfaceRef.current.style.visibility = 'hidden'
    setActive(null)
  }, [surfaceRef])
  useEffect(dismiss, [registeredIds, dispatchInteraction, dismiss])
  const readText = useCallback(() => {
    const root = rootRef.current
    const current = target.current
    if (root === null || current === null || !available(root, current, domVersion.current, true, readMarkdown)) return null
    return current.selection === null ? null : current.text
  }, [rootRef, readMarkdown])
  const clearSelection = useCallback(() => { rootRef.current?.ownerDocument.getSelection()?.removeAllRanges() }, [rootRef])

  const place = useCallback(() => {
    const root = rootRef.current
    const surface = surfaceRef.current
    const current = target.current
    if (root === null || surface === null || current === null) return
    if (!available(root, current, domVersion.current, false, readMarkdown)) { dismiss(); return }
    const view = root.ownerDocument.defaultView
    /* v8 ignore if -- Mounted browser content always has an owner window. */
    if (view === null) return
    let anchor: Bounds | undefined
    if (current.point === null) {
      const sources = selectionSources(current.selection)
      const ordered = current.backward ? sources : [...sources].reverse()
      for (const candidate of ordered) {
        const endpointRange = sources.length > 1
          ? sliceRangeToSource(current.selection.range, candidate)
          : current.selection.range
        const rects = [...endpointRange.getClientRects()]
        if (rects.length === 0) rects.push(endpointRange.getBoundingClientRect())
        const candidateLine = endpointLine(rects, current.backward)
        if (candidateLine !== undefined) {
          const endpointNode = current.backward ? endpointRange.startContainer : endpointRange.endContainer
          const anchorElement = elementOfEndpoint(endpointNode, candidate)
          anchor = clipToInnerScrollers(candidateLine, anchorElement, candidate, view) ?? undefined
          break
        }
      }
    } else {
      const sourceRect = current.source.getBoundingClientRect()
      const x = sourceRect.left + current.point.x - current.source.scrollLeft
      const y = sourceRect.top + current.point.y - current.source.scrollTop
      anchor = { left: x, right: x + 1, top: y, bottom: y + 1 }
    }
    const visible = visibleBounds(root, current.source, view)
    if (anchor === undefined || !intersects(anchor, visible) || visible.right <= visible.left || visible.bottom <= visible.top) {
      surface.style.visibility = 'hidden'
      return
    }
    const endpoint = current.backward ? anchor.left : anchor.right
    const gap = 8
    surface.style.maxWidth = `${visible.right - visible.left}px`
    surface.style.maxHeight = `${visible.bottom - visible.top}px`
    const size = surface.getBoundingClientRect()
    const x = current.point === null ? endpoint - size.width / 2 : anchor.left
    const above = anchor.top - gap - size.height
    const below = anchor.bottom + gap
    const placeAbove = current.point === null && above >= visible.top
      && (current.backward || below + size.height > visible.bottom)
    const preferredY = placeAbove ? above : below
    const left = Math.max(visible.left, Math.min(x, visible.right - size.width))
    const top = Math.max(visible.top, Math.min(preferredY, visible.bottom - size.height))
    const rootRect = root.getBoundingClientRect()
    const scaleX = root.offsetWidth === 0 ? 1 : rootRect.width / root.offsetWidth
    const scaleY = root.offsetHeight === 0 ? 1 : rootRect.height / root.offsetHeight
    surface.style.left = `${(left - rootRect.left) / scaleX - root.clientLeft + root.scrollLeft}px`
    surface.style.top = `${(top - rootRect.top) / scaleY - root.clientTop + root.scrollTop}px`
    surface.style.visibility = 'visible'
  }, [dismiss, rootRef, surfaceRef, readMarkdown])

  // The surface's measured dimensions are needed after its Slot owner renders, before paint.
  useLayoutEffect(place, [active, place])
  useEffect(() => {
    const root = rootRef.current
    const surface = surfaceRef.current
    if (root === null || surface === null) return
    const document = root.ownerDocument
    const view = document.defaultView
    /* v8 ignore if -- Mounted browser content always has an owner window. */
    if (view === null) return
    let pointerSelecting = false
    let keyboardSelecting = false
    let selectionChangedDuringGesture = false
    let previousRange: Range | null = null
    let previousBackward = false
    let frame: number | undefined
    const schedulePlacement = (): void => {
      if (target.current === null || frame !== undefined) return
      frame = view.requestAnimationFrame(() => { frame = undefined; place() })
    }
    const dispatch = (trigger: TextInteractionTrigger, next: Target, event: Event): void => {
      if (!available(root, next, domVersion.current, false, readMarkdown)) return
      const id = dispatchInteraction({
        trigger, hasSelection: next.selection !== null,
        readText: () => next.text,
        preventDefault: () => { event.preventDefault() },
      })
      if (id === null) return
      target.current = next
      setActive({ id, trigger })
    }
    const updateSelection = (event: Event): void => {
      if (pointerSelecting || keyboardSelecting) { selectionChangedDuringGesture = true; return }
      if (target.current !== null && target.current.point !== null) return
      if (target.current !== null && surface.contains(document.activeElement)) return
      const domSelection = document.getSelection()
      const selection = readTextSelection(root, domSelection, readMarkdown)
      const range = selection?.range ?? null
      const backward = isBackwardSelection(domSelection, selection)
      if (!selectionChangedDuringGesture && sameRange(previousRange, range) && previousBackward === backward) return
      selectionChangedDuringGesture = false
      previousRange = range?.cloneRange() ?? null
      previousBackward = backward
      dismiss()
      if (selection === null) return
      const text = selectedText(selection, readMarkdown)
      if (text === null) return
      const sources = selectionSources(selection)
      const activeSource = backward ? sources[0] : lastSourceOf(sources)
      dispatch('selection', {
        source: activeSource,
        selection: { ...selection, range: selection.range.cloneRange() },
        text,
        backward,
        verifiedVersion: domVersion.current,
        point: null,
      }, event)
    }
    const insideSurface = (event: Event): boolean => event.composedPath().includes(surface)
    const pointerDown = (event: PointerEvent): void => {
      if (insideSurface(event)) return
      const domSelection = document.getSelection()
      const prev = readTextSelection(root, domSelection, readMarkdown)
      previousRange = prev?.range.cloneRange() ?? null
      previousBackward = isBackwardSelection(domSelection, prev)
      dismiss()
      selectionChangedDuringGesture = false
      pointerSelecting = event.button === 0 && root.contains(event.target as Node)
    }
    const pointerUp = (event: PointerEvent): void => {
      if (!pointerSelecting) return
      pointerSelecting = false
      updateSelection(event)
    }
    const cancel = (): void => { pointerSelecting = false; keyboardSelecting = false; dismiss() }
    const keyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') { cancel(); return }
      if (insideSurface(event) || !root.contains(event.target as Node)) return
      if (event.key === 'Shift' || event.shiftKey) { keyboardSelecting = true; previousRange = null; dismiss() }
    }
    const keyUp = (event: KeyboardEvent): void => {
      if (!keyboardSelecting || (event.key !== 'Shift' && event.shiftKey)) return
      keyboardSelecting = false
      updateSelection(event)
    }
    const contextMenu = (event: MouseEvent): void => {
      if (insideSurface(event)) return
      const element = event.target as Partial<Element>
      const source = element.closest?.<HTMLElement>('[data-text-interaction-source]')
      if (source === undefined || source === null || !root.contains(source)
        || element.closest?.('[data-text-interaction-exclude], button, input, textarea, [contenteditable="true"]')) return
      pointerSelecting = false
      dismiss()
      const selected = readTextSelection(root, document.getSelection(), readMarkdown)
      const keyboard = event.clientX === 0 && event.clientY === 0
      const inSelection = selected !== null && selectionSources(selected).includes(source)
        && (keyboard || [...selected.range.getClientRects()].some(rect =>
          event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom))
      const selection = inSelection ? selected : null
      const bounds = source.getBoundingClientRect()
      const text = selection === null ? null : selectedText(selection, readMarkdown)
      dispatch('contextmenu', {
        source,
        selection: selection === null ? null : { ...selection, range: selection.range.cloneRange() },
        text,
        backward: false,
        verifiedVersion: domVersion.current,
        point: {
          x: (keyboard ? 0 : event.clientX - bounds.left) + source.scrollLeft,
          y: (keyboard ? 0 : event.clientY - bounds.top) + source.scrollTop,
        },
      }, event)
    }
    document.addEventListener('selectionchange', updateSelection)
    document.addEventListener('pointerdown', pointerDown, true)
    document.addEventListener('pointerup', pointerUp)
    document.addEventListener('pointercancel', cancel)
    document.addEventListener('keydown', keyDown)
    document.addEventListener('keyup', keyUp)
    document.addEventListener('scroll', schedulePlacement, true)
    root.addEventListener('contextmenu', contextMenu)
    view.addEventListener('resize', schedulePlacement)
    view.addEventListener('blur', cancel)
    return () => {
      document.removeEventListener('selectionchange', updateSelection)
      document.removeEventListener('pointerdown', pointerDown, true)
      document.removeEventListener('pointerup', pointerUp)
      document.removeEventListener('pointercancel', cancel)
      document.removeEventListener('keydown', keyDown)
      document.removeEventListener('keyup', keyUp)
      document.removeEventListener('scroll', schedulePlacement, true)
      root.removeEventListener('contextmenu', contextMenu)
      view.removeEventListener('resize', schedulePlacement)
      view.removeEventListener('blur', cancel)
      if (frame !== undefined) view.cancelAnimationFrame(frame)
    }
  }, [dismiss, place, rootRef, surfaceRef, dispatchInteraction, readMarkdown])
  useEffect(() => {
    const root = rootRef.current
    const surface = surfaceRef.current
    if (active === null || root === null || surface === null) return
    const view = root.ownerDocument.defaultView
    /* v8 ignore if -- Mounted browser content always has an owner window. */
    if (view === null) return
    let frame: number | undefined
    const schedule = (): void => {
      if (frame !== undefined) return
      frame = view.requestAnimationFrame(() => { frame = undefined; place() })
    }
    const resize = new ResizeObserver(schedule)
    resize.observe(root)
    resize.observe(surface)
    const composer = composerSeat(root)
    if (composer !== null) resize.observe(composer)
    const mutations = new MutationObserver((records) => {
      let relevant = false
      let selectionChanged = false
      const activeSelection = target.current?.selection ?? null
      for (const record of records) {
        if (surface.contains(record.target)) continue
        relevant = true
        if (activeSelection !== null && !selectionChanged && mutationAffectsSelection(activeSelection, record.target)) {
          selectionChanged = true
        }
      }
      if (!relevant) return
      if (selectionChanged) domVersion.current += 1
      schedule()
    })
    mutations.observe(root, { childList: true, subtree: true, characterData: true, attributes: true })
    return () => {
      resize.disconnect()
      mutations.disconnect()
      if (frame !== undefined) view.cancelAnimationFrame(frame)
    }
  }, [active, place, rootRef, surfaceRef])
  return { active, dismiss, readText, clearSelection, selectionRef }
}
