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

@Test func otherSpaceSelectionPrefersDisplayedMinimizedStripThenUnknownBeforeReopen() {
    func pick(_ states: [(UInt32, OtherSpaceWindow)]) -> (UInt32, OtherSpaceWindow)? {
        OtherSpaceWindow.select(states, classify: { $0.1 }).map { ($0.item.0, $0.state) }
    }
    #expect(pick([]) == nil)
    #expect(pick([(1, .closed), (2, .closed)]) == nil)
    #expect(pick([(1, .closed), (2, .unknown)])?.0 == 2)
    #expect(pick([(1, .closed), (2, .unknown)])?.1 == .unknown)
    #expect(pick([(1, .unknown), (2, .strip)])?.1 == .strip)
    #expect(pick([(1, .strip), (2, .minimized)])?.1 == .minimized)
    var evaluated = 0
    let stopped = OtherSpaceWindow.select([(1, OtherSpaceWindow.minimized), (2, .displayed), (3, .unknown)]) { item in
        evaluated += 1
        return item.1
    }
    #expect(stopped?.item.0 == 2 && stopped?.state == .displayed && evaluated == 2)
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
    var raised: [FocusTarget] = []
    /// Raises that report the window as not yet exposed before it appears.
    var unexposedRaises = 0
    var expandsOnRaise = true
    var honorsReturn = true
    var cancellation: CancellationLatch?
    var onUnexposedRaise: (Int) -> Void = { _ in }
    var afterTargetRaise: () -> Void = {}
    private var unexposedCount = 0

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
        try cancellation?.check()
        if unexposedRaises > 0 {
            unexposedRaises -= 1
            unexposedCount += 1
            onUnexposedRaise(unexposedCount)
            return false
        }
        raised.append(window)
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
    func focusedWindowID(_ pid: Int32) throws -> UInt32? {
        try cancellation?.check()
        return focused[pid]
    }
    func appearsExpanded(_ window: FocusTarget) throws -> Bool { window == target && expanded }
    func isExpanded(_ window: FocusTarget) throws -> Bool { window == target && expanded }
    func isDisplayed(_ window: FocusTarget) throws -> Bool { window == original && originalDisplayed }
}

private func expand(_ desktop: Desktop, cancellation: CancellationLatch = CancellationLatch(), locked: Bool = false) async -> String? {
    desktop.cancellation = cancellation
    return await code {
        try await StripExpansion(desktop: desktop, animation: .milliseconds(50)).run(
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
    #expect(desktop.raised == [desktop.target, desktop.original])
    #expect(desktop.front == desktop.original.pid && desktop.originalDisplayed)
}

@Test func taskCancellationDuringExpansionStillRaisesAndReturnsFocusForCrossAppAndSameApp() async {
    for (target, original) in [
        (FocusTarget(pid: 20, windowID: 200), FocusTarget(pid: 10, windowID: 100)),
        (FocusTarget(pid: 10, windowID: 200), FocusTarget(pid: 10, windowID: 100)),
    ] {
        let result = await Task {
            let desktop = Desktop(target: target, original: original)
            desktop.afterTargetRaise = { withUnsafeCurrentTask { $0?.cancel() } }
            let failure = await expand(desktop)
            return (failure, desktop.requests, desktop.raised, desktop.front, desktop.focused[original.pid], desktop.originalDisplayed)
        }.value
        #expect(result.0 == "NATIVE_CANCELLED")
        #expect(result.1 == [target, original])
        #expect(result.2 == [target, original])
        #expect(result.3 == original.pid && result.4 == original.windowID && result.5)
    }
}

@Test func anApplicationTheUserBringsToTheFrontKeepsTheFocus() async {
    let desktop = Desktop()
    desktop.expandsOnRaise = false
    desktop.afterTargetRaise = { desktop.front = 30 }
    #expect(await expand(desktop) == "BACKGROUND_RESTORE_UNAVAILABLE")
    #expect(desktop.requests == [desktop.target])
    #expect(desktop.front == 30)
}

@Test func aThirdApplicationTakingFocusWhileWaitingForExposureKeepsTheFocus() async {
    for switchOnAttempt in [1, 3] {
        let desktop = Desktop()
        desktop.unexposedRaises = 100
        desktop.onUnexposedRaise = { attempt in if attempt == switchOnAttempt { desktop.front = 30 } }
        #expect(await expand(desktop) == "BACKGROUND_RESTORE_UNAVAILABLE")
        #expect(desktop.requests == [desktop.target])
        #expect(desktop.front == 30)
    }
}

@Test func cleanupScopeAllowsChecksAndPausesAfterTaskOrLatchCancellation() async {
    let latch = CancellationLatch()
    let task = Task<Void, Never> {
        withUnsafeCurrentTask { $0?.cancel() }
        #expect(await code { try latch.check() } == "NATIVE_CANCELLED")
        #expect(await code { try await latch.pause(milliseconds: 1) } == "NATIVE_CANCELLED")
        latch.cancel()
        let inside = await code {
            try await CancellationLatch.forCleanup {
                try latch.check()
                try await latch.pause(milliseconds: 1)
            }
        }
        #expect(inside == nil)
    }
    await task.value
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

@Test func hoverUnavailableMessageSeparatesMissingElementsFromMissingAlternateUIActions() {
    let suffix = "No input was sent and the pointer did not move."
    #expect(WindowPointerInput.hoverUnavailableMessage(windowID: 7, foundElement: true, onCurrentSpace: true)
        == "No enabled element at this target or in its ancestors offers both AXShowAlternateUI and AXShowDefaultUI. \(suffix) Use click on an available control or performAction with an action from listActions.")
    #expect(WindowPointerInput.hoverUnavailableMessage(windowID: 7, foundElement: true, onCurrentSpace: nil)
        == "No enabled element at this target or in its ancestors offers both AXShowAlternateUI and AXShowDefaultUI. \(suffix) Use click on an available control or performAction with an action from listActions.")
    #expect(WindowPointerInput.hoverUnavailableMessage(windowID: 7, foundElement: true, onCurrentSpace: false)
        == "No enabled element at this target or in its ancestors offers both AXShowAlternateUI and AXShowDefaultUI. \(suffix) Window 7 is on another Space; use a window on the current Space or ask the user to switch to the Space of window 7.")
    #expect(WindowPointerInput.hoverUnavailableMessage(windowID: 7, foundElement: false, onCurrentSpace: false)
        == "Accessibility has no element at this point because window 7 is on another Space. \(suffix) Use a window on the current Space, or ask the user to switch to the Space of window 7.")
    for space: Bool? in [true, nil] {
        let message = WindowPointerInput.hoverUnavailableMessage(windowID: 7, foundElement: false, onCurrentSpace: space)
        #expect(message.hasPrefix("Accessibility has no element at this point in window 7, or the point is outside every window of the app on the current Space. \(suffix) "))
        #expect(message.contains("If window 7 is on another Space, use a window on the current Space or ask the user to switch to the Space of window 7"))
        #expect(!message.contains("AXShowAlternateUI"))
    }
}
