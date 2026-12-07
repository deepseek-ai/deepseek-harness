/**
 * Border glow motion for the Session panel toggle: builds a clockwise
 * rounded-rectangle transform track at a constant pixel speed and drives a
 * single compositor-eligible Web Animation whose distance remaps smoothly when
 * the toggle resizes.
 */

/** Target linear speed of the glow center along the border, in CSS pixels per second. */
export const GLOW_SPEED_PX_PER_SECOND = 72

/** Shortest lap duration in milliseconds, keeping compact squares from spinning too quickly. */
export const GLOW_MIN_DURATION_MS = 2400

/** Longest lap duration in milliseconds, keeping wide multi-source pills responsive. */
export const GLOW_MAX_DURATION_MS = 4500

/** Chord count per quarter-circle corner arc (max radial deviation < 0.3px at 8px radius). */
const CORNER_SEGMENTS = 3

/** Minimum change in box size or corner radius that rebuilds the animation track. */
const RESIZE_EPSILON_PX = 0.05

/** Extra slack beyond the opacity transition duration before the fallback timer cancels a paused glow. */
const FADE_FALLBACK_EXTRA_MS = 50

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
 * without backward jumps or speed surges. Horizontal edges preserve screen X
 * using the clamped left-edge shift, while vertical edges and corner arcs keep
 * their relative progress along the edge or arc they ride.
 * @param previous - track the animation was running on.
 * @param distance - current clockwise distance along `previous` (any real number, wrapped modulo perimeter).
 * @param next - track for the resized box.
 * @param deltaLeft - `nextRect.left - previousRect.left` in CSS pixels.
 * @returns the corresponding clockwise distance along `next`, in `[0, next.perimeter)`.
 */
export function remapGlowDistance(previous: GlowTrack, distance: number, next: GlowTrack, deltaLeft: number): number {
  const s = ((distance % previous.perimeter) + previous.perimeter) % previous.perimeter
  const widthDelta = next.width - previous.width
  // External layout shifts (such as a sidebar opening) move the whole button;
  // clamp to the shift attributable to this width change alone.
  const dx = clamp(deltaLeft, Math.min(0, -widthDelta), Math.max(0, -widthDelta))

  // Segment 0: top straight edge, moving right.
  if (s < previous.top) {
    return clamp(previous.radius + s - dx - next.radius, 0, next.top)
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
    const xOld = previous.width - previous.radius - (s - base)
    const xNew = clamp(xOld - dx, next.radius, next.width - next.radius)
    return next.top + 2 * next.arc + next.side + (next.width - next.radius - xNew)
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

/**
 * Create a border-glow controller for one toggle's glow overlay and moving disc.
 * When active, it observes box resizes and maintains one infinite linear
 * `transform` Web Animation on `disc` at {@link GLOW_SPEED_PX_PER_SECOND}.
 * When inactive, it holds no animation, observer, listener, or timer.
 * @param glow - the masked border overlay element whose box defines the track.
 * @param disc - the radial-gradient disc child animated around `glow`'s border.
 * @returns the controller.
 */
export function createBorderGlowController(glow: HTMLElement, disc: HTMLElement): BorderGlowController {
  let animation: Animation | null = null
  let track: GlowTrack | null = null
  let previousLeft = 0
  let observer: ResizeObserver | null = null
  let active = false
  let clearFadeWait: (() => void) | null = null

  const clearPendingFade = (): void => {
    clearFadeWait?.()
    clearFadeWait = null
  }

  const cancel = (): void => {
    clearPendingFade()
    animation?.cancel()
    animation = null
    observer?.disconnect()
    observer = null
    disc.removeAttribute('data-active')
    track = null
  }

  const sync = (): void => {
    const rect = glow.getBoundingClientRect()
    const radius = parseFloat(getComputedStyle(glow).borderTopLeftRadius) || 0
    const next = buildGlowTrack(rect.width, rect.height, radius)
    if (next === null) return
    if (
      track !== null
      && Math.abs(next.width - track.width) < RESIZE_EPSILON_PX
      && Math.abs(next.height - track.height) < RESIZE_EPSILON_PX
      && Math.abs(next.radius - track.radius) < RESIZE_EPSILON_PX
    ) {
      previousLeft = rect.left
      return
    }
    if (animation === null || track === null) {
      if (typeof disc.animate !== 'function') return
      disc.setAttribute('data-active', '')
      animation = disc.animate(next.keyframes, {
        duration: next.duration,
        iterations: Infinity,
        easing: 'linear',
      })
      track = next
      previousLeft = rect.left
      return
    }
    const rawTime = typeof animation.currentTime === 'number' ? animation.currentTime : 0
    const oldDistance = ((rawTime % track.duration) / track.duration) * track.perimeter
    const nextDistance = remapGlowDistance(track, oldDistance, next, rect.left - previousLeft)
    const effect = animation.effect as KeyframeEffect
    effect.setKeyframes(next.keyframes)
    effect.updateTiming({ duration: next.duration })
    animation.currentTime = (nextDistance / next.perimeter) * next.duration
    track = next
    previousLeft = rect.left
  }

  return {
    setActive(nextActive: boolean, immediate: boolean): void {
      active = nextActive
      clearPendingFade()
      if (nextActive) {
        animation?.play()
        sync()
        if (observer === null && typeof ResizeObserver === 'function') {
          observer = new ResizeObserver(() => { sync() })
          observer.observe(glow)
        }
        return
      }
      if (animation === null) {
        cancel()
        return
      }
      const fadeMs = immediate ? 0 : readTransitionDurationMs(glow)
      if (fadeMs <= 0 || getComputedStyle(glow).opacity === '0') {
        cancel()
        return
      }
      animation.pause()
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
