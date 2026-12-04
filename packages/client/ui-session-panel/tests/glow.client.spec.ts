// @vitest-environment jsdom
/**
 * Unit tests for the Session panel toggle's border glow track geometry,
 * resize distance remapping, and Web Animations lifecycle controller.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  GLOW_MAX_DURATION_MS,
  GLOW_MIN_DURATION_MS,
  GLOW_SPEED_PX_PER_SECOND,
  buildGlowTrack,
  createBorderGlowController,
  remapGlowDistance,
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

  it('preserves screen X on horizontal edges for right-aligned and left-aligned resizes', () => {
    // Right-aligned expansion 28 -> 111: left edge shifts by -83px.
    // Center of narrow top edge is at x = 8 + 6 = 14 -> screen offset from right is 14px -> on wide box x = 97 -> u = 89.
    expect(remapGlowDistance(narrow, 6, wide, -83)).toBeCloseTo(89, 6)
    // Left-aligned expansion 28 -> 111: left edge stays at 0 -> u stays 6.
    expect(remapGlowDistance(narrow, 6, wide, 0)).toBeCloseTo(6, 6)
    // Right-aligned bottom edge: uOld = 6 from bottom-right arc -> xOld = 28 - 8 - 6 = 14 -> xNew = 97 -> uNew = 6.
    const narrowBottomBase = narrow.top + 2 * narrow.arc + narrow.side
    const wideBottomBase = wide.top + 2 * wide.arc + wide.side
    expect(remapGlowDistance(narrow, narrowBottomBase + 6, wide, -83)).toBeCloseTo(wideBottomBase + 6, 6)
    // External layout shift (e.g. sidebar opening by 300px) is clamped to the width delta.
    expect(remapGlowDistance(narrow, 6, wide, -383)).toBeCloseTo(89, 6)
    expect(remapGlowDistance(narrow, 6, wide, 300)).toBeCloseTo(6, 6)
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
      expect(remapGlowDistance(narrow, oldS, wide, -83)).toBeCloseTo(expected, 6)
    }
    // Sharp-corner boundary: distance equal to perimeter wraps to 0; corner fraction falls back to 0 when arc is 0.
    const sharp = buildGlowTrack(100, 28, 0)!
    expect(remapGlowDistance(sharp, sharp.perimeter, sharp, 0)).toBe(0)
    // Explicitly hit the zero-arc fallback branch when rounding pushes distance to the end of the left edge.
    const degenerate: typeof sharp = { ...sharp, side: sharp.side - 1 }
    expect(remapGlowDistance(degenerate, sharp.perimeter - 0.5, sharp, 0)).toBeCloseTo(2 * sharp.top + 2 * sharp.side, 6)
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

  function setup(initialRect: { left: number; width: number; height: number }, style?: {
    borderRadius?: string
    transitionDuration?: string
    opacity?: string
  }) {
    const glow = document.createElement('span')
    const disc = document.createElement('span')
    glow.append(disc)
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
    Object.defineProperty(disc, 'animate', {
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

    const controller = createBorderGlowController(glow, disc)
    return {
      glow,
      disc,
      controller,
      animations,
      observers,
      setRect: (next: { left: number; width: number; height: number }): void => {
        rect = { ...next }
        for (const entry of observers) entry.callback([], {} as ResizeObserver)
      },
    }
  }

  it('starts one linear animation, updates keyframes and remaps time on resize, and skips sub-epsilon noise', () => {
    const env = setup({ left: 100, width: 28, height: 28 })
    env.controller.setActive(true, false)
    expect(env.animations).toHaveLength(1)
    expect(env.disc.hasAttribute('data-active')).toBe(true)
    const anim = env.animations[0]!
    const initialDuration = anim.effect.duration

    // Sub-epsilon resize keeps the existing track without touching the animation.
    env.setRect({ left: 100, width: 28.01, height: 28 })
    expect(anim.effect.setKeyframes).not.toHaveBeenCalled()

    // Right-aligned expansion from 28 -> 111px updates duration and preserves screen position.
    anim.currentTime = (6 / buildGlowTrack(28, 28, 8)!.perimeter) * initialDuration
    env.setRect({ left: 17, width: 111, height: 28 })
    expect(anim.effect.setKeyframes).toHaveBeenCalledTimes(1)
    expect(anim.effect.updateTiming).toHaveBeenCalledTimes(1)
    const wide = buildGlowTrack(111, 28, 8)!
    expect(anim.effect.duration).toBeCloseTo(wide.duration, 4)
    expect(anim.currentTime).toBeCloseTo((89 / wide.perimeter) * wide.duration, 3)

    // Non-numeric currentTime falls back cleanly to 0 on resize.
    anim.currentTime = null
    env.setRect({ left: 10, width: 118, height: 28 })
    expect(anim.effect.setKeyframes).toHaveBeenCalledTimes(2)
  })

  it('pauses while fading out, resumes mid-fade, and cancels after transitionend or fallback timeout', () => {
    vi.useFakeTimers()
    const env = setup({ left: 100, width: 111, height: 28 }, { transitionDuration: '400ms' })
    env.controller.setActive(true, false)
    const anim = env.animations[0]!

    // Stop starts fade-out: animation pauses in place.
    env.controller.setActive(false, false)
    expect(anim.pause).toHaveBeenCalledTimes(1)
    expect(anim.cancel).not.toHaveBeenCalled()

    // Non-opacity or child transitionend does not cancel.
    const childEvent = new Event('transitionend', { bubbles: true })
    Object.defineProperty(childEvent, 'propertyName', { value: 'opacity' })
    env.disc.dispatchEvent(childEvent)
    const widthEvent = new Event('transitionend', { bubbles: true })
    Object.defineProperty(widthEvent, 'propertyName', { value: 'width' })
    env.glow.dispatchEvent(widthEvent)
    expect(anim.cancel).not.toHaveBeenCalled()

    // Resuming mid-fade plays the same animation without cancelling it.
    env.controller.setActive(true, false)
    expect(anim.play).toHaveBeenCalledTimes(1)
    expect(anim.cancel).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(anim.cancel).not.toHaveBeenCalled()

    // Stop again and finish via opacity transitionend.
    env.controller.setActive(false, false)
    const opacityEnd = new Event('transitionend', { bubbles: true })
    Object.defineProperty(opacityEnd, 'propertyName', { value: 'opacity' })
    env.glow.dispatchEvent(opacityEnd)
    expect(anim.cancel).toHaveBeenCalledTimes(1)
    expect(env.disc.hasAttribute('data-active')).toBe(false)
    expect(env.observers[0]!.disconnect).toHaveBeenCalledTimes(1)

    // Restart and verify the safety timer cancels when transitionend never fires.
    env.controller.setActive(true, false)
    const restarted = env.animations[1]!
    env.controller.setActive(false, false)
    vi.advanceTimersByTime(450)
    expect(restarted.cancel).toHaveBeenCalledTimes(1)
    expect(env.disc.hasAttribute('data-active')).toBe(false)
  })

  it('cancels immediately on reduced motion, zero transition duration, zero opacity, or dispose', () => {
    const immediate = setup({ left: 0, width: 100, height: 28 }, { transitionDuration: '0.4s' })
    immediate.controller.setActive(true, false)
    immediate.controller.setActive(false, true)
    expect(immediate.animations[0]!.cancel).toHaveBeenCalledTimes(1)

    const zeroDur = setup({ left: 0, width: 100, height: 28 }, { transitionDuration: '0s' })
    zeroDur.controller.setActive(true, false)
    zeroDur.controller.setActive(false, false)
    expect(zeroDur.animations[0]!.cancel).toHaveBeenCalledTimes(1)

    const emptyDur = setup({ left: 0, width: 100, height: 28 }, { transitionDuration: '0.4s' })
    emptyDur.controller.setActive(true, false)
    vi.spyOn(window, 'getComputedStyle').mockReturnValueOnce({ transitionDuration: '' } as CSSStyleDeclaration)
    emptyDur.controller.setActive(false, false)
    expect(emptyDur.animations[0]!.cancel).toHaveBeenCalledTimes(1)

    const hidden = setup({ left: 0, width: 100, height: 28 }, { transitionDuration: '0.4s', opacity: '0' })
    hidden.controller.setActive(true, false)
    hidden.controller.setActive(false, false)
    expect(hidden.animations[0]!.cancel).toHaveBeenCalledTimes(1)

    const disposed = setup({ left: 0, width: 100, height: 28 })
    disposed.controller.setActive(true, false)
    disposed.controller.dispose()
    expect(disposed.animations[0]!.cancel).toHaveBeenCalledTimes(1)
  })

  it('waits quietly when box is zero-sized or Web Animations API is absent', () => {
    const empty = setup({ left: 0, width: 0, height: 0 }, { borderRadius: '' })
    empty.controller.setActive(true, false)
    expect(empty.animations).toHaveLength(0)
    // Turning off before any animation started still disconnects the observer cleanly.
    empty.controller.setActive(false, false)
    expect(empty.observers[0]!.disconnect).toHaveBeenCalledTimes(1)

    const noWaapi = setup({ left: 0, width: 100, height: 28 })
    Reflect.deleteProperty(noWaapi.disc, 'animate')
    noWaapi.controller.setActive(true, false)
    expect(noWaapi.disc.hasAttribute('data-active')).toBe(false)
    noWaapi.controller.dispose()
  })
})
