// Window activity uses the monotonic event time shared by the helper and Quartz.
import CoreGraphics
import Foundation
import Testing
@testable import CuaNative

private let process = ProcessIdentity(pid: 42, startedSeconds: 1, startedMicroseconds: 0)
private let target = ActivityTarget(process: process, windowID: 10)
private let second: UInt64 = 1_000_000_000

@Test @MainActor func reportsOtherAgentsLatestActionOnceBetweenWindowUses() throws {
    var time = second
    let history = RecentActivity(now: { time })
    let a = UUID(), b = UUID()
    let lookback = try #require(HelperConfiguration(arguments: []).recentActivityWindowMs)
    #expect(lookback == 60_000)
    history.connect(a, lookbackMs: lookback)
    let observed = history.observe(target, handle: "app", owner: a)
    func take() -> [JSONValue] { history.take(owner: a, handle: "app", observations: ["10": observed]) }
    history.record(target, owner: b, at: time)
    time += second
    history.record(target, owner: a)
    #expect(take().isEmpty)
    history.record(target, owner: b)
    time += second
    history.record(target, owner: b)
    history.record(target, owner: b, at: time - second)
    time += 2 * second
    #expect(history.take(owner: a, handle: "other", observations: ["10": observed]).isEmpty)
    #expect(history.take(owner: a, handle: "app", observations: ["11": observed]).isEmpty)
    #expect(take() == [
        .object(["source": .string("agent"), "windowId": .string("10"), "ageSeconds": .number(2)]),
    ])
    history.record(target, owner: b)
    #expect(take().isEmpty)
    time += 1
    history.record(target, owner: a)
    time += 1
    history.record(target, owner: b)
    #expect(take().count == 1)
}

@Test @MainActor func filtersByLatestObservationLookbackAndProcessLifetime() {
    var time = second
    let history = RecentActivity(now: { time })
    let owner = UUID(), other = UUID()
    history.connect(owner, lookbackMs: 1_000)
    var observed: UInt64 = 0
    func observe() { observed = history.observe(target, handle: "app", owner: owner) }
    func take() -> [JSONValue] { history.take(owner: owner, handle: "app", observations: ["10": observed]) }
    observe()
    time += 1
    history.record(target, owner: other)
    // A native capture that the Host could not deliver keeps the previous receipt valid.
    let pending = history.observe(target, handle: "app", owner: owner)
    #expect(history.take(owner: owner, handle: "app", observations: ["10": observed]).count == 1)
    time += 1
    observe()
    #expect(observed > pending)
    history.record(target, owner: other, at: time - 1)
    #expect(take().isEmpty)
    history.record(ActivityTarget(process: ProcessIdentity(pid: 42, startedSeconds: 2, startedMicroseconds: 0), windowID: 10), owner: other)
    history.record(ActivityTarget(process: process, windowID: 11), owner: other)
    #expect(take().isEmpty)
    time += 1
    history.record(target, owner: other)
    time += second + 1
    #expect(take().isEmpty)
    history.record(target, owner: other)
    time += second
    #expect(take().count == 1)
    observe()
    history.clear(owner)
    history.record(target, owner: other)
    #expect(take().isEmpty)
    observe()
    history.disconnect(owner)
    #expect(take().isEmpty)
}

@Test @MainActor func capturesInputDuringWindowReadsAndRollsBackFailedInterests() async throws {
    var time = second
    let history = RecentActivity(now: { time })
    let owner = UUID(), other = UUID()
    history.connect(owner, lookbackMs: 60_000)
    func read() async throws -> UInt64 {
        let result = try await history.withObservation(target, handle: "app", owner: owner) {
            time += second
            history.record(target, owner: other)
            time += second
            return .object([:])
        }
        let stamp = try #require(result["activityObservedAt"].string)
        return try #require(UInt64(stamp))
    }
    func fail() async throws {
        _ = try await history.withObservation(target, handle: "app", owner: owner) {
            time += second
            history.record(target, owner: other)
            throw CancellationError()
        }
    }
    func take(_ receipt: UInt64) -> [JSONValue] {
        history.take(owner: owner, handle: "app", observations: ["10": receipt])
    }
    await #expect(throws: CancellationError.self) { try await fail() }
    let first = try await read()
    #expect(take(first) == [.object(["windowId": .string("10"), "source": .string("agent"), "ageSeconds": .number(1)])])
    await #expect(throws: CancellationError.self) { try await fail() }
    time += second
    let next = try await read()
    await #expect(throws: CancellationError.self) { try await fail() }
    #expect(take(next) == [.object(["windowId": .string("10"), "source": .string("agent"), "ageSeconds": .number(0)])])
}

@Test @MainActor func desktopGuardReportsRefusalOnlyThroughTheToolError() async throws {
    @MainActor final class Clock { var age = 0.1 }
    let clock = Clock()
    var waits = 0, dispatched = 0
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: ["--activate-threshold-ms", "125", "--activate-backoff-ms", "750"]), sample: { _ in .init(occurredAt: 0, observedThrough: clock.age) }, backoff: { duration in #expect(duration == .milliseconds(125)); waits += 1 })
    func run(guarded: Bool) async throws {
        _ = try await desktop.perform("activate", id: "a", protection: guarded ? .window : .background) { check in
            try check()
            dispatched += 1
            return .null
        }
    }
    try await run(guarded: false)
    #expect(waits == 0 && dispatched == 1)
    do {
        try await run(guarded: true)
        Issue.record("A busy action was dispatched")
    } catch let failure as NativeFailure {
        #expect(failure.code == "USER_ACTIVE")
        #expect(failure.message.contains("activate was not performed"))
    }
    #expect(waits == 4 && dispatched == 1)
    #expect(desktop.take(lookbackMs: 60000) == .object(["dispatchedAfterWait": .array([])]))
    clock.age = 0.125
    try await run(guarded: true)
    #expect(waits == 4 && dispatched == 2)
    #expect(desktop.take(lookbackMs: 60000)["ageSeconds"] == .null)
}

// quietAt 0 passes admission, 1...4 pass at the corresponding recheck, and 5 stays busy throughout.
@Test(arguments: ["show", "activate"], [0, 1, 2, 3, 4, 5])
@MainActor func windowActionsDispatchOnTheFirstQuietCheck(_ method: String, quietAt: Int) async throws {
    let intervalMs = method == "show" ? 500 : 1000
    let quietAge = Double(intervalMs) / 1000
    var tick = ContinuousClock.now
    var waits: [Duration] = []
    var samples = 0, dispatches = 0
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { _ in
        defer { samples += 1 }
        return .init(occurredAt: 0, observedThrough: samples >= quietAt ? quietAge : quietAge - 0.001)
    }, now: { tick }, backoff: { duration in waits.append(duration); tick += duration })
    do {
        _ = try await desktop.perform(method, id: "r", protection: .window) { check in
            try check()
            dispatches += 1
            return .object(["dispatched": .bool(true), "foreground": .object(["activationRequested": .bool(true)])])
        }
        #expect(quietAt <= 4)
    } catch let error as NativeFailure { #expect(quietAt == 5 && error.code == "USER_ACTIVE") }
    let retries = min(quietAt, 4)
    #expect(waits == Array(repeating: Duration.milliseconds(intervalMs), count: retries))
    #expect(samples == retries + 1 && dispatches == (quietAt <= 4 ? 1 : 0))
    let delayed: JSONValue = (1...4).contains(quietAt) ? .array([.object(["id": .string("r"), "method": .string(method)])]) : .array([])
    #expect(desktop.take(lookbackMs: nil)["dispatchedAfterWait"] == delayed)
}

@Test @MainActor func timeInTheDesktopQueueConsumesTheWindowWaitBudget() async throws {
    var tick = ContinuousClock.now
    var waits: [Duration] = []
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []),
        sample: { _ in .init(occurredAt: 0, observedThrough: 0) }, now: { tick },
        backoff: { delay in waits.append(delay); tick += delay })
    await #expect(throws: NativeFailure.self) {
        _ = try await desktop.perform("show", id: "queued", protection: .window) { check in
            if waits.count == 1 { tick += .milliseconds(1300) }
            try check()
            return .null
        }
    }
    #expect(waits == [.milliseconds(500), .milliseconds(200)])
}

@Test(arguments: [0.499, 0.5, 0.75]) @MainActor func systemInputChecksHalfASecondWithoutWaiting(_ age: Double) async throws {
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []),
        sample: { _ in .init(occurredAt: 0, observedThrough: age) }, backoff: { _ in Issue.record("Level 1 waited") })
    var dispatched = false
    do {
        _ = try await desktop.perform("click", id: "sys", protection: .system) { check in
            try check()
            dispatched = true
            return .null
        }
    } catch let error as NativeFailure { #expect(error.code == "USER_ACTIVE" && age < 0.5) }
    #expect(dispatched == (age >= 0.5))
}

@Test @MainActor func desktopGuardAllowsIdleRetryAndPropagatesCancellation() async throws {
    var active = true
    var dispatched = 0
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { _ in active ? .init(occurredAt: 0, observedThrough: 0) : nil },
                                       backoff: { _ in active = false })
    _ = try await desktop.perform("show", id: "s", protection: .window) { check in try check(); dispatched += 1; return .null }
    #expect(!active && dispatched == 1)
    let cancelled = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { _ in .init(occurredAt: 0, observedThrough: 0) },
                                         backoff: { _ in throw CancellationError() })
    await #expect(throws: CancellationError.self) {
        _ = try await cancelled.perform("show", id: "s", protection: .window) { check in try check(); dispatched += 1; return .null }
    }
    #expect(dispatched == 1)
}

@Test @MainActor func delayedReminderCountsOnlyDispatchedActionsAndDrainsAtTheNextStep() async throws {
    @MainActor final class Input { var active = true }
    let input = Input()
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { _ in
        input.active ? .init(occurredAt: 10, observedThrough: 10) : nil
    }, backoff: { _ in input.active = false })
    var id = 0
    func run(_ method: String, _ result: JSONValue, busy: Bool = true) async throws {
        input.active = busy
        id += 1
        _ = try await desktop.perform(method, id: String(id), protection: .window) { check in try check(); return result }
    }
    let dispatched: JSONValue = .object(["dispatched": .bool(true)])
    try await run("show", dispatched, busy: false)
    try await run("show", .object(["dispatched": .bool(false)]))
    try await run("activate", .object(["dispatched": .bool(true), "foreground": .object(["activationRequested": .bool(false)])]))
    #expect(desktop.take(lookbackMs: nil)["dispatchedAfterWait"] == .array([]))
    try await run("activate", .object(["dispatched": .bool(true), "foreground": .object(["activationRequested": .bool(true)])]))
    try await run("show", dispatched)
    #expect(desktop.take(lookbackMs: nil)["dispatchedAfterWait"] == .array([
        .object(["id": .string("4"), "method": .string("activate")]), .object(["id": .string("5"), "method": .string("show")]),
    ]))
    #expect(desktop.take(lookbackMs: nil)["dispatchedAfterWait"] == .array([]))
    try await run("show", dispatched)
    desktop.clear()
    #expect(desktop.take(lookbackMs: nil)["dispatchedAfterWait"] == .array([]))
}

@Test @MainActor func foregroundActivityCheckCoversInputRoutesAndExemptsReleases() throws {
    func route(_ method: String, _ params: [String: JSONValue] = [:]) throws -> DesktopInputActivity.Protection {
        let data = try JSONEncoder().encode(JSONValue.object(["id": .string("test"), "method": .string(method), "params": .object(params)]))
        return try DesktopInputActivity.protection(method, params: RequestParameters(NativeRequest(data: data)))
    }
    #expect(try route("activate") == .window)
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

@Test @MainActor func oneUserInputStopsSystemDeliveryWithoutBackoffOrAnActivityReminder() async throws {
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { _ in .init(occurredAt: 1, observedThrough: 1.2) },
                                      backoff: { _ in Issue.record("System input waited after detecting the user") })
    do {
        _ = try await desktop.perform("click", id: "p:ptc:2", protection: .system) { check in
            try check()
            Issue.record("Busy system input dispatched")
            return .null
        }
        Issue.record("Expected a USER_ACTIVE failure")
    } catch let error as NativeFailure {
        #expect(error.code == "USER_ACTIVE" && error.message.contains("click was not performed"))
    }
    #expect(desktop.take(lookbackMs: 60000) == .object(["dispatchedAfterWait": .array([])]))
}

@Test func aSingleUserEventDuringSystemInputRemainsAnInterruptionAfterTheQuietThreshold() throws {
    let latch = CancellationLatch()
    let old = SystemInputWatch(method: "drag", since: 10, sample: { .init(occurredAt: 10, observedThrough: 12) })
    latch.watch(old)
    try latch.check()
    let new = SystemInputWatch(method: "drag", since: 10, sample: { .init(occurredAt: 10.1, observedThrough: 12) })
    latch.watch(new)
    do { try latch.check(); Issue.record("Drag continued after user input") }
    catch let interruption as SystemInputWatch.Interruption {
        #expect(interruption.failure.code == "USER_ACTIVE" && interruption.failure.message.contains("drag"))
    }
    latch.watch(nil)
    try latch.check()
}

@Test @MainActor func desktopHistoryRespectsLookbackAndReportsInputOnlyAfterTheLastObservation() throws {
    @MainActor final class Clock { var event = 1.0; var now = 2.0 }
    let clock = Clock()
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { _ in .init(occurredAt: clock.event, observedThrough: clock.now) })
    #expect(desktop.take(lookbackMs: 999)["ageSeconds"] == .null)
    #expect(desktop.take(lookbackMs: 1000)["ageSeconds"] == .number(1))
    clock.event += 0.000001 // A second query of the same event can have a different clock-read latency.
    #expect(desktop.take(lookbackMs: 1000)["ageSeconds"] == .null)
    clock.event = 2.5
    clock.now = 3.5
    #expect(desktop.take(lookbackMs: 1000)["ageSeconds"] == .number(1))
    let empty = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { _ in nil })
    #expect(empty.take(lookbackMs: 60000)["ageSeconds"] == .null)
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
    #expect(shared.latest(.all) == nil && queries == 1)
    let observer = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: shared.latest,
                                        backoff: { _ in Issue.record("Agent input caused a delay") })
    let key = try #require(CGEvent(keyboardEventSource: CGEventSource.agentInput(), virtualKey: 2, keyDown: true))
    let pointer = try SystemPointerInput.event(.mouseMoved, source: nil, at: .zero, button: .left, group: 0)
    shared.post(key)
    shared.post(pointer)
    now += 0.01
    _ = try await observer.perform("show", id: "s", protection: .window) { check in try check(); return .null }
    #expect(observer.take(lookbackMs: 60000)["ageSeconds"] == .null)

    let keyTime = now
    lastEvent = keyTime
    lastKey = keyTime
    now += 0.005
    shared.post(key)
    #expect(shared.latest(.all)?.occurredAt == keyTime)
    #expect(observer.take(lookbackMs: 60000)["ageSeconds"] == .number(0))
    now += 0.001
    lastEvent = now
    shared.post(pointer)
    #expect(shared.latest(.all)?.occurredAt == now)
    now += 0.001
    lastEvent = now
    #expect(shared.latest(.all)?.occurredAt == now)
    #expect(shared.latest(.keyboard)?.occurredAt == keyTime)
    let second = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: shared.latest, backoff: { _ in })
    await #expect(throws: NativeFailure.self) {
        _ = try await second.perform("activate", id: "a", protection: .window) { check in try check(); return .null }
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
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: input.latest, backoff: { _ in waits += 1; now += 2 })
    _ = try await desktop.perform(method, id: "window", protection: .window) { check in
        try check()
        return .object(["dispatched": .bool(true), "foreground": .object(["activationRequested": .bool(true)])])
    }
    let keyboard = [.keyDown, .keyUp, .flagsChanged].contains(event)
    #expect(waits == (keyboard ? 1 : 0))
    let notice = desktop.take(lookbackMs: 60_000)
    #expect(notice["ageSeconds"] == (keyboard ? .null : .number(0)))
    #expect(input.latest(.all)?.occurredAt == time)
}
