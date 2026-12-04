// Decide when an activation and any Space switch it caused have settled.
import Foundation

/// Activation settles once the target app is in front, the sampled foreground has not changed for one animation
/// duration, and two animation durations have passed since the last Space switch.
struct ActivationSettlement {
    struct Sample: Equatable {
        let frontPID: Int32?
        /// Topmost on-screen window of the front app.
        let frontWindowID: UInt32?
        /// Active Space of each display.
        let spaces: [String: UInt64]
    }

    let targetPID: Int32
    let animation: Duration
    private var last: Sample?
    private var changed: ContinuousClock.Instant
    private var spaceChanged: ContinuousClock.Instant?

    init(targetPID: Int32, animation: Duration, start: ContinuousClock.Instant) {
        self.targetPID = targetPID
        self.animation = animation
        changed = start
    }

    mutating func settled(after sample: Sample, at now: ContinuousClock.Instant) -> Bool {
        if let last, last != sample {
            changed = now
            if last.spaces != sample.spaces { spaceChanged = now }
        }
        last = sample
        return sample.frontPID == targetPID && now - changed >= animation
            && spaceChanged.map { now - $0 >= animation * 2 } ?? true
    }
}
