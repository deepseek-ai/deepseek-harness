// One ledger orders key and pointer posts across the shared helper's workers and connections.
import CoreGraphics
import Foundation

/// The lock covers registration, dispatch, explicit release, and reverse-order cleanup.
final class HeldInputs: @unchecked Sendable {
    struct Owner: Equatable {
        let connection: UUID
        let app: String
    }
    enum Mode: Equatable {
        case keyboard(CGKeyCode, CGEventFlags, String, system: Bool)
        case windowPointer(CGMouseButton, UInt32)
        case systemPointer(CGMouseButton, UInt32)
    }
    private final class Press {
        let owner: Owner
        let recipient: ProcessIdentity
        let mode: Mode
        let up: CGEvent
        let post: (CGEvent) -> Void
        var windowPress: (point: WindowPoint, dragged: Bool)?
        let prepareRelease: ((CGEvent, WindowPoint?) throws -> Void)?

        init(owner: Owner, recipient: ProcessIdentity, mode: Mode, up: CGEvent, post: @escaping (CGEvent) -> Void,
             prepareRelease: ((CGEvent, WindowPoint?) throws -> Void)?) {
            self.owner = owner
            self.recipient = recipient
            self.mode = mode
            self.up = up
            self.post = post
            self.prepareRelease = prepareRelease
        }
    }
    private let lock = NSLock()
    private var pressed: [Press] = []

    let systemEvents: SystemInputEvents
    private let systemFlags: () -> CGEventFlags

    init(systemEvents: SystemInputEvents = SystemInputEvents(), systemFlags: @escaping () -> CGEventFlags = { CGEventSource.flagsState(.combinedSessionState) }) {
        self.systemEvents = systemEvents
        self.systemFlags = systemFlags
    }

    func snapshot(pid: Int32, system: Bool = false) -> [CGKeyCode: CGEventFlags] {
        lock.withLock {
            Dictionary(uniqueKeysWithValues: pressed.compactMap {
                guard case .keyboard(let code, let flag, _, let viaSystem) = $0.mode, viaSystem == system,
                      system || $0.recipient.pid == pid else { return nil }
                return (code, flag)
            })
        }
    }

    private func conflict(_ name: String, holder: Owner, caller: Owner) -> NativeFailure {
        let source = holder.connection != caller.connection ? "another session" : "a different application handle"
        return RequestParameters.invalid("Key '\(name)' is held for this target by \(source). No event was sent. Wait for the holder to release it before using it.")
    }

    /// Refuses a further down of a key that `owner` holds and that cannot repeat: one sent through the other input
    /// route, or a modifier. Returns the recipient of the held key, or nil when `owner` does not hold the key. The
    /// ledger is unchanged; `repeatIfHeld` makes the same checks again when it sends the repeat.
    func validateRepeat(owner: Owner, name: String, code: CGKeyCode, down: CGEvent, system: Bool) throws -> ProcessIdentity? {
        guard let saved = lock.withLock({ pressed.first { $0.owner == owner && $0.mode.keyCode == code } }) else { return nil }
        guard saved.mode.isSystem == system else { throw Self.routeMismatch }
        try Self.requireRepeatable(saved, name: name, down: down)
        return saved.recipient
    }

    private static var routeMismatch: NativeFailure { RequestParameters.invalid("Match useSystemInput to the held key") }

    private static func requireRepeatable(_ key: Press, name: String, down: CGEvent) throws {
        guard case .keyboard(_, let flag, _, _) = key.mode, flag.isEmpty, down.type == .keyDown else {
            throw RequestParameters.invalid("Modifier '\(name)' is already held. Send 'up' to release it.")
        }
    }

    /// While focus is queried, cleanup may release the press and a later down may acquire the same key.
    private func withHeldKey(owner: Owner, name: String, code: CGKeyCode, system: Bool,
                             prepare: (Press) throws -> (() -> Void)?, dispatch: (Int, Press) throws -> Bool) throws -> Bool? {
        guard let saved = lock.withLock({ pressed.first { $0.owner == owner && $0.mode.keyCode == code } }) else { return nil }
        guard saved.mode.isSystem == system else { throw Self.routeMismatch }
        let report = try prepare(saved)
        return try lock.withLock {
            guard let index = pressed.firstIndex(where: { $0 === saved }) else {
                throw RequestParameters.invalid("The hold on key '\(name)' ended before dispatch. No event was sent.")
            }
            let sent = try dispatch(index, saved)
            if sent { report?() }
            return sent
        }
    }

    /// Repeats retain the original recipient and do not change the cleanup order.
    func repeatIfHeld(owner: Owner, name: String, code: CGKeyCode, down: CGEvent, system: Bool,
                      preparePost: (Int32) throws -> (() -> Void)?, checkCancellation: () throws -> Void) throws -> Bool {
        try withHeldKey(owner: owner, name: name, code: code, system: system, prepare: { key in
            try Self.requireRepeatable(key, name: name, down: down)
            try NativePlatform.verify(key.recipient)
            return try preparePost(key.recipient.pid)
        }, dispatch: { _, key in
            try checkCancellation()
            try NativePlatform.verify(key.recipient)
            down.flags = flags(for: key.recipient, system: system)
            down.setIntegerValueField(.keyboardEventAutorepeat, value: 1)
            key.post(down)
            return true
        }) ?? false
    }

    func keyDown(owner: Owner, recipient: ProcessIdentity, name: String, code: CGKeyCode, flag: CGEventFlags,
                 down: CGEvent, up: CGEvent, system: Bool, report: (() -> Void)?, checkCancellation: () throws -> Void,
                 post: @escaping (CGEvent) -> Void) throws {
        try lock.withLock {
            try checkCancellation()
            try checkKeyAvailable(owner: owner, recipient: recipient, name: name, code: code, system: system)
            try NativePlatform.verify(recipient)
            pressed.append(Press(owner: owner, recipient: recipient, mode: .keyboard(code, flag, name, system: system), up: up,
                                 post: post, prepareRelease: nil))
            down.flags = flags(for: recipient, system: system)
            post(down)
            report?()
        }
    }

    /// Refuses a first down of a key that another owner holds for the same target, without changing the ledger;
    /// `keyDown` makes the same check again under the lock that records the press.
    func requireKeyAvailable(owner: Owner, recipient: ProcessIdentity, name: String, code: CGKeyCode, system: Bool) throws {
        try lock.withLock { try checkKeyAvailable(owner: owner, recipient: recipient, name: name, code: code, system: system) }
    }

    private func checkKeyAvailable(owner: Owner, recipient: ProcessIdentity, name: String, code: CGKeyCode, system: Bool) throws {
        if let key = pressed.first(where: { $0.mode.keyCode == code && (($0.mode.isSystem && system) || $0.recipient.pid == recipient.pid) }) {
            throw conflict(name, holder: key.owner, caller: owner)
        }
    }

    private func flags(for recipient: ProcessIdentity, system: Bool, releasing: CGEventFlags = []) -> CGEventFlags {
        pressed.reduce(into: system ? systemFlags().subtracting(releasing) : CGEventFlags()) {
            if case .keyboard(_, let flag, _, let viaSystem) = $1.mode, system == viaSystem,
               system || $1.recipient == recipient { $0.formUnion(flag) }
        }
    }

    /// System releases must reach the desktop even after the original process or window disappears.
    private func release(at index: Int) throws -> Bool {
        let press = pressed[index]
        if case .systemPointer = press.mode {
            if let point = CGEvent(source: nil)?.location { press.up.location = point }
        } else if !press.mode.isSystem {
            do { try NativePlatform.verify(press.recipient) }
            catch let error as NativeFailure where error.code == "STALE_APP" || error.code == "APP_UNAVAILABLE" {
                pressed.remove(at: index)
                return false
            }
        }
        let drag = press.windowPress
        try press.prepareRelease?(press.up, drag?.dragged == true ? drag?.point : nil)
        pressed.remove(at: index)
        if case .keyboard(_, let flag, _, let system) = press.mode {
            press.up.flags = flags(for: press.recipient, system: system, releasing: flag)
        }
        press.post(press.up)
        return true
    }

    func keyUp(owner: Owner, name: String, code: CGKeyCode, system: Bool,
               preparePost: (Int32) -> (() -> Void)?, recipientIfUnheld: () throws -> ProcessIdentity) throws -> Bool {
        let dispatched = try withHeldKey(owner: owner, name: name, code: code, system: system, prepare: { press in
            // A vanished process still needs its ledger entry removed; it has no window to observe.
            guard system || (try? NativePlatform.verify(press.recipient)) != nil else { return nil }
            return preparePost(press.recipient.pid)
        }, dispatch: { index, _ in try release(at: index) })
        if let dispatched { return dispatched }
        let recipient = try recipientIfUnheld()
        throw lock.withLock {
            if let key = pressed.first(where: { $0.mode.keyCode == code && $0.recipient == recipient }) {
                return conflict(name, holder: key.owner, caller: owner)
            }
            return RequestParameters.invalid("Key '\(name)' is not held for this target. Send 'down' before 'up'.")
        }
    }

    func systemButtonsHeld(by owner: Owner, in route: WindowRoute) -> [CGMouseButton] {
        lock.withLock {
            pressed.compactMap { press in
                guard press.owner == owner, press.recipient == route.owner,
                      case .systemPointer(let button, let window) = press.mode, window == route.windowID else { return nil }
                return button
            }
        }
    }

    func pointerDown(owner: Owner, route: WindowRoute, button: CGMouseButton, system: Bool,
                     down: CGEvent, up: CGEvent, post: @escaping (CGEvent) -> Void,
                     prepareRelease: ((CGEvent, WindowPoint?) throws -> Void)? = nil) throws {
        try lock.withLock {
            try checkPointerAvailable(route: route, button: button, system: system, owner: owner)
            let press = Press(owner: owner, recipient: route.owner,
                mode: system ? .systemPointer(button, route.windowID) : .windowPointer(button, route.windowID), up: up, post: post, prepareRelease: prepareRelease)
            if !system {
                let point = WindowPoint(x: up.location.x - route.bounds.x, y: up.location.y - route.bounds.y)
                press.windowPress = (point, false)
            }
            pressed.append(press)
            post(down)
        }
    }

    /// A balanced action cannot release another operation's held mouse button. With `owner`, the check is the one
    /// that `pointerDown` makes again under the lock that records a held press.
    func requirePointerAvailable(route: WindowRoute, button: CGMouseButton, system: Bool, owner: Owner? = nil) throws {
        try lock.withLock { try checkPointerAvailable(route: route, button: button, system: system, owner: owner) }
    }

    private func checkPointerAvailable(route: WindowRoute, button: CGMouseButton, system: Bool, owner: Owner? = nil) throws {
        if pressed.contains(where: { press in
            switch press.mode {
            case .keyboard: return false
            case .systemPointer(let held, let window):
                // Only explicit system downs for the same owner and window can share a hold.
                return !system || press.owner != owner || press.recipient != route.owner || window != route.windowID || held == button
            case .windowPointer(let held, _): return system || (held == button && press.recipient == route.owner)
            }
        }) { throw Self.pointerBusy }
    }

    /// The requested routing option is irrelevant to an up: use the route saved by its down.
    func pointerUp(owner: Owner, window: UInt32, button: CGMouseButton) throws -> Bool {
        try lock.withLock {
            guard let index = pressed.firstIndex(where: { $0.owner == owner && $0.mode.pointer == button && $0.mode.window == window }) else {
                throw RequestParameters.invalid("Release the mouse button through the same connection, application and window that pressed it")
            }
            return try release(at: index)
        }
    }

    /// Keep a drag with its original window and button until the post completes.
    func moveWindow(owner: Owner, route: WindowRoute,
                    post: ((button: CGMouseButton, point: WindowPoint, number: Int64)?) throws -> Void) throws {
        try lock.withLock {
            guard let press = pressed.first(where: { $0.mode.window == route.windowID && $0.recipient == route.owner }) else {
                return try post(nil)
            }
            guard press.owner == owner else { throw Self.pointerBusy }
            guard case .windowPointer(let button, _) = press.mode, let window = press.windowPress else { throw Self.motionRouteMismatch }
            try post((button, window.point, press.up.getIntegerValueField(.mouseEventNumber)))
            press.windowPress?.dragged = true
        }
    }

    /// Create and post movement under the same lock as ownership and the saved release point.
    func moveSystem(owner: Owner, route: WindowRoute, screen: CGPoint, delta: MouseDelta?, checkCancellation: () throws -> Void) throws {
        try lock.withLock {
            let dragging = try systemPress(for: owner, route: route, motion: delta != nil)
            let event: CGEvent
            if let (press, button) = dragging {
                event = try SystemPointerInput.event(WindowPointerInput.dragged(button), source: nil, at: screen,
                    button: button, group: press.up.getIntegerValueField(.mouseEventNumber))
            } else {
                event = try SystemPointerInput.event(.mouseMoved, source: nil, at: screen, button: .left, group: 0)
            }
            if let delta {
                delta.apply(to: event)
            } else if let dragging {
                let previous = CGEvent(source: nil)?.location ?? dragging.press.up.location
                event.setIntegerValueField(.mouseEventDeltaX, value: Int64(screen.x.rounded() - previous.x.rounded()))
                event.setIntegerValueField(.mouseEventDeltaY, value: Int64(screen.y.rounded() - previous.y.rounded()))
            }
            try checkCancellation()
            systemEvents.post(event)
            dragging?.press.up.location = screen
        }
    }

    /// Refuses a system pointer move while another owner, application or window holds a system button, without
    /// changing the ledger; `moveSystem` makes the same check again under the lock that posts the move.
    func requireSystemMoveAvailable(owner: Owner, route: WindowRoute, motion: Bool = false) throws {
        try lock.withLock { _ = try systemPress(for: owner, route: route, motion: motion) }
    }

    /// The system button press that a move by `owner` in `route` drags, if any; another holder refuses the move.
    private func systemPress(for owner: Owner, route: WindowRoute, motion: Bool) throws -> (press: Press, button: CGMouseButton)? {
        if motion, pressed.contains(where: {
            $0.owner == owner && $0.recipient == route.owner && $0.mode.window == route.windowID && !$0.mode.isSystem
        }) { throw Self.motionRouteMismatch }
        guard let press = pressed.first(where: { if case .systemPointer = $0.mode { return true }; return false }) else { return nil }
        guard press.owner == owner, press.recipient == route.owner, press.mode.window == route.windowID,
              let button = press.mode.pointer else { throw Self.pointerBusy }
        return (press, button)
    }

    private func record(_ press: Press) -> JSONValue {
        var record: [String: JSONValue] = ["appHandle": .string(press.owner.app)]
        switch press.mode {
        case .keyboard(_, _, let name, let system):
            record["kind"] = .string("key")
            record["key"] = .string(name)
            record["mode"] = .string(system ? "system" : "application")
        case .windowPointer(let button, let window), .systemPointer(let button, let window):
            record["kind"] = .string("mouse")
            record["button"] = .string(button == .left ? "left" : button == .right ? "right" : "middle")
            record["windowId"] = .string(String(window))
            if case .systemPointer = press.mode { record["mode"] = .string("system") }
            else { record["mode"] = .string("window") }
        }
        return .object(record)
    }

    /// Only the caller's registered input is disclosed; physical user input is never inferred.
    func held(connection: UUID) throws -> JSONValue {
        try lock.withLock {
            for index in pressed.indices.reversed() {
                let press = pressed[index]
                guard press.owner.connection == connection else { continue }
                if press.mode.isSystem { continue }
                do { try NativePlatform.verify(press.recipient) }
                catch let error as NativeFailure where error.code == "STALE_APP" || error.code == "APP_UNAVAILABLE" {
                    pressed.remove(at: index)
                }
            }
            return .array(pressed.filter { $0.owner.connection == connection }.map { press in
                record(press)
            })
        }
    }

    @discardableResult
    func release(connection: UUID, onRelease: ((ProcessIdentity, Mode) -> Void)? = nil) throws -> [JSONValue] {
        // Focus lookups must not block other connections under the input lock.
        var posted: [(ProcessIdentity, Mode)] = []
        defer { for (recipient, mode) in posted { onRelease?(recipient, mode) } }
        return try lock.withLock {
            var failures: [String] = []
            var released: [JSONValue] = []
            for index in pressed.indices.reversed() {
                let press = pressed[index]
                guard press.owner.connection == connection else { continue }
                do {
                    if try release(at: index) {
                        if onRelease != nil { posted.append((press.recipient, press.mode)) }
                        released.append(record(press))
                    }
                }
                catch { failures.append(String(describing: error)) }
            }
            if !failures.isEmpty { throw NativeFailure(code: "INPUT_CLEANUP_FAILED", message: failures.joined(separator: "; ")) }
            return released
        }
    }

    private static var motionRouteMismatch: NativeFailure {
        NativeFailure(code: "INPUT_BUSY", message: "For moveBy, match useSystemInput to the held mouse button. No movement was sent.")
    }

    private static var pointerBusy: NativeFailure {
        NativeFailure(code: "INPUT_BUSY", message: "A mouse button is held; release it before dispatching a conflicting gesture")
    }
}

private extension HeldInputs.Mode {
    var isSystem: Bool {
        switch self {
        case .keyboard(_, _, _, let system): return system
        case .systemPointer: return true
        case .windowPointer: return false
        }
    }
    var keyCode: CGKeyCode? { if case .keyboard(let code, _, _, _) = self { return code }; return nil }
    var pointer: CGMouseButton? {
        switch self { case .keyboard: return nil; case .windowPointer(let button, _), .systemPointer(let button, _): return button }
    }
    var window: UInt32? {
        switch self { case .keyboard: return nil; case .windowPointer(_, let window), .systemPointer(_, let window): return window }
    }
}
