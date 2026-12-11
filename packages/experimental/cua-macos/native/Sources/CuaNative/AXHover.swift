// Alternate accessibility UI can remain revealed without moving the system pointer.
import ApplicationServices

final class AXHover {
    private var revealed: (element: AXUIElement, windowID: UInt32)?

    /// A WebKit content process can start Accessibility on its first hit test.
    static func hitTest(until deadline: ContinuousClock.Instant, now: () -> ContinuousClock.Instant = { .now },
                        pause: (Int) async throws -> Void, isolation: isolated (any Actor)? = #isolation,
                        read: (Duration) throws -> AXError) async throws -> AXError {
        let budget = now().duration(to: deadline)
        guard budget > .zero else { throw NativeFailure(code: "NATIVE_TIMEOUT", message: "Hover hit test exceeded its deadline") }
        var result = try read(budget)
        for delay in [50, 100] {
            guard result == .cannotComplete, now() + .milliseconds(delay) < deadline else { break }
            try await pause(delay)
            let remaining = now().duration(to: deadline)
            guard remaining > .zero else { break }
            result = try read(remaining)
        }
        return result
    }

    /// A hover that `resolve` found possible: keep the revealed UI that the target lies in, or leave the revealed UI
    /// and reveal the alternate UI of `alternate` in window `windowID`.
    enum Change {
        case keep
        case move(alternate: AXUIElement?, windowID: UInt32)
    }

    /// Entering revealed descendants preserves their parent UI; leaving restores it once.
    func move(to target: AXUIElement?, in windowID: UInt32, access: AXAccess) throws -> Bool {
        guard let change = try resolve(to: target, in: windowID, access: access) else { return false }
        try apply(change, access: access)
        return true
    }

    /// Finds what a hover over `target` changes without changing it; nil when the target and its ancestors offer no
    /// alternate UI and none is revealed.
    func resolve(to target: AXUIElement?, in windowID: UInt32, access: AXAccess) throws -> Change? {
        var current = target
        var visited: [AXUIElement] = []
        var alternate: AXUIElement?
        while let node = current {
            guard !visited.contains(where: { CFEqual($0, node) }) else {
                throw NativeFailure(code: "NATIVE_ERROR", message: "Accessibility hover ancestry contains a cycle; read fresh state")
            }
            visited.append(node)
            if let revealed, revealed.windowID == windowID, CFEqual(revealed.element, node) { return .keep }
            let actions = try access.actions(node)
            if alternate == nil, actions.contains("AXShowAlternateUI"), actions.contains("AXShowDefaultUI"),
               try access.boolean(node, "AXEnabled") != false { alternate = node }
            let role = try access.string(node, "AXRole")
            if role == "AXWindow" || role == "AXSheet" || role == "AXApplication" { break }
            current = try access.element(node, "AXParent")
        }
        guard alternate != nil || revealed != nil else { return nil }
        return .move(alternate: alternate, windowID: windowID)
    }

    func apply(_ change: Change, access: AXAccess) throws {
        guard case .move(let alternate, let windowID) = change else { return }
        if let revealed {
            try access.perform(revealed.element, "AXShowDefaultUI")
            self.revealed = nil
        }
        if let alternate {
            try access.perform(alternate, "AXShowAlternateUI")
            revealed = (alternate, windowID)
        }
    }
}
