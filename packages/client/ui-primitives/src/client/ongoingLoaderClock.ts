/** Period shared by the loader's three CSS animations; the phase is taken modulo it. */
const LOADER_PERIOD_MS = 1500

/** Custom property carrying the loader's negative animation delay. */
const PHASE_PROPERTY = '--dsh-state-dot-phase'

/** Transient attribute whose stylesheet rule suspends the three animations before they re-align. */
const RESTART_ATTRIBUTE = 'data-state-dot-restart'

/**
 * On-time window for the run started by the creation frame. Chromium reports
 * it 16.666–33.4 ms after a 60 Hz rAF timestamp; the remaining headroom only
 * absorbs scheduling jitter. Slower or later reports enter sampled recovery.
 */
const CREATION_START_WINDOW_MS = 40

/**
 * A recovery attempt samples its restore frame R0 and R1…R5. A run is on time
 * when R1−R0 fits the shortest following cadence, its first report belongs to
 * R1 or R2, and that report arrives before the samples expire.
 */
const CADENCE_SAMPLES = 6
const MAX_FIRST_FRAME_GAP_RATIO = 2
const FIRST_FRAME_GAP_EPSILON_MS = 1
const MAX_REPORT_FRAME_INDEX = 2
const SAME_FRAME_TOLERANCE_MS = 0.5

type SixFrames = [number, number, number, number, number, number]

/** Where one loader is in the create → accept → suspend → sample cycle. */
type Alignment =
  | { readonly kind: 'creating' }
  | { readonly kind: 'anchored'; readonly anchor: number; readonly acceptedFrame: number | null }
  | { readonly kind: 'measuring'; readonly frames: readonly number[]; readonly reportFrame: number | null }
  | { readonly kind: 'expired' }
  | { readonly kind: 'suspended' }

/** Whether a reported frame lies beyond the on-time start frames R1 and R2. */
function reportedOnLateFrame(frames: readonly number[], reportFrame: number): boolean {
  return frames.findIndex(frame => Math.abs(frame - reportFrame) <= SAME_FRAME_TOLERANCE_MS)
    > MAX_REPORT_FRAME_INDEX
}

/** Whether R1…R5 show a run that started on its first rendered frame. */
function startedOnFirstFrame(frames: SixFrames): boolean {
  const [r0, r1, r2, r3, r4, r5] = frames
  const cadence = Math.min(r2 - r1, r3 - r2, r4 - r3, r5 - r4)
  return r1 - r0 <= MAX_FIRST_FRAME_GAP_RATIO * cadence + FIRST_FRAME_GAP_EPSILON_MS
}

/**
 * Keeps one ongoing loader's three CSS animations on the document clock by
 * writing their negative `animation-delay`.
 *
 * Mount writes a commit-time fallback and requests one anchoring frame. An
 * accepted run does no further work. A late report or a natural CSS cancel
 * suspends the animations and restores them on the next rendered frame; that
 * recovery attempt alone samples following frames to confirm the new run.
 * `animationstart` and `animationcancel` are observed passively: the clock
 * never reads running animations, computed styles, layout, or a timer.
 */
export class OngoingLoaderClock {
  private readonly element: HTMLElement
  private anchorFrame = 0
  private sampleFrame = 0
  private interrupted = false
  private phase: Alignment = { kind: 'creating' }

  /** @param element - the loader root whose inline phase property is written. */
  constructor(element: HTMLElement) {
    this.element = element
  }

  /**
   * Write the commit fallback, observe animation events, and request the single
   * creation frame. Call once per element; pair with {@link OngoingLoaderClock.stop}.
   */
  start(): void {
    this.write(performance.now())
    this.element.addEventListener('animationstart', this.onStart)
    this.element.addEventListener('animationcancel', this.onCancel, true)
    this.restoreOnFrame()
  }

  /** Cancel owned frames and remove both listeners. Safe to call more than once. */
  stop(): void {
    if (this.anchorFrame !== 0) cancelAnimationFrame(this.anchorFrame)
    this.stopSampling()
    this.element.removeEventListener('animationstart', this.onStart)
    this.element.removeEventListener('animationcancel', this.onCancel, true)
  }

  private write(timelineMs: number): void {
    this.element.style.setProperty(PHASE_PROPERTY, `${-(timelineMs % LOADER_PERIOD_MS)}ms`)
  }

  private stopSampling(): void {
    if (this.sampleFrame === 0) return
    cancelAnimationFrame(this.sampleFrame)
    this.sampleFrame = 0
  }

  /**
   * Restore on the next rendered frame. Without `afterFrame` this is the sole
   * creation rAF; with it, the restore frame R0 starts cadence sampling.
   */
  private restoreOnFrame(afterFrame?: number): void {
    const settle = (now: number): void => {
      // animationstart may be dispatched earlier in this same frame, before
      // rAF callbacks. Stay suspended through that frame's style update.
      if (afterFrame !== undefined && now <= afterFrame) {
        this.anchorFrame = requestAnimationFrame(settle)
        return
      }
      this.anchorFrame = 0
      this.write(now)
      this.element.removeAttribute(RESTART_ATTRIBUTE)

      if (afterFrame === undefined) {
        this.phase = { kind: 'anchored', anchor: now, acceptedFrame: null }
      } else {
        this.phase = { kind: 'measuring', frames: [now], reportFrame: null }
        this.sampleFrame = requestAnimationFrame(this.sample)
      }
    }
    this.anchorFrame = requestAnimationFrame(settle)
  }

  /** Suspend the current run and anchor a fresh one on the next rendered frame. */
  private restart(observedAt: number): void {
    this.interrupted = false
    this.stopSampling()
    this.phase = { kind: 'suspended' }
    this.element.setAttribute(RESTART_ATTRIBUTE, '')
    this.restoreOnFrame(observedAt)
  }

  // The engine reports a start in the same rendering update as that frame's
  // rAF callback. Match the report to its sampled frame before judging it.
  private readonly sample = (now: number): void => {
    this.sampleFrame = 0
    /* v8 ignore next -- stopSampling cancels this callback before it can run. */
    if (this.phase.kind !== 'measuring') return

    const frames = [...this.phase.frames, now]
    const { reportFrame } = this.phase
    if (reportFrame !== null && reportedOnLateFrame(frames, reportFrame)) {
      this.restart(reportFrame)
      return
    }
    if (frames.length < CADENCE_SAMPLES) {
      this.phase = { kind: 'measuring', frames, reportFrame }
      this.sampleFrame = requestAnimationFrame(this.sample)
      return
    }
    if (reportFrame === null) {
      // Six frames rendered and no start report: this run never became active.
      this.phase = { kind: 'expired' }
      return
    }
    const samples = frames as SixFrames
    if (startedOnFirstFrame(samples)) {
      this.phase = { kind: 'anchored', anchor: samples[0], acceptedFrame: reportFrame }
    } else {
      this.restart(reportFrame)
    }
  }

  // Our own suspension also cancels the animations after setting the
  // attribute. Only a cancel without it is a restart from outside.
  private readonly onCancel = (): void => {
    if (this.element.hasAttribute(RESTART_ATTRIBUTE)) return
    this.interrupted = true
    if (this.phase.kind === 'measuring') this.phase = { ...this.phase, reportFrame: null }
  }

  private readonly onStart = (): void => {
    if (this.phase.kind === 'suspended') return

    // jsdom, the unit lane, implements no document timeline; browsers do.
    const observedAt = (document as Partial<Document>).timeline?.currentTime
    if (typeof observedAt !== 'number') {
      this.write(performance.now())
      return
    }
    if (this.interrupted) {
      this.restart(observedAt)
      return
    }

    switch (this.phase.kind) {
      case 'creating':
        // Started before the mount frame anchored: use the event instant.
        this.write(performance.now())
        return

      case 'expired':
        // The run finally appeared after its samples expired: anchor it again.
        this.restart(observedAt)
        return

      case 'anchored': {
        if (this.phase.acceptedFrame !== null) {
          // Exactly one on-time batch belongs to an accepted anchor.
          if (observedAt !== this.phase.acceptedFrame) this.restart(observedAt)
          return
        }
        const sinceAnchor = observedAt - this.phase.anchor
        if (sinceAnchor < 0) this.write(performance.now())
        else if (sinceAnchor <= CREATION_START_WINDOW_MS) this.phase = { ...this.phase, acceptedFrame: observedAt }
        else this.restart(observedAt)
        return
      }

      case 'measuring': {
        if (this.phase.reportFrame === null) {
          this.phase = { ...this.phase, reportFrame: observedAt }
          // This frame's rAF callback already ran: reject a known-late frame
          // now instead of waiting for the remaining samples.
          if (this.phase.frames.at(-1) === observedAt && reportedOnLateFrame(this.phase.frames, observedAt)) {
            this.restart(observedAt)
          }
        } else if (observedAt !== this.phase.reportFrame) {
          // A second, different batch without a cancel: defensive restart.
          this.restart(observedAt)
        }
        return
      }
    }
  }
}
