/** Querying, selecting, and highlighting the DOM anchors rendered by the Slot renderer. */

/** A Slot or Factory declaration identity. */
export interface SlotTarget {
  /** Declaration kind. */
  readonly type: 'slot' | 'factory'
  /** Exact slot key or factory name. */
  readonly name: string
}

/** One rendered DOM occurrence of a declaration target. */
export interface SlotOccurrence {
  /** Renderer anchor element outside the inspector UI. */
  readonly element: HTMLElement
  /** Full package name from the renderer's diagnostic attribute, when present. */
  readonly plugin: string | undefined
}

const PANEL_SELECTOR = '[data-slot-inspector-panel], [data-inspector-panel]'
const PICKING_ATTRIBUTE = 'data-slot-inspector-picking'
const BOX_ATTRIBUTE = 'data-slot-inspector-box'
const KIND_ATTRIBUTE = 'data-slot-inspector-kind'
const TONE_ATTRIBUTE = 'data-slot-inspector-tone'
const HOVER_ATTRIBUTE = 'data-slot-inspector-hover'
const SELECTED_ATTRIBUTE = 'data-slot-inspector-selected'
const FLASH_ATTRIBUTE = 'data-slot-inspector-flash'
const LABEL_ATTRIBUTE = 'data-slot-inspector-label'
const ANCHOR_PROPERTY = '--slot-inspector-anchor-name'
const BOUNDS_REFRESH_INTERVAL_MS = 1000
const CLICK_IDLE_REFRESH_FALLBACK_MS = 100
const OVERLAY_ATTRIBUTES = [
  BOX_ATTRIBUTE, KIND_ATTRIBUTE, TONE_ATTRIBUTE, HOVER_ATTRIBUTE, SELECTED_ATTRIBUTE, LABEL_ATTRIBUTE,
] as const

function styleOfBox(element: Element): CSSStyleDeclaration | undefined {
  if (element instanceof HTMLElement || element instanceof SVGElement) return element.style
  return undefined
}

function visitRenderedBoxes(parent: Element, onBox: (box: Element) => void): void {
  for (const child of parent.children) {
    if (styleOfBox(child)?.display === 'contents') {
      visitRenderedBoxes(child, onBox)
      continue
    }
    onBox(child)
  }
}

function markerHost(box: Element): Element {
  if (!(box instanceof SVGElement)) return box
  for (let current = box.parentElement; current !== null; current = current.parentElement) {
    if (styleOfBox(current)?.display !== 'contents') return current
  }
  return box
}

function renderedBoxes(element: Element): Element[] {
  const boxes: Element[] = []
  const seen = new Set<Element>()
  visitRenderedBoxes(element, (box) => {
    const host = markerHost(box)
    if (seen.has(host)) return
    seen.add(host)
    boxes.push(host)
  })
  return boxes
}

/**
 * Whether a DOM node belongs to one of the inspector surfaces.
 * @param node - Candidate node.
 * @returns true when the node is inside the inspector UI.
 */
export function isInspectorUiNode(node: Node | null): boolean {
  if (node === null) return false
  const element = node instanceof Element ? node : node.parentElement
  return element !== null && element.closest(PANEL_SELECTOR) !== null
}

/**
 * Find the Slot or Factory target that contains an element.
 * @param element - Candidate app element.
 * @returns The nearest target outside the inspector UI.
 */
export function resolveSlotTarget(element: Element): { readonly target: SlotTarget; readonly anchor: Element } | undefined {
  if (isInspectorUiNode(element)) return undefined
  for (let current: Element | null = element; current !== null; current = current.parentElement) {
    const slot = current.getAttribute('data-slot')
    if (slot !== null && slot !== '') return { target: { type: 'slot', name: slot }, anchor: current }
    const factory = current.getAttribute('data-slot-factory')
    if (factory !== null && factory !== '') return { target: { type: 'factory', name: factory }, anchor: current }
  }
  return undefined
}

/**
 * Find all mounted DOM occurrences of one declaration target.
 * @param target - Slot or Factory identity.
 * @returns Matching renderer anchors outside the inspector UI.
 */
export function findTargetElements(target: SlotTarget): HTMLElement[] {
  const attribute = target.type === 'factory' ? 'data-slot-factory' : 'data-slot'
  return [...document.querySelectorAll<HTMLElement>(`[${attribute}]`)]
    .filter(element => element.getAttribute(attribute) === target.name && !isInspectorUiNode(element))
}

function matchesTarget(element: Element, target: SlotTarget): boolean {
  const attribute = target.type === 'factory' ? 'data-slot-factory' : 'data-slot'
  return element.getAttribute(attribute) === target.name
}

/**
 * Describe the mounted occurrences of a declaration target.
 * @param target - Slot or Factory identity.
 * @returns The renderer anchor and registering package for each match.
 */
export function describeTarget(target: SlotTarget): SlotOccurrence[] {
  return findTargetElements(target).map(occurrenceOf)
}

function occurrenceOf(element: HTMLElement): SlotOccurrence {
  const plugin = element.getAttribute('data-plugin')
  return {
    element,
    plugin: plugin === null || plugin === '' ? undefined : plugin,
  }
}

/**
 * Sample rendered counts and one target's occurrences from one DOM scan.
 * @param selectedKey - Optional `${type}:${name}` target whose occurrences are collected.
 * @returns Counts by tree identity and occurrences for the selected target.
 */
export function sampleRenderedTargets(selectedKey?: string): {
  readonly counts: ReadonlyMap<string, number>
  readonly occurrences: readonly SlotOccurrence[]
} {
  const counts = new Map<string, number>()
  const occurrences: SlotOccurrence[] = []
  for (const { element, target } of allAnchors()) {
    const key = `${target.type}:${target.name}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
    if (key === selectedKey) occurrences.push(occurrenceOf(element))
  }
  return { counts, occurrences }
}

/**
 * Count mounted occurrences for every declaration target outside the inspector UI.
 * @returns Counts keyed by the tree identity `${type}:${name}`.
 */
export function countRenderedOccurrences(): ReadonlyMap<string, number> {
  return sampleRenderedTargets().counts
}

/**
 * Pick the declaration under one viewport point.
 * @param x - Viewport x coordinate.
 * @param y - Viewport y coordinate.
 * @returns The target and its nearest anchor outside the inspector UI.
 */
export function pickTargetAtPoint(x: number, y: number): { readonly target: SlotTarget; readonly anchor: Element } | undefined {
  if (typeof document.elementFromPoint !== 'function') return undefined
  const element = document.elementFromPoint(x, y)
  if (element === null) return undefined
  return resolveSlotTarget(element)
}

function scrollableAncestors(element: Element): HTMLElement[] {
  const containers: HTMLElement[] = []
  for (let current = element.parentElement; current !== null; current = current.parentElement) {
    if (!(current instanceof HTMLElement)) continue
    const overflow = window.getComputedStyle(current).overflowY
    if ((overflow === 'auto' || overflow === 'scroll') && current.scrollHeight > current.clientHeight) {
      containers.push(current)
    }
  }
  return containers
}

function signalReaderIntent(container: HTMLElement): void {
  const event = typeof WheelEvent === 'function'
    ? new WheelEvent('wheel', { bubbles: false, cancelable: true })
    : new Event('wheel', { cancelable: true })
  container.dispatchEvent(event)
}

function forceIntoView(element: Element): void {
  for (const container of scrollableAncestors(element)) signalReaderIntent(container)
  element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
  if (typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(() => {
      if (element.isConnected) {
        element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      }
    })
  }
}

/**
 * Cancel scroll-follow intent and scroll the chosen occurrence's rendered box into view.
 * @param target - Slot or Factory identity.
 * @param element - Explicit occurrence anchor from the sampled instance list.
 * @returns true when the occurrence existed.
 */
export function revealOccurrence(target: SlotTarget, element: Element): boolean {
  if (!element.isConnected || isInspectorUiNode(element) || !matchesTarget(element, target)) return false
  const [box] = renderedBoxes(element)
  const scrollTarget = box ?? element
  if (typeof scrollTarget.scrollIntoView === 'function') forceIntoView(scrollTarget)
  return true
}

function occurrenceLabel(element: Element, target: SlotTarget): string {
  const plugin = element.getAttribute('data-plugin')
  const packageName = plugin === null || plugin === '' ? undefined : plugin.split('/').at(-1)
  const name = target.type === 'factory' ? `Factory · ${target.name}` : target.name
  return packageName === undefined ? name : `${packageName} · ${name}`
}

/**
 * Display selector for the renderer attribute of a target.
 * @param target - Slot or Factory identity.
 * @returns A stable attribute selector with the declaration name.
 */
export function selectorOf(target: SlotTarget): string {
  const attribute = target.type === 'factory' ? 'data-slot-factory' : 'data-slot'
  return `[${attribute}="${target.name}"]`
}

function reducedMotion(): boolean {
  const media = window.matchMedia as typeof window.matchMedia | undefined
  return media?.('(prefers-reduced-motion: reduce)').matches ?? false
}

/** Owns transient flash outlines for one rendered tab. */
export class SlotHighlightController {
  private readonly timers = new Map<Element, number>()

  /**
   * Flash one or every mounted occurrence of a declaration target.
   * @param target - Slot or Factory identity.
   * @param anchor - Optional explicit occurrence anchor.
   * @returns Whether at least one rendered box was marked.
   */
  flash(target: SlotTarget, anchor?: Element): boolean {
    let elements = findTargetElements(target)
    if (anchor !== undefined) {
      elements = anchor.isConnected && !isInspectorUiNode(anchor) && matchesTarget(anchor, target)
        ? [anchor as HTMLElement]
        : []
    }
    const still = reducedMotion()
    let flashed = false
    for (const element of elements) {
      for (const box of renderedBoxes(element)) {
        flashed = true
        box.setAttribute(FLASH_ATTRIBUTE, target.name)
        const previous = this.timers.get(box)
        if (previous !== undefined) window.clearTimeout(previous)
        const timer = window.setTimeout(() => {
          this.timers.delete(box)
          box.removeAttribute(FLASH_ATTRIBUTE)
        }, still ? 350 : 750)
        this.timers.set(box, timer)
      }
    }
    return flashed
  }

  /** Remove every flash outline and pending timer. */
  dispose(): void {
    for (const [box, timer] of this.timers) {
      window.clearTimeout(timer)
      box.removeAttribute(FLASH_ATTRIBUTE)
    }
    this.timers.clear()
  }
}

/** Hover, selection, and all-bounds state painted by one overlay layer. */
export interface SlotOverlayScene {
  /** Draw every rendered declaration occurrence. */
  readonly boxes: boolean
  /** Hover target, drawn below a persistent selection. */
  readonly hover?: SlotTarget | undefined
  /** Exact hover anchor; all matching occurrences when omitted. */
  readonly hoverAnchor?: Element | undefined
  /** Persistent selected target. */
  readonly selected?: SlotTarget | undefined
  /** Exact selected occurrence anchor; all occurrences when omitted. */
  readonly selectedAnchor?: Element | undefined
}

interface AnchorOccurrence {
  readonly element: HTMLElement
  readonly target: SlotTarget
}

function allAnchors(): AnchorOccurrence[] {
  const seen = new Set<HTMLElement>()
  const result: AnchorOccurrence[] = []
  for (const element of document.querySelectorAll<HTMLElement>('[data-slot], [data-slot-factory]')) {
    if (seen.has(element) || isInspectorUiNode(element)) continue
    seen.add(element)
    const slot = element.getAttribute('data-slot')
    const factory = element.getAttribute('data-slot-factory')
    if (slot !== null && slot !== '') result.push({ element, target: { type: 'slot', name: slot } })
    else if (factory !== null && factory !== '') result.push({ element, target: { type: 'factory', name: factory } })
  }
  return result
}

function depthOf(element: Element): number {
  let depth = 0
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    if (parent.hasAttribute('data-slot') || parent.hasAttribute('data-slot-factory')) depth += 1
  }
  return depth
}

function targetKey(target: SlotTarget | undefined): string | undefined {
  return target === undefined ? undefined : `${target.type}:${target.name}`
}

interface BoxContribution {
  readonly value: string
  readonly kind: SlotTarget['type']
  readonly tone?: number
  readonly label?: string
}

type OverlayLayer = Map<Element, BoxContribution>

function sameContribution(left: BoxContribution, right: BoxContribution): boolean {
  return left.value === right.value
    && left.kind === right.kind
    && left.tone === right.tone
    && left.label === right.label
}

/** Marks rendered boxes for CSS-drawn bounds, hover, and selection. */
export class SlotOverlayController {
  private scene: SlotOverlayScene = { boxes: false }
  private started = false
  private boxesActive = false
  private boxLayer: OverlayLayer | undefined
  private hoverLayer: OverlayLayer | undefined
  private selectedLayer: OverlayLayer | undefined
  private hoverKey: string | undefined
  private hoverAnchor: Element | undefined
  private selectedKey: string | undefined
  private selectedAnchor: Element | undefined
  private anchorSequence = 0
  private readonly anchorNames = new Map<Element, string>()
  private readonly marked = new Set<Element>()
  private refreshTimer: number | undefined
  private idleHandle: number | undefined
  private idleHandleIsIdleCallback = false
  private clickListenerBound = false

  private readonly refreshOnClick = (event: Event): void => {
    const target = event.target
    if (isInspectorUiNode(target instanceof Node ? target : null)) return
    this.scheduleIdleRefresh()
  }

  private addBoxes(layer: OverlayLayer, anchor: Element, target: SlotTarget, tone?: number): void {
    const boxes = renderedBoxes(anchor)
    if (boxes.length === 0) return
    const label = occurrenceLabel(anchor, target)
    boxes.forEach((box, index) => {
      const previous = layer.get(box)
      const resolvedTone = tone ?? previous?.tone
      const resolvedLabel = index === 0 ? label : previous?.label
      layer.set(box, {
        value: target.name,
        kind: target.type,
        ...(resolvedTone === undefined ? {} : { tone: resolvedTone }),
        ...(resolvedLabel === undefined ? {} : { label: resolvedLabel }),
      })
    })
  }

  private buildBoxesLayer(): OverlayLayer {
    const layer: OverlayLayer = new Map()
    for (const { element, target } of allAnchors()) {
      this.addBoxes(layer, element, target, depthOf(element) % 4)
    }
    return layer
  }

  private buildTargetLayer(target: SlotTarget, elements: readonly Element[]): OverlayLayer {
    const layer: OverlayLayer = new Map()
    for (const element of elements) this.addBoxes(layer, element, target)
    return layer
  }

  private applyLayer(
    attribute: string,
    previous: OverlayLayer | undefined,
    next: OverlayLayer | undefined,
    changed: Set<Element>,
  ): void {
    if (previous === next) return
    for (const [box, prevEntry] of previous ?? []) {
      const nextEntry = next?.get(box)
      if (nextEntry === undefined) {
        box.removeAttribute(attribute)
        changed.add(box)
      } else if (prevEntry.value !== nextEntry.value) {
        box.setAttribute(attribute, nextEntry.value)
        changed.add(box)
      } else if (!sameContribution(prevEntry, nextEntry)) {
        changed.add(box)
      }
    }
    for (const [box, nextEntry] of next ?? []) {
      const prevEntry = previous?.get(box)
      if (prevEntry === undefined) {
        box.setAttribute(attribute, nextEntry.value)
        changed.add(box)
      }
    }
  }

  private refreshBoxes(): void {
    if (!this.started || !this.scene.boxes || this.boxLayer === undefined) return
    const next = this.buildBoxesLayer()
    const changed = new Set<Element>()
    this.applyLayer(BOX_ATTRIBUTE, this.boxLayer, next, changed)
    this.boxLayer = next
    this.reconcile(changed)
  }

  private cancelIdleRefresh(): void {
    if (this.idleHandle === undefined) return
    if (this.idleHandleIsIdleCallback) {
      window.cancelIdleCallback(this.idleHandle)
    } else {
      window.clearTimeout(this.idleHandle)
    }
    this.idleHandle = undefined
  }

  private scheduleIdleRefresh(): void {
    if (!this.started || !this.scene.boxes || this.idleHandle !== undefined) return
    if (typeof window.requestIdleCallback === 'function') {
      this.idleHandleIsIdleCallback = true
      this.idleHandle = window.requestIdleCallback(() => {
        this.idleHandle = undefined
        this.refreshBoxes()
      }, { timeout: 250 })
    } else {
      this.idleHandleIsIdleCallback = false
      this.idleHandle = window.setTimeout(() => {
        this.idleHandle = undefined
        this.refreshBoxes()
      }, CLICK_IDLE_REFRESH_FALLBACK_MS)
    }
  }

  private syncRefreshResources(): void {
    const active = this.started && this.scene.boxes
    if (active) {
      if (this.refreshTimer === undefined) {
        this.refreshTimer = window.setInterval(() => {
          if (document.hidden) return
          this.cancelIdleRefresh()
          this.refreshBoxes()
        }, BOUNDS_REFRESH_INTERVAL_MS)
      }
      if (!this.clickListenerBound) {
        window.addEventListener('click', this.refreshOnClick, true)
        this.clickListenerBound = true
      }
      return
    }
    if (this.refreshTimer !== undefined) {
      window.clearInterval(this.refreshTimer)
      this.refreshTimer = undefined
    }
    if (this.clickListenerBound) {
      window.removeEventListener('click', this.refreshOnClick, true)
      this.clickListenerBound = false
    }
    this.cancelIdleRefresh()
  }

  private reconcile(elements: Iterable<Element>): void {
    for (const box of elements) {
      const selected = this.selectedLayer?.get(box)
      const hover = this.hoverLayer?.get(box)
      const boxes = this.boxLayer?.get(box)
      const primary = selected ?? hover ?? boxes
      if (primary === undefined) {
        box.removeAttribute(KIND_ATTRIBUTE)
        box.removeAttribute(TONE_ATTRIBUTE)
        box.removeAttribute(LABEL_ATTRIBUTE)
        styleOfBox(box)?.removeProperty(ANCHOR_PROPERTY)
        this.anchorNames.delete(box)
        this.marked.delete(box)
        continue
      }
      this.marked.add(box)
      if (!this.anchorNames.has(box)) {
        this.anchorSequence += 1
        const name = `--slot-inspector-box-${this.anchorSequence}`
        this.anchorNames.set(box, name)
        styleOfBox(box)?.setProperty(ANCHOR_PROPERTY, name)
      }
      box.setAttribute(KIND_ATTRIBUTE, primary.kind)
      if (boxes?.tone === undefined) box.removeAttribute(TONE_ATTRIBUTE)
      else box.setAttribute(TONE_ATTRIBUTE, String(boxes.tone))
      const label = selected?.label ?? hover?.label ?? boxes?.label
      if (label === undefined) box.removeAttribute(LABEL_ATTRIBUTE)
      else box.setAttribute(LABEL_ATTRIBUTE, label)
    }
  }

  private update(): void {
    if (!this.started) return
    const scene = this.scene
    let nextBoxes = this.boxLayer
    if (scene.boxes !== this.boxesActive) {
      this.boxesActive = scene.boxes
      nextBoxes = scene.boxes ? this.buildBoxesLayer() : undefined
    }

    const hoverAllowed = scene.hover !== undefined
      && (targetKey(scene.hover) !== targetKey(scene.selected) || scene.selectedAnchor !== undefined)
    const hoverKey = hoverAllowed ? targetKey(scene.hover) : undefined
    const hoverAnchor = hoverAllowed ? scene.hoverAnchor : undefined
    let nextHover = this.hoverLayer
    if (hoverKey !== this.hoverKey || hoverAnchor !== this.hoverAnchor) {
      this.hoverKey = hoverKey
      this.hoverAnchor = hoverAnchor
      if (scene.hover === undefined || !hoverAllowed) {
        nextHover = undefined
      } else {
        const elements = scene.hoverAnchor === undefined
          ? findTargetElements(scene.hover)
          : [scene.hoverAnchor]
        nextHover = this.buildTargetLayer(scene.hover, elements)
      }
    }

    const selectedKey = targetKey(scene.selected)
    let nextSelected = this.selectedLayer
    if (selectedKey !== this.selectedKey || scene.selectedAnchor !== this.selectedAnchor) {
      this.selectedKey = selectedKey
      this.selectedAnchor = scene.selectedAnchor
      if (scene.selected === undefined) {
        nextSelected = undefined
      } else {
        let chosen: HTMLElement[]
        if (scene.selectedAnchor === undefined) {
          chosen = findTargetElements(scene.selected)
        } else {
          const anchor = scene.selectedAnchor
          chosen = anchor.isConnected && anchor instanceof HTMLElement
            && !isInspectorUiNode(anchor) && matchesTarget(anchor, scene.selected)
            ? [anchor]
            : []
        }
        nextSelected = this.buildTargetLayer(scene.selected, chosen)
      }
    }

    const changed = new Set<Element>()
    this.applyLayer(BOX_ATTRIBUTE, this.boxLayer, nextBoxes, changed)
    this.applyLayer(HOVER_ATTRIBUTE, this.hoverLayer, nextHover, changed)
    this.applyLayer(SELECTED_ATTRIBUTE, this.selectedLayer, nextSelected, changed)
    this.boxLayer = nextBoxes
    this.hoverLayer = nextHover
    this.selectedLayer = nextSelected
    this.reconcile(changed)
  }

  /**
   * Replace the displayed overlay scene.
   * @param scene - Desired boxes, hover, and selection target.
   */
  setScene(scene: SlotOverlayScene): void {
    this.scene = scene
    if (this.started) this.update()
    this.syncRefreshResources()
  }

  /** Start marking the current scene on the rendered Slot nodes. */
  start(): void {
    if (this.started) return
    this.started = true
    this.update()
    this.syncRefreshResources()
  }

  /** Stop marking and remove every marker. */
  dispose(): void {
    this.started = false
    this.syncRefreshResources()
    for (const box of this.marked) {
      for (const attribute of OVERLAY_ATTRIBUTES) box.removeAttribute(attribute)
      styleOfBox(box)?.removeProperty(ANCHOR_PROPERTY)
    }
    this.marked.clear()
    this.anchorNames.clear()
    this.boxLayer = undefined
    this.hoverLayer = undefined
    this.selectedLayer = undefined
    this.boxesActive = false
    this.hoverKey = undefined
    this.hoverAnchor = undefined
    this.selectedKey = undefined
    this.selectedAnchor = undefined
  }
}

/** Options of one Slot picking gesture. */
export interface SlotPickerOptions {
  /** Accept a picked declaration. */
  onPick: (target: SlotTarget) => void
  /** Observe the occurrence under the pointer. */
  onHover?: (hit: { readonly target: SlotTarget; readonly anchor: Element } | undefined) => void
  /** End the gesture without a selection. */
  onCancel: () => void
}

/** Owns the page-wide click interception and hover target of one pick. */
export class SlotPickerSession {
  private disposed = false
  private hoveredKey: string | undefined
  private hoveredAnchor: Element | undefined

  constructor(private readonly options: SlotPickerOptions) {}

  private setHover(hit: { readonly target: SlotTarget; readonly anchor: Element } | undefined): void {
    const key = targetKey(hit?.target)
    if (key === this.hoveredKey && hit?.anchor === this.hoveredAnchor) return
    this.hoveredKey = key
    this.hoveredAnchor = hit?.anchor
    this.options.onHover?.(hit)
  }

  private readonly block = (event: Event): void => {
    if (isInspectorUiNode(event.target instanceof Node ? event.target : null)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  private readonly onMove = (event: PointerEvent): void => {
    if (!(event.target instanceof Element) || isInspectorUiNode(event.target)) {
      this.setHover(undefined)
      return
    }
    this.setHover(resolveSlotTarget(event.target))
  }

  private readonly onClick = (event: MouseEvent): void => {
    if (isInspectorUiNode(event.target instanceof Node ? event.target : null)) return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (event.button !== 0) return
    const hit = pickTargetAtPoint(event.clientX, event.clientY)
    if (hit === undefined) return
    this.dispose()
    this.options.onPick(hit.target)
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopImmediatePropagation()
      this.dispose()
      this.options.onCancel()
      return
    }
    if (isInspectorUiNode(event.target instanceof Node ? event.target : null)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  private readonly onBlur = (): void => {
    this.dispose()
    this.options.onCancel()
  }

  /** Begin intercepting page input. */
  start(): void {
    if (this.disposed) return
    document.documentElement.setAttribute(PICKING_ATTRIBUTE, '')
    window.addEventListener('pointermove', this.onMove, true)
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'auxclick', 'dblclick', 'contextmenu'] as const) {
      window.addEventListener(type, this.block, true)
    }
    window.addEventListener('click', this.onClick, true)
    window.addEventListener('keydown', this.onKeyDown, true)
    window.addEventListener('blur', this.onBlur)
  }

  /** Stop intercepting page input. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    document.documentElement.removeAttribute(PICKING_ATTRIBUTE)
    window.removeEventListener('pointermove', this.onMove, true)
    for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'auxclick', 'dblclick', 'contextmenu'] as const) {
      window.removeEventListener(type, this.block, true)
    }
    window.removeEventListener('click', this.onClick, true)
    window.removeEventListener('keydown', this.onKeyDown, true)
    window.removeEventListener('blur', this.onBlur)
  }
}
