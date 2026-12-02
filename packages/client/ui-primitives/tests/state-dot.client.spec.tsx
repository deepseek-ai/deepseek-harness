// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'

afterEach(cleanup)
afterEach(() => { Reflect.deleteProperty(document, 'timeline') })

const PHASE = '--dsh-state-dot-phase'

/** The phase delay the loader wrote to an element's inline style. */
function phase(element: HTMLElement): string {
  return element.style.getPropertyValue(PHASE)
}

/**
 * Present the document timeline clock `animationstart` handlers observe.
 * @param currentTime - frame time in ms, `null` for a stopped timeline, or `undefined` for no timeline.
 */
function observeTimelineAt(currentTime: number | null | undefined): void {
  Object.defineProperty(document, 'timeline', {
    configurable: true,
    value: currentTime === undefined ? undefined : { currentTime },
  })
}

/**
 * Take control of frame scheduling so the loader's frame anchor is observable.
 * @returns the pending frame callbacks, a runner for them, and the spies.
 */
function captureFrames() {
  const pending = new Map<number, FrameRequestCallback>()
  let nextId = 1
  const raf = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
    const id = nextId
    nextId += 1
    pending.set(id, callback)
    return id
  })
  const cancel = vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation((id) => {
    pending.delete(id)
  })
  return {
    raf,
    cancel,
    /** Frame callbacks still scheduled. */
    pending: () => pending.size,
    /** Run every pending callback with one frame timestamp. */
    run: (timestamp: number) => {
      const due = [...pending.values()]
      pending.clear()
      for (const callback of due) callback(timestamp)
    },
    restore: () => {
      raf.mockRestore()
      cancel.mockRestore()
    },
  }
}

/** Dispatch the three animationstart reports Chromium emits in one frame for a run. */
function reportStarts(root: HTMLElement, observedAt: number): void {
  observeTimelineAt(observedAt)
  const rotor = root.querySelector('[data-side]')!.parentElement!
  rotor.dispatchEvent(new Event('animationstart', { bubbles: true }))
  for (const arc of root.querySelectorAll('[data-side]')) {
    arc.firstElementChild!.dispatchEvent(new Event('animationstart', { bubbles: true }))
  }
}

describe('StateDot', () => {
  it.each(['done', 'warning', 'ongoing', 'error', 'idle'] as const)('renders state %s as data-state', (state) => {
    const { container } = render(<StateDot state={state} />)
    const dot = container.firstElementChild as HTMLElement
    expect(dot.dataset['state']).toBe(state)
    expect(dot.getAttribute('aria-hidden')).toBe('true')
  })

  it('renders solid states as a dot and ongoing as one arc inside two clip windows', () => {
    const { container, rerender } = render(<StateDot state="done" />)
    expect(container.firstElementChild?.tagName).toBe('SPAN')
    rerender(<StateDot state="ongoing" />)
    const spinner = container.firstElementChild as HTMLElement
    expect(spinner.dataset['state']).toBe('ongoing')
    // Each half-width window clips one copy of the ring; rotating them against
    // each other is what opens and closes the arc.
    const sides = [...spinner.querySelectorAll<HTMLElement>('[data-side]')]
    expect(sides.map(side => side.dataset['side'])).toEqual(['left', 'right'])
    expect(sides.map(side => side.firstElementChild === null)).toEqual([false, false])
  })

  it('sizes via the size prop in both shapes', () => {
    const { container, rerender } = render(<StateDot state="done" size={12} />)
    const dot = container.firstElementChild as HTMLElement
    expect(dot.style.width).toBe('12px')
    expect(dot.style.height).toBe('12px')
    rerender(<StateDot state="ongoing" size={12} />)
    const ring = container.firstElementChild as HTMLElement
    expect(ring.style.width).toBe('12px')
    expect(ring.style.height).toBe('12px')
  })

  it('defaults solid dots to 10px and the ongoing loader to 14px', () => {
    const { container, rerender } = render(<StateDot state="done" />)
    const dot = container.firstElementChild as HTMLElement
    expect(dot.style.width).toBe('10px')
    expect(dot.style.height).toBe('10px')
    rerender(<StateDot state="ongoing" />)
    const spinner = container.firstElementChild as HTMLElement
    expect(spinner.style.width).toBe('14px')
    expect(spinner.style.height).toBe('14px')
  })

  it('scales the ring stroke and its inset with the glyph size', () => {
    const { container } = render(<StateDot state="ongoing" size={24} />)
    const spinner = container.firstElementChild as HTMLElement
    expect(spinner.style.getPropertyValue('--dsh-state-dot-stroke')).toBe('2px')
    expect(spinner.style.getPropertyValue('--dsh-state-dot-inset')).toBe('1.5px')
  })

  it('rejects unknown states at the type level', () => {
    const bad = (state: StateDotState) => state
    // @ts-expect-error 'paused' is not one of the five states
    expect(bad('paused')).toBe('paused')
  })
})

it('renders completed steps with a check and pending steps without one', () => {
  const { container, rerender } = render(<StateDot state="done" appearance="step" size={16} />)
  expect(container.querySelector('[data-state="done"] svg')).toBeTruthy()
  rerender(<StateDot state="idle" appearance="step" size={16} />)
  expect(container.querySelector('[data-state="idle"] svg')).toBeNull()
  expect(container.firstElementChild?.className).toContain('step')
})

describe('StateDot ongoing animation ownership', () => {
  it('leaves the loader\'s animation timing to CSS', () => {
    // jsdom implements no Web Animations; observe whether the component asks for any.
    const getAnimations = vi.fn((): Animation[] => [])
    Object.defineProperty(Element.prototype, 'getAnimations', { value: getAnimations, configurable: true })
    const computedStyle = vi.spyOn(window, 'getComputedStyle')
    const frames = captureFrames()
    try {
      const { container, unmount } = render(<StateDot state="ongoing" />)
      const left = container.querySelector('[data-side="left"]')
      expect(left).not.toBeNull()
      // Neither the mount nor an animation restart may inspect the animation list or computed style.
      left?.dispatchEvent(new Event('animationstart', { bubbles: true }))
      unmount()
      expect(getAnimations).not.toHaveBeenCalled()
      expect(computedStyle).not.toHaveBeenCalled()
    } finally {
      frames.restore()
      computedStyle.mockRestore()
      Reflect.deleteProperty(Element.prototype, 'getAnimations')
    }
  })
})

describe('StateDot loader phase', () => {
  it('anchors on the commit instant, then on the one frame it schedules', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(2300)
    const frames = captureFrames()
    try {
      const { container } = render(<StateDot state="ongoing" />)
      const root = container.firstElementChild as HTMLElement
      expect(phase(root)).toBe('-800ms')
      expect(frames.pending()).toBe(1)
      frames.run(2316.75)
      expect(phase(root)).toBe('-816.75ms')
      expect(frames.pending()).toBe(0)
    } finally {
      frames.restore()
      now.mockRestore()
    }
  })

  it('keeps the frame anchor over the first run and re-aligns a restart on a fresh frame', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(2300)
    const frames = captureFrames()
    try {
      const { container } = render(<StateDot state="ongoing" />)
      const root = container.firstElementChild as HTMLElement
      frames.run(2316.75)
      // The rotor is the element that carries the two clip windows.
      const rotor = root.querySelector('[data-side]')!.parentElement!
      const arcs = [...root.querySelectorAll('[data-side]')]
      expect(arcs).toHaveLength(2)

      // Chromium dispatches the three animations of the first run in the frame
      // after the anchored one, 16.666 ms later at 60 Hz; those events leave
      // the phase alone.
      now.mockReturnValue(5000)
      observeTimelineAt(2333.416)
      rotor.dispatchEvent(new Event('animationstart', { bubbles: true }))
      expect(phase(root)).toBe('-816.75ms')
      for (const arc of arcs) {
        arc.firstElementChild!.dispatchEvent(new Event('animationstart', { bubbles: true }))
      }
      expect(phase(root)).toBe('-816.75ms')

      // A start reported in a later frame — a restart after the element moved,
      // or a first report held back by a long task — cannot reuse the run in
      // progress. Suspend its animations; the next anchoring frame restores
      // them with the delay convention of every other loader.
      rotor.dispatchEvent(new Event('animationcancel', { bubbles: true }))
      observeTimelineAt(6233.416)
      rotor.dispatchEvent(new Event('animationstart', { bubbles: true }))
      expect(phase(root)).toBe('-816.75ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(true)
      expect(frames.pending()).toBe(1)
      // The suspension's own cancellations are expected and change nothing.
      rotor.dispatchEvent(new Event('animationcancel', { bubbles: true }))
      expect(frames.pending()).toBe(1)
      // The same run's other two reports do not schedule a second alignment.
      for (const arc of arcs) {
        arc.firstElementChild!.dispatchEvent(new Event('animationstart', { bubbles: true }))
      }
      expect(frames.pending()).toBe(1)

      // A frame callback may run later in this same frame; it must leave the
      // suspension in place through this frame's style update.
      frames.run(6233.416)
      expect(phase(root)).toBe('-816.75ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(true)
      expect(frames.pending()).toBe(1)

      frames.run(6250)
      expect(phase(root)).toBe('-250ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(false)
      // The first cadence sample is the anchoring frame itself.
      expect(frames.pending()).toBe(1)

      // The restored run is on probation: its report is only a candidate while
      // two following frame timestamps measure how soon it actually started.
      observeTimelineAt(6266.666)
      rotor.dispatchEvent(new Event('animationstart', { bubbles: true }))
      for (const arc of arcs) arc.firstElementChild!.dispatchEvent(new Event('animationstart', { bubbles: true }))
      expect(phase(root)).toBe('-250ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(false)
      expect(frames.pending()).toBe(1)
      frames.run(6266.666)
      expect(frames.pending()).toBe(1)
      frames.run(6283.333)
      expect(frames.pending()).toBe(1)
      frames.run(6300)
      frames.run(6316.666)
      frames.run(6333.333)
      expect(phase(root)).toBe('-250ms')
      expect(frames.pending()).toBe(0)
      expect(root.hasAttribute('data-state-dot-restart')).toBe(false)

      // A different batch with no cancellation in between is defensive: the
      // single accepted batch cannot be reused, so it is suspended again.
      reportStarts(root, 6300)
      expect(phase(root)).toBe('-250ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(true)
      expect(frames.pending()).toBe(1)
    } finally {
      frames.restore()
      now.mockRestore()
    }
  })

  it('re-aligns a first run that begins in a later frame than the one it scheduled', () => {
    // Mounted while reduced motion is on: no animation starts, but the frame
    // is still requested and anchors. The user then turns reduced motion off,
    // and the first run starts hundreds of milliseconds later.
    const now = vi.spyOn(performance, 'now').mockReturnValue(2300)
    const frames = captureFrames()
    try {
      const { container } = render(<StateDot state="ongoing" />)
      const root = container.firstElementChild as HTMLElement
      frames.run(2316.75)
      expect(phase(root)).toBe('-816.75ms')
      now.mockReturnValue(4720)
      observeTimelineAt(2717)
      const rotor = root.querySelector('[data-side]')!.parentElement!
      const arcs = [...root.querySelectorAll('[data-side]')]
      rotor.dispatchEvent(new Event('animationstart', { bubbles: true }))
      for (const arc of arcs) arc.firstElementChild!.dispatchEvent(new Event('animationstart', { bubbles: true }))
      // The stale run is suspended rather than having its delay rewritten by
      // the reporting delay; a fresh frame supplies the new anchor.
      expect(phase(root)).toBe('-816.75ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(true)
      expect(frames.pending()).toBe(1)
      frames.run(2733.75)
      expect(phase(root)).toBe('-1233.75ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(false)
      expect(frames.pending()).toBe(1)

      // Reports arrive in the first following frame; the third timestamp decides.
      frames.run(2750.416)
      reportStarts(root, 2750.416)
      expect(phase(root)).toBe('-1233.75ms')
      expect(frames.pending()).toBe(1)
      frames.run(2767.083)
      frames.run(2783.75)
      frames.run(2800.416)
      frames.run(2817.083)
      expect(phase(root)).toBe('-1233.75ms')
      expect(frames.pending()).toBe(0)
    } finally {
      frames.restore()
      now.mockRestore()
    }
  })

  it('keeps on-time reports after re-aligning at a sustained slow frame cadence', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(2300)
    const frames = captureFrames()
    try {
      const { container } = render(<StateDot state="ongoing" />)
      const root = container.firstElementChild as HTMLElement
      frames.run(2316)
      const rotor = root.querySelector('[data-side]')!.parentElement!
      const arcs = [...root.querySelectorAll('[data-side]')]
      now.mockReturnValue(5000)

      // At ~20 fps the creation run reports 184 ms after its single anchor,
      // outside the creation-only window.
      observeTimelineAt(2500)
      rotor.dispatchEvent(new Event('animationstart', { bubbles: true }))
      for (const arc of arcs) arc.firstElementChild!.dispatchEvent(new Event('animationstart', { bubbles: true }))
      expect(root.hasAttribute('data-state-dot-restart')).toBe(true)
      expect(frames.pending()).toBe(1)

      // The next frame arrives 50 ms later and restores the run; recovery then
      // samples the next five frames, also 50 ms apart.
      frames.run(2500)
      frames.run(2550)
      expect(phase(root)).toBe('-1050ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(false)
      expect(frames.pending()).toBe(1)
      frames.run(2600)
      expect(frames.pending()).toBe(1)
      frames.run(2650)
      expect(frames.pending()).toBe(1)

      // The slow cadence repeats in every sampled interval, so the run started
      // on its first rendered frame and is accepted without another write.
      reportStarts(root, 2650)
      frames.run(2700)
      frames.run(2750)
      frames.run(2800)
      expect(phase(root)).toBe('-1050ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(false)
      expect(frames.pending()).toBe(0)
    } finally {
      frames.restore()
      now.mockRestore()
    }
  })

  it('re-aligns a restored run whose first frame another long task held back', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(2300)
    const frames = captureFrames()
    try {
      const { container } = render(<StateDot state="ongoing" />)
      const root = container.firstElementChild as HTMLElement
      frames.run(2316)
      const rotor = root.querySelector('[data-side]')!.parentElement!
      const arcs = [...root.querySelectorAll('[data-side]')]
      now.mockReturnValue(5000)

      // The anchored run reports on time and establishes its one accepted batch.
      observeTimelineAt(2332.666)
      rotor.dispatchEvent(new Event('animationstart', { bubbles: true }))
      for (const arc of arcs) arc.firstElementChild!.dispatchEvent(new Event('animationstart', { bubbles: true }))
      expect(phase(root)).toBe('-816ms')

      // A real restart reports after a 400 ms task held back its delivery.
      rotor.dispatchEvent(new Event('animationcancel', { bubbles: true }))
      observeTimelineAt(6233)
      rotor.dispatchEvent(new Event('animationstart', { bubbles: true }))
      expect(root.hasAttribute('data-state-dot-restart')).toBe(true)
      expect(frames.pending()).toBe(1)

      // The next rendered frame anchors the restored run at 7433.
      frames.run(7433)
      expect(phase(root)).toBe('-1433ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(false)
      expect(frames.pending()).toBe(1)

      // A second task delays the next frame by 217 ms and the engine starts the
      // run there. Its reports arrive one normal frame later, at 7666 ms.
      frames.run(7650)
      reportStarts(root, 7666)
      expect(phase(root)).toBe('-1433ms')
      expect(frames.pending()).toBe(1)

      frames.run(7666)
      expect(root.hasAttribute('data-state-dot-restart')).toBe(false)
      expect(frames.pending()).toBe(1)

      // The following frames return to a 16 ms cadence. Once all five
      // timestamps are sampled, the 217 ms first gap is far beyond two normal
      // frames, so the report and its run are rejected.
      frames.run(7682)
      frames.run(7698)
      frames.run(7714)
      expect(phase(root)).toBe('-1433ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(true)
      expect(frames.pending()).toBe(1)

      // The component's own cancellation is expected and changes nothing.
      rotor.dispatchEvent(new Event('animationcancel', { bubbles: true }))
      expect(phase(root)).toBe('-1433ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(true)
      expect(frames.pending()).toBe(1)

      // The next rendered frame anchors again; this run starts on its first
      // following frame and recovery finds a stable 16 ms cadence.
      frames.run(7730)
      expect(phase(root)).toBe('-230ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(false)
      expect(frames.pending()).toBe(1)
      frames.run(7746)
      reportStarts(root, 7762)
      expect(phase(root)).toBe('-230ms')
      frames.run(7762)
      frames.run(7778)
      frames.run(7794)
      frames.run(7810)
      expect(phase(root)).toBe('-230ms')
      expect(frames.pending()).toBe(0)
    } finally {
      frames.restore()
      now.mockRestore()
    }
  })

  it('expires cadence samples when the restored run does not start, then re-aligns its later report', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(2300)
    const frames = captureFrames()
    try {
      const { container } = render(<StateDot state="ongoing" />)
      const root = container.firstElementChild as HTMLElement
      frames.run(2316)
      now.mockReturnValue(5000)
      reportStarts(root, 2333)

      // Reduced motion ending later makes the creation run report too late.
      observeTimelineAt(2500)
      root.querySelector('[data-side]')!.parentElement!.dispatchEvent(new Event('animationstart', { bubbles: true }))
      frames.run(2500)
      frames.run(2516)
      expect(phase(root)).toBe('-1016ms')

      // The element is hidden after the anchor: frames keep rendering and the
      // probe collects all six timestamps, but no animation starts.
      frames.run(2532)
      frames.run(2548)
      frames.run(2564)
      frames.run(2580)
      frames.run(2596)
      expect(frames.pending()).toBe(0)

      // Showing it 300 ms later finally starts the run and reports. The
      // expired samples are not evidence about this run: it is suspended and a
      // fresh frame becomes the anchor.
      reportStarts(root, 2848)
      expect(phase(root)).toBe('-1016ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(true)
      expect(frames.pending()).toBe(1)

      frames.run(2848)
      frames.run(2864)
      expect(phase(root)).toBe('-1364ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(false)
      expect(frames.pending()).toBe(1)

      // This time the run is visible and starts on its first rendered frame.
      frames.run(2880)
      reportStarts(root, 2896)
      frames.run(2896)
      frames.run(2912)
      frames.run(2928)
      frames.run(2944)
      expect(phase(root)).toBe('-1364ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(false)
      expect(frames.pending()).toBe(0)
    } finally {
      frames.restore()
      now.mockRestore()
    }
  })

  it.each(['before', 'after'] as const)('rejects a restored run first reported at the fourth sampled frame, %s its rAF callback', (ordering) => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(2300)
    const frames = captureFrames()
    try {
      const { container } = render(<StateDot state="ongoing" />)
      const root = container.firstElementChild as HTMLElement
      frames.run(2316)
      now.mockReturnValue(5000)

      // Too-late creation report enters recovery, anchored at 2516 ms.
      observeTimelineAt(2500)
      root.querySelector('[data-side]')!.parentElement!.dispatchEvent(new Event('animationstart', { bubbles: true }))
      frames.run(2500)
      frames.run(2516)
      expect(phase(root)).toBe('-1016ms')

      // The element stays hidden through the third following frame, so no
      // start is reported for the first three samples R1..R3.
      frames.run(2532)
      frames.run(2548)
      frames.run(2564)
      expect(frames.pending()).toBe(1)

      // It becomes visible in time for the fourth following frame R4=2580.
      // Chromium may dispatch animationstart before or after that frame's rAF
      // callback; either way the report belongs to sampled frame index 4.
      if (ordering === 'before') {
        reportStarts(root, 2580)
        expect(root.hasAttribute('data-state-dot-restart')).toBe(false)
        frames.run(2580)
      } else {
        frames.run(2580)
        expect(root.hasAttribute('data-state-dot-restart')).toBe(false)
        reportStarts(root, 2580)
      }
      expect(phase(root)).toBe('-1016ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(true)
      expect(frames.pending()).toBe(1)

      // A rAF requested with the anchoring frame may run later in that frame.
      frames.run(2580)
      expect(phase(root)).toBe('-1016ms')
      expect(frames.pending()).toBe(1)

      // Now visible, the next actual frame anchors again and the fresh run is
      // accepted only after its on-time first batch and stable cadence.
      frames.run(2596)
      expect(phase(root)).toBe('-1096ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(false)
      expect(frames.pending()).toBe(1)
      frames.run(2612)
      reportStarts(root, 2628)
      frames.run(2628)
      frames.run(2644)
      frames.run(2660)
      frames.run(2676)
      expect(phase(root)).toBe('-1096ms')
      expect(frames.pending()).toBe(0)
      expect(root.hasAttribute('data-state-dot-restart')).toBe(false)
    } finally {
      frames.restore()
      now.mockRestore()
    }
  })

  it('restarts sampled recovery when the run is cancelled before it is confirmed', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(2300)
    const frames = captureFrames()
    try {
      const { container } = render(<StateDot state="ongoing" />)
      const root = container.firstElementChild as HTMLElement
      frames.run(2316)
      const rotor = root.querySelector('[data-side]')!.parentElement!
      now.mockReturnValue(5000)
      observeTimelineAt(2500)
      rotor.dispatchEvent(new Event('animationstart', { bubbles: true }))
      frames.run(2500)
      frames.run(2606)
      expect(phase(root)).toBe('-1106ms')
      frames.run(2622)

      // A first candidate is recorded in the second sampled frame, then the
      // element is hidden: the engine cancels the pending run.
      reportStarts(root, 2638)
      expect(frames.pending()).toBe(1)
      rotor.dispatchEvent(new Event('animationcancel', { bubbles: true }))
      observeTimelineAt(2714)
      rotor.dispatchEvent(new Event('animationstart', { bubbles: true }))
      expect(phase(root)).toBe('-1106ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(true)
      expect(frames.pending()).toBe(1)

      frames.run(2714)
      frames.run(2730)
      expect(phase(root)).toBe('-1230ms')
      expect(frames.pending()).toBe(1)
      frames.run(2746)
      reportStarts(root, 2762)
      frames.run(2762)
      frames.run(2778)
      frames.run(2794)
      frames.run(2810)
      expect(frames.pending()).toBe(0)
      expect(phase(root)).toBe('-1230ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(false)
    } finally {
      frames.restore()
      now.mockRestore()
    }
  })

  it('suspends a probationary run that reports a second distinct batch', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(2300)
    const frames = captureFrames()
    try {
      const { container } = render(<StateDot state="ongoing" />)
      const root = container.firstElementChild as HTMLElement
      frames.run(2316)
      const rotor = root.querySelector('[data-side]')!.parentElement!
      now.mockReturnValue(5000)
      observeTimelineAt(2500)
      rotor.dispatchEvent(new Event('animationstart', { bubbles: true }))
      frames.run(2500)
      frames.run(2516)
      frames.run(2532)
      expect(frames.pending()).toBe(1)
      observeTimelineAt(2548)
      rotor.dispatchEvent(new Event('animationstart', { bubbles: true }))
      expect(frames.pending()).toBe(1)
      observeTimelineAt(2549)
      rotor.dispatchEvent(new Event('animationstart', { bubbles: true }))
      expect(phase(root)).toBe('-1016ms')
      expect(root.hasAttribute('data-state-dot-restart')).toBe(true)
      expect(frames.pending()).toBe(1)
    } finally {
      frames.restore()
      now.mockRestore()
    }
  })

  it('cancels its pending cadence probe when unmounted during recovery', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(2300)
    const frames = captureFrames()
    try {
      const { container, unmount } = render(<StateDot state="ongoing" />)
      const root = container.firstElementChild as HTMLElement
      frames.run(2316)
      now.mockReturnValue(5000)
      observeTimelineAt(2500)
      root.querySelector('[data-side]')!.parentElement!.dispatchEvent(new Event('animationstart', { bubbles: true }))
      frames.run(2500)
      frames.run(2516)
      expect(frames.pending()).toBe(1)
      unmount()
      expect(frames.pending()).toBe(0)
      expect(frames.cancel).toHaveBeenCalledTimes(1)
    } finally {
      frames.restore()
      now.mockRestore()
    }
  })

  it.each([
    ['no document timeline', undefined],
    ['a stopped timeline', null],
    ['an observation before the anchor', 2300],
  ] as const)('re-anchors from the event when the clock offers %s', (_label, observedAt) => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(2300)
    const frames = captureFrames()
    try {
      const { container } = render(<StateDot state="ongoing" />)
      const root = container.firstElementChild as HTMLElement
      frames.run(2316.75)
      now.mockReturnValue(5000)
      observeTimelineAt(observedAt)
      root.querySelector('[data-side="left"]')!
        .dispatchEvent(new Event('animationstart', { bubbles: true }))
      expect(phase(root)).toBe('-500ms')
    } finally {
      frames.restore()
      now.mockRestore()
    }
  })

  it('anchors from the event when a start arrives before the frame', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(2300)
    const frames = captureFrames()
    try {
      const { container } = render(<StateDot state="ongoing" />)
      const root = container.firstElementChild as HTMLElement
      now.mockReturnValue(4700)
      root.querySelector('[data-side="left"]')!
        .dispatchEvent(new Event('animationstart', { bubbles: true }))
      expect(phase(root)).toBe('-200ms')
    } finally {
      frames.restore()
      now.mockRestore()
    }
  })

  it('uses the event instant when a numeric-timeline start arrives before the mount frame', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(2300)
    const frames = captureFrames()
    try {
      const { container } = render(<StateDot state="ongoing" />)
      const root = container.firstElementChild as HTMLElement
      expect(phase(root)).toBe('-800ms')
      now.mockReturnValue(4700)
      observeTimelineAt(4650)
      root.querySelector('[data-side="left"]')!
        .dispatchEvent(new Event('animationstart', { bubbles: true }))
      expect(phase(root)).toBe('-200ms')
      expect(frames.pending()).toBe(1)
    } finally {
      frames.restore()
      now.mockRestore()
    }
  })

  it('does no work when a re-render changes its props', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(2300)
    const frames = captureFrames()
    try {
      const { container, rerender } = render(<StateDot state="ongoing" />)
      const root = container.firstElementChild as HTMLElement
      frames.run(2316.75)
      now.mockReturnValue(9000)
      rerender(<StateDot state="ongoing" size={24} className="extra" />)
      rerender(<StateDot state="ongoing" size={24} className="other" />)
      expect(phase(root)).toBe('-816.75ms')
      // The component's own inline style still updates.
      expect(root.style.getPropertyValue('--dsh-state-dot-stroke')).toBe('2px')
      expect(root.style.width).toBe('24px')
      expect(frames.raf).toHaveBeenCalledTimes(1)
    } finally {
      frames.restore()
      now.mockRestore()
    }
  })

  it('cancels its frame and stops listening when unmounted', () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(2300)
    const frames = captureFrames()
    try {
      const { container, unmount } = render(<StateDot state="ongoing" />)
      const root = container.firstElementChild as HTMLElement
      unmount()
      expect(frames.cancel).toHaveBeenCalledTimes(1)
      now.mockReturnValue(9000)
      root.dispatchEvent(new Event('animationstart', { bubbles: true }))
      expect(phase(root)).toBe('-800ms')
      expect(frames.pending()).toBe(0)
    } finally {
      frames.restore()
      now.mockRestore()
    }
  })
})
