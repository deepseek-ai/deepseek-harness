import QuartzCore
import Testing

@testable import CuaAnimator

// PresenceChecks.cs in the Windows animator asserts the same sequences.
private let start = ContinuousClock.now
private func at(_ seconds: Double) -> ContinuousClock.Instant { start.advanced(by: .seconds(seconds)) }

@Test func drawingFadesAfterItsLastOwnerLeavesAndIsGoneWhenTheFadeEnds() {
    var presence = Presence()
    #expect(presence.phase(at: at(0), fades: true) == .gone)
    presence.hold("a", until: at(60))
    presence.hold("b", until: at(90))
    #expect(presence.phase(at: at(59.9), fades: true) == .shown)
    #expect(presence.phase(at: at(60), fades: true) == .shown)
    #expect(presence.phase(at: at(90), fades: true) == .fading(opacity: 1))
    #expect(presence.phase(at: at(90.25), fades: true) == .fading(opacity: 0.75))
    #expect(presence.phase(at: at(90.75), fades: true) == .fading(opacity: 0.25))
    #expect(presence.phase(at: at(91), fades: true) == .gone)
    #expect(presence.phase(at: at(92), fades: true) == .gone)
}

@Test func holdDuringAFadeShowsTheDrawingAgain() {
    var presence = Presence()
    presence.hold("a", until: at(10))
    #expect(presence.phase(at: at(1), fades: true) == .shown)
    #expect(presence.phase(at: at(10.5), fades: true) == .fading(opacity: 1))
    #expect(presence.expiry == at(11.5))
    #expect(presence.phase(at: at(10.75), fades: true) == .fading(opacity: 0.75))
    presence.hold("b", until: at(20))
    #expect(presence.phase(at: at(11), fades: true) == .shown)
    #expect(presence.expiry == at(20))
    #expect(presence.phase(at: at(20), fades: true) == .fading(opacity: 1))
    #expect(presence.phase(at: at(21), fades: true) == .gone)
    #expect(presence.expiry == nil)
}

@Test func releasedOwnerLeavesAtOnce() {
    var presence = Presence()
    presence.hold("a", until: at(60))
    presence.hold("b", until: at(60))
    #expect(presence.phase(at: at(1), fades: true) == .shown)
    presence.release("a")
    #expect(presence.phase(at: at(2), fades: true) == .shown)
    presence.release("b")
    #expect(presence.phase(at: at(3), fades: true) == .fading(opacity: 1))
    #expect(presence.phase(at: at(3.5), fades: true) == .fading(opacity: 0.5))
    #expect(presence.phase(at: at(4), fades: true) == .gone)
}

@Test func drawingThatCannotFadeIsGoneAtOnce() {
    var presence = Presence()
    presence.hold("a", until: at(10))
    #expect(presence.phase(at: at(1), fades: false) == .shown)
    #expect(presence.phase(at: at(10), fades: false) == .gone)
    #expect(presence.phase(at: at(10.1), fades: true) == .gone)

    presence.hold("a", until: at(20))
    #expect(presence.phase(at: at(11), fades: true) == .shown)
    #expect(presence.expiry == at(20))
    #expect(presence.phase(at: at(20), fades: true) == .fading(opacity: 1))
    #expect(presence.phase(at: at(20.5), fades: false) == .gone)
    #expect(presence.phase(at: at(20.6), fades: true) == .gone)
}

@Test func ownerThatWasNeverShownLeavesNoFade() {
    var presence = Presence()
    presence.hold("a", until: at(10))
    presence.release("a")
    #expect(presence.phase(at: at(1), fades: true) == .gone)
}

@Test @MainActor func layerFadesOverTheRestOfItsPhaseAndRestoresWhenShown() throws {
    let layer = CALayer()
    layer.play(.shown)
    #expect(layer.opacity == 1 && layer.animationKeys() == nil)
    layer.play(.fading(opacity: 0.5))
    let fade = try #require(layer.animation(forKey: "fade") as? CABasicAnimation)
    #expect(fade.keyPath == "opacity" && fade.fromValue as? Double == 0.5 && fade.toValue as? Double == 0 && fade.duration == 0.5)
    #expect(layer.opacity == 0)
    // The fade that has started keeps its timing through the phases that follow.
    layer.play(.fading(opacity: 0.25))
    #expect((layer.animation(forKey: "fade") as? CABasicAnimation)?.duration == 0.5)
    layer.play(.shown)
    #expect(layer.opacity == 1 && layer.animationKeys() == nil)
    layer.play(.fading(opacity: 1))
    layer.play(.gone)
    #expect(layer.opacity == 1 && layer.animationKeys() == nil)
}

@Test func staticExpiryTracksTheLastRemainingOwner() {
    var presence = Presence()
    presence.hold("a", until: at(30))
    presence.hold("b", until: at(60))
    #expect(presence.expiry == at(60))
    presence.release("b")
    #expect(presence.expiry == at(30))
    #expect(presence.phase(at: at(30), fades: false) == .gone)
    #expect(presence.expiry == nil)
}

@Test func pauseFreezesOwnerHoldAndTracksMultipleOwnersIndependently() {
    var presence = Presence()
    // 0s: A operates (60s hold) -> running.
    presence.hold("a", until: at(60))
    #expect(presence.phase(at: at(0), fades: true) == .shown)
    #expect(presence.hasRunningOwners)
    #expect(presence.expiry == at(60))

    // 30s: B operates (60s hold until 90s) -> running.
    presence.hold("b", until: at(90))
    #expect(presence.phase(at: at(30), fades: true) == .shown)
    #expect(presence.hasRunningOwners)
    #expect(presence.expiry == at(90))

    // 45s: A pauses (15s frozen) -> still running because B is active.
    presence.pause("a", at: at(45))
    #expect(presence.phase(at: at(45), fades: true) == .shown)
    #expect(presence.hasRunningOwners)
    #expect(presence.expiry == at(90))

    // 90s: B expires -> stays shown, all remaining owners are paused, no expiry wake-up.
    #expect(presence.phase(at: at(90), fades: true) == .shown)
    #expect(!presence.hasRunningOwners)
    #expect(presence.activeOwners == ["a"])
    #expect(presence.expiry == nil)

    // 120s: A resumes -> running with 15s remaining (expires at 135s).
    presence.resume("a", at: at(120))
    #expect(presence.phase(at: at(120), fades: true) == .shown)
    #expect(presence.hasRunningOwners)
    #expect(presence.expiry == at(135))

    // 135s: A expires -> fade out.
    #expect(presence.phase(at: at(134.9), fades: true) == .shown)
    #expect(presence.phase(at: at(135), fades: true) == .fading(opacity: 1))
    #expect(presence.phase(at: at(136), fades: true) == .gone)
    #expect(presence.expiry == nil)
}

@Test func pauseAndResumeEdgeCases() {
    var presence = Presence()
    // Absent owners are ignored.
    presence.pause("missing", at: at(10))
    presence.resume("missing", at: at(10))
    #expect(presence.phase(at: at(10), fades: true) == .gone)

    // Double pause and double resume are idempotent.
    presence.hold("a", until: at(60))
    #expect(presence.phase(at: at(0), fades: true) == .shown)
    presence.pause("a", at: at(40)) // 20s remaining
    presence.pause("a", at: at(50)) // still 20s remaining
    presence.resume("a", at: at(100)) // deadline 120s
    presence.resume("a", at: at(110)) // still 120s
    #expect(presence.expiry == at(120))

    // Releasing a paused owner fades immediately.
    presence.pause("a", at: at(105)) // 15s remaining
    #expect(presence.expiry == nil)
    presence.release("a")
    #expect(presence.phase(at: at(106), fades: true) == .fading(opacity: 1))
    #expect(presence.phase(at: at(107), fades: true) == .gone)

    // Pausing an already-expired owner drops it instead of freezing zero/negative time.
    presence.hold("b", until: at(200))
    #expect(presence.phase(at: at(150), fades: true) == .shown)
    presence.pause("b", at: at(200))
    #expect(presence.activeOwners.isEmpty)
    #expect(presence.phase(at: at(200), fades: true) == .fading(opacity: 1))
}

@Test func hintPresenceAutoHidesRunningAfterTenSecondsAndKeepsPaused() {
    var hint = HintPresence()
    // Fresh border entry starts the 10s running hint timer and requests the entrance animation.
    let entered = hint.phase(for: .shown, paused: false, at: at(0), fades: true)
    #expect(entered == (.shown, true))
    #expect(hint.expiry == at(10))

    // Staying running (including later settles) does not extend the 10s timer or replay entrance.
    #expect(hint.phase(for: .shown, paused: false, at: at(6), fades: true) == (.shown, false))
    #expect(hint.expiry == at(10))
    #expect(hint.phase(for: .shown, paused: false, at: at(10), fades: true) == (.fading(opacity: 1), false))
    #expect(hint.phase(for: .shown, paused: false, at: at(10.5), fades: true) == (.fading(opacity: 0.5), false))
    #expect(hint.phase(for: .shown, paused: false, at: at(11), fades: true) == (.gone, false))
    #expect(hint.expiry == nil)

    // Pausing after the running pill hid shows the paused pill immediately without entrance and with no expiry.
    #expect(hint.phase(for: .shown, paused: true, at: at(20), fades: true) == (.shown, false))
    #expect(hint.expiry == nil)
    #expect(hint.phase(for: .shown, paused: true, at: at(500), fades: true) == (.shown, false))

    // Resuming from pause starts a fresh 10s running window without replaying the border entrance.
    #expect(hint.phase(for: .shown, paused: false, at: at(500), fades: true) == (.shown, false))
    #expect(hint.expiry == at(510))
    #expect(hint.phase(for: .shown, paused: false, at: at(510), fades: false) == (.gone, false))
    #expect(hint.expiry == nil)

    // Border fading while the running pill is already gone does not resurrect it; restoring from fade shows it again.
    #expect(hint.phase(for: .fading(opacity: 1), paused: false, at: at(520), fades: true) == (.gone, false))
    #expect(hint.phase(for: .shown, paused: false, at: at(520.5), fades: true) == (.shown, false))
    #expect(hint.expiry == at(530.5))

    // Border fading while the pill is visible fades the pill in sync; going gone resets fresh entrance.
    #expect(hint.phase(for: .fading(opacity: 1), paused: false, at: at(523), fades: true) == (.fading(opacity: 1), false))
    #expect(hint.phase(for: .gone, paused: false, at: at(524), fades: true) == (.gone, false))
    #expect(hint.expiry == nil)
    #expect(hint.phase(for: .shown, paused: false, at: at(530), fades: true) == (.shown, true))
    #expect(hint.expiry == at(540))

    // Entering paused directly plays entrance and stays indefinitely; fading releases it.
    var pausedHint = HintPresence()
    #expect(pausedHint.phase(for: .shown, paused: true, at: at(0), fades: true) == (.shown, true))
    #expect(pausedHint.expiry == nil)
    #expect(pausedHint.phase(for: .fading(opacity: 1), paused: true, at: at(100), fades: true) == (.fading(opacity: 1), false))
    #expect(pausedHint.phase(for: .gone, paused: false, at: at(101), fades: true) == (.gone, false))
}
