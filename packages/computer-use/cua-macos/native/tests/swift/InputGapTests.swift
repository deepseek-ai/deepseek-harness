// Verify action admission without sending real desktop input.
import CoreGraphics
import Foundation
import Testing
@testable import CuaNative

// quietAt 0 passes admission; a value beyond the last fixed check remains busy.
@Test(arguments: ["show", "activate", "click"], [0, 1, 2, 3, 4, 5])
@MainActor func actionsDispatchOnTheFirstQuietCheck(_ method: String, quietAt: Int) async throws {
    let intervalMs = method == "activate" ? 1000 : 500
    let maxRetries = method == "click" ? 2 : 4
    let quietAge = Double(intervalMs) / 1000
    var tick = ContinuousClock.now
    var waits: [Duration] = []
    var samples = 0, dispatches = 0
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { scope in
        #expect(scope == (method == "click" ? .all : .keyboard))
        defer { samples += 1 }
        return samples >= quietAt ? quietAge : quietAge - 0.001
    }, now: { tick }, backoff: { duration in waits.append(duration); tick += duration })
    do {
        _ = try await desktop.perform(method, protection: method == "click" ? .system : .window) { _, check in
            try check()
            dispatches += 1
            return .object(["dispatched": .bool(true), "foreground": .object(["activationRequested": .bool(true)])])
        }
        #expect(quietAt <= maxRetries)
    } catch let error as NativeFailure { #expect(quietAt > maxRetries && error.code == "USER_ACTIVE") }
    let retries = min(quietAt, maxRetries)
    #expect(waits == Array(repeating: Duration.milliseconds(intervalMs), count: retries))
    #expect(samples == retries + 1 && dispatches == (quietAt <= maxRetries ? 1 : 0))
}

@Test @MainActor func eachActionUsesItsConfiguredIntervalDeadlineAndInputEvents() async throws {
    let configuration = try HelperConfiguration(arguments: ["--input-gap", """
        {"show":{"quietForMs":100,"maxWaitMs":225,"events":"all"},
         "activate":{"quietForMs":150,"maxWaitMs":250,"events":"all"},
         "useSystemInput":{"quietForMs":200,"maxWaitMs":300,"events":"keyboard"}}
        """])
    for (method, expectedEvents, intervals) in [
        ("show", SystemInputEvents.Scope.all, [100, 100, 25]),
        ("activate", .all, [150, 100]),
        ("drag", .keyboard, [200, 100]),
    ] {
        var tick = ContinuousClock.now
        var waits: [Duration] = []
        let desktop = DesktopInputActivity(configuration: configuration, sample: { scope in
            #expect(scope == expectedEvents)
            return 0
        }, now: { tick }, backoff: { duration in waits.append(duration); tick += duration })
        do {
            _ = try await desktop.perform(method, protection: method == "drag" ? .system : .window) { _, check in
                try check()
                Issue.record("A busy action was dispatched")
                return .null
            }
            Issue.record("Expected USER_ACTIVE")
        } catch let error as NativeFailure {
            #expect(error.code == "USER_ACTIVE")
            let input = expectedEvents == .all ? "user input" : "keyboard activity"
            #expect(error.message == "Recent \(input) on this Mac. \(method) was not performed.")
        }
        #expect(waits == intervals.map { Duration.milliseconds($0) })
    }
}

@Test @MainActor func timeInTheDesktopQueueConsumesTheWindowWaitBudget() async throws {
    var tick = ContinuousClock.now
    var waits: [Duration] = []
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []),
        sample: { _ in 0 }, now: { tick },
        backoff: { delay in waits.append(delay); tick += delay })
    await #expect(throws: NativeFailure.self) {
        _ = try await desktop.perform("show", protection: .window) { _, check in
            if waits.count == 1 { tick += .milliseconds(1300) }
            try check()
            return .null
        }
    }
    #expect(waits == [.milliseconds(500), .milliseconds(200)])
}

@Test @MainActor func desktopGuardAllowsIdleRetryAndPropagatesCancellation() async throws {
    var active = true
    var dispatched = 0
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { _ in active ? 0 : nil },
                                       backoff: { _ in active = false })
    _ = try await desktop.perform("show", protection: .window) { _, check in try check(); dispatched += 1; return .null }
    #expect(!active && dispatched == 1)
    let cancelled = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { _ in 0 },
                                         backoff: { _ in throw CancellationError() })
    await #expect(throws: CancellationError.self) {
        _ = try await cancelled.perform("show", protection: .window) { _, check in try check(); dispatched += 1; return .null }
    }
    #expect(dispatched == 1)
}

@Test @MainActor func foregroundActivityCheckCoversInputRoutesAndExemptsReleases() throws {
    func route(_ method: String, _ params: [String: JSONValue] = [:]) throws -> DesktopInputActivity.Protection {
        let data = try JSONEncoder().encode(JSONValue.object(["id": .string("test"), "method": .string(method), "params": .object(params)]))
        return try DesktopInputActivity.protection(method, params: RequestParameters(NativeRequest(data: data)))
    }
    #expect(try route("activate") == .window)
    #expect(try route("activateOwner", ["pid": .number(42)]) == .window)
    #expect(try route("show") == .window)
    for method in ["pressKey", "mouseMove", "click", "drag", "sendKeyEvent", "toggleMouse"] {
        #expect(try route(method, ["useSystemInput": .bool(true)]) == .system)
        #expect(try route(method) == .background)
        #expect(try route(method, ["useSystemInput": .bool(false)]) == .background)
    }
    for method in ["sendKeyEvent", "toggleMouse"] {
        #expect(try route(method, ["direction": .string("down"), "useSystemInput": .bool(true)]) == .system)
        #expect(try route(method, ["direction": .string("up"), "useSystemInput": .bool(true)]) == .background)
    }
    for method in ["getState", "screenshot", "releaseHeldInputs"] { #expect(try route(method) == .background) }
}

@Test func syntheticPointerMovementUsesTheSessionSourceEvenWithoutAnExplicitSource() throws {
    let event = try SystemPointerInput.event(.mouseMoved, source: nil, at: .zero, button: .left, group: 0)
    #expect(CGEventSource(event: event)?.sourceStateID == .combinedSessionState)
}

@Test @MainActor func excludesHelperPostsAcrossConnectionsAndKeepsInterleavedUserInput() async throws {
    var now = 10.0
    var lastEvent: Double?
    var lastKey: Double?
    var queries = 0
    let shared = SystemInputEvents(now: { now }, idleSeconds: { source, type in
        #expect(source == .hidSystemState)
        queries += 1
        let time = type.rawValue == UInt32.max ? lastEvent : (type == .keyDown ? lastKey : nil)
        return time.map { now - $0 } ?? .infinity
    }, deliver: { event in lastEvent = now; if event.type == .keyDown { lastKey = now } })
    #expect(shared.idleTime(.all) == nil && queries == 1)
    let observer = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: shared.idleTime,
                                        backoff: { _ in Issue.record("Agent input caused a delay") })
    let key = try #require(CGEvent(keyboardEventSource: CGEventSource.agentInput(), virtualKey: 2, keyDown: true))
    let pointer = try SystemPointerInput.event(.mouseMoved, source: nil, at: .zero, button: .left, group: 0)
    shared.post(key)
    shared.post(pointer)
    now += 0.01
    _ = try await observer.perform("show", protection: .window) { _, check in try check(); return .null }

    let keyTime = now
    lastEvent = keyTime
    lastKey = keyTime
    now += 0.005
    shared.post(key)
    #expect(shared.idleTime(.all) == now - keyTime)
    now += 0.001
    lastEvent = now
    shared.post(pointer)
    #expect(shared.idleTime(.all) == 0)
    now += 0.001
    lastEvent = now
    #expect(shared.idleTime(.all) == 0)
    #expect(shared.idleTime(.keyboard) == now - keyTime)
    var tick = ContinuousClock.now
    let second = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: shared.idleTime,
                                      now: { tick }, backoff: { tick += $0 })
    await #expect(throws: NativeFailure.self) {
        _ = try await second.perform("activate", protection: .window) { _, check in try check(); return .null }
    }
}

@Test(arguments: ["activate", "show"], [CGEventType.keyDown, .keyUp, .flagsChanged, .mouseMoved, .leftMouseDown, .leftMouseDragged, .scrollWheel, .tabletPointer])
@MainActor func onlyKeyboardActivityDelaysWindowActions(_ method: String, event: CGEventType) async throws {
    var now = 20.0
    let time = now
    let input = SystemInputEvents(now: { now }, idleSeconds: { _, type in
        type == event || type.rawValue == UInt32.max ? now - time : .infinity
    })
    var waits = 0
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: input.idleTime, backoff: { _ in waits += 1; now += 2 })
    _ = try await desktop.perform(method, protection: .window) { _, check in
        try check()
        return .object(["dispatched": .bool(true), "foreground": .object(["activationRequested": .bool(true)])])
    }
    let keyboard = [.keyDown, .keyUp, .flagsChanged].contains(event)
    #expect(waits == (keyboard ? 1 : 0))
    #expect(input.idleTime(.all) == now - time)
}

@Test(arguments: [0, 250, 500, 750]) @MainActor
func systemInputWaitsForThePointerToSettleAfterApproval(_ pointerMovementMs: Int) async throws {
    var time = 10.0
    var tick = ContinuousClock.now
    var lastUserInput = time
    var waits = 0
    let events = SystemInputEvents(now: { time }, idleSeconds: { _, _ in time - lastUserInput }, deliver: { _ in })
    let configuration = try HelperConfiguration(arguments: [])
    let desktop = DesktopInputActivity(configuration: configuration, sample: events.idleTime,
        now: { tick }, backoff: { delay in
            #expect(delay == .milliseconds(500))
            waits += 1
            time += 0.5
            lastUserInput = min(time, 10 + Double(pointerMovementMs) / 1000)
            tick += delay
        })
    var dispatched = 0
    let shouldDispatch = pointerMovementMs <= 500
    do {
        let result = try await desktop.perform("click", protection: .system) { _, check in
            try check()
            dispatched += 1
            return .bool(true)
        }
        #expect(shouldDispatch && result == .bool(true))
    } catch let failure as NativeFailure {
        #expect(!shouldDispatch && failure.code == "USER_ACTIVE" && failure.message.contains("click was not performed"))
    }
    #expect(dispatched == (shouldDispatch ? 1 : 0))
    #expect(waits == (pointerMovementMs == 0 ? 1 : 2))
}

@Test @MainActor func aMouseMovementDuringAnAdmittedDragOnlyAffectsTheNextOperation() async throws {
    var lastInputAge = 10.0
    var tick = ContinuousClock.now
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []),
        sample: { _ in lastInputAge }, now: { tick }, backoff: { tick += $0 })
    func event(_ type: CGEventType, at x: Int) throws -> CGEvent {
        try #require(CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: CGPoint(x: x, y: 1), mouseButton: .left))
    }
    let down = try event(.leftMouseDown, at: 10), initialUp = try event(.leftMouseUp, at: 10)
    let path = try [20, 30].map { x in
        WindowPointerInput.DragStep(movement: try event(.leftMouseDragged, at: x), release: try event(.leftMouseUp, at: x))
    }
    var posted: [CGEvent] = []
    let cancellation = CancellationLatch()
    _ = try await desktop.perform("drag", protection: .system) { _, check in
        try check()
        try await WindowPointerInput.postDrag(down: down, initialRelease: initialUp, path: path, interval: 0,
            validate: { _, _ in try cancellation.check() }, post: { event in
                posted.append(event)
                if event === path[0].movement { lastInputAge = 0 }
            })
        return .null
    }
    #expect(posted.elementsEqual([down, path[0].movement, path[1].movement, path[1].release], by: { $0 === $1 }))
    do {
        _ = try await desktop.perform("drag", protection: .system) { _, check in
            try check()
            Issue.record("A second drag was dispatched during continued user input")
            return .null
        }
        Issue.record("Expected the second drag to be refused")
    } catch let error as NativeFailure { #expect(error.code == "USER_ACTIVE") }
}

@Test @MainActor func anOccupiedDesktopExpiresTheQueueWaitWithoutDispatchingLate() async throws {
    let scheduler = RequestScheduler(), cancellation = CancellationLatch()
    let entered = AsyncStream<Void>.makeStream()
    let owner = Task {
        try await scheduler.perform(cancellation: cancellation) {
            entered.continuation.yield(())
            entered.continuation.finish()
            try await Task.sleep(for: .seconds(2))
            return .null
        }
    }
    defer { owner.cancel() }
    for await _ in entered.stream { break }
    for deadline in [ContinuousClock.now - .milliseconds(1), .now + .milliseconds(30)] {
        do {
            _ = try await scheduler.perform(cancellation: cancellation, queueDeadline: deadline) {
                Issue.record("An expired request reached desktop dispatch")
                return .null
            }
            Issue.record("Expected a queue timeout")
        } catch let error as NativeFailure { #expect(error.code == "DESKTOP_QUEUE_TIMEOUT") }
    }
    owner.cancel()
    _ = await owner.result
    let next = try await scheduler.perform(cancellation: cancellation) { .bool(true) }
    #expect(next == .bool(true))
}

/// Whether another connection's request with a short queue deadline gets the desktop slot now.
@MainActor private func slotIsFree(_ scheduler: RequestScheduler) async throws -> Bool {
    do {
        return try await scheduler.perform(cancellation: CancellationLatch(), queueDeadline: .now + .milliseconds(30)) { .bool(true) } == .bool(true)
    } catch let error as NativeFailure where error.code == "DESKTOP_QUEUE_TIMEOUT" {
        return false
    }
}

// A request leaves its turn while it waits for the client's answer to a prepare frame, and is admitted again afterwards.
@Test @MainActor func aRequestThatWaitsForTheClientGivesUpTheDesktopSlotToOtherRequests() async throws {
    let scheduler = RequestScheduler(), cancellation = CancellationLatch()
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { _ in 10 })
    let turn = DesktopTurn(scheduler)
    try await desktop.admit(turn, method: "click", protection: .system, cancellation: cancellation)
    #expect(try await !slotIsFree(scheduler))
    turn.leave()
    #expect(try await slotIsFree(scheduler))
    try await desktop.admit(turn, method: "click", protection: .system, cancellation: cancellation)
    #expect(try await !slotIsFree(scheduler))
    turn.leave()
    #expect(try await slotIsFree(scheduler))
}

@Test(arguments: [false, true]) @MainActor func userInputDuringTheWaitDelaysTheRequestOrRefusesIt(_ quietAgain: Bool) async throws {
    var tick = ContinuousClock.now
    var active = false
    var waits: [Duration] = []
    let scheduler = RequestScheduler(), cancellation = CancellationLatch()
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { _ in active ? 0 : 10 },
                                       now: { tick }, backoff: { duration in
        waits.append(duration)
        tick += duration
        if quietAgain { active = false }
    })
    let turn = DesktopTurn(scheduler)
    try await desktop.admit(turn, method: "click", protection: .system, cancellation: cancellation)
    turn.leave()
    // The user starts typing while the request waits for the client's answer.
    active = true
    do {
        try await desktop.admit(turn, method: "click", protection: .system, cancellation: cancellation)
        #expect(quietAgain && waits == [.milliseconds(500)])
        #expect(try await !slotIsFree(scheduler))
        turn.leave()
    } catch let error as NativeFailure {
        #expect(!quietAgain && error.code == "USER_ACTIVE" && waits == [.milliseconds(500), .milliseconds(500)])
    }
    #expect(try await slotIsFree(scheduler))
}

@Test @MainActor func aRequestThatGetsNoSlotAfterItsWaitIsRefusedAndHoldsNothing() async throws {
    let configuration = try HelperConfiguration(arguments: ["--input-gap", """
        {"show":{"quietForMs":10,"maxWaitMs":30,"events":"all"},
         "activate":{"quietForMs":10,"maxWaitMs":30,"events":"all"},
         "useSystemInput":{"quietForMs":10,"maxWaitMs":30,"events":"all"}}
        """])
    let scheduler = RequestScheduler(), cancellation = CancellationLatch()
    let desktop = DesktopInputActivity(configuration: configuration, sample: { _ in 10 })
    let turn = DesktopTurn(scheduler)
    try await desktop.admit(turn, method: "click", protection: .system, cancellation: cancellation)
    turn.leave()
    // Another connection's request holds the slot from the wait through this request's queue deadline.
    let other = try await scheduler.enter(cancellation: CancellationLatch())
    do {
        try await desktop.admit(turn, method: "click", protection: .system, cancellation: cancellation)
        Issue.record("Expected a queue timeout")
    } catch let error as NativeFailure { #expect(error.code == "DESKTOP_QUEUE_TIMEOUT") }
    turn.leave()
    #expect(try await !slotIsFree(scheduler))
    scheduler.leave(other)
    #expect(try await slotIsFree(scheduler))
}

@Test @MainActor func aRequestCancelledDuringItsWaitTakesNoTurn() async throws {
    let scheduler = RequestScheduler(), cancellation = CancellationLatch()
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { _ in 10 })
    let turn = DesktopTurn(scheduler)
    try await desktop.admit(turn, method: "click", protection: .background, cancellation: cancellation)
    turn.leave()
    cancellation.cancel()
    do {
        try await desktop.admit(turn, method: "click", protection: .background, cancellation: cancellation)
        Issue.record("A cancelled request was admitted")
    } catch let error as NativeFailure { #expect(error.code == "NATIVE_CANCELLED") }
    #expect(try await slotIsFree(scheduler))
}

@Test(arguments: [false, true]) @MainActor func overdueRetryCannotDispatchUsingAQuietGapThatStartedAfterTheBudget(_ finalTick: Bool) async throws {
    var tick = ContinuousClock.now
    var age = 0.0
    var waits = 0, dispatched = 0
    let gap = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []),
                                   sample: { _ in age }, now: { tick }, backoff: { tick += $0; waits += 1 })
    do {
        _ = try await gap.findGap(quietFor: 500, maxWait: 1000, type: .all) { _, check in
            if waits == (finalTick ? 2 : 1) {
                tick += .seconds(3)
                age = 1
            }
            try check()
            dispatched += 1
            return .null
        }
        Issue.record("Expected a pre-dispatch deadline error")
    } catch let error as NativeFailure {
        #expect(error.code == "INPUT_GAP_TIMEOUT")
    }
    #expect(dispatched == 0)
}
