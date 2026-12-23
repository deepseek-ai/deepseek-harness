/// The owners that keep one border or one pointer on screen, and the fade that follows the last of them.
/// `Presence.cs` in the Windows animator implements the same rules.
struct Presence {
    /// What a border or pointer shows at one instant.
    enum Phase: Equatable {
        case shown
        /// The last owner has left; `opacity` falls from 1 to 0 over `Presence.fade`.
        case fading(opacity: Double)
        case gone
    }

    private enum Hold {
        case running(deadline: ContinuousClock.Instant)
        case paused(remaining: Duration)
    }

    /// Seconds a drawing takes to fade out after its last owner leaves.
    static let fade = 1.0
    private var owners: [String: Hold] = [:]
    private var shown = false
    private var fadeEnd: ContinuousClock.Instant?

    /// The next visible change is the last running owner expiring (either switching a mixed window to paused or
    /// starting a fade) or the current fade ending. Returns `nil` when only paused owners remain.
    var expiry: ContinuousClock.Instant? {
        let latestRunning = owners.values.compactMap { hold -> ContinuousClock.Instant? in
            if case .running(let deadline) = hold { return deadline }
            return nil
        }.max()
        return latestRunning ?? (owners.isEmpty ? fadeEnd : nil)
    }

    /// Owners that currently hold this drawing after the latest `phase(at:fades:)` update.
    var activeOwners: [String] { Array(owners.keys) }

    /// Whether at least one active owner holds this drawing in the running (unpaused) state.
    var hasRunningOwners: Bool {
        owners.values.contains {
            if case .running = $0 { return true }
            return false
        }
    }

    /// Keeps the drawing for `owner` until `deadline`. The next `phase` ends a fade in progress at full opacity.
    mutating func hold(_ owner: String, until deadline: ContinuousClock.Instant) {
        owners[owner] = .running(deadline: deadline)
    }

    /// Freezes the remaining hold duration of `owner` at `now`, or drops it if already expired. No-op when absent or already paused.
    mutating func pause(_ owner: String, at now: ContinuousClock.Instant) {
        guard case .running(let deadline) = owners[owner] else { return }
        let remaining = now.duration(to: deadline)
        if remaining <= .zero {
            owners.removeValue(forKey: owner)
        } else {
            owners[owner] = .paused(remaining: remaining)
        }
    }

    /// Restores the frozen hold duration of `owner` starting from `now`. No-op when absent or already running.
    mutating func resume(_ owner: String, at now: ContinuousClock.Instant) {
        guard case .paused(let remaining) = owners[owner] else { return }
        owners[owner] = .running(deadline: now.advanced(by: remaining))
    }

    /// Ends the hold of `owner`.
    mutating func release(_ owner: String) { owners.removeValue(forKey: owner) }

    /// Drops the running owners whose deadline has passed and reports what to draw at `now`. A drawing whose last owner
    /// left since the previous call starts to fade when `fades`. When `fades` is false, as it is for a window that
    /// is off screen and under reduced motion, that drawing and a fade in progress are gone at once.
    mutating func phase(at now: ContinuousClock.Instant, fades: Bool) -> Phase {
        owners = owners.filter {
            switch $0.value {
            case .running(let deadline): return deadline > now
            case .paused: return true
            }
        }
        guard owners.isEmpty else {
            shown = true
            fadeEnd = nil
            return .shown
        }
        if shown, fades { fadeEnd = now.advanced(by: .seconds(Self.fade)) }
        shown = false
        guard fades, let end = fadeEnd, now < end else {
            fadeEnd = nil
            return .gone
        }
        return .fading(opacity: now.duration(to: end) / .seconds(Self.fade))
    }
}

/// Visibility and fade of one window's hint pill, driven by its border's `Presence` phase and paused state.
/// A running pill stays visible for `runningDuration` on fresh border entry, border restore from fade, or resume from
/// pause, then fades out while the border remains; a paused pill stays visible until resumed or the border leaves.
/// `HintPresence` in `Presence.cs` implements the same rules.
struct HintPresence {
    /// Seconds the running hint pill remains visible before fading out.
    static let runningDuration = 10.0

    private enum Mode: Equatable {
        case inactive
        case fading
        case running
        case paused
    }

    private static let owner = "hint"
    private var presence = Presence()
    private var mode: Mode = .inactive

    /// The next scheduled hint-pill transition (running timeout or fade end), or `nil` when idle or paused.
    var expiry: ContinuousClock.Instant? { presence.expiry }

    /// Advances the hint pill to `now` for the border's `phase` and `paused` state.
    /// `enter` is true only when the border transitions out of `.gone`, so the pill replays its entrance with the border.
    mutating func phase(
        for border: Presence.Phase, paused: Bool, at now: ContinuousClock.Instant, fades: Bool
    ) -> (phase: Presence.Phase, enter: Bool) {
        let next: Mode
        switch border {
        case .gone: next = .inactive
        case .fading: next = .fading
        case .shown: next = paused ? .paused : .running
        }
        let enter = mode == .inactive && next != .inactive
        if next != mode {
            switch next {
            case .inactive, .fading:
                presence.release(Self.owner)
            case .running:
                presence.hold(Self.owner, until: now.advanced(by: .seconds(Self.runningDuration)))
            case .paused:
                presence.hold(Self.owner, until: now.advanced(by: .seconds(Self.runningDuration)))
                presence.pause(Self.owner, at: now)
            }
            mode = next
        }
        return (presence.phase(at: now, fades: next != .inactive && fades), enter)
    }
}
