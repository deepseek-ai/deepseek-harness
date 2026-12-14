// Expand a Stage Manager strip window on another Space by focusing it there, then return focus.
import ApplicationServices
import Foundation

/// One application window that can receive keyboard focus.
struct FocusTarget: Equatable, Sendable {
    let pid: Int32
    let windowID: UInt32
}

/// Desktop operations of a strip expansion. Only `requestFocus` and `raise` change the desktop.
protocol StripExpansionDesktop: AnyObject {
    /// Request the window's application in front with this window as its key window.
    func requestFocus(_ window: FocusTarget) throws
    /// Raise the window through Accessibility.
    /// - Returns: false while Accessibility does not expose the window yet.
    func raise(_ window: FocusTarget) throws -> Bool
    func frontPID() -> Int32?
    func focusedWindowID(_ pid: Int32) throws -> UInt32?
    /// WindowServer reports the raised window on its display's current Space at the size Accessibility reported.
    /// Polled during transitions, so it reads no application or WindowManager accessibility state.
    func appearsExpanded(_ window: FocusTarget) throws -> Bool
    /// Accessibility confirms the window is full size and outside the Stage Manager strip.
    func isExpanded(_ window: FocusTarget) throws -> Bool
    /// Whether the window is on screen on its display's current Space.
    func isDisplayed(_ window: FocusTarget) throws -> Bool
}

/// Raising the strip window while its application is in front makes the Dock switch its display to the window's Space
/// and Stage Manager expand it there. Raising the previously focused window the same way returns keyboard focus; its
/// display returns to its original Space, and any other display keeps showing the window's Space.
struct StripExpansion {
    let desktop: any StripExpansionDesktop
    /// Interval for which each settled state must stay unchanged; also bounds the wait for a foreign foreground.
    let animation: Duration

    /// Another application took the foreground; that choice belongs to the user, so focus is not returned.
    private struct ForeignForeground: Error {
        let failure: NativeFailure
    }

    /// Expand `target` and return focus to `original`, which must be focused and displayed when the call starts.
    /// Focus is returned after a failed or cancelled expansion too, unless another application took the foreground.
    /// - Throws: `BACKGROUND_RESTORE_UNAVAILABLE` when the window does not expand or focus cannot be confirmed returned,
    ///   `NATIVE_CANCELLED` after the focus is returned, and session lock failures before any change.
    func run(target: FocusTarget, original: FocusTarget, deadline: ContinuousClock.Instant,
             cancellation: CancellationLatch, sessionState: () -> Bool?,
             isolation: isolated (any Actor)? = #isolation) async throws {
        try cancellation.check()
        try NativePlatform.requireUnlocked(sessionState())
        guard try hasFocus(original), try desktop.isDisplayed(original) else {
            throw elsewhere("No focused window on screen can take the focus back after window \(target.windowID) is shown.")
        }
        // A Space switch takes about two animation durations; each phase also waits for one quiet interval.
        let phase = animation * 8
        let expandBy = deadline - phase
        guard ContinuousClock.now < expandBy else {
            throw NativeFailure(code: "NATIVE_TIMEOUT", message: "The request deadline passed before showing window \(target.windowID).")
        }
        var watch = ForegroundWatch(allowed: [target.pid, original.pid], grace: animation, window: target.windowID)
        var expansionFailure: (any Error)?
        do {
            try await focus(target, until: min(expandBy, .now + animation * 2), cancellation: cancellation, watch: &watch)
            try await expanded(target, until: min(expandBy, .now + phase), cancellation: cancellation, watch: &watch)
        } catch let foreign as ForeignForeground {
            throw foreign.failure
        } catch {
            expansionFailure = error
        }
        try await CancellationLatch.forCleanup {
            // A request refused before it moved the focus leaves nothing to return.
            if let expansionFailure, try hasFocus(original) { throw expansionFailure }
            // Never take focus back from a third application that holds the foreground.
            if let front = desktop.frontPID(), !watch.allowed.contains(front) { throw watch.foreignFailure }
            do {
                var returnWatch = ForegroundWatch(allowed: [target.pid, original.pid], grace: animation, window: target.windowID)
                try await focus(original, until: min(deadline, .now + animation * 2), cancellation: cancellation, watch: &returnWatch)
                try await focusReturned(original, target: target, until: min(deadline, .now + phase), cancellation: cancellation, watch: &returnWatch)
            } catch let foreign as ForeignForeground {
                throw foreign.failure
            }
        }
        if let expansionFailure { throw expansionFailure }
    }

    private func hasFocus(_ window: FocusTarget) throws -> Bool {
        guard desktop.frontPID() == window.pid else { return false }
        return try desktop.focusedWindowID(window.pid) == window.windowID
    }

    /// The raise directly follows the focus request; a raised window of a background application does not switch Spaces.
    private func focus(_ window: FocusTarget, until: ContinuousClock.Instant, cancellation: CancellationLatch,
                       watch: inout ForegroundWatch, isolation: isolated (any Actor)? = #isolation) async throws {
        try desktop.requestFocus(window)
        while try !desktop.raise(window) {
            try cancellation.check()
            let now = ContinuousClock.now
            try watch.check(desktop.frontPID(), at: now)
            guard now < until else {
                throw elsewhere("Accessibility did not expose window \(window.windowID) after it became the key window.")
            }
            try await cancellation.pause(milliseconds: 16)
        }
    }

    private func expanded(_ target: FocusTarget, until: ContinuousClock.Instant,
                          cancellation: CancellationLatch, watch: inout ForegroundWatch,
                          isolation: isolated (any Actor)? = #isolation) async throws {
        var since: ContinuousClock.Instant?
        while true {
            try cancellation.check()
            let now = ContinuousClock.now
            let front = desktop.frontPID()
            try watch.check(front, at: now)
            if front == target.pid, try desktop.appearsExpanded(target) {
                let start = since ?? now
                if now - start >= animation, try desktop.isExpanded(target) { return }
                since = start
            } else {
                since = nil
            }
            guard now < until else { throw elsewhere("Stage Manager did not expand window \(target.windowID) on its Space.") }
            try await cancellation.pause(milliseconds: 16)
        }
    }

    /// The return completes after the request is cancelled.
    private func focusReturned(_ original: FocusTarget, target: FocusTarget, until: ContinuousClock.Instant,
                               cancellation: CancellationLatch, watch: inout ForegroundWatch,
                               isolation: isolated (any Actor)? = #isolation) async throws {
        var since: ContinuousClock.Instant?
        while true {
            let now = ContinuousClock.now
            try watch.check(desktop.frontPID(), at: now)
            if try desktop.isDisplayed(original), try hasFocus(original) {
                let start = since ?? now
                if now - start >= animation { return }
                since = start
            } else {
                since = nil
            }
            guard now < until else {
                throw elsewhere("Window \(original.windowID) did not regain focus after window \(target.windowID) was shown.")
            }
            try await cancellation.pause(milliseconds: 16)
        }
    }

    /// A foreground outside the two applications must persist for the grace interval before it counts as a user choice.
    private struct ForegroundWatch {
        let allowed: Set<Int32>
        let grace: Duration
        let window: UInt32
        private var foreignSince: ContinuousClock.Instant?

        var foreignFailure: NativeFailure {
            elsewhere("Another application took the foreground while window \(window) was shown; focus stays there.")
        }

        init(allowed: Set<Int32>, grace: Duration, window: UInt32) {
            self.allowed = allowed
            self.grace = grace
            self.window = window
        }

        mutating func check(_ front: Int32?, at now: ContinuousClock.Instant) throws {
            guard let front, !allowed.contains(front) else {
                foreignSince = nil
                return
            }
            let start = foreignSince ?? now
            foreignSince = start
            guard now - start < grace else { throw ForeignForeground(failure: foreignFailure) }
        }
    }
}

/// WindowServer, SkyLight and Accessibility operations of a strip expansion for one show request.
final class WindowServerStripDesktop: StripExpansionDesktop {
    private let access: AXAccess
    private let identities: [Int32: ProcessIdentity]
    private let shelf: StageManagerShelf?
    private let focus = ExactWindowFocus()
    /// Accessibility sizes of raised windows; a strip thumbnail keeps this size while WindowServer reports a smaller one.
    private var raisedSizes: [UInt32: WindowBounds] = [:]

    /// - Parameter identities: the processes this expansion may focus.
    init(access: AXAccess, identities: [ProcessIdentity], shelf: StageManagerShelf?) {
        self.access = access
        self.identities = Dictionary(identities.map { ($0.pid, $0) }, uniquingKeysWith: { first, _ in first })
        self.shelf = shelf
    }

    func requestFocus(_ window: FocusTarget) throws {
        try owned(window)
        try focus.focus(pid: window.pid, windowID: window.windowID)
    }

    func raise(_ window: FocusTarget) throws -> Bool {
        try owned(window)
        guard let element = try exposed(window) else { return false }
        guard try access.raiseForShow(element) else { throw elsewhere("Window \(window.windowID) does not support raising.") }
        raisedSizes[window.windowID] = try access.bounds(element)
        return true
    }

    func frontPID() -> Int32? { NativePlatform.frontPID() }

    func focusedWindowID(_ pid: Int32) throws -> UInt32? { try access.focusedWindowID(pid) }

    func appearsExpanded(_ window: FocusTarget) throws -> Bool {
        let info = try owned(window)
        guard info.isOnScreen, info.onCurrentSpace == true, let size = raisedSizes[window.windowID] else { return false }
        return StageManagerShelf.matchesWindowSize(info.bounds, size)
    }

    func isExpanded(_ window: FocusTarget) throws -> Bool {
        let info = try owned(window)
        guard info.onCurrentSpace == true else { return false }
        let element = try exposed(window)
        if let element, try access.boolean(element, "AXMinimized") == true { return false }
        return try access.displayedForShow(info, window: element, shelf: shelf, piles: shelf?.piles(access) ?? [])
    }

    func isDisplayed(_ window: FocusTarget) throws -> Bool {
        let info = try owned(window)
        return info.isOnScreen && info.onCurrentSpace == true
    }

    private func exposed(_ window: FocusTarget) throws -> AXUIElement? {
        try access.exposedWindows(window.pid).first { $0.id == window.windowID }?.element
    }

    /// Application window records carry Space membership; the all-layer list used for ownership checks does not.
    @discardableResult
    private func owned(_ window: FocusTarget) throws -> WindowInfo {
        guard let identity = identities[window.pid] else { throw elsewhere("Window \(window.windowID) belongs to an unexpected application.") }
        try NativePlatform.verify(identity)
        return try NativePlatform.requireOwnedWindow(window.pid,
            NativePlatform.applicationWindows(window.pid).first { $0.windowID == window.windowID })
    }
}
