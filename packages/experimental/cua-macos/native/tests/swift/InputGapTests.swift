// Admission and takeover use the same HID clock, independently of window-scoped model notices.
import CoreGraphics
import Foundation
import Testing
@testable import CuaNative

// quietAt 0 passes admission; a value beyond the last fixed check remains busy.
@Test(arguments: ["show", "activate", "click"], [0, 1, 2, 3, 4, 5])
@MainActor func actionsDispatchOnTheFirstQuietCheck(_ method: String, quietAt: Int) async throws {
    let intervalMs = method == "activate" ? 1000 : 500
    let maxRetries = method == "click" ? 1 : 4
    let quietAge = Double(intervalMs) / 1000
    var tick = ContinuousClock.now
    var waits: [Duration] = []
    var samples = 0, dispatches = 0
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { scope in
        #expect(scope == (method == "click" ? .all : .keyboard))
        defer { samples += 1 }
        return .init(occurredAt: 0, observedThrough: samples >= quietAt ? quietAge : quietAge - 0.001)
    }, now: { tick }, backoff: { duration in waits.append(duration); tick += duration })
    do {
        _ = try await desktop.perform(method, protection: method == "click" ? .system : .window) { check in
            _ = try check()
            dispatches += 1
            return .object(["dispatched": .bool(true), "foreground": .object(["activationRequested": .bool(true)])])
        }
        #expect(quietAt <= maxRetries)
    } catch let error as NativeFailure { #expect(quietAt > maxRetries && error.code == "USER_ACTIVE") }
    let retries = min(quietAt, maxRetries)
    #expect(waits == Array(repeating: Duration.milliseconds(intervalMs), count: retries))
    #expect(samples == retries + 1 && dispatches == (quietAt <= maxRetries ? 1 : 0))
}

@Test @MainActor func timeInTheDesktopQueueConsumesTheWindowWaitBudget() async throws {
    var tick = ContinuousClock.now
    var waits: [Duration] = []
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []),
        sample: { _ in .init(occurredAt: 0, observedThrough: 0) }, now: { tick },
        backoff: { delay in waits.append(delay); tick += delay })
    await #expect(throws: NativeFailure.self) {
        _ = try await desktop.perform("show", protection: .window) { check in
            if waits.count == 1 { tick += .milliseconds(1300) }
            _ = try check()
            return .null
        }
    }
    #expect(waits == [.milliseconds(500), .milliseconds(200)])
}

@Test @MainActor func desktopGuardAllowsIdleRetryAndPropagatesCancellation() async throws {
    var active = true
    var dispatched = 0
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { _ in active ? .init(occurredAt: 0, observedThrough: 0) : nil },
                                       backoff: { _ in active = false })
    _ = try await desktop.perform("show", protection: .window) { check in _ = try check(); dispatched += 1; return .null }
    #expect(!active && dispatched == 1)
    let cancelled = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { _ in .init(occurredAt: 0, observedThrough: 0) },
                                         backoff: { _ in throw CancellationError() })
    await #expect(throws: CancellationError.self) {
        _ = try await cancelled.perform("show", protection: .window) { check in _ = try check(); dispatched += 1; return .null }
    }
    #expect(dispatched == 1)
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
    _ = try await observer.perform("show", protection: .window) { check in _ = try check(); return .null }

    let keyTime = now
    lastEvent = keyTime
    lastKey = keyTime
    now += 0.005
    shared.post(key)
    #expect(shared.latest(.all)?.occurredAt == keyTime)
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
        _ = try await second.perform("activate", protection: .window) { check in _ = try check(); return .null }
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
    _ = try await desktop.perform(method, protection: .window) { check in
        _ = try check()
        return .object(["dispatched": .bool(true), "foreground": .object(["activationRequested": .bool(true)])])
    }
    let keyboard = [.keyDown, .keyUp, .flagsChanged].contains(event)
    #expect(waits == (keyboard ? 1 : 0))
    #expect(input.latest(.all)?.occurredAt == time)
}
