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

    /// Seconds a drawing takes to fade out after its last owner leaves.
    static let fade = 1.0
    private var owners: [String: ContinuousClock.Instant] = [:]
    private var shown = false
    private var fadeEnd: ContinuousClock.Instant?

    /// The next visible change is the last owner expiring or the current fade ending.
    var expiry: ContinuousClock.Instant? { owners.values.max() ?? fadeEnd }

    /// Owners that currently hold this drawing after the latest `phase(at:fades:)` update.
    var activeOwners: Dictionary<String, ContinuousClock.Instant>.Keys { owners.keys }

    /// Keeps the drawing for `owner` until `deadline`. The next `phase` ends a fade in progress at full opacity.
    mutating func hold(_ owner: String, until deadline: ContinuousClock.Instant) { owners[owner] = deadline }

    /// Ends the hold of `owner`.
    mutating func release(_ owner: String) { owners.removeValue(forKey: owner) }

    /// Drops the owners whose deadline has passed and reports what to draw at `now`. A drawing whose last owner
    /// left since the previous call starts to fade when `fades`. When `fades` is false, as it is for a window that
    /// is off screen and under reduced motion, that drawing and a fade in progress are gone at once.
    mutating func phase(at now: ContinuousClock.Instant, fades: Bool) -> Phase {
        owners = owners.filter { $0.value > now }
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
