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

    /// Entering revealed descendants preserves their parent UI; leaving restores it once.
    func move(to target: AXUIElement?, in windowID: UInt32, access: AXAccess) throws -> Bool {
        var current = target
        var visited: [AXUIElement] = []
        var alternate: AXUIElement?
        while let node = current {
            guard !visited.contains(where: { CFEqual($0, node) }) else {
                throw NativeFailure(code: "NATIVE_ERROR", message: "Accessibility hover ancestry contains a cycle; read fresh state")
            }
            visited.append(node)
            if let revealed, revealed.windowID == windowID, CFEqual(revealed.element, node) { return true }
            let actions = try access.actions(node)
            if alternate == nil, actions.contains("AXShowAlternateUI"), actions.contains("AXShowDefaultUI"),
               try access.boolean(node, "AXEnabled") != false { alternate = node }
            let role = try access.string(node, "AXRole")
            if role == "AXWindow" || role == "AXSheet" || role == "AXApplication" { break }
            current = try access.element(node, "AXParent")
        }
        let leaving = revealed != nil
        if let revealed {
            try access.perform(revealed.element, "AXShowDefaultUI")
            self.revealed = nil
        }
        if let alternate {
            try access.perform(alternate, "AXShowAlternateUI")
            revealed = (alternate, windowID)
            return true
        }
        return leaving
    }
}
