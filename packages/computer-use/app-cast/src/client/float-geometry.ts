/**
 * Geometry of the application preview panels in viewport CSS pixels: the size a panel takes for its aspect ratio,
 * where a recorded rectangle draws in the current viewport, where a new panel goes, and how pointer travel moves a
 * panel or resizes it from a corner. Pure, so every rule holds without a browser.
 */

/** A panel rectangle; `x` and `y` locate its top-left corner. */
export interface FloatRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** The viewport region panels stay inside: `[0, width]` across and `[top, height]` down, where `top` clears window chrome. */
export interface FloatBounds {
  readonly top: number
  readonly width: number
  readonly height: number
}

/** A panel's size without its position. */
export type FloatShape = Pick<FloatRect, 'width' | 'height'>

/** The corner a resize drags; the opposite corner stays in place. */
export type FloatCorner = 'nw' | 'ne' | 'sw' | 'se'

/** Where a moved panel draws now and the rectangle its release keeps. */
export interface DragFrame {
  readonly drawn: FloatRect
  readonly kept: FloatRect
}

/** Width over height of a panel without a picture to fit: before its source window size is known or after capture fails. */
export const DEFAULT_RATIO = 16 / 9

/** Long edge a new panel takes before the viewport limit applies. */
const INITIAL_EDGE = 360
/** Range a panel's long edge stays in while the viewport has room for it. */
const MIN_EDGE = 240
const MAX_EDGE = 720
/** Largest share of the available viewport width, and of its height, that one panel covers. */
const VIEWPORT_SHARE = 0.6
/** Space between a new panel and the panel it is placed beside. */
const GAP = 8
/** Where the first panel goes; with no room beside the shown panels, each shown panel steps a new one down and right. */
const ORIGIN = { x: 160, y: 120 } as const
const CASCADE_STEP = 24
/** Farthest a moved panel draws past a viewport edge. */
const RESISTANCE = 120

/** Width and height per unit of long edge: the long side measures 1. */
function proportions(ratio: number): { readonly across: number; readonly down: number } {
  return ratio >= 1 ? { across: 1, down: 1 / ratio } : { across: ratio, down: 1 }
}

/** The size of a panel shaped for `ratio` whose long edge measures `edge`. */
function shapeOf(ratio: number, edge: number): FloatShape {
  const { across, down } = proportions(ratio)
  return { width: edge * across, height: edge * down }
}

/**
 * Hold a long edge to `MIN_EDGE`–`MAX_EDGE`, then to `VIEWPORT_SHARE` of the room on each axis. The viewport share
 * wins over the minimum in a window too small for it.
 */
function fittedEdge(edge: number, ratio: number, bounds: FloatBounds): number {
  const { across, down } = proportions(ratio)
  const room = Math.min(Math.max(0, bounds.width) / across, Math.max(0, bounds.height - bounds.top) / down)
  return Math.min(Math.max(edge, MIN_EDGE), MAX_EDGE, room * VIEWPORT_SHARE)
}

function longEdge(rect: FloatShape): number {
  return Math.max(rect.width, rect.height)
}

/** One coordinate held between `low` and `high`; an empty range pins it at `low`. */
function hold(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(value, high))
}

/**
 * Move a rectangle the least distance that puts it inside the bounds.
 * @param rect - a rectangle no larger than the bounds.
 * @param bounds - the viewport region.
 * @returns the rectangle at its size, inside the bounds.
 */
export function insideBounds(rect: FloatRect, bounds: FloatBounds): FloatRect {
  return { ...rect, x: hold(rect.x, 0, bounds.width - rect.width), y: hold(rect.y, bounds.top, bounds.height - rect.height) }
}

/**
 * Where a recorded panel draws: its long edge held to the range the viewport allows, at the nearest position inside the
 * viewport. A viewport change redraws the panel without changing its record.
 * @param stored - the recorded rectangle.
 * @param ratio - the panel's width over height.
 * @param bounds - the viewport region.
 * @returns the rectangle to draw.
 */
export function drawnRect(stored: FloatRect, ratio: number, bounds: FloatBounds): FloatRect {
  return insideBounds({ x: stored.x, y: stored.y, ...shapeOf(ratio, fittedEdge(longEdge(stored), ratio, bounds)) }, bounds)
}

/**
 * The size a new panel draws at: the initial long edge held to the range the viewport allows.
 * @param ratio - the panel's width over height.
 * @param bounds - the viewport region.
 * @returns the panel's size.
 */
export function initialShape(ratio: number, bounds: FloatBounds): FloatShape {
  return shapeOf(ratio, fittedEdge(INITIAL_EDGE, ratio, bounds))
}

/**
 * Reshape a recorded panel for a new ratio: its long edge and top-left corner stay, and the corner moves only as far
 * as drawing the new shape inside the viewport requires.
 * @param stored - the recorded rectangle.
 * @param ratio - the new width over height.
 * @param bounds - the viewport region.
 * @returns the rectangle to record.
 */
export function reshapedRect(stored: FloatRect, ratio: number, bounds: FloatBounds): FloatRect {
  const shape = shapeOf(ratio, longEdge(stored))
  const { x, y } = drawnRect({ x: stored.x, y: stored.y, ...shape }, ratio, bounds)
  return { x, y, ...shape }
}

function within(rect: FloatRect, bounds: FloatBounds): boolean {
  return rect.x >= 0 && rect.y >= bounds.top && rect.x + rect.width <= bounds.width && rect.y + rect.height <= bounds.height
}

/** Whether two rectangles share area; rectangles that only touch do not. */
function overlapping(a: FloatRect, b: FloatRect): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
}

/** Positions to the right of, left of, below, and above `neighbour`, `GAP` apart and aligned with its near edge. */
function besides(neighbour: FloatRect, shape: FloatShape): FloatRect[] {
  const { x, y, width, height } = neighbour
  return [
    { ...shape, x: x + width + GAP, y },
    { ...shape, x: x - shape.width - GAP, y },
    { ...shape, x, y: y + height + GAP },
    { ...shape, x, y: y - shape.height - GAP },
  ]
}

/**
 * Choose where a panel goes. A position qualifies when the panel lies entirely inside the viewport there and overlaps
 * no shown panel. A panel placed again keeps its current position if that qualifies. Otherwise the first panel takes
 * the default origin, and a later panel takes the first qualifying position beside a shown panel, in their order; when
 * none qualifies, it steps `CASCADE_STEP` down and right from the origin for each shown panel. Pass the rectangles
 * the shown panels draw at, so the choice matches what is on screen.
 * @param shape - the size the panel draws at.
 * @param shown - the drawn rectangles of the other panels.
 * @param bounds - the viewport region.
 * @param current - the top-left corner of a panel placed again.
 * @returns the panel's rectangle, inside the bounds.
 */
export function placedRect(
  shape: FloatShape, shown: readonly FloatRect[], bounds: FloatBounds, current?: Pick<FloatRect, 'x' | 'y'>,
): FloatRect {
  const candidates = shown.flatMap(neighbour => besides(neighbour, shape))
  if (current !== undefined) candidates.unshift({ ...shape, x: current.x, y: current.y })
  const free = candidates.find(rect => within(rect, bounds) && !shown.some(other => overlapping(other, rect)))
  if (free !== undefined) return free
  const step = shown.length * CASCADE_STEP
  return insideBounds({ ...shape, x: ORIGIN.x + step, y: ORIGIN.y + step }, bounds)
}

/** The displacement drawn for travel past an edge: it starts at the pointer's pace and approaches `RESISTANCE`. */
function resisted(overflow: number): number {
  return Math.sign(overflow) * RESISTANCE * (1 - Math.exp(-Math.abs(overflow) / RESISTANCE))
}

/**
 * Follow a move. The panel keeps its size; travel past a viewport edge draws resisted, and the release keeps the
 * nearest rectangle inside the viewport.
 * @param start - the rectangle drawn at the press.
 * @param dx - pointer travel across since the press.
 * @param dy - pointer travel down since the press.
 * @param bounds - the viewport region.
 * @param resist - whether travel past an edge draws resisted; otherwise the panel stops at the edge.
 * @returns the drawn rectangle and the kept one.
 */
export function movedFrame(start: FloatRect, dx: number, dy: number, bounds: FloatBounds, resist: boolean): DragFrame {
  const wanted = { ...start, x: start.x + dx, y: start.y + dy }
  const kept = insideBounds(wanted, bounds)
  if (!resist) return { drawn: kept, kept }
  return { drawn: { ...kept, x: kept.x + resisted(wanted.x - kept.x), y: kept.y + resisted(wanted.y - kept.y) }, kept }
}

/**
 * Follow a corner resize. The opposite corner stays fixed and the shape keeps `ratio`; pointer travel counts along the
 * panel's diagonal. The long edge stays in the range the viewport allows, and the dragged corner inside the viewport.
 * @param start - the rectangle drawn at the press.
 * @param corner - the dragged corner.
 * @param dx - pointer travel across since the press.
 * @param dy - pointer travel down since the press.
 * @param ratio - the panel's width over height.
 * @param bounds - the viewport region.
 * @returns the resized rectangle.
 */
export function resizedRect(
  start: FloatRect, corner: FloatCorner, dx: number, dy: number, ratio: number, bounds: FloatBounds,
): FloatRect {
  const west = corner === 'nw' || corner === 'sw'
  const north = corner === 'nw' || corner === 'ne'
  const fixedX = west ? start.x + start.width : start.x
  const fixedY = north ? start.y + start.height : start.y
  const { across, down } = proportions(ratio)
  const outward = (west ? -dx : dx) * across + (north ? -dy : dy) * down
  const roomX = west ? fixedX : bounds.width - fixedX
  const roomY = north ? fixedY - bounds.top : bounds.height - fixedY
  const edge = Math.min(
    fittedEdge(longEdge(start) + outward / (across * across + down * down), ratio, bounds), roomX / across, roomY / down)
  const { width, height } = shapeOf(ratio, edge)
  return { x: west ? fixedX - width : fixedX, y: north ? fixedY - height : fixedY, width, height }
}

/**
 * Compare two rectangles coordinate by coordinate.
 * @param a - one rectangle.
 * @param b - the other.
 * @returns whether they are equal.
 */
export function sameRect(a: FloatRect, b: FloatRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}
