// Value-only Space decisions for show, activation and foreground advice; no test switches a real Space.
import Testing
@testable import CuaNative

@Test func anotherSpaceWindowIsClassifiedByWindowServerOrderingAndAccessibility() {
    func state(_ orderedIn: Bool?, exposed: Bool = true, minimized: Bool? = false, stageManager: Bool = false, fullSize: Bool = false) -> OtherSpaceWindow {
        OtherSpaceWindow.classify(orderedIn: orderedIn, exposed: exposed, minimized: minimized, stageManager: stageManager, fullSize: fullSize)
    }
    #expect(state(true) == .displayed)
    #expect(state(true, exposed: false, minimized: nil) == .displayed)
    #expect(state(false, minimized: true) == .minimized)
    #expect(state(nil, minimized: true) == .minimized)
    #expect(state(false, exposed: false, minimized: nil) == .closed)
    #expect(state(false) == .unknown)
    #expect(state(false, minimized: nil) == .unknown)
    #expect(state(nil) == .unknown)
}

@Test func stageManagerNeedsAConfirmedFullSizeWindowOnAnotherSpace() {
    #expect(OtherSpaceWindow.classify(orderedIn: true, exposed: true, minimized: false, stageManager: true, fullSize: true) == .displayed)
    #expect(OtherSpaceWindow.classify(orderedIn: true, exposed: true, minimized: false, stageManager: true, fullSize: false) == .strip)
    #expect(OtherSpaceWindow.classify(orderedIn: true, exposed: false, minimized: nil, stageManager: true, fullSize: false) == .strip)
}

private final class Display: DisplaySpaces {
    var current: UInt64?
    var accepts = true
    var switches: [[UInt64]] = []
    init(current: UInt64) { self.current = current }
    func currentSpace(display: String) -> UInt64? { current }
    func switchSpace(display: String, from origin: UInt64, to target: UInt64) {
        switches.append([origin, target])
        if accepts { current = target }
    }
}

private struct Failure: Error {}

private func visit(_ display: Display) -> SpaceVisit {
    SpaceVisit(display: "display", origin: 1, target: 5, spaces: display, settle: .milliseconds(50))
}

private func code(_ body: () async throws -> Void) async -> String? {
    do { try await body() } catch let failure as NativeFailure { return failure.code } catch { return "\(error)" }
    return nil
}

@Test func aVisitRunsOnTheTargetSpaceAndReturns() async throws {
    let display = Display(current: 1)
    var visited: UInt64?
    let value = try await visit(display).run(cancellation: CancellationLatch(), sessionState: { false }) {
        visited = display.current
        return 42
    }
    #expect(value == 42)
    #expect(visited == 5)
    #expect(display.switches == [[1, 5], [5, 1]])
    #expect(display.current == 1)
}

@Test func aFailedOrCancelledOperationStillReturnsToTheOriginSpace() async {
    for failure: any Error in [Failure(), NativeFailure(code: "NATIVE_CANCELLED", message: "cancelled")] {
        let display = Display(current: 1)
        let cancellation = CancellationLatch()
        let result = await code {
            _ = try await visit(display).run(cancellation: cancellation, sessionState: { false }) { () async throws -> Int in
                cancellation.cancel()
                throw failure
            }
        }
        #expect(result == (failure is NativeFailure ? "NATIVE_CANCELLED" : "\(Failure())"))
        #expect(display.switches == [[1, 5], [5, 1]])
        #expect(display.current == 1)
    }
}

@Test func aSpaceTheUserSelectsDuringTheVisitStaysSelected() async {
    let display = Display(current: 1)
    let result = await code {
        _ = try await visit(display).run(cancellation: CancellationLatch(), sessionState: { false }) {
            display.current = 9
            return 0
        }
    }
    #expect(result == "BACKGROUND_RESTORE_UNAVAILABLE")
    #expect(display.switches == [[1, 5]])
    #expect(display.current == 9)
}

@Test func anIneffectiveSwitchSkipsTheOperationAndIsReversed() async {
    let display = Display(current: 1)
    display.accepts = false
    var ran = false
    let result = await code {
        _ = try await visit(display).run(cancellation: CancellationLatch(), sessionState: { false }) { ran = true; return 0 }
    }
    #expect(result == "BACKGROUND_RESTORE_UNAVAILABLE")
    #expect(!ran)
    // The reverse request also undoes a partial effect that currentSpace cannot observe.
    #expect(display.switches == [[1, 5], [5, 1]])
    #expect(display.current == 1)
}

@Test func aVisitDoesNotStartFromAnotherSpaceOrALockedSession() async {
    let moved = Display(current: 3)
    #expect(await code { _ = try await visit(moved).run(cancellation: CancellationLatch(), sessionState: { false }) { 0 } } == "BACKGROUND_RESTORE_UNAVAILABLE")
    let locked = Display(current: 1)
    #expect(await code { _ = try await visit(locked).run(cancellation: CancellationLatch(), sessionState: { true }) { 0 } } == "SESSION_LOCKED")
    #expect(moved.switches.isEmpty && locked.switches.isEmpty)
}

@Test func activationSettlesAfterAQuietAnimationAndLongerAfterASpaceSwitch() {
    let start = ContinuousClock.now
    func sample(_ pid: Int32?, space: UInt64 = 1) -> ActivationSettlement.Sample {
        .init(frontPID: pid, frontWindowID: 7, spaces: ["display": space])
    }
    func settled(_ samples: [(ActivationSettlement.Sample, Int)]) -> [Bool] {
        var settlement = ActivationSettlement(targetPID: 42, animation: .milliseconds(250), start: start)
        return samples.map { settlement.settled(after: $0.0, at: start + .milliseconds($0.1)) }
    }
    #expect(settled([(sample(9), 0), (sample(42), 100), (sample(42), 300), (sample(42), 350)]) == [false, false, false, true])
    #expect(settled([(sample(9), 0), (sample(42, space: 5), 100), (sample(42, space: 5), 400), (sample(42, space: 5), 600)])
        == [false, false, false, true])
    #expect(settled([(sample(9), 0), (sample(9), 2000)]) == [false, false])
}

@Test func foregroundAdviceDependsOnTheSpaceOfTheWindow() {
    #expect(WindowPointerInput.foregroundAdvice(windowID: 7, appInFront: true, onCurrentSpace: false)
        == "Window 7 is on another Space. Use a window on the current Space, or ask the user to switch to the Space of window 7, then observe again")
    for space: Bool? in [true, nil] {
        #expect(WindowPointerInput.foregroundAdvice(windowID: 7, appInFront: true, onCurrentSpace: space)
            == "Use performAction with an advertised AXRaise on window 7, then observe again")
        #expect(WindowPointerInput.foregroundAdvice(windowID: 7, appInFront: false, onCurrentSpace: space)
            == "Call app.activate(), then observe again")
    }
}
