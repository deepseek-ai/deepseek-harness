// @vitest-environment jsdom
/**
 * Unit tests for the Session panel toggle's border glow track geometry,
 * resize distance remapping, and Web Animations lifecycle controller.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GLOW_ARC_SHARE,
  GLOW_MAX_DURATION_MS,
  GLOW_MIN_ARC_LENGTH_PX,
  GLOW_MIN_DURATION_MS,
  GLOW_SPEED_PX_PER_SECOND,
  buildGlowTrack,
  createBorderGlowController,
  glowBeadSpecs,
  remapGlowDistance,
  type GlowBeadClasses,
} from '../src/client/glow.ts'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('buildGlowTrack', () => {
  it('returns null for empty or non-finite boxes', () => {
    expect(buildGlowTrack(0, 28, 8)).toBeNull()
    expect(buildGlowTrack(110, 0, 8)).toBeNull()
    expect(buildGlowTrack(-10, 28, 8)).toBeNull()
    expect(buildGlowTrack(Number.NaN, 28, 8)).toBeNull()
    expect(buildGlowTrack(110, Number.POSITIVE_INFINITY, 8)).toBeNull()
  })

  it('scales duration with perimeter at target speed and clamps compact and wide boxes', () => {
    const square = buildGlowTrack(28, 28, 8)!
    const single = buildGlowTrack(111, 28, 8)!
    const wide = buildGlowTrack(180, 28, 8)!

    expect(square.duration).toBe(GLOW_MIN_DURATION_MS)
    expect(single.perimeter / (single.duration / 1000)).toBeCloseTo(GLOW_SPEED_PX_PER_SECOND, 6)
    expect(wide.duration).toBe(GLOW_MAX_DURATION_MS)

    for (const track of [square, single, wide]) {
      expect(track.keyframes[0]!.offset).toBe(0)
      expect(track.keyframes.at(-1)!.offset).toBe(1)
      expect(track.keyframes[0]!.transform).toBe(track.keyframes.at(-1)!.transform)
      // Offsets are strictly monotonic.
      for (let i = 1; i < track.keyframes.length; i += 1) {
        expect(Number(track.keyframes[i]!.offset)).toBeGreaterThan(Number(track.keyframes[i - 1]!.offset))
      }
    }
    expect(wide.duration).toBeGreaterThan(single.duration)
    expect(single.duration).toBeGreaterThan(square.duration)
  })

  it('handles sharp corners, non-finite radius, and full capsules without zero-length segments', () => {
    const sharp = buildGlowTrack(100, 28, 0)!
    expect(sharp.radius).toBe(0)
    expect(sharp.perimeter).toBe(256)
    expect(sharp.keyframes).toHaveLength(5)

    const fallback = buildGlowTrack(100, 28, Number.NaN)!
    expect(fallback.radius).toBe(0)

    const circle = buildGlowTrack(28, 28, 99)!
    expect(circle.radius).toBe(14)
    expect(circle.top).toBe(0)
    expect(circle.side).toBe(0)
    expect(circle.perimeter).toBeCloseTo(Math.PI * 28, 6)
  })
})

describe('remapGlowDistance', () => {
  const narrow = buildGlowTrack(28, 28, 8)!
  const wide = buildGlowTrack(111, 28, 8)!

  it('preserves normalized progress on horizontal edges across width changes', () => {
    // Midpoint of the narrow top edge (u = 6 of 12) stays at the midpoint of the wide top edge (u = 47.5 of 95).
    expect(remapGlowDistance(narrow, 6, wide)).toBeCloseTo(wide.top * 0.5, 6)
    // Quarter-way across the wide top edge maps back to quarter-way across the narrow top edge.
    expect(remapGlowDistance(wide, wide.top * 0.25, narrow)).toBeCloseTo(narrow.top * 0.25, 6)
    // Midpoint of the bottom straight edge stays at the bottom midpoint as width changes.
    const narrowBottomBase = narrow.top + 2 * narrow.arc + narrow.side
    const wideBottomBase = wide.top + 2 * wide.arc + wide.side
    expect(remapGlowDistance(narrow, narrowBottomBase + narrow.top * 0.5, wide)).toBeCloseTo(wideBottomBase + wide.top * 0.5, 6)
  })

  it('preserves relative progress on vertical edges and all four corner arcs, and wraps negative distances', () => {
    const cases = [
      // Top-right arc midpoint.
      [narrow.top + narrow.arc * 0.5, wide.top + wide.arc * 0.5],
      // Right edge midpoint.
      [narrow.top + narrow.arc + narrow.side * 0.5, wide.top + wide.arc + wide.side * 0.5],
      // Bottom-right arc midpoint.
      [narrow.top + narrow.arc + narrow.side + narrow.arc * 0.5, wide.top + wide.arc + wide.side + wide.arc * 0.5],
      // Bottom-left arc midpoint.
      [narrow.top * 2 + narrow.arc * 2 + narrow.side + narrow.arc * 0.5, wide.top * 2 + wide.arc * 2 + wide.side + wide.arc * 0.5],
      // Left edge midpoint.
      [narrow.top * 2 + narrow.arc * 3 + narrow.side + narrow.side * 0.5, wide.top * 2 + wide.arc * 3 + wide.side + wide.side * 0.5],
      // Top-left arc midpoint.
      [narrow.top * 2 + narrow.arc * 3 + narrow.side * 2 + narrow.arc * 0.5, wide.top * 2 + wide.arc * 3 + wide.side * 2 + wide.arc * 0.5],
      // Negative distance wraps around perimeter onto top-left arc.
      [-narrow.arc * 0.5, wide.perimeter - wide.arc * 0.5],
    ] as const
    for (const [oldS, expected] of cases) {
      expect(remapGlowDistance(narrow, oldS, wide)).toBeCloseTo(expected, 6)
    }
    // Sharp-corner boundary: distance equal to perimeter wraps to 0; corner fraction falls back to 0 when arc is 0.
    const sharp = buildGlowTrack(100, 28, 0)!
    expect(remapGlowDistance(sharp, sharp.perimeter, sharp)).toBe(0)
    // Explicitly hit the zero-arc fallback branch when rounding pushes distance to the end of the left edge.
    const degenerate: typeof sharp = { ...sharp, side: sharp.side - 1 }
    expect(remapGlowDistance(degenerate, sharp.perimeter - 0.5, sharp)).toBeCloseTo(2 * sharp.top + 2 * sharp.side, 6)
  })
})

describe('glowBeadSpecs', () => {
  it('builds a solid leading head and telescoping fading tail spanning 30% of the perimeter without reaching the opposite border', () => {
    for (const width of [28, 111, 180, 260]) {
      const track = buildGlowTrack(width, 28, 8)!
      const minSide = Math.min(track.width, track.height)
      const specs = glowBeadSpecs(track.perimeter, minSide)
      const head = specs.at(-1)!
      const tails = specs.slice(0, -1)

      expect(head.kind).toBe('head')
      expect(head.opacity).toBe(1)
      expect(head.diameter).toBeGreaterThanOrEqual(6)
      expect(head.diameter).toBeLessThanOrEqual(12)
      expect(head.lag).toBeCloseTo(head.diameter / 2, 6)

      // Every bead radius stays clear of the opposite border and never spills past the leading tip.
      for (const spec of specs) {
        const radius = spec.diameter / 2
        expect(radius).toBeLessThan(minSide)
        if (spec.kind === 'tail') expect(radius).toBeLessThan(spec.lag)
      }

      // Tail beads are ordered back-to-front with monotonically increasing opacity and span the full bar length.
      expect(tails.length).toBeGreaterThanOrEqual(2)
      expect(tails.every(spec => spec.kind === 'tail')).toBe(true)
      expect(tails.at(-1)!.opacity).toBe(1)
      expect(tails.at(-1)!.lag).toBeCloseTo(head.diameter, 6)
      const expectedTotal = Math.max(GLOW_MIN_ARC_LENGTH_PX, track.perimeter * GLOW_ARC_SHARE)
      expect(tails[0]!.lag + tails[0]!.diameter / 2).toBeCloseTo(expectedTotal, 6)
      for (let i = 1; i < tails.length; i += 1) {
        expect(tails[i]!.lag).toBeLessThan(tails[i - 1]!.lag)
        expect(tails[i]!.opacity).toBeGreaterThan(tails[i - 1]!.opacity)
      }
    }
    // Telescoping beads keep layer counts compact across square, single-source, and wide pills.
    expect(glowBeadSpecs(buildGlowTrack(28, 28, 8)!.perimeter, 28).length).toBeLessThanOrEqual(5)
    expect(glowBeadSpecs(buildGlowTrack(111, 28, 8)!.perimeter, 28).length).toBeLessThanOrEqual(6)
    expect(glowBeadSpecs(buildGlowTrack(260, 28, 8)!.perimeter, 28).length).toBeLessThanOrEqual(11)
  })
})

describe('createBorderGlowController', () => {
  interface FakeAnimation {
    currentTime: number | null
    play: ReturnType<typeof vi.fn>
    pause: ReturnType<typeof vi.fn>
    cancel: ReturnType<typeof vi.fn>
    effect: {
      keyframes: Keyframe[]
      duration: number
      setKeyframes: ReturnType<typeof vi.fn>
      updateTiming: ReturnType<typeof vi.fn>
    }
  }

  const originalAnimate = Object.getOwnPropertyDescriptor(Element.prototype, 'animate')

  afterEach(() => {
    if (originalAnimate !== undefined) {
      Object.defineProperty(Element.prototype, 'animate', originalAnimate)
    } else {
      Reflect.deleteProperty(Element.prototype, 'animate')
    }
  })

  function setup(initialRect: { left: number; width: number; height: number }, style?: {
    borderRadius?: string
    transitionDuration?: string
    opacity?: string
    beadClasses?: GlowBeadClasses | null
  }) {
    const glow = document.createElement('span')
    const track = document.createElement('span')
    glow.append(track)
    document.body.append(glow)
    glow.style.borderTopLeftRadius = style?.borderRadius ?? '8px'
    glow.style.transitionDuration = style?.transitionDuration ?? '0.4s'
    glow.style.opacity = style?.opacity ?? '1'

    let rect = { ...initialRect }
    vi.spyOn(glow, 'getBoundingClientRect').mockImplementation(() => ({
      left: rect.left,
      top: 0,
      right: rect.left + rect.width,
      bottom: rect.height,
      width: rect.width,
      height: rect.height,
      x: rect.left,
      y: 0,
      toJSON: () => ({}),
    }))

    const animations: FakeAnimation[] = []
    Object.defineProperty(Element.prototype, 'animate', {
      configurable: true,
      value: vi.fn((keyframes: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) => {
        const duration = typeof options === 'number' ? options : Number(options?.duration ?? 0)
        const effect = {
          keyframes: Array.isArray(keyframes) ? keyframes : [],
          duration,
          setKeyframes: vi.fn((next: Keyframe[]) => { effect.keyframes = next }),
          updateTiming: vi.fn((timing: { duration?: number }) => {
            if (timing.duration !== undefined) effect.duration = timing.duration
          }),
        }
        const anim: FakeAnimation = {
          currentTime: 0,
          play: vi.fn(),
          pause: vi.fn(),
          cancel: vi.fn(),
          effect,
        }
        animations.push(anim)
        return anim
      }),
    })

    const observers: { callback: ResizeObserverCallback; disconnect: ReturnType<typeof vi.fn>; observe: ReturnType<typeof vi.fn> }[] = []
    vi.stubGlobal('ResizeObserver', class {
      readonly observe = vi.fn()
      readonly unobserve = vi.fn()
      readonly disconnect = vi.fn()
      constructor(callback: ResizeObserverCallback) {
        observers.push({ callback, disconnect: this.disconnect, observe: this.observe })
      }
    })

    const beadClasses: GlowBeadClasses = style?.beadClasses === null
      ? { head: undefined, tail: undefined }
      : (style?.beadClasses ?? { head: 'bead-head', tail: 'bead-tail' })
    const controller = createBorderGlowController(glow, track, beadClasses)
    return {
      glow,
      track,
      controller,
      animations,
      observers,
      setRect: (next: { left: number; width: number; height: number }): void => {
        rect = { ...next }
        for (const entry of observers) entry.callback([], {} as ResizeObserver)
      },
    }
  }

  it('starts beads for the current perimeter, grows and shrinks bead count across resizes, and skips sub-epsilon noise', () => {
    const env = setup({ left: 100, width: 28, height: 28 })
    env.controller.setActive(true, false)
    const square = buildGlowTrack(28, 28, 8)!
    const squareSpecs = glowBeadSpecs(square.perimeter, 28)
    expect(env.animations).toHaveLength(squareSpecs.length)
    expect(env.track.children).toHaveLength(squareSpecs.length)
    expect(env.track.children[0]!.className).toBe('bead-tail')
    expect(env.track.children[squareSpecs.length - 1]!.className).toBe('bead-head')
    expect(env.track.hasAttribute('data-active')).toBe(true)
    const initialHead = env.animations[squareSpecs.length - 1]!
    const initialHeadSpec = squareSpecs.at(-1)!

    // Sub-epsilon resize keeps the existing track without touching the animation.
    env.setRect({ left: 100, width: 28.01, height: 28 })
    expect(initialHead.effect.setKeyframes).not.toHaveBeenCalled()

    // Expansion from 28 -> 111px updates duration, preserves top-edge midpoint progress, and appends beads.
    const tipAtSix = ((6 - initialHeadSpec.lag) % square.perimeter + square.perimeter) % square.perimeter
    initialHead.currentTime = (tipAtSix / square.perimeter) * square.duration
    env.setRect({ left: 17, width: 111, height: 28 })
    const wide = buildGlowTrack(111, 28, 8)!
    const wideSpecs = glowBeadSpecs(wide.perimeter, 28)
    expect(env.track.children).toHaveLength(wideSpecs.length)
    expect(env.animations).toHaveLength(wideSpecs.length)
    expect(env.track.children[wideSpecs.length - 1]!.className).toBe('bead-head')
    expect(env.track.children[squareSpecs.length - 1]!.className).toBe('bead-tail')
    expect(initialHead.effect.setKeyframes).toHaveBeenCalledTimes(1)
    expect(initialHead.effect.updateTiming).toHaveBeenCalledTimes(1)
    expect(initialHead.effect.duration).toBeCloseTo(wide.duration, 4)
    const expectedTip = wide.top * 0.5
    for (let i = 0; i < wideSpecs.length; i += 1) {
      const expectedDistance = ((expectedTip - wideSpecs[i]!.lag) % wide.perimeter + wide.perimeter) % wide.perimeter
      expect(env.animations[i]!.currentTime).toBeCloseTo((expectedDistance / wide.perimeter) * wide.duration, 3)
    }

    // Shrinking back to 28px cancels and removes the extra beads and restores head class on the last bead.
    env.setRect({ left: 100, width: 28, height: 28 })
    expect(env.track.children).toHaveLength(squareSpecs.length)
    expect(env.track.children[squareSpecs.length - 1]!.className).toBe('bead-head')
    for (let i = squareSpecs.length; i < wideSpecs.length; i += 1) {
      expect(env.animations[i]!.cancel).toHaveBeenCalledTimes(1)
    }

    // Non-numeric currentTime falls back cleanly to 0 on resize.
    initialHead.currentTime = null
    env.setRect({ left: 10, width: 118, height: 28 })
    expect(initialHead.effect.setKeyframes).toHaveBeenCalledTimes(3)
  })

  it('pauses all beads while fading out, keeps beads added mid-fade paused, resumes, and cancels after transitionend or fallback timeout', () => {
    vi.useFakeTimers()
    const env = setup({ left: 100, width: 28, height: 28 }, { transitionDuration: '400ms', beadClasses: null })
    env.controller.setActive(true, false)
    const initialCount = env.animations.length
    const lead = env.animations[0]!
    expect(env.track.children[0]!.className).toBe('')

    // Stop starts fade-out: animation pauses in place.
    env.controller.setActive(false, false)
    expect(lead.pause).toHaveBeenCalledTimes(1)
    expect(lead.cancel).not.toHaveBeenCalled()

    // Expanding while paused mounts extra beads already paused.
    env.setRect({ left: 17, width: 111, height: 28 })
    expect(env.animations.length).toBeGreaterThan(initialCount)
    for (const anim of env.animations.slice(initialCount)) {
      expect(anim.pause).toHaveBeenCalledTimes(1)
    }

    // Non-opacity or child transitionend does not cancel.
    const childEvent = new Event('transitionend', { bubbles: true })
    Object.defineProperty(childEvent, 'propertyName', { value: 'opacity' })
    env.track.dispatchEvent(childEvent)
    const widthEvent = new Event('transitionend', { bubbles: true })
    Object.defineProperty(widthEvent, 'propertyName', { value: 'width' })
    env.glow.dispatchEvent(widthEvent)
    expect(lead.cancel).not.toHaveBeenCalled()

    // Resuming mid-fade plays every bead without cancelling it.
    env.controller.setActive(true, false)
    for (const anim of env.animations) {
      expect(anim.play).toHaveBeenCalledTimes(1)
      expect(anim.cancel).not.toHaveBeenCalled()
    }
    vi.advanceTimersByTime(1000)
    expect(lead.cancel).not.toHaveBeenCalled()

    // Stop again and finish via opacity transitionend.
    env.controller.setActive(false, false)
    const opacityEnd = new Event('transitionend', { bubbles: true })
    Object.defineProperty(opacityEnd, 'propertyName', { value: 'opacity' })
    env.glow.dispatchEvent(opacityEnd)
    for (const anim of env.animations) expect(anim.cancel).toHaveBeenCalledTimes(1)
    expect(env.track.children).toHaveLength(0)
    expect(env.track.hasAttribute('data-active')).toBe(false)
    expect(env.observers[0]!.disconnect).toHaveBeenCalledTimes(1)

    // Restart and verify the safety timer cancels when transitionend never fires.
    const beforeRestart = env.animations.length
    env.controller.setActive(true, false)
    const restarted = env.animations.slice(beforeRestart)
    expect(restarted.length).toBeGreaterThan(0)
    env.controller.setActive(false, false)
    vi.advanceTimersByTime(450)
    for (const anim of restarted) expect(anim.cancel).toHaveBeenCalledTimes(1)
    expect(env.track.children).toHaveLength(0)
    expect(env.track.hasAttribute('data-active')).toBe(false)
  })

  it('cancels immediately on reduced motion, zero transition duration, zero opacity, or dispose', () => {
    const immediate = setup({ left: 0, width: 100, height: 28 }, { transitionDuration: '0.4s' })
    immediate.controller.setActive(true, false)
    immediate.controller.setActive(false, true)
    expect(immediate.animations.every(anim => anim.cancel.mock.calls.length === 1)).toBe(true)

    const zeroDur = setup({ left: 0, width: 100, height: 28 }, { transitionDuration: '0s' })
    zeroDur.controller.setActive(true, false)
    zeroDur.controller.setActive(false, false)
    expect(zeroDur.animations.every(anim => anim.cancel.mock.calls.length === 1)).toBe(true)

    const emptyDur = setup({ left: 0, width: 100, height: 28 }, { transitionDuration: '0.4s' })
    emptyDur.controller.setActive(true, false)
    vi.spyOn(window, 'getComputedStyle').mockReturnValueOnce({ transitionDuration: '' } as CSSStyleDeclaration)
    emptyDur.controller.setActive(false, false)
    expect(emptyDur.animations.every(anim => anim.cancel.mock.calls.length === 1)).toBe(true)

    const hidden = setup({ left: 0, width: 100, height: 28 }, { transitionDuration: '0.4s', opacity: '0' })
    hidden.controller.setActive(true, false)
    hidden.controller.setActive(false, false)
    expect(hidden.animations.every(anim => anim.cancel.mock.calls.length === 1)).toBe(true)

    const disposed = setup({ left: 0, width: 100, height: 28 })
    disposed.controller.setActive(true, false)
    disposed.controller.dispose()
    expect(disposed.animations.every(anim => anim.cancel.mock.calls.length === 1)).toBe(true)
    expect(disposed.track.children).toHaveLength(0)
  })

  it('waits quietly when box is zero-sized or Web Animations API is absent', () => {
    const empty = setup({ left: 0, width: 0, height: 0 }, { borderRadius: '' })
    empty.controller.setActive(true, false)
    expect(empty.animations).toHaveLength(0)
    // Turning off before any animation started still disconnects the observer cleanly.
    empty.controller.setActive(false, false)
    expect(empty.observers[0]!.disconnect).toHaveBeenCalledTimes(1)

    const noWaapi = setup({ left: 0, width: 100, height: 28 })
    Reflect.deleteProperty(Element.prototype, 'animate')
    noWaapi.controller.setActive(true, false)
    expect(noWaapi.track.hasAttribute('data-active')).toBe(false)
    expect(noWaapi.track.children).toHaveLength(0)
    noWaapi.controller.dispose()
  })
})
