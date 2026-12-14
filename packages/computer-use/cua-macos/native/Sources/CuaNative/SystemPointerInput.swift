// System pointer validation; HeldInputs owns every persistent button press.
import CoreGraphics
import Dispatch
import Foundation

@MainActor final class SystemPointerInput {
    private let held: HeldInputs

    init(held: HeldInputs) { self.held = held }

    nonisolated static func event(_ type: CGEventType, source: CGEventSource?, at screen: CGPoint, button: CGMouseButton,
                                  group: Int64, flags: CGEventFlags? = nil, clickState: Int64 = 1) throws -> CGEvent {
        let source = try source ?? CGEventSource.agentInput()
        guard let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: screen, mouseButton: button) else {
            throw NativeFailure(code: "NATIVE_ERROR", message: "Could not create system mouse event")
        }
        event.flags = flags ?? CGEventSource.flagsState(.combinedSessionState)
        event.setIntegerValueField(.mouseEventNumber, value: group)
        event.setIntegerValueField(.mouseEventClickState, value: type == .mouseMoved ? 0 : clickState)
        return event
    }

    /// Refuses a button press at the current pointer position that cannot be sent, before anything is posted, and
    /// returns that position: the window, the window under the pointer, a mouse button that is physically down, and a
    /// button that the ledger holds for another target. `down` makes these checks again when it posts.
    @discardableResult
    static func validateDown(held: HeldInputs, owner: HeldInputs.Owner, in route: WindowRoute, button: CGMouseButton) throws -> CGPoint {
        try WindowPointerInput.validateWindow(route)
        guard let point = CGEvent(source: nil)?.location else {
            throw NativeFailure(code: "NATIVE_ERROR", message: "Could not read the current pointer position")
        }
        try WindowPointerInput.checkSystemHit(route, at: point, gesture: .currentPointer)
        try WindowPointerInput.requireReleasedButtons(except: held.systemButtonsHeld(by: owner, in: route))
        try held.requirePointerAvailable(route: route, button: button, system: true, owner: owner)
        return point
    }

    func down(owner: HeldInputs.Owner, in route: WindowRoute, button: CGMouseButton, checkCancellation: () throws -> Void) throws -> Bool {
        let point = try Self.validateDown(held: held, owner: owner, in: route, button: button)
        let group = Int64(bitPattern: DispatchTime.now().uptimeNanoseconds)
        let down = try Self.event(WindowPointerInput.down(button), source: nil, at: point, button: button, group: group)
        let up = try Self.event(WindowPointerInput.up(button), source: nil, at: point, button: button, group: group)
        try checkCancellation()
        return try held.pointerDown(owner: owner, route: route, button: button, system: true, down: down, up: up, post: held.systemEvents.post)
    }

    /// Refuses a pointer move that cannot be sent, before anything is posted, and returns its screen position: the
    /// point, the window, the window under the point, and a system button that another target holds. `move` makes
    /// these checks again when it posts.
    @discardableResult
    static func validateMove(held: HeldInputs, owner: HeldInputs.Owner, in route: WindowRoute, at point: WindowPoint) throws -> CGPoint {
        try WindowPointerInput.validate(point, in: route)
        try WindowPointerInput.validateWindow(route)
        let screen = WindowPointerInput.screenPoint(point, in: route)
        try WindowPointerInput.checkSystemHit(route, at: screen, gesture: .target)
        try held.requireSystemMoveAvailable(owner: owner, route: route)
        return screen
    }

    func move(owner: HeldInputs.Owner, in route: WindowRoute, at point: WindowPoint, checkCancellation: () throws -> Void) throws {
        let screen = try Self.validateMove(held: held, owner: owner, in: route, at: point)
        try held.moveSystem(owner: owner, route: route, screen: screen, checkCancellation: checkCancellation)
        try checkCancellation()
    }
}
