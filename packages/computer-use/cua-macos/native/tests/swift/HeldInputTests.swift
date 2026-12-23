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

@Test(arguments: [false, true]) @MainActor func simulatedCleanupReportsPostedReleases(_ system: Bool) throws {
    var time = 10.0
    let events = SystemInputEvents(now: { time }, idleSeconds: { _, _ in time })
    let history = RecentActivity(monitoring: { _ in })
    let actor = UUID(), reader = UUID()
    let process = try NativePlatform.identity(getpid())
    let target = ActivityTarget(process: process, windowID: 7)
    let route = WindowRoute(owner: process, windowID: 7, bounds: .init(x: 0, y: 0, width: 100, height: 100))
    let held = HeldInputs()
    history.connect(actor, durationMs: 0, simulation: events)
    history.connect(reader, durationMs: 30_000)
    defer { history.disconnect(reader); history.disconnect(actor) }
    try held.pointerDown(owner: .init(connection: actor, app: "app"), route: route, button: .left, system: system,
                         down: pointer(.leftMouseDown), up: pointer(.leftMouseUp), post: { _ in })
    history.arm(target, handle: "editor", owner: reader)
    time += 5
    try history.release(held, owner: actor)
    #expect(history.take(owner: reader).map { $0["source"] } == [.string("external-input")])
    #expect(events.idleTime(.all, excluding: reader) == 0)
    #expect(events.idleTime(.keyboard, excluding: reader) == 15)
    let keyboard = KeyboardInput(post: { _, _ in }, textEventInterval: 0, held: held, connection: actor, simulation: events)
    try keyboard.keyDown("a", app: "app", recipient: { process })
    time += 5
    try history.release(held, owner: actor)
    history.disconnect(actor)
    #expect(events.idleTime(.keyboard, excluding: reader) == 0)
    time += 1
    try history.release(held, owner: actor)
    #expect(events.idleTime(.all, excluding: reader) == 1)
}

@Test func aHeldButtonRefusesAConflictingPressOrMoveWithoutRecordingIt() throws {
    let held = HeldInputs()
    let target = try NativePlatform.identity(getpid())
    let owner = HeldInputs.Owner(connection: UUID(), app: "editor")
    let other = HeldInputs.Owner(connection: UUID(), app: "editor")
    let route = WindowRoute(owner: target, windowID: 7, bounds: .init(x: 0, y: 0, width: 100, height: 100))
    try held.requireSystemMoveAvailable(owner: other, route: route)
    try held.pointerDown(owner: owner, route: route, button: .left, system: true,
                         down: pointer(.leftMouseDown), up: pointer(.leftMouseUp), post: { _ in })
    // The holder may drag and press a second button in the same window; nobody else may move or press.
    try held.requireSystemMoveAvailable(owner: owner, route: route)
    try held.requirePointerAvailable(route: route, button: .right, system: true, owner: owner)
    #expect(throws: NativeFailure.self) { try held.requireSystemMoveAvailable(owner: other, route: route) }
    #expect(throws: NativeFailure.self) { try held.requirePointerAvailable(route: route, button: .right, system: true, owner: other) }
    #expect(throws: NativeFailure.self) { try held.requirePointerAvailable(route: route, button: .left, system: true, owner: owner) }
    #expect(throws: NativeFailure.self) { try held.requirePointerAvailable(route: route, button: .right, system: false, owner: owner) }
    guard case .array(let records) = try held.held(connection: owner.connection) else { Issue.record("Held inputs are not a list"); return }
    #expect(records.count == 1)
    #expect(try held.held(connection: other.connection) == .array([]))
    try held.release(connection: owner.connection)
}

@Test func keypadHoldReportsItsPreferredNameAndReleasesByAlias() throws {
    let held = HeldInputs()
    let connection = UUID()
    let target = try NativePlatform.identity(getpid())
    var events: [CGEvent] = []
    let input = KeyboardInput(post: { event, _ in events.append(event) }, textEventInterval: 0, held: held, connection: connection)
    try input.keyDown("KP_1", app: "editor", recipient: { target })
    #expect(try held.held(connection: connection) == .array([
        .object(["kind": .string("key"), "key": .string("Numpad1"), "appHandle": .string("editor"), "mode": .string("application")]),
    ]))
    #expect(try input.keyUp("Keypad1", app: "editor", recipientIfUnheld: { target }))
    #expect(try held.held(connection: connection) == .array([]))
    #expect(events.map { $0.getIntegerValueField(.keyboardEventKeycode) } == [83, 83])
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

@Test func windowMotionTracksOnlyTheSelectedWindowsHold() throws {
    let held = HeldInputs()
    let owner = HeldInputs.Owner(connection: UUID(), app: "editor")
    let route = WindowRoute(owner: try NativePlatform.identity(getpid()), windowID: 7, bounds: .init(x: 0, y: 0, width: 100, height: 100))
    try held.moveWindow(owner: owner, route: route) { drag in #expect(drag == nil) }
    let up = try pointer(.leftMouseUp)
    up.location = CGPoint(x: 20, y: 32)
    up.setIntegerValueField(.mouseEventNumber, value: 12)
    try held.pointerDown(owner: owner, route: route, button: .left, system: false,
                         down: pointer(.leftMouseDown), up: up, post: { _ in })
    try held.moveWindow(owner: owner, route: route) { drag in
        #expect(drag?.button == .left)
        #expect(drag?.point.x == 20 && drag?.point.y == 32)
        #expect(drag?.number == 12)
    }
    #expect(throws: NativeFailure.self) {
        try held.moveWindow(owner: .init(connection: UUID(), app: owner.app), route: route) { _ in Issue.record("Foreign drag") }
    }
    #expect(try held.pointerUp(owner: owner, window: 7, button: .left))
    try held.moveWindow(owner: owner, route: route) { drag in #expect(drag == nil) }
}

@Test func windowMotionFollowsTheEarliestButtonAcrossConnections() throws {
    let held = HeldInputs()
    let first = HeldInputs.Owner(connection: UUID(), app: "first")
    let second = HeldInputs.Owner(connection: UUID(), app: "second")
    let route = WindowRoute(owner: try NativePlatform.identity(getpid()), windowID: 7, bounds: .init(x: 0, y: 0, width: 100, height: 100))
    try held.pointerDown(owner: first, route: route, button: .left, system: false,
                         down: pointer(.leftMouseDown), up: pointer(.leftMouseUp), post: { _ in })
    try held.pointerDown(owner: second, route: route, button: .right, system: false,
                         down: pointer(.rightMouseDown, button: .right), up: pointer(.rightMouseUp, button: .right), post: { _ in })
    #expect(throws: NativeFailure.self) {
        try held.moveWindow(owner: second, route: route) { _ in Issue.record("A later hold took over the drag") }
    }
    try held.moveWindow(owner: first, route: route) { drag in #expect(drag?.button == .left) }
    try held.release(connection: first.connection)
    try held.moveWindow(owner: second, route: route) { drag in #expect(drag?.button == .right) }
    try held.release(connection: second.connection)
}

@Test(arguments: [false, true])
func windowMotionPinsReleaseOnlyAfterDispatch(_ cleanup: Bool) throws {
    let held = HeldInputs()
    let owner = HeldInputs.Owner(connection: UUID(), app: "editor")
    let process = try NativePlatform.identity(getpid())
    let route = WindowRoute(owner: process, windowID: 7, bounds: .init(x: 10, y: 20, width: 100, height: 100))
    let moved = WindowRoute(owner: process, windowID: 7, bounds: .init(x: 60, y: 80, width: 10, height: 10))
    var releases: [CGPoint] = []
    for sent in [false, true] {
        let up = try pointer(.leftMouseUp)
        up.location = CGPoint(x: 30, y: 52)
        try held.pointerDown(owner: owner, route: route, button: .left, system: false,
                             down: pointer(.leftMouseDown), up: up, post: { _ in }, prepareRelease: { _, point in
            releases.append(point.map { CGPoint(x: $0.x, y: $0.y) } ?? .zero)
        })
        if sent {
            try held.moveWindow(owner: owner, route: moved) { drag in
                #expect(drag?.point.x == 20 && drag?.point.y == 32)
            }
        } else {
            #expect(throws: CancellationError.self) {
                try held.moveWindow(owner: owner, route: moved) { _ in throw CancellationError() }
            }
        }
        if cleanup { try held.release(connection: owner.connection) }
        else { #expect(try held.pointerUp(owner: owner, window: route.windowID, button: .left)) }
    }
    #expect(releases == [.zero, CGPoint(x: 20, y: 32)])
}

@Test func signedMotionFollowsLeftButtonStateAtAFixedPointer() throws {
    var events: [CGEvent] = []
    let output = SystemInputEvents(deliver: { events.append($0) })
    let held = HeldInputs(systemEvents: output)
    let owner = HeldInputs.Owner(connection: UUID(), app: "editor")
    let route = WindowRoute(owner: try NativePlatform.identity(getpid()), windowID: 7, bounds: .init(x: 0, y: 0, width: 100, height: 100))
    let point = CGPoint(x: 40, y: 50)
    func move() throws {
        try held.moveSystem(owner: owner, route: route, screen: point, delta: .init(x: 125, y: -70), checkCancellation: {})
    }
    try move()
    let up = try pointer(.leftMouseUp)
    up.setIntegerValueField(.mouseEventNumber, value: 31)
    try held.pointerDown(owner: owner, route: route, button: .left, system: true,
                         down: pointer(.leftMouseDown), up: up, post: output.post)
    try move()
    try move()
    #expect(up.location == point)
    #expect(try held.pointerUp(owner: owner, window: 7, button: .left))
    try move()
    #expect(events.map(\.type) == [.mouseMoved, .leftMouseDown, .leftMouseDragged, .leftMouseDragged, .leftMouseUp, .mouseMoved])
    for event in events where event.type == .mouseMoved || event.type == .leftMouseDragged {
        #expect(event.location == point)
        #expect(event.getIntegerValueField(.mouseEventDeltaX) == 125)
        #expect(event.getIntegerValueField(.mouseEventDeltaY) == -70)
        #expect(event.getIntegerValueField(.mouseEventNumber) == (event.type == .leftMouseDragged ? 31 : 0))
    }
    #expect(try held.held(connection: owner.connection) == .array([]))
}

private enum KeyTransition: CaseIterable, Sendable {
    case down, repeatDown, up
}

@Test(arguments: KeyTransition.allCases, [false, true])
private func slowKeyWindowLookupAllowsPeerCleanup(_ transition: KeyTransition, _ replaceHold: Bool) throws {
    let held = HeldInputs()
    let a = UUID(), b = UUID()
    let target = try NativePlatform.identity(getpid())
    let input = KeyboardInput(post: { _, _ in }, textEventInterval: 0, held: held, connection: a)
    let peer = KeyboardInput(post: { _, _ in }, textEventInterval: 0, held: held, connection: b)
    try peer.keyDown("d", app: "peer", recipient: { target })
    try peer.keyDown("s", app: "peer", recipient: { target })
    if transition != .down { try input.keyDown("w", app: "editor", recipient: { target }) }

    var reported = false
    let cleanup = DispatchGroup()
    defer { cleanup.wait() }
    func prepare(_ pid: Int32) -> (() -> Void)? {
        #expect(pid == target.pid)
        let finished = DispatchSemaphore(value: 0)
        DispatchQueue.global().async(group: cleanup) {
            defer { finished.signal() }
            do {
                let released = try held.release(connection: b)
                #expect(released.map { $0["key"] } == [.string("s"), .string("d")])
                if replaceHold {
                    try held.release(connection: a)
                    let next = KeyboardInput(post: { _, _ in }, textEventInterval: 0, held: held, connection: a)
                    try next.keyDown("w", app: "editor", recipient: { target })
                }
            } catch { Issue.record(error) }
        }
        // The peer must finish while the simulated AX lookup is still on this stack.
        #expect(finished.wait(timeout: .now() + 5) == .success)
        return { reported = true }
    }
    func dispatch() throws {
        if transition == .up {
            #expect(try input.keyUp("w", app: "editor", preparePost: prepare, recipientIfUnheld: { target }))
        } else {
            try input.keyDown("w", app: "editor", preparePost: prepare, recipient: { target })
        }
    }

    if replaceHold {
        #expect(throws: NativeFailure.self) { try dispatch() }
    } else { try dispatch() }
    #expect(reported == !replaceHold)
    #expect(try held.held(connection: b) == .array([]))
    let remaining = try held.release(connection: a)
    #expect(remaining.map { $0["key"] } == (replaceHold || transition != .up ? [.string("w")] : []))
}

@Test(arguments: [false, true])
func cancellingDuringKeyObservationDoesNotPostOrReportADown(_ repeatDown: Bool) throws {
    let held = HeldInputs(), latch = CancellationLatch()
    let owner = UUID(), target = try NativePlatform.identity(getpid())
    var events: [CGEventType] = []
    let input = KeyboardInput(post: { event, _ in events.append(event.type) }, textEventInterval: 0,
                              held: held, connection: owner, checkCancellation: { try latch.check() })
    if repeatDown { try input.keyDown("w", app: "app", recipient: { target }) }
    #expect(throws: NativeFailure.self) {
        try input.keyDown("w", app: "app", preparePost: { _ in
            latch.cancel()
            return { Issue.record("Reported a cancelled down") }
        }, recipient: { target })
    }
    try held.release(connection: owner)
    #expect(events == (repeatDown ? [.keyDown, .keyUp] : []))
}
