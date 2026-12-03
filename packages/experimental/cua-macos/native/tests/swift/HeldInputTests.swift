// Observe native CGEvents at dispatch without injecting input into the developer's desktop.
import CoreGraphics
import Darwin
import Foundation
import Testing
@testable import CuaNative


private func pointer(_ type: CGEventType, button: CGMouseButton = .left) throws -> CGEvent {
    let event = try #require(CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: .zero, mouseButton: button))
    event.flags = .maskAlternate
    return event
}

@Test(arguments: [false, true], [false, true])
func mixedInputsReleaseInDispatchOrder(_ system: Bool, _ systemKey: Bool) throws {
    let held = HeldInputs()
    let connection = UUID()
    let target = try NativePlatform.identity(getpid())
    let owner = HeldInputs.Owner(connection: connection, app: "editor")
    let route = WindowRoute(owner: target, windowID: 7, bounds: .init(x: 0, y: 0, width: 100, height: 100))
    var events: [String] = []
    let keyboard = SystemKeyboardInput(post: { event in
        events.append("hid:\(event.getIntegerValueField(.keyboardEventKeycode)):\(event.type.rawValue)")
    }, keyState: { _ in false }, foreground: { target.pid })
    let input = KeyboardInput(post: { event, pid in
        #expect(pid == target.pid)
        events.append("key:\(event.getIntegerValueField(.keyboardEventKeycode)):\(event.type.rawValue)")
    }, textEventInterval: 0, held: held, connection: connection, system: keyboard)
    try input.keyDown("shift", app: "editor", recipient: { target })
    try held.pointerDown(owner: owner, route: route, button: .left, system: system,
                         down: pointer(.leftMouseDown), up: pointer(.leftMouseUp), post: { events.append("mouse:\($0.type.rawValue)") })
    try input.keyDown("w", app: "editor", useSystemInput: systemKey, recipient: { target })
    let state = try held.held(connection: connection)
    #expect(state == .array([
        .object(["kind": .string("key"), "key": .string("shift"), "appHandle": .string("editor"), "mode": .string("application")]),
        .object(["kind": .string("mouse"), "button": .string("left"), "appHandle": .string("editor"), "windowId": .string("7"), "mode": .string(system ? "system" : "window")]),
        .object(["kind": .string("key"), "key": .string("w"), "appHandle": .string("editor"), "mode": .string(systemKey ? "system" : "application")]),
    ]))
    #expect(try held.held(connection: UUID()) == .array([]))
    try held.release(connection: connection)
    #expect(try held.held(connection: connection) == .array([]))
    try held.release(connection: connection)
    let wRoute = systemKey ? "hid" : "key"
    #expect(events == ["key:56:12", "mouse:1", "\(wRoute):13:10", "\(wRoute):13:11", "mouse:2", "key:56:12"])
}

@Test func explicitReleaseRepeatAndRepressKeepOnlyTheLatestPress() throws {
    let held = HeldInputs()
    let connection = UUID()
    let target = try NativePlatform.identity(getpid())
    var events: [CGEvent] = []
    let input = KeyboardInput(post: { event, _ in events.append(event) }, textEventInterval: 0, held: held, connection: connection)
    func changedFocus() throws -> ProcessIdentity { throw RequestParameters.invalid("Unexpected focus lookup") }
    try input.keyDown("w", app: "editor", recipient: { target })
    try input.keyDown("w", app: "editor", recipient: changedFocus)
    #expect(try input.keyUp("w", app: "editor", recipientIfUnheld: changedFocus))
    try input.keyDown("d", app: "editor", recipient: { target })
    try input.keyDown("w", app: "editor", recipient: { target })
    try held.release(connection: connection)
    #expect(events.map { $0.getIntegerValueField(.keyboardEventKeycode) } == [13, 13, 13, 2, 13, 13, 2])
    #expect(events.map(\.type) == [.keyDown, .keyDown, .keyUp, .keyDown, .keyDown, .keyUp, .keyUp])
    #expect(events.map { $0.getIntegerValueField(.keyboardEventAutorepeat) } == [0, 1, 0, 0, 0, 0, 0])
}

@Test func connectionsReleaseOnlyTheirOwnInput() throws {
    let held = HeldInputs()
    let a = UUID(), b = UUID()
    let target = try NativePlatform.identity(getpid())
    var eventsA: [CGEventType] = [], eventsB: [CGEventType] = []
    let input = KeyboardInput(post: { event, _ in eventsA.append(event.type) }, textEventInterval: 0, held: held, connection: a)
    let peer = KeyboardInput(post: { event, _ in eventsB.append(event.type) }, textEventInterval: 0, held: held, connection: b)
    try input.keyDown("w", app: "editor", recipient: { target })
    #expect(try held.held(connection: b) == .array([]))
    #expect(throws: NativeFailure.self) { try peer.keyDown("w", app: "editor", recipient: { target }) }
    #expect(throws: NativeFailure.self) { try peer.keyUp("w", app: "editor", recipientIfUnheld: { target }) }
    try peer.keyDown("d", app: "editor", recipient: { target })
    try held.release(connection: a)
    #expect(eventsA == [.keyDown, .keyUp])
    #expect(eventsB == [.keyDown])
    #expect(try peer.keyUp("d", app: "editor", recipientIfUnheld: { target }))
    #expect(eventsB == [.keyDown, .keyUp])
}

@Test(arguments: [false, true])
func pointerReleaseUsesSavedRouteAfterWindowAndProcessChanges(_ system: Bool) throws {
    let held = HeldInputs()
    let target = try NativePlatform.identity(getpid())
    // The current PID with a different start identity models a reused process identifier.
    let stale = ProcessIdentity(pid: target.pid, startedSeconds: target.startedSeconds + 1, startedMicroseconds: target.startedMicroseconds)
    let owner = HeldInputs.Owner(connection: UUID(), app: "old-window")
    let route = WindowRoute(owner: stale, windowID: 987654, bounds: .init(x: 0, y: 0, width: 100, height: 100))
    var events: [CGEventType] = []
    try held.pointerDown(owner: owner, route: route, button: .left, system: system,
                         down: pointer(.leftMouseDown), up: pointer(.leftMouseUp), post: { events.append($0.type) })
    #expect(try held.pointerUp(owner: owner, window: route.windowID, button: .left) == system)
    try held.release(connection: owner.connection)
    #expect(events == (system ? [.leftMouseDown, .leftMouseUp] : [.leftMouseDown]))
}

@Test func balancedGestureCannotReleaseAWindowHold() throws {
    let held = HeldInputs()
    let target = try NativePlatform.identity(getpid())
    let route = WindowRoute(owner: target, windowID: 7, bounds: .init(x: 0, y: 0, width: 100, height: 100))
    let owner = HeldInputs.Owner(connection: UUID(), app: "editor")
    try held.pointerDown(owner: owner, route: route, button: .left, system: false,
                         down: pointer(.leftMouseDown), up: pointer(.leftMouseUp), post: { _ in })
    #expect(throws: NativeFailure.self) { try held.requirePointerAvailable(route: route, button: .left, system: false) }
    #expect(throws: NativeFailure.self) { try held.requirePointerAvailable(route: route, button: .right, system: true) }
    try held.requirePointerAvailable(route: route, button: .right, system: false)
    try held.release(connection: owner.connection)
    try held.requirePointerAvailable(route: route, button: .left, system: false)
}

@Test func systemButtonHoldsCanOverlapOnlyForTheSameOwnerAndWindow() throws {
    let held = HeldInputs()
    let target = try NativePlatform.identity(getpid())
    let owner = HeldInputs.Owner(connection: UUID(), app: "editor")
    let route = WindowRoute(owner: target, windowID: 7, bounds: .init(x: 0, y: 0, width: 100, height: 100))
    var events: [CGEventType] = []
    func down(_ button: CGMouseButton, by caller: HeldInputs.Owner, in window: WindowRoute) throws {
        try held.pointerDown(owner: caller, route: window, button: button, system: true,
                             down: pointer(WindowPointerInput.down(button), button: button),
                             up: pointer(WindowPointerInput.up(button), button: button), post: { events.append($0.type) })
    }
    try down(.left, by: owner, in: route)
    let peer = HeldInputs.Owner(connection: UUID(), app: owner.app)
    let otherWindow = WindowRoute(owner: target, windowID: 8, bounds: route.bounds)
    #expect(held.systemButtonsHeld(by: owner, in: route) == [.left])
    #expect(held.systemButtonsHeld(by: peer, in: route).isEmpty)
    #expect(held.systemButtonsHeld(by: owner, in: otherWindow).isEmpty)
    #expect(throws: NativeFailure.self) { try down(.right, by: peer, in: route) }
    #expect(throws: NativeFailure.self) { try down(.right, by: owner, in: otherWindow) }
    #expect(throws: NativeFailure.self) { try down(.left, by: owner, in: route) }
    #expect(throws: NativeFailure.self) { try held.requirePointerAvailable(route: route, button: .right, system: true) }
    try down(.right, by: owner, in: route)
    #expect(try held.pointerUp(owner: owner, window: route.windowID, button: .left))
    try held.release(connection: owner.connection)
    #expect(events == [.leftMouseDown, .rightMouseDown, .leftMouseUp, .rightMouseUp])
}

private final class UserInputClock: @unchecked Sendable {
    private let lock = NSLock()
    private var event: SystemInputEvents.Sample?
    func read() -> SystemInputEvents.Sample? { lock.withLock { event } }
    func move() { lock.withLock { event = .init(occurredAt: 11, observedThrough: 11) } }
}

@Test @MainActor func takeoverReleasesOnlyThisConnectionsSystemHoldsAndReportsOnceOnTheNextCall() async throws {
    let held = HeldInputs(), owner = UUID(), peer = UUID()
    let input = UserInputClock()
    let session = SystemInputSession(connection: owner, held: held, latch: CancellationLatch(), pollMs: 60000,
                                    sample: input.read)
    defer { session.stop() }
    let target = try NativePlatform.identity(getpid())
    var ups: [CGKeyCode] = []
    func down(_ code: CGKeyCode, _ connection: UUID, system: Bool) throws {
        let press = try #require(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true))
        let release = try #require(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false))
        try held.keyDown(owner: .init(connection: connection, app: "test"), recipient: target, name: String(code),
                         code: code, flag: [], down: press, up: release, system: system,
                         post: { event in if event.type == .keyUp { ups.append(code) } })
    }
    try down(1, peer, system: true)
    try down(2, owner, system: false)
    _ = try await session.run(method: "sendKeyEvent", protection: .system, releasing: false,
                              check: { 10 }, cancel: { _ in Issue.record("Completed down was cancelled") }) {
        try down(3, owner, system: true)
        return .null
    }
    input.move()
    #expect(session.checkForTakeover())
    #expect(!session.checkForTakeover())
    #expect(ups == [3] && !held.hasSystemInput(connection: owner) && held.hasSystemInput(connection: peer))
    func nextCall() async throws -> JSONValue {
        try await session.run(method: "getHeldInputs", protection: .background, releasing: false,
                              check: { 12 }, cancel: { _ in }) {
            try held.held(connection: owner)
        }
    }
    do {
        _ = try await session.run(method: "sendKeyEvent", protection: .background, releasing: true,
                                  check: { 10 }, cancel: { _ in }) {
            let up = try held.keyUp(owner: .init(connection: owner, app: "test"), name: "2", code: 2, recipientIfUnheld: { target })
            return .bool(up)
        }
        Issue.record("Missed interruption of the previous hold")
    } catch let error as NativeFailure { #expect(error.code == "USER_ACTIVE" && error.message.contains("sendKeyEvent")) }
    #expect(ups == [3, 2])
    #expect(try await nextCall() == .array([]))
    try held.release(connection: owner)
    try held.release(connection: peer)
    #expect(ups == [3, 2, 1])
}

@Test @MainActor func aSingleUserInputDuringAHeldClickInterruptsTheWaitAndBalancesTheButton() async throws {
    let input = UserInputClock()
    let latch = CancellationLatch()
    var down = 0, up = 0, cancellations = 0
    let session = SystemInputSession(connection: UUID(), held: HeldInputs(), latch: latch, pollMs: 1,
                                    sample: input.read)
    defer { session.stop() }
    var task: Task<JSONValue, any Error>?
    task = Task {
        try await session.run(method: "click", protection: .system, releasing: false,
                              check: { 10 }, cancel: { _ in cancellations += 1; task?.cancel() }) {
            try await WindowPointerInput.postPair(downInterval: .seconds(2), checkCancellation: latch.check,
                                                 down: { down += 1; input.move() }, up: { up += 1 })
            Issue.record("Interrupted click ran to completion")
            return .null
        }
    }
    do { _ = try await task?.value; Issue.record("Expected interrupted click") }
    catch let failure as NativeFailure {
        #expect(failure.code == "USER_ACTIVE" && failure.message.contains("interrupted click"))
    }
    #expect(down == 1 && up == 1 && cancellations == 1)
    #expect(!session.checkForTakeover())
}


// The approval click belongs to admission. Only input after the successful check can interrupt a new gesture.
@Test(arguments: [(false, false), (true, false), (true, true)]) @MainActor
func systemInputHandoffStartsAtTheSuccessfulGap(_ moveWhileWaiting: Bool, extendedBudget: Bool) async throws {
    var time = 10.0
    var tick = ContinuousClock.now
    var lastUserInput = time
    var waits = 0
    let events = SystemInputEvents(now: { time }, idleSeconds: { _, _ in time - lastUserInput }, deliver: { _ in })
    let configuration = try HelperConfiguration(arguments: extendedBudget ? ["--system-input-backoff-ms", "1000"] : [])
    let desktop = DesktopInputActivity(configuration: configuration, sample: events.latest,
        now: { tick }, uptime: { time }, backoff: { delay in
            #expect(delay == .milliseconds(500))
            waits += 1
            if moveWhileWaiting && waits == 1 { lastUserInput = time + 0.1 }
            time += 0.5
            tick += delay
        })
    let latch = CancellationLatch()
    let session = SystemInputSession(connection: UUID(), held: HeldInputs(), latch: latch, pollMs: 50, sample: { events.latest(.all) })
    defer { session.stop() }
    var dispatched = 0
    let shouldDispatch = !moveWhileWaiting || extendedBudget
    do {
        let result = try await desktop.perform("click", protection: .system) { check in
            try await session.run(method: "click", protection: .system, releasing: false, check: check, cancel: { _ in }) {
                try latch.check()
                dispatched += 1
                return .bool(true)
            }
        }
        #expect(shouldDispatch && result == .bool(true))
    } catch let failure as NativeFailure {
        #expect(!shouldDispatch && failure.code == "USER_ACTIVE" && failure.message.contains("click was not performed"))
    }
    #expect(dispatched == (shouldDispatch ? 1 : 0))
    #expect(waits == (extendedBudget ? 2 : 1))
}
