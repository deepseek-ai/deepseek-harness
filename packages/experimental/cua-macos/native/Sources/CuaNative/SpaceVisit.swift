// Temporary visits to the Space of a Stage Manager strip window on another Space.
import Foundation

/// Switches one display to the Space holding a window, runs an operation there, and switches the display back.
/// Only WindowServer changes Spaces; the Dock and Mission Control are not told, so the visit ends within the same request.
struct SpaceVisit {
    let display: String
    let origin: UInt64
    let target: UInt64
    let spaces: any DisplaySpaces
    /// Upper bound for each switch to take effect.
    let settle: Duration

    /// The display returns to the origin Space after success, failure or cancellation, unless the user selected another Space meanwhile.
    func run<T>(cancellation: CancellationLatch, sessionState: () -> Bool?, isolation: isolated (any Actor)? = #isolation,
                _ operation: () async throws -> T) async throws -> T {
        try cancellation.check()
        try NativePlatform.requireUnlocked(sessionState())
        guard spaces.currentSpace(display: display) == origin else { throw elsewhere("The display changed Spaces before the visit.") }
        spaces.switchSpace(display: display, from: origin, to: target)
        guard await reach(target) else {
            _ = await returnToOrigin()
            throw elsewhere("macOS did not switch the display to the Space of the window.")
        }
        let value: T
        do {
            value = try await operation()
        } catch {
            _ = await returnToOrigin()
            throw error
        }
        guard await returnToOrigin() else {
            throw elsewhere("The window was shown, but another Space was selected on its display during the visit and remains selected.")
        }
        return value
    }

    /// Reverse the switch, including one that took partial or late effect, unless the user selected a third Space.
    private func returnToOrigin(isolation: isolated (any Actor)? = #isolation) async -> Bool {
        let current = spaces.currentSpace(display: display)
        guard current == origin || current == target else { return false }
        spaces.switchSpace(display: display, from: target, to: origin)
        return await reach(origin)
    }

    private func reach(_ space: UInt64, isolation: isolated (any Actor)? = #isolation) async -> Bool {
        let until = ContinuousClock.now + settle
        while spaces.currentSpace(display: display) != space {
            guard ContinuousClock.now < until else { return false }
            await pauseIgnoringCancellation(milliseconds: 16)
        }
        return true
    }
}

extension SpaceVisit {
    /// Requires a window that belongs to exactly one Space, on a display currently showing another Space.
    init(window: UInt32, spaces: WindowSpaces, settle: Duration) throws {
        guard let location = spaces.location(of: window), let origin = spaces.currentSpace(display: location.display),
              origin != location.space else {
            throw elsewhere("Cannot identify one Space and display for window \(window).")
        }
        self.init(display: location.display, origin: origin, target: location.space, spaces: spaces, settle: settle)
    }
}
