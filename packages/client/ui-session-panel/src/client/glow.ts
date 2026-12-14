/**
 * Border glow motion for the Session panel toggle: builds a clockwise
 * rounded-rectangle transform track at a constant pixel speed and drives
 * compositor-eligible Web Animations on a solid leading bead followed by
 * overlapping radial-gradient tail beads that fade to transparent across 30% of
 * the perimeter, remapping smoothly when the toggle resizes.
 */

/** Target linear speed of the glow bar along the border, in CSS pixels per second. */
export const GLOW_SPEED_PX_PER_SECOND = 48

/** Shortest lap duration in milliseconds, keeping compact squares from spinning too quickly. */
export const GLOW_MIN_DURATION_MS = 3600

/** Longest lap duration in milliseconds, keeping wide multi-source pills responsive. */
export const GLOW_MAX_DURATION_MS = 6750

/** Share of the border perimeter covered by the moving gradient glow bar. */
export const GLOW_ARC_SHARE = 0.3

/** Minimum bar length in CSS pixels so compact squares keep a clear gradient tail. */
export const GLOW_MIN_ARC_LENGTH_PX = 30

/** Share of the bar length occupied by the solid leading head bead. */
const GLOW_HEAD_SHARE = 0.2

/** Minimum diameter of the solid leading head bead in CSS pixels. */
const GLOW_MIN_HEAD_PX = 6

/** Maximum diameter of the solid leading head bead in CSS pixels. */
const GLOW_MAX_HEAD_PX = 12

/** Ratio of the leading tail bead's radius to the solid head diameter, keeping it behind the leading tip. */
const GLOW_TAIL_MIN_RADIUS_RATIO = 0.92

/** Clearance kept between a trailing bead's radius and the shorter box side so it never reaches the opposite border. */
const GLOW_TAIL_OPPOSITE_CLEARANCE_PX = 4

/** Maximum trailing bead radius as a fraction of lag behind the leading tip, preventing corner-shortcut bleed ahead of the head. */
const GLOW_TAIL_LAG_RADIUS_RATIO = 0.72

/** Center-to-center spacing of overlapping tail beads as a fraction of the preceding bead's radius. */
const GLOW_TAIL_STEP_RATIO = 0.82

/** Minimum advance before appending a final cap bead instead of shifting the previous tail bead. */
const GLOW_TAIL_FINAL_MERGE_RATIO = 0.35

/** Tail opacity decay span along the normalized tail range. */
const GLOW_TAIL_DECAY_SPAN = 0.92

/** Tail opacity decay curve exponent. */
const GLOW_TAIL_DECAY_EXPONENT = 1.5

/** Tail opacity target scale factor behind the leading overlap disc. */
const GLOW_TAIL_DECAY_SCALE = 0.92

/** Relaxation passes that fit overlapping tail opacities to the target decay curve under source-over compositing. */
const GLOW_TAIL_OPACITY_FIT_STEPS = 8

/** Minimum fitted opacity for a trailing tail bead. */
const GLOW_TAIL_MIN_OPACITY = 0.02

/** Chord count per quarter-circle corner arc (max radial deviation < 0.3px at 8px radius). */
const CORNER_SEGMENTS = 3

/** Minimum change in box size or corner radius that rebuilds the animation track. */
const RESIZE_EPSILON_PX = 0.05

/** Extra slack beyond the opacity transition duration before the fallback timer cancels a paused glow. */
const FADE_FALLBACK_EXTRA_MS = 50

/** CSS class names applied to mounted solid head and gradient tail bead spans. */
export interface GlowBeadClasses {
  /** Class for the solid leading head bead. */
  readonly head: string | undefined
  /** Class for each radial-gradient tail bead that fades to transparent. */
  readonly tail: string | undefined
}

/** Layout specification for one compositor-animated bead along the border track. */
export interface GlowBeadSpec {
  /** Solid leading head or radial-gradient trailing tail bead. */
  readonly kind: 'head' | 'tail'
  /** Clockwise lag distance behind the leading tip of the bar, in CSS pixels. */
  readonly lag: number
  /** Circle diameter in CSS pixels. */
  readonly diameter: number
  /** Element opacity in `(0, 1]`. */
  readonly opacity: number
}

/** Precomputed rounded-rectangle perimeter track for one toggle box. */
export interface GlowTrack {
  /** Measured border-box width in CSS pixels. */
  readonly width: number
  /** Measured border-box height in CSS pixels. */
  readonly height: number
  /** Effective corner radius clamped to half the shorter side. */
  readonly radius: number
  /** Length of each horizontal straight edge. */
  readonly top: number
  /** Length of each vertical straight edge. */
  readonly side: number
  /** Arc length of one quarter-circle corner. */
  readonly arc: number
  /** Total clockwise perimeter length in CSS pixels. */
  readonly perimeter: number
  /** Duration of one full lap in milliseconds, clamped between {@link GLOW_MIN_DURATION_MS} and {@link GLOW_MAX_DURATION_MS}. */
  readonly duration: number
  /** Linearly spaced transform keyframes from offset 0 to 1 around the border. */
  readonly keyframes: Keyframe[]
}

/** Lifecycle controller for one toggle's border glow element pair. */
export interface BorderGlowController {
  /**
   * Update whether the glow should run. When turned off without `immediate`,
   * the animation pauses in place while the glow fades out and cancels once the
   * fade completes; when turned back on mid-fade it resumes without resetting.
   * @param active - whether work is ongoing and motion is allowed.
   * @param immediate - cancel immediately without waiting for the opacity fade (e.g. reduced motion).
   */
  setActive(active: boolean, immediate: boolean): void
  /** Cancel any animation, observer, listener, and timer on unmount. */
  dispose(): void
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function wrapDistance(distance: number, perimeter: number): number {
  return ((distance % perimeter) + perimeter) % perimeter
}

/**
 * Compute paint-ordered bead specifications for one border box: telescoping
 * radial-gradient tail beads that grow with lag behind the leading tip (kept
 * clear of both the leading tip and the opposite border) followed by the solid
 * leading head bead on top, spanning
 * `max(GLOW_MIN_ARC_LENGTH_PX, perimeter * GLOW_ARC_SHARE)`.
 * @param perimeter - total border perimeter in CSS pixels.
 * @param minSide - shorter box side in CSS pixels, bounding trailing bead radii clear of the opposite border.
 * @returns paint-ordered bead specifications ending with the solid leading head.
 */
export function glowBeadSpecs(perimeter: number, minSide: number): readonly GlowBeadSpec[] {
  const totalLength = Math.max(GLOW_MIN_ARC_LENGTH_PX, perimeter * GLOW_ARC_SHARE)
  const headDiameter = clamp(totalLength * GLOW_HEAD_SHARE, GLOW_MIN_HEAD_PX, GLOW_MAX_HEAD_PX)
  const minTailRadius = headDiameter * GLOW_TAIL_MIN_RADIUS_RATIO
  const maxTailRadius = Math.max(minTailRadius, minSide - GLOW_TAIL_OPPOSITE_CLEARANCE_PX)
  const tailSpan = totalLength - headDiameter
  let previous = { lag: headDiameter, radius: minTailRadius, target: 1, opacity: 1 }
  const tails = [previous]
  const makeTail = (beadLag: number, beadRadius: number): typeof previous => {
    const t = clamp((beadLag - headDiameter) / tailSpan, 0, 1)
    const target = ((1 - t * GLOW_TAIL_DECAY_SPAN) ** GLOW_TAIL_DECAY_EXPONENT) * GLOW_TAIL_DECAY_SCALE
    return { lag: beadLag, radius: beadRadius, target, opacity: target }
  }
  let lag = headDiameter + minTailRadius * GLOW_TAIL_STEP_RATIO
  while (true) {
    const radius = Math.min(maxTailRadius, Math.max(minTailRadius, lag * GLOW_TAIL_LAG_RADIUS_RATIO))
    if (lag + radius >= totalLength - 0.5) {
      const finalRadius = clamp(
        totalLength * (GLOW_TAIL_LAG_RADIUS_RATIO / (1 + GLOW_TAIL_LAG_RADIUS_RATIO)),
        minTailRadius,
        maxTailRadius,
      )
      const finalLag = totalLength - finalRadius
      const cap = makeTail(finalLag, finalRadius)
      if (finalLag - previous.lag > finalRadius * GLOW_TAIL_FINAL_MERGE_RATIO) {
        tails.push(cap)
      } else {
        previous.lag = cap.lag
        previous.radius = cap.radius
        previous.target = cap.target
        previous.opacity = cap.opacity
      }
      break
    }
    previous = makeTail(lag, radius)
    tails.push(previous)
    lag += radius * GLOW_TAIL_STEP_RATIO
  }

  const backToFront = tails.toReversed()
  for (let iter = 0; iter < GLOW_TAIL_OPACITY_FIT_STEPS; iter += 1) {
    for (const [index, bead] of tails.entries()) {
      if (index === 0) continue
      let alpha = 0
      for (const other of backToFront) {
        const weight = Math.max(0, 1 - Math.abs(bead.lag - other.lag) / other.radius)
        if (weight > 0) alpha += other.opacity * weight * (1 - alpha)
      }
      bead.opacity = clamp(bead.opacity * (bead.target / alpha), GLOW_TAIL_MIN_OPACITY, 1)
    }
  }

  const specs: GlowBeadSpec[] = backToFront.map(bead => ({
    kind: 'tail',
    lag: bead.lag,
    diameter: bead.radius * 2,
    opacity: bead.opacity,
  }))
  specs.push({
    kind: 'head',
    lag: headDiameter / 2,
    diameter: headDiameter,
    opacity: 1,
  })
  return specs
}

/**
 * Build the clockwise rounded-rectangle border track and Web Animations
 * keyframes for a box of the given size and corner radius.
 * @param width - border-box width in CSS pixels.
 * @param height - border-box height in CSS pixels.
 * @param radius - computed corner radius in CSS pixels.
 * @returns the track and keyframes, or null when the box has no area.
 */
export function buildGlowTrack(width: number, height: number, radius: number): GlowTrack | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
  const r = Number.isFinite(radius) ? clamp(radius, 0, Math.min(width, height) / 2) : 0
  const top = Math.max(0, width - 2 * r)
  const side = Math.max(0, height - 2 * r)
  const arc = (Math.PI / 2) * r
  const perimeter = 2 * top + 2 * side + 4 * arc

  const keyframes: Keyframe[] = []
  let distance = 0
  const push = (x: number, y: number, at: number): void => {
    keyframes.push({
      offset: at / perimeter,
      transform: `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`,
    })
  }
  const pushArc = (cx: number, cy: number, startAngle: number, endAngle: number, isFinal = false): void => {
    if (arc === 0) return
    const limit = isFinal ? CORNER_SEGMENTS - 1 : CORNER_SEGMENTS
    for (let step = 1; step <= limit; step += 1) {
      const fraction = step / CORNER_SEGMENTS
      const angle = startAngle + (endAngle - startAngle) * fraction
      push(cx + r * Math.cos(angle), cy + r * Math.sin(angle), distance + arc * fraction)
    }
    distance += arc
  }

  push(r, 0, 0)
  if (top > 0) {
    distance += top
    push(width - r, 0, distance)
  }
  pushArc(width - r, r, -Math.PI / 2, 0)
  if (side > 0) {
    distance += side
    push(width, height - r, distance)
  }
  pushArc(width - r, height - r, 0, Math.PI / 2)
  if (top > 0) {
    distance += top
    push(r, height, distance)
  }
  pushArc(r, height - r, Math.PI / 2, Math.PI)
  if (side > 0) {
    distance += side
    if (arc > 0) push(0, r, distance)
  }
  pushArc(r, r, Math.PI, Math.PI * 1.5, true)
  keyframes.push({
    offset: 1,
    transform: `translate3d(${r.toFixed(2)}px, 0.00px, 0)`,
  })

  return {
    width,
    height,
    radius: r,
    top,
    side,
    arc,
    perimeter,
    duration: clamp((perimeter / GLOW_SPEED_PX_PER_SECOND) * 1000, GLOW_MIN_DURATION_MS, GLOW_MAX_DURATION_MS),
    keyframes,
  }
}

/**
 * Map a clockwise perimeter distance from a previous box onto a resized box
 * while preserving each edge and corner arc's normalized progress, so the
 * beam's angular position on the border stays stable across width and height
 * transitions without corner stalls or cross-segment jumps.
 * @param previous - track the animation was running on.
 * @param distance - current clockwise distance along `previous` (any real number, wrapped modulo perimeter).
 * @param next - track for the resized box.
 * @returns the corresponding clockwise distance along `next`, in `[0, next.perimeter)`.
 */
export function remapGlowDistance(previous: GlowTrack, distance: number, next: GlowTrack): number {
  const s = wrapDistance(distance, previous.perimeter)

  // Segment 0: top straight edge, moving right.
  if (s < previous.top) {
    return (s / previous.top) * next.top
  }
  let base = previous.top
  // Segment 1: top-right corner arc.
  if (s < base + previous.arc) {
    return next.top + ((s - base) / previous.arc) * next.arc
  }
  base += previous.arc
  // Segment 2: right straight edge, moving down.
  if (s < base + previous.side) {
    return next.top + next.arc + ((s - base) / previous.side) * next.side
  }
  base += previous.side
  // Segment 3: bottom-right corner arc.
  if (s < base + previous.arc) {
    return next.top + next.arc + next.side + ((s - base) / previous.arc) * next.arc
  }
  base += previous.arc
  // Segment 4: bottom straight edge, moving left.
  if (s < base + previous.top) {
    return next.top + 2 * next.arc + next.side + ((s - base) / previous.top) * next.top
  }
  base += previous.top
  // Segment 5: bottom-left corner arc.
  if (s < base + previous.arc) {
    return 2 * next.top + 2 * next.arc + next.side + ((s - base) / previous.arc) * next.arc
  }
  base += previous.arc
  // Segment 6: left straight edge, moving up.
  if (s < base + previous.side) {
    return 2 * next.top + 3 * next.arc + next.side + ((s - base) / previous.side) * next.side
  }
  base += previous.side
  // Segment 7: top-left corner arc.
  const fraction = previous.arc > 0 ? (s - base) / previous.arc : 0
  return 2 * next.top + 3 * next.arc + 2 * next.side + fraction * next.arc
}

/** Parse the first computed `transition-duration` entry into milliseconds. */
function readTransitionDurationMs(element: HTMLElement): number {
  const match = /^\s*([0-9]*\.?[0-9]+)\s*(m?s)/.exec(getComputedStyle(element).transitionDuration)
  if (match === null) return 0
  const value = Number(match[1])
  return match[2] === 'ms' ? value : value * 1000
}

function applyBeadSpec(element: HTMLSpanElement, spec: GlowBeadSpec, classes: GlowBeadClasses): void {
  const className = spec.kind === 'head' ? classes.head : classes.tail
  element.className = className ?? ''
  const radius = spec.diameter / 2
  element.style.width = `${spec.diameter.toFixed(2)}px`
  element.style.margin = `${(-radius).toFixed(2)}px`
  element.style.opacity = spec.opacity === 1 ? '' : spec.opacity.toFixed(3)
}

/**
 * Create a border-glow controller for one toggle's glow overlay and masked
 * ring track. When active, it observes box resizes and drives
 * compositor-eligible linear `transform` Web Animations on a solid head bead
 * and overlapping gradient tail beads at {@link GLOW_SPEED_PX_PER_SECOND}. When
 * inactive, it holds no bead elements, animations, observer, listener, or timer.
 * @param glow - the border overlay element whose box defines the track and fade transition.
 * @param track - the masked ring element carrying `data-active` and hosting the bead spans.
 * @param beadClasses - CSS class names applied to head and tail bead spans.
 * @returns the controller.
 */
export function createBorderGlowController(
  glow: HTMLElement,
  track: HTMLElement,
  beadClasses: GlowBeadClasses,
): BorderGlowController {
  let entries: { readonly element: HTMLSpanElement; readonly animation: Animation }[] = []
  let currentTrack: GlowTrack | null = null
  let currentHeadLag = 0
  let observer: ResizeObserver | null = null
  let active = false
  let clearFadeWait: (() => void) | null = null

  const clearPendingFade = (): void => {
    clearFadeWait?.()
    clearFadeWait = null
  }

  const cancel = (): void => {
    clearPendingFade()
    for (const entry of entries) {
      entry.animation.cancel()
      entry.element.remove()
    }
    entries = []
    observer?.disconnect()
    observer = null
    track.removeAttribute('data-active')
    currentTrack = null
    currentHeadLag = 0
  }

  const sync = (): void => {
    const rect = glow.getBoundingClientRect()
    const radius = parseFloat(getComputedStyle(glow).borderTopLeftRadius) || 0
    const next = buildGlowTrack(rect.width, rect.height, radius)
    if (next === null) return
    if (
      currentTrack !== null
      && Math.abs(next.width - currentTrack.width) < RESIZE_EPSILON_PX
      && Math.abs(next.height - currentTrack.height) < RESIZE_EPSILON_PX
      && Math.abs(next.radius - currentTrack.radius) < RESIZE_EPSILON_PX
    ) {
      return
    }
    const specs = glowBeadSpecs(next.perimeter, Math.min(next.width, next.height))
    let tipDistance = 0
    const headEntry = entries.at(-1)
    if (headEntry === undefined || currentTrack === null) {
      if (typeof track.animate !== 'function') return
      track.setAttribute('data-active', '')
    } else {
      const rawTime = typeof headEntry.animation.currentTime === 'number' ? headEntry.animation.currentTime : 0
      const oldHeadCenter = ((rawTime % currentTrack.duration) / currentTrack.duration) * currentTrack.perimeter
      const oldTip = wrapDistance(oldHeadCenter + currentHeadLag, currentTrack.perimeter)
      tipDistance = remapGlowDistance(currentTrack, oldTip, next)
    }
    for (const removed of entries.splice(specs.length)) {
      removed.animation.cancel()
      removed.element.remove()
    }
    const doc = track.ownerDocument
    for (const [index, spec] of specs.entries()) {
      const beadTime = (wrapDistance(tipDistance - spec.lag, next.perimeter) / next.perimeter) * next.duration
      const existing = entries[index]
      if (existing !== undefined) {
        applyBeadSpec(existing.element, spec, beadClasses)
        const effect = existing.animation.effect as KeyframeEffect
        effect.setKeyframes(next.keyframes)
        effect.updateTiming({ duration: next.duration })
        existing.animation.currentTime = beadTime
      } else {
        const element = doc.createElement('span')
        applyBeadSpec(element, spec, beadClasses)
        track.append(element)
        const animation = element.animate(next.keyframes, {
          duration: next.duration,
          iterations: Infinity,
          easing: 'linear',
        })
        animation.currentTime = beadTime
        if (!active) animation.pause()
        entries.push({ element, animation })
      }
      currentHeadLag = spec.lag
    }
    currentTrack = next
  }

  return {
    setActive(nextActive: boolean, immediate: boolean): void {
      active = nextActive
      clearPendingFade()
      if (nextActive) {
        for (const entry of entries) entry.animation.play()
        sync()
        if (observer === null && typeof ResizeObserver === 'function') {
          observer = new ResizeObserver(() => { sync() })
          observer.observe(glow)
        }
        return
      }
      if (entries.length === 0) {
        cancel()
        return
      }
      const fadeMs = immediate ? 0 : readTransitionDurationMs(glow)
      if (fadeMs <= 0 || getComputedStyle(glow).opacity === '0') {
        cancel()
        return
      }
      for (const entry of entries) entry.animation.pause()
      const onTransitionEnd = (event: TransitionEvent): void => {
        if (event.target === glow && event.propertyName === 'opacity' && !active) cancel()
      }
      const timer = setTimeout(() => {
        /* v8 ignore next -- guard against a stale timer firing after active flipped back on. */
        if (!active) cancel()
      }, fadeMs + FADE_FALLBACK_EXTRA_MS)
      glow.addEventListener('transitionend', onTransitionEnd)
      clearFadeWait = (): void => {
        glow.removeEventListener('transitionend', onTransitionEnd)
        clearTimeout(timer)
      }
    },
    dispose(): void {
      active = false
      cancel()
    },
  }
}
