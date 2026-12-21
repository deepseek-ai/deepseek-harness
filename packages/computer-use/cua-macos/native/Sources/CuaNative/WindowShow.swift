// Restore a selected window while preserving the user's choice of foreground application and Space.
import AppKit
import ApplicationServices
import Foundation

enum WindowForShow {
    case visible(UInt32)
    case needs(ShowTarget)
    /// A Stage Manager strip window on another Space, expanded by focusing it there; see `StripExpansion`.
    case expandElsewhere(UInt32)
}

enum ShowTarget {
    case window(UInt32, AXUIElement)
    case application
    case shelf(UInt32)
    /// A minimized window on another Space, restored there without switching Spaces.
    case otherSpace(UInt32, AXUIElement)
}

/// Show state of a window that WindowServer places on another Space.
enum OtherSpaceWindow: Equatable {
    case displayed, minimized, strip, closed, unknown

    /// WindowServer orders out minimized, hidden and closed windows; only Accessibility identifies a minimized one.
    /// With Stage Manager, an ordered-in window counts as displayed only after its full size is confirmed.
    static func classify(orderedIn: Bool?, exposed: Bool, minimized: Bool?, stageManager: Bool, fullSize: Bool) -> Self {
        if minimized == true { return .minimized }
        switch orderedIn {
        case true?: return !stageManager || fullSize ? .displayed : .strip
        case false?: return exposed ? .unknown : .closed
        case nil: return .unknown
        }
    }

    private var priority: Int? {
        switch self {
        case .displayed: 0
        case .minimized: 1
        case .strip: 2
        case .unknown: 3
        case .closed: nil
        }
    }

    /// Pick the highest-priority non-closed candidate lazily, stopping as soon as a `.displayed` window is found.
    static func select<T>(_ items: [T], classify: (T) throws -> Self) rethrows -> (item: T, state: Self)? {
        var best: (item: T, state: Self, priority: Int)?
        for item in items {
            let state = try classify(item)
            guard let rank = state.priority else { continue }
            if best == nil || rank < best!.priority {
                best = (item, state, rank)
                if rank == 0 { break }
            }
        }
        return best.map { ($0.item, $0.state) }
    }
}

extension AXWorker {
    /// Makes the checks that can refuse a show before anything acts, and returns the step that shows the window:
    /// the window to show is selected, and what restoring or expanding it needs is resolved. A hidden application
    /// exposes its windows only once it is unhidden, so for it the returned step selects after it unhides.
    func resolveShow(_ requested: UInt32?, owner: ProcessIdentity, access: AXAccess, cancellation: CancellationLatch,
                     deadline: ContinuousClock.Instant, sessionState: @escaping @Sendable () -> Bool?,
                     shelf: StageManagerShelf?) async throws -> () async throws -> JSONValue {
        func result(_ id: UInt32, dispatched: Bool, changed: JSONValue) -> JSONValue {
            .object(["windowId": .string(String(id)), "dispatched": .bool(dispatched),
                     "foregroundChanged": changed])
        }
        let initial = NativePlatform.foregroundAppWindow()
        func foregroundChange() -> JSONValue {
            let final = NativePlatform.foregroundAppWindow()
            return ForegroundObservation.change(beforePID: initial.pid, beforeWindow: initial.windowID,
                                                afterPID: final.pid, afterWindow: final.windowID)
        }
        let animation = await ApplicationCatalog.animationDuration
        var activeRestoration: WindowRestoration?
        func restoration() throws -> WindowRestoration {
            if let activeRestoration { return activeRestoration }
            guard let pid = initial.pid else { throw unavailable("Cannot identify the application to return focus to.") }
            let created = try WindowRestoration(owner: owner, access: access, previousPID: pid, previousWindow: initial.windowID,
                cancellation: cancellation, sessionState: sessionState, animation: animation, deadline: deadline,
                shelf: shelf, appScoped: requested == nil)
            activeRestoration = created
            return created
        }
        /// What the selected window needs before it is shown; resolving it changes nothing on the desktop.
        enum Step {
            case shown(UInt32)
            case restore(ShowTarget, WindowRestoration)
            case expand(UInt32, WindowServerStripDesktop, FocusTarget)
        }
        func select() throws -> Step {
            switch try access.selectWindowForShow(requested, owner: owner, shelf: shelf) {
            case .visible(let shown): return .shown(shown)
            case .needs(let target): return .restore(target, try restoration())
            case .expandElsewhere(let id):
                guard let previousPID = initial.pid, let previousWindow = try access.focusedWindowID(previousPID) else {
                    throw elsewhere("Window \(id) is in the Stage Manager strip on another Space, and no focused window can take the focus back.")
                }
                let desktop = WindowServerStripDesktop(access: access, identities: [owner, try NativePlatform.identity(previousPID)], shelf: shelf)
                return .expand(id, desktop, FocusTarget(pid: previousPID, windowID: previousWindow))
            }
        }
        let hidden = try hiddenWindowIDsForShow(requested, owner: owner, access: access)
        let selected = hidden == nil ? try select() : nil
        return {
            if let hidden { try await restoration().unhide(windowIDs: hidden, on: self) }
            let unhidden = hidden != nil
            switch try selected ?? select() {
            case .shown(let shown): return result(shown, dispatched: unhidden, changed: foregroundChange())
            case .restore(let target, let restoration):
                let shown = try await restoration.run(target, on: self, initial: initial)
                return result(shown.id, dispatched: unhidden || shown.dispatched, changed: foregroundChange())
            case .expand(let id, let desktop, let original):
                try await StripExpansion(desktop: desktop, animation: .seconds(animation)).run(
                    target: FocusTarget(pid: owner.pid, windowID: id), original: original,
                    deadline: deadline, cancellation: cancellation, sessionState: sessionState)
                return result(id, dispatched: true, changed: foregroundChange())
            }
        }
    }

    /// Return the window IDs to wait for when the app is hidden and eligible to unhide; nil leaves the app untouched.
    private func hiddenWindowIDsForShow(_ requested: UInt32?, owner: ProcessIdentity, access: AXAccess) throws -> [UInt32]? {
        let ids = NativePlatform.applicationWindows(owner.pid)
            .filter { window in requested.map { window.windowID == $0 } ?? (window.layer == 0) }.map(\.windowID)
        guard requested == nil || !ids.isEmpty,
              try access.boolean(AXUIElementCreateApplication(owner.pid), "AXHidden") == true else { return nil }
        return ids
    }
}

private func unavailable(_ reason: String) -> NativeFailure {
    NativeFailure(code: "BACKGROUND_RESTORE_UNAVAILABLE", message: "\(reason) Inspect the window before using app.activate().")
}

/// Activation can switch to the Space of a window on another Space, so the advice leaves that switch to the user.
func elsewhere(_ reason: String) -> NativeFailure {
    NativeFailure(code: "BACKGROUND_RESTORE_UNAVAILABLE", message: "\(reason) Inspect the window, or ask the user to switch to its Space.")
}

/// Only the window and foreground captured for this request can receive restoration actions.
private final class WindowRestoration {
    let owner: ProcessIdentity
    private var targetID: UInt32?
    let access: AXAccess
    let original: ProcessIdentity
    let originalFrontWindow: UInt32?
    let originalAX: AXUIElement?
    let originalID: UInt32?
    let cancellation: CancellationLatch
    let sessionState: @Sendable () -> Bool?
    let animation: Double
    let deadline: ContinuousClock.Instant
    private let shelf: StageManagerShelf?
    private let appScoped: Bool
    private var stageActionSent = false
    private var handoffPending = false
    /// The helper itself while it holds, or has requested, the foreground in place of the target app.
    private var helper: ProcessIdentity?

    init(owner: ProcessIdentity, access: AXAccess, previousPID: Int32,
         previousWindow: UInt32?, cancellation: CancellationLatch, sessionState: @escaping @Sendable () -> Bool?,
         animation: Double, deadline: ContinuousClock.Instant, shelf: StageManagerShelf?, appScoped: Bool) throws {
        self.owner = owner
        self.shelf = shelf
        self.appScoped = appScoped
        self.access = access
        originalFrontWindow = previousWindow
        original = try NativePlatform.identity(previousPID)
        originalAX = try access.element(AXUIElementCreateApplication(previousPID), "AXFocusedWindow")
        originalID = try originalAX.flatMap { try access.windowID($0) } ?? previousWindow
        self.cancellation = cancellation
        self.sessionState = sessionState
        self.animation = animation
        self.deadline = deadline
    }

    func checkTarget() throws {
        try cancellation.check()
        try NativePlatform.requireUnlocked(sessionState())
        try NativePlatform.verify(owner)
        if let targetID { _ = try NativePlatform.ownedWindow(owner.pid, targetID) }
    }
    func visible(_ window: AXUIElement, id: UInt32) throws -> Bool {
        guard try access.boolean(window, "AXMinimized") == false else { return false }
        return try access.displayedForShow(NativePlatform.ownedWindow(owner.pid, id), window: window,
                                           shelf: shelf, piles: shelf?.piles(access) ?? [])
    }
    func userSwitched() -> Bool {
        let front = NativePlatform.frontPID()
        return front != original.pid && front != owner.pid && front != helper?.pid
    }

    func restoreFocus(on worker: isolated AXWorker) async throws {
        try NativePlatform.requireUnlocked(sessionState())
        var current = NativePlatform.foregroundAppWindow()
        // The helper or the target app can hold the foreground that belongs to the original app.
        var holder: ProcessIdentity?
        if current.pid == helper?.pid { holder = helper } else if current.pid == owner.pid && original != owner { holder = owner }
        if let holder {
            handoffPending = true
            guard try await ApplicationCatalog.returnFocus(to: original, from: holder) else {
                handoffPending = false
                return
            }
            let handoffBy = min(deadline, ContinuousClock.now + .seconds(max(animation * 4, 1.0)))
            while NativePlatform.frontPID() == holder.pid {
                guard ContinuousClock.now < handoffBy else { throw unavailable("The previous application did not regain focus.") }
                try await cancellation.pause(milliseconds: 16)
            }
            if holder == helper { helper = nil }
            current = NativePlatform.foregroundAppWindow()
        }
        handoffPending = false
        guard current.pid == original.pid, let originalID, holder != nil || original == owner else { return }
        let focused = try access.focusedWindowID(original.pid) ?? current.windowID
        guard focused != originalID else { return }
        // Within the target app, a third window may have been chosen by the user.
        if original == owner && focused != targetID { return }
        try NativePlatform.verify(original)
        guard let originalAX, try access.windowID(originalAX) == originalID,
              try NativePlatform.ownedWindow(original.pid, originalID).isOnScreen,
              try access.raiseForShow(originalAX) else { throw unavailable("The previous keyboard window could not be restored.") }
        guard try access.focusedWindowID(original.pid) == originalID else { throw unavailable("The previous keyboard window did not regain focus.") }
    }
    func waitForDisplay(_ window: AXUIElement, id: UInt32, on worker: isolated AXWorker) async throws -> Bool {
        let until = min(deadline, ContinuousClock.now + .seconds(animation))
        while try !visible(window, id: id) {
            try cancellation.check()
            try NativePlatform.requireUnlocked(sessionState())
            if userSwitched() || ContinuousClock.now >= until { return false }
            if let shelf, try shelf.piles(access).contains(where: { $0.ids.contains(id) }) {
                _ = try await joinStage(id, exact: true, on: worker)
                return try visible(window, id: id)
            }
            try await restoreFocus(on: worker)
            try await Task.sleep(for: .milliseconds(16))
        }
        return true
    }

    private func restore(_ window: AXUIElement, id: UInt32, on worker: isolated AXWorker) async throws {
        var shown = false
        if try access.raiseForShow(window) {
            await worker.showDispatched(owner, window: id)
            shown = try await waitForDisplay(window, id: id, on: worker)
        }
        if !shown && !userSwitched() {
            try checkTarget()
            if try access.boolean(window, "AXMinimized") == true, try access.writable(window, "AXMinimized") == true {
                try access.setAttribute(window, "AXMinimized", .bool(false))
                await worker.showDispatched(owner, window: id)
            }
            shown = try await waitForDisplay(window, id: id, on: worker)
        }
        if !shown && !userSwitched() {
            try checkTarget()
            guard try access.boolean(window, "AXMinimized") == true else { return }
            try await ApplicationCatalog.activateForShow(owner, whileUsing: original)
            await worker.showDispatched(owner, window: id)
            if !userSwitched(), try access.boolean(window, "AXMinimized") == true {
                if try access.writable(window, "AXMinimized") == true {
                    try access.setAttribute(window, "AXMinimized", .bool(false))
                    await worker.showDispatched(owner, window: id)
                } else if try !access.raiseForShow(window) {
                    throw unavailable("The selected window does not support restoration.")
                }
            }
        }
    }

    /// The system action moves a window into the active group. Switching groups to activate the app does not join them.
    private func joinStage(_ id: UInt32, exact: Bool, on worker: isolated AXWorker) async throws -> UInt32 {
        guard let shelf else { throw unavailable("Stage Manager is unavailable.") }
        func expanded() throws -> UInt32? {
            if case .visible(let shown) = try access.selectWindowForShow(exact ? id : nil, owner: owner, shelf: shelf) { return shown }
            return nil
        }
        try checkTarget()
        guard !userSwitched() else { throw unavailable("The active group changed before the window could be added.") }
        try await restoreFocus(on: worker)
        // The strip can report transformed bounds before publishing the pile's accessibility button.
        let readyBy = min(deadline, ContinuousClock.now + .seconds(animation * 2))
        var pile: StageManagerShelf.Pile?
        repeat {
            if let already = try expanded() { return already }
            pile = try shelf.piles(access).first { $0.ids.contains(id) }
            if pile != nil || userSwitched() || ContinuousClock.now >= readyBy { break }
            try await Task.sleep(for: .milliseconds(16))
        } while true
        guard !stageActionSent, let pile else {
            throw unavailable("Stage Manager has not exposed a selectable pile for the full-size window.")
        }
        try checkTarget()
        try shelf.join(pile, windowID: id, owner: owner, appScoped: !exact, foreground: (original.pid, originalFrontWindow), access: access)
        stageActionSent = true
        await worker.showDispatched(owner, window: id)
        // Some apps accept the pile action but only leave the strip after receiving activation.
        let transition = Duration.seconds(animation * 2)
        let activateAfter = ContinuousClock.now + transition
        var activationTime: ContinuousClock.Instant?
        var expandedSince: ContinuousClock.Instant?
        var interruptedSince: ContinuousClock.Instant?
        repeat {
            try checkTarget()
            let now = ContinuousClock.now
            let shown = try expanded()
            if userSwitched() {
                interruptedSince = interruptedSince ?? now
                if let start = interruptedSince, now - start >= transition {
                    throw unavailable("The active application changed while Stage Manager was adding the window.")
                }
            } else {
                interruptedSince = nil
                if shown == nil, activationTime == nil, now >= activateAfter,
                   NativePlatform.foregroundAppWindow() == (original.pid, originalFrontWindow) {
                    activationTime = now
                    try await ApplicationCatalog.activateForShow(owner, whileUsing: original)
                    await worker.showDispatched(owner, window: id)
                }
                let handoffBy = (activationTime ?? activateAfter) + transition
                if shown != nil || now >= handoffBy { try await restoreFocus(on: worker) }
            }
            if let shown, NativePlatform.frontPID() == original.pid, try originalWindowIsExpanded() {
                expandedSince = expandedSince ?? now
                if let start = expandedSince, now - start >= .seconds(animation), try expanded() == shown { return shown }
            } else {
                expandedSince = nil
            }
            guard now < deadline - .seconds(animation) else {
                throw unavailable("The window was not confirmed expanded in the original stage after Add Window to Stage.")
            }
            try await Task.sleep(for: .milliseconds(16))
        } while true
    }

    private func originalWindowIsExpanded() throws -> Bool {
        guard let id = originalFrontWindow else { return true }
        let info = try NativePlatform.ownedWindow(original.pid, id)
        guard info.isOnScreen else { return false }
        if let originalAX, try access.windowID(originalAX) == id, let bounds = try access.bounds(originalAX) {
            return StageManagerShelf.matchesWindowSize(info.bounds, bounds)
        }
        return NativePlatform.foregroundAppWindow() == (original.pid, id)
    }

    private func visibleAppWindow(on worker: isolated AXWorker, allowGrouping: Bool) async throws -> UInt32? {
        guard let shelf else { return NativePlatform.topVisibleWindow(owner.pid) }
        switch try access.selectWindowForShow(nil, owner: owner, shelf: shelf) {
        case .visible(let id): return id
        case .needs(.shelf(let id)) where allowGrouping: return try await joinStage(id, exact: false, on: worker)
        default: return nil
        }
    }

    /// Returns whether a reopen request or Stage Manager action was sent.
    private func reopen(on worker: isolated AXWorker) async throws -> Bool {
        if try await visibleAppWindow(on: worker, allowGrouping: true) != nil { return stageActionSent }
        try checkTarget()
        guard !userSwitched() else { throw unavailable("The foreground changed before the application could reopen.") }
        try ApplicationReopen.send(to: owner)
        await worker.showDispatched(owner)
        // Leave the final animation interval for focus handoff and verification.
        let until = deadline - .seconds(animation)
        while true {
            try checkTarget()
            if try await visibleAppWindow(on: worker, allowGrouping: true) != nil { return true }
            try await restoreFocus(on: worker)
            guard !userSwitched(), ContinuousClock.now < until else {
                throw unavailable("The app was asked to reopen once, but no visible window was observed.")
            }
            try await Task.sleep(for: .milliseconds(16))
        }
    }

    /// Unhide the app on its own Spaces and return focus if unhiding brought it in front, including after cancellation.
    func unhide(windowIDs: [UInt32], on worker: isolated AXWorker) async throws {
        try checkTarget()
        try await withCleanup(on: worker) {
            try await ApplicationCatalog.unhideForShow(owner)
            await worker.showDispatched(owner, window: windowIDs.count == 1 ? windowIDs.first : nil)
            let until = min(deadline, ContinuousClock.now + .seconds(animation))
            let spaces = WindowSpaces()
            while !windowIDs.contains(where: { spaces.isOrderedIn($0) == true }), ContinuousClock.now < until {
                try await cancellation.pause(milliseconds: 16)
            }
            try await restoreFocus(on: worker)
        }
    }

    private func withCleanup<T>(on worker: isolated AXWorker, _ body: () async throws -> T) async throws -> T {
        do {
            return try await body()
        } catch {
            try await CancellationLatch.forCleanup {
                await releaseHelperForeground(on: worker)
                if !handoffPending { try await restoreFocus(on: worker) }
            }
            throw error
        }
    }

    func run(_ selection: ShowTarget, on worker: isolated AXWorker,
             initial: (pid: Int32?, windowID: UInt32?)) async throws -> (id: UInt32, dispatched: Bool) {
        try checkTarget()
        guard NativePlatform.foregroundAppWindow() == initial else { throw unavailable("The foreground changed before restoration.") }
        return try await withCleanup(on: worker) {
            let dispatched: Bool
            switch selection {
            case .window(let id, let window):
                targetID = id
                guard WindowSpaces().memberships(windowIDs: [id])[id]?.onCurrentSpace == true else {
                    throw unavailable("Cannot confirm the selected window is on the current Space.")
                }
                try await restore(window, id: id, on: worker)
                dispatched = true
            case .otherSpace(let id, let window):
                targetID = id
                try await restoreElsewhere(window, id: id, on: worker)
                dispatched = true
            case .application:
                dispatched = try await reopen(on: worker)
            case .shelf(let id):
                targetID = appScoped ? nil : id
                targetID = try await joinStage(id, exact: !appScoped, on: worker)
                dispatched = stageActionSent
            }
            // AppKit may deliver a foreground change during the restoration animation, after the AX request returns.
            let settleBy = min(deadline, ContinuousClock.now + .seconds(animation))
            repeat {
                try cancellation.check()
                if userSwitched() { break }
                try await restoreFocus(on: worker)
                if ContinuousClock.now >= settleBy { break }
                try await Task.sleep(for: .milliseconds(16))
            } while true
            switch selection {
            case .window(let id, let window):
                guard try visible(window, id: id) else {
                    throw NativeFailure(code: "BACKGROUND_RESTORE_UNAVAILABLE", message: "The selected window is not confirmed visible. Use app.show() to reopen the app if the window was closed.")
                }
                return (id, dispatched)
            case .otherSpace(let id, let window):
                guard WindowSpaces().isOrderedIn(id) == true, try access.boolean(window, "AXMinimized") != true else {
                    throw elsewhere("Window \(id) was not confirmed restored on its Space.")
                }
                return (id, dispatched)
            case .shelf:
                guard let targetID,
                      case .visible(let id) = try access.selectWindowForShow(targetID, owner: owner, shelf: shelf) else {
                    throw unavailable("The window did not remain expanded in the original stage.")
                }
                return (id, dispatched)
            case .application:
                guard let id = try await visibleAppWindow(on: worker, allowGrouping: false) else { throw unavailable("The application has no visible window after reopening.") }
                return (id, dispatched)
            }
        }
    }

    /// Restore a minimized window on its own Space. AppKit follows a window restored by the active app to its Space,
    /// so the helper holds the foreground meanwhile and then returns it with the original focused window.
    private func restoreElsewhere(_ window: AXUIElement, id: UInt32, on worker: isolated AXWorker) async throws {
        if NativePlatform.frontPID() == owner.pid {
            guard original == owner, let originalID,
                  WindowSpaces().memberships(windowIDs: [originalID])[originalID]?.onCurrentSpace == true else {
                throw elsewhere("The app is in front without a focused window on the current Space, so restoring window \(id) would switch Spaces.")
            }
            try await holdForeground(on: worker)
        }
        try checkTarget()
        guard try access.writable(window, "AXMinimized") == true else { throw elsewhere("Window \(id) does not support restoration.") }
        try access.setAttribute(window, "AXMinimized", .bool(false))
        await worker.showDispatched(owner, window: id)
        let until = min(deadline, ContinuousClock.now + .seconds(animation * 2))
        while WindowSpaces().isOrderedIn(id) != true, ContinuousClock.now < until {
            try cancellation.check()
            try await Task.sleep(for: .milliseconds(16))
        }
        // The restored window can become the app's main window; raising the original one first keeps the returned
        // activation on the current Space.
        if helper != nil, let originalAX { _ = try access.raiseForShow(originalAX) }
        try await restoreFocus(on: worker)
    }

    private func holdForeground(on worker: isolated AXWorker) async throws {
        let identity = try NativePlatform.identity(getpid())
        helper = identity
        guard await ApplicationCatalog.activateHelper() else {
            helper = nil
            throw elsewhere("macOS refused to let the helper hold the foreground during restoration.")
        }
        let until = min(deadline, ContinuousClock.now + .seconds(animation * 2))
        while NativePlatform.frontPID() != identity.pid {
            try cancellation.check()
            guard ContinuousClock.now < until else { throw elsewhere("The helper did not receive the foreground for restoration.") }
            try await Task.sleep(for: .milliseconds(16))
        }
    }

    /// A requested helper activation can complete after the request fails or is cancelled.
    /// Within two animation durations, return any foreground it takes to the original app.
    private func releaseHelperForeground(on worker: isolated AXWorker) async {
        guard let helper else { return }
        let until = ContinuousClock.now + .seconds(animation * 2)
        var returned = false
        while ContinuousClock.now < until {
            let front = NativePlatform.frontPID()
            if front == helper.pid {
                if !returned { returned = (try? await ApplicationCatalog.returnFocus(to: original, from: helper)) == true }
            } else if returned || front != original.pid {
                break
            }
            await pauseIgnoringCancellation(milliseconds: 16)
        }
        self.helper = nil
    }
}
