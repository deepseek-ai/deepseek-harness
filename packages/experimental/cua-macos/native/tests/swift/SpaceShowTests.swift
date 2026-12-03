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

/// Applies each focus request and raise to the simulated foreground, Space and Stage Manager state.
private final class Desktop: StripExpansionDesktop {
    let target: FocusTarget
    let original: FocusTarget
    var front: Int32
    var focused: [Int32: UInt32]
    var expanded = false
    var originalDisplayed = true
    var requests: [FocusTarget] = []
    /// Raises that report the window as not yet exposed before it appears.
    var unexposedRaises = 0
    var expandsOnRaise = true
    var honorsReturn = true
    var afterTargetRaise: () -> Void = {}

    init(target: FocusTarget = FocusTarget(pid: 20, windowID: 200), original: FocusTarget = FocusTarget(pid: 10, windowID: 100)) {
        self.target = target
        self.original = original
        front = original.pid
        focused = [original.pid: original.windowID]
    }

    func requestFocus(_ window: FocusTarget) throws {
        requests.append(window)
        guard window == target || honorsReturn else { return }
        front = window.pid
        focused[window.pid] = window.windowID
    }

    func raise(_ window: FocusTarget) throws -> Bool {
        if unexposedRaises > 0 {
            unexposedRaises -= 1
            return false
        }
        if window == target {
            expanded = expandsOnRaise
            originalDisplayed = false
            afterTargetRaise()
        } else if honorsReturn {
            originalDisplayed = true
        }
        return true
    }

    func frontPID() -> Int32? { front }
    func focusedWindowID(_ pid: Int32) throws -> UInt32? { focused[pid] }
    func appearsExpanded(_ window: FocusTarget) throws -> Bool { window == target && expanded }
    func isExpanded(_ window: FocusTarget) throws -> Bool { window == target && expanded }
    func isDisplayed(_ window: FocusTarget) throws -> Bool { window == original && originalDisplayed }
}

private func expand(_ desktop: Desktop, cancellation: CancellationLatch = CancellationLatch(), locked: Bool = false) async -> String? {
    await code {
        try await StripExpansion(desktop: desktop, animation: .milliseconds(20)).run(
            target: desktop.target, original: desktop.original, deadline: .now + .milliseconds(800),
            cancellation: cancellation, sessionState: { locked })
    }
}

private func code(_ body: () async throws -> Void) async -> String? {
    do { try await body() } catch let failure as NativeFailure { return failure.code } catch { return "\(error)" }
    return nil
}

@Test func aStripWindowIsExpandedAndFocusReturnsToTheOriginalWindow() async {
    let desktop = Desktop()
    desktop.unexposedRaises = 2
    #expect(await expand(desktop) == nil)
    #expect(desktop.requests == [desktop.target, desktop.original])
    #expect(desktop.front == desktop.original.pid && desktop.originalDisplayed && desktop.expanded)
}

@Test func aWindowThatDoesNotExpandStillReturnsTheFocus() async {
    let desktop = Desktop()
    desktop.expandsOnRaise = false
    #expect(await expand(desktop) == "BACKGROUND_RESTORE_UNAVAILABLE")
    #expect(desktop.requests == [desktop.target, desktop.original])
    #expect(desktop.front == desktop.original.pid && desktop.originalDisplayed)
}

@Test func aCancelledExpansionStillReturnsTheFocus() async {
    let desktop = Desktop()
    let cancellation = CancellationLatch()
    desktop.afterTargetRaise = { cancellation.cancel() }
    #expect(await expand(desktop, cancellation: cancellation) == "NATIVE_CANCELLED")
    #expect(desktop.requests == [desktop.target, desktop.original])
    #expect(desktop.front == desktop.original.pid)
}

@Test func anApplicationTheUserBringsToTheFrontKeepsTheFocus() async {
    let desktop = Desktop()
    desktop.expandsOnRaise = false
    desktop.afterTargetRaise = { desktop.front = 30 }
    #expect(await expand(desktop) == "BACKGROUND_RESTORE_UNAVAILABLE")
    #expect(desktop.requests == [desktop.target])
    #expect(desktop.front == 30)
}

@Test func focusThatIsNotRegainedFailsTheRequest() async {
    let desktop = Desktop()
    desktop.honorsReturn = false
    #expect(await expand(desktop) == "BACKGROUND_RESTORE_UNAVAILABLE")
    #expect(desktop.requests == [desktop.target, desktop.original])
}

@Test func anExpansionDoesNotStartWithoutTheOriginalFocusOrInALockedSession() async {
    let moved = Desktop()
    moved.focused[moved.original.pid] = 101
    #expect(await expand(moved) == "BACKGROUND_RESTORE_UNAVAILABLE")
    let locked = Desktop()
    #expect(await expand(locked, locked: true) == "SESSION_LOCKED")
    #expect(moved.requests.isEmpty && locked.requests.isEmpty)
}

@Test func theKeyWindowRecordNamesTheWindowAndItsRole() {
    let record = ExactWindowFocus.keyWindowRecord(0x0102_0304, kind: 0x02)
    #expect(record.count == 0xF8)
    #expect(Array(record[0x3C..<0x40]) == [0x04, 0x03, 0x02, 0x01])
    #expect(record[0x04] == 0xF8 && record[0x08] == 0x02 && record[0x3A] == 0x10)
    #expect(record[0x20..<0x30].allSatisfy { $0 == 0xFF })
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
