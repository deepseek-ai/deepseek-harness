/** Floating preview panels of the displayed captures: their recorded rectangles, stacking, and user arrangement. */
import { createSnapshotStore, shallowEqual, type ObservableSnapshot, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { AppCastId, AppCastState } from '../types.ts'
import {
  DEFAULT_RATIO, drawnRect, initialShape, placedRect, reshapedRect, type FloatBounds, type FloatRect,
} from './float-geometry.ts'

/** The panel of one displayed capture. */
export interface CastPanel {
  readonly id: AppCastId
  /** Recorded rectangle; a smaller viewport draws it fitted inside without changing the record. */
  readonly rect: FloatRect
  /** Width over height the rectangle is shaped for: the source window's, or the default while it has no picture to fit. */
  readonly ratio: number
  /** Whether the user moved or resized the panel. An arranged panel keeps its place when its ratio changes. */
  readonly arranged: boolean
  /** Stacking order; a panel with a higher layer draws above one with a lower layer. */
  readonly layer: number
}

/** Published panel state. */
export interface CastFloatsState {
  /** Viewport region the panels draw inside. */
  readonly bounds: FloatBounds
  /** One panel per displayed capture, in the order the captures first appeared. */
  readonly panels: readonly CastPanel[]
}

/**
 * The width over height a capture's panel takes: its window's once the Host reports a nonempty size, or the default
 * before that and while the capture is failed, so the message and buttons fit.
 */
function ratioOf(state: AppCastState): number {
  if (state.status === 'failed') return DEFAULT_RATIO
  const size = state.window
  return size !== undefined && size.width > 0 && size.height > 0 ? size.width / size.height : DEFAULT_RATIO
}

function sameBounds(a: FloatBounds, b: FloatBounds): boolean {
  return a.top === b.top && a.width === b.width && a.height === b.height
}

/**
 * Owns the panel of each displayed capture. A new capture's panel is placed at the size it draws at, beside the panels
 * already shown, and drawn above them. When a capture's ratio changes, a panel the user has not arranged is placed
 * again at its new size, keeping its position while the new size still fits there; an arranged panel changes shape in
 * place. Moves and resizes are recorded as the user's arrangement. Each change publishes one snapshot; an operation
 * that changes nothing publishes nothing.
 */
export class CastFloats {
  private readonly store: SnapshotStore<CastFloatsState>
  /** Current bounds and panels. The snapshot keeps its identity until one of them changes. */
  readonly state: ObservableSnapshot<CastFloatsState>
  private layers = 0

  /** @param measure Read the viewport region the panels stay inside. */
  constructor(private readonly measure: () => FloatBounds) {
    this.store = createSnapshotStore<CastFloatsState>({ bounds: measure(), panels: [] })
    this.state = this.store
  }

  /** Read the viewport again. Panels keep their records and draw fitted into the new bounds. */
  refresh(): void {
    this.publish(this.measure(), this.store.getSnapshot().panels)
  }

  /**
   * Follow the displayed captures with fresh viewport bounds: drop the panels of captures that left, then, in list
   * order, place a panel for each new capture and reshape the panels whose ratio changed.
   * @param windows Captures displayed now.
   */
  sync(windows: readonly AppCastState[]): void {
    const bounds = this.measure()
    const displayed = new Set(windows.map(state => state.id))
    let panels = this.store.getSnapshot().panels.filter(panel => displayed.has(panel.id))
    for (const state of windows) {
      const ratio = ratioOf(state)
      const panel = panels.find(item => item.id === state.id)
      if (panel?.ratio === ratio) continue
      const rect = panel?.arranged === true
        ? reshapedRect(panel.rect, ratio, bounds)
        : placedRect(initialShape(ratio, bounds),
          panels.filter(item => item !== panel).map(item => drawnRect(item.rect, item.ratio, bounds)), bounds, panel?.rect)
      panels = panel === undefined
        ? [...panels, { id: state.id, rect, ratio, arranged: false, layer: ++this.layers }]
        : panels.map(item => (item === panel ? { ...panel, rect, ratio } : item))
    }
    this.publish(bounds, panels)
  }

  /**
   * Draw a panel above every other panel.
   * @param id Panel to raise; an unknown id changes nothing.
   */
  raise(id: AppCastId): void {
    this.change(id, panel => (panel.layer === this.layers ? panel : { ...panel, layer: ++this.layers }))
  }

  /**
   * Record a move as the user's arrangement.
   * @param id Moved panel; an unknown id changes nothing.
   * @param x New left edge.
   * @param y New top edge.
   */
  move(id: AppCastId, x: number, y: number): void {
    this.change(id, panel => ({ ...panel, rect: { ...panel.rect, x, y }, arranged: true }))
  }

  /**
   * Record a resize as the user's arrangement.
   * @param id Resized panel; an unknown id changes nothing.
   * @param rect New rectangle, shaped for the panel's ratio.
   */
  resize(id: AppCastId, rect: FloatRect): void {
    this.change(id, panel => ({ ...panel, rect, arranged: true }))
  }

  private change(id: AppCastId, next: (panel: CastPanel) => CastPanel): void {
    const { bounds, panels } = this.store.getSnapshot()
    this.publish(bounds, panels.map(panel => (panel.id === id ? next(panel) : panel)))
  }

  private publish(bounds: FloatBounds, panels: readonly CastPanel[]): void {
    const current = this.store.getSnapshot()
    const next = {
      bounds: sameBounds(current.bounds, bounds) ? current.bounds : bounds,
      panels: shallowEqual(current.panels, panels) ? current.panels : panels,
    }
    if (next.bounds !== current.bounds || next.panels !== current.panels) this.store.set(next)
  }
}
