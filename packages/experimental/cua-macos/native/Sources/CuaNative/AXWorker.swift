// Actor-owned native identities, scoped AX snapshots and desktop operations.
import Foundation
import Dispatch
import ApplicationServices

final class NativeSerialExecutor: SerialExecutor {
    private let queue = DispatchQueue(label: "dsh.cua.ax")
    func enqueue(_ job: consuming ExecutorJob) {
        let unowned = UnownedJob(job)
        let executor = asUnownedSerialExecutor()
        queue.async { unowned.runSynchronously(on: executor) }
    }
    func checkIsolated() { dispatchPrecondition(condition: .onQueue(queue)) }
}

struct SnapshotScope: Hashable { let appHandle: String; let windowID: UInt32? }
struct NativeSnapshot {
    let id: String
    let scope: SnapshotScope
    let elements: [Int: AXUIElement]
    let tree: AXTreeBaseline?
}
struct CaptureTarget: Sendable {
    let appHandle: String
    let process: ProcessIdentity
    let window: WindowInfo
    let recovery: AXChildRecoveryBudget
}
struct ForegroundPlan: Sendable {
    let appHandle: String
    let identity: ProcessIdentity
}
struct ForegroundObservation: Sendable {
    let frontPID: Int32?
    let focusedWindowID: UInt32?
    let frontWindowID: UInt32?
    let frontWindowPID: Int32?
    static func change(beforePID: Int32?, beforeWindow: UInt32?, afterPID: Int32?, afterWindow: UInt32?) -> JSONValue {
        if let beforePID, let afterPID, beforePID != afterPID { return .bool(true) }
        if let beforeWindow, let afterWindow, beforeWindow != afterWindow { return .bool(true) }
        guard beforePID != nil, afterPID != nil, beforeWindow != nil, afterWindow != nil else { return .null }
        return .bool(false)
    }
    var json: JSONValue {
        .object(["frontPid": frontPID.map { .number(Double($0)) } ?? .null,
                 "focusedWindowId": focusedWindowID.map { .string(String($0)) } ?? .null,
                 "frontWindowId": frontWindowID.map { .string(String($0)) } ?? .null,
                 "frontWindowPid": frontWindowPID.map { .number(Double($0)) } ?? .null])
    }
}
struct PastePlan: Sendable {
    let handle: String
    let text: String
    let format: String
    let maxBytes: Int
    let readTimeout: Duration
    let maxElements: Int
    let maxDepth: Int
}
struct ApplicationLaunch: Sendable {
    let handle: String
    let application: InstalledApplication
    let authorization: JSONValue
    let source: ProcessIdentity?
}
private enum ApplicationTarget {
    case running(ProcessIdentity, JSONValue)
    case pending(InstalledApplication, JSONValue)
}
/// A system key release can reach a different app. Only the authorized recipient gets a new watch.
struct KeyboardActivity: Sendable {
    let watchedProcesses: Set<ProcessIdentity>
    let duration: UInt64
    let report: @Sendable (ActivityTarget, String?, TextWindowUse?) -> Void
}

enum DriverOutcome: Sendable { case result(JSONValue), capture(CaptureTarget), foreground(ForegroundPlan), launch(ApplicationLaunch), paste(PastePlan), mouseMove(WindowRoute, WindowPoint), systemButtonDown(WindowRoute, CGMouseButton) }

actor AXWorker {
    nonisolated let executor = NativeSerialExecutor()
    nonisolated var unownedExecutor: UnownedSerialExecutor { executor.asUnownedSerialExecutor() }
    private let namespace = UUID().uuidString
    private var generation: UInt64 = 0
    private var targets: [String: ApplicationTarget] = [:]
    private var snapshots: [SnapshotScope: NativeSnapshot] = [:]
    private var observedWindowBounds: [String: [UInt32: WindowBounds]] = [:]
    private let cancellation: CancellationLatch
    private let axTimeout: Float
    private let textEventInterval: Double
    private let maxClickHoldMs: Int
    private let sessionState: @Sendable () -> Bool?
    private var access: AXAccess?
    private lazy var keyFocus = AXAccess.forInputObservation(cancellation: cancellation)
    private let connectionID: UUID
    private let heldInputs: HeldInputs
    private var keyboard: KeyboardInput?
    private var pointer: WindowPointerInput?
    private var hovers: [String: AXHover] = [:]
    private var closed = false

    init(cancellation: CancellationLatch, axTimeout: Float, textEventInterval: Double, maxClickHoldMs: Int, heldInputs: HeldInputs = HeldInputs(), connectionID: UUID = UUID(),
         sessionState: @escaping @Sendable () -> Bool? = NativePlatform.sessionLocked) {
        self.heldInputs = heldInputs
        self.connectionID = connectionID
        self.cancellation = cancellation
        self.axTimeout = axTimeout
        self.textEventInterval = textEventInterval
        self.maxClickHoldMs = maxClickHoldMs
        self.sessionState = sessionState
    }
    private func identifier(_ kind: String) throws -> String {
        guard generation < UInt64.max else { throw NativeFailure(code: "NATIVE_ERROR", message: "Native identity space exhausted") }
        generation += 1
        return "\(namespace):\(kind):\(generation)"
    }
    private func ax() -> AXAccess {
        if let access { return access }
        let created = AXAccess(timeout: axTimeout, cancellation: cancellation)
        access = created
        return created
    }
    private func moveUsingAX(_ element: AXUIElement?, windowID: UInt32, handle: String) throws -> DriverOutcome {
        let hover = hovers[handle] ?? AXHover()
        hovers[handle] = hover
        guard try hover.move(to: element, in: windowID, access: ax()) else {
            throw NativeFailure(code: "HOVER_UNAVAILABLE", message: WindowPointerInput.hoverUnavailableMessage(
                windowID: windowID, foundElement: element != nil, onCurrentSpace: WindowPointerInput.currentSpaceMembership(windowID)))
        }
        return .result(Self.mouseMoveResult(route: "accessibility", pointerMoved: false))
    }
    private func inputs() -> (KeyboardInput, WindowPointerInput) {
        if let keyboard, let pointer { return (keyboard, pointer) }
        let poster = PIDEventPoster()
        let latch = cancellation
        let key = KeyboardInput(post: poster.post, textEventInterval: textEventInterval, held: heldInputs, connection: connectionID, checkCancellation: { try latch.check() })
        let mouse = WindowPointerInput(poster: poster, held: heldInputs, checkCancellation: { try latch.check() })
        keyboard = key; pointer = mouse
        return (key, mouse)
    }
    private func observeSession() -> Bool? {
        let state = sessionState()
        if state != false { snapshots.removeAll(); observedWindowBounds.removeAll() }
        return state
    }
    private func forget(_ handle: String) {
        hovers.removeValue(forKey: handle)
        targets.removeValue(forKey: handle)
        snapshots = snapshots.filter { $0.key.appHandle != handle }
        observedWindowBounds.removeValue(forKey: handle)
    }
    private func runningSelection(_ handle: String) throws -> (identity: ProcessIdentity, authorization: JSONValue) {
        guard !closed else { throw NativeFailure(code: "STALE_APP", message: "Helper is closing; acquire fresh application handles") }
        guard case .running(let identity, let authorization)? = targets[handle] else {
            throw NativeFailure(code: "STALE_APP", message: "Application handle expired; call getApp again")
        }
        do { try NativePlatform.verify(identity) }
        catch { forget(handle); throw error }
        return (identity, authorization)
    }
    func validateIdentity(_ handle: String) throws -> ProcessIdentity {
        try runningSelection(handle).identity
    }
    /// Advisory lookup leaves target validation and error ordering to the requested operation.
    func activityTarget(_ params: RequestParameters) -> ActivityTarget? {
        guard !closed, let handle = params.values["appHandle"]?.string,
              case .running(let identity, _)? = targets[handle] else { return nil }
        let window = params.values["windowId"]?.string.flatMap(UInt32.init)
        let scope = snapshots.values.first {
            $0.scope.appHandle == handle && $0.id == params.values["snapshotId"]?.string
        }
        guard let id = window ?? scope?.scope.windowID else { return nil }
        return ActivityTarget(process: identity, windowID: id)
    }
    func acquire(_ identity: ProcessIdentity, authorization: JSONValue, pendingHandle: String? = nil) throws -> String {
        // Reuse requires the same process and selected authorization; changed authorization must re-select.
        if let old = targets.first(where: { if case .running(let value, _) = $0.value { return value.pid == identity.pid }; return false }) {
            if case .running(let value, let selected) = old.value, value == identity, selected["id"] == authorization["id"] {
                return old.key
            }
            forget(old.key)
        }
        let id = try pendingHandle ?? identifier("app")
        targets[id] = .running(identity, authorization)
        return id
    }
    func discardSnapshot(_ scope: SnapshotScope) {
        snapshots.removeValue(forKey: scope)
        if let windowID = scope.windowID { observedWindowBounds[scope.appHandle]?.removeValue(forKey: windowID) }
        else { observedWindowBounds.removeValue(forKey: scope.appHandle) }
    }
    private func snapshot(_ handle: String, _ id: String) throws -> NativeSnapshot {
        guard let result = snapshots.values.first(where: { $0.scope.appHandle == handle && $0.id == id }) else {
            throw NativeFailure(code: "STALE_SNAPSHOT", message: "Snapshot expired; read fresh getAccessibilityTree")
        }
        return result
    }
    private func element(_ handle: String, _ params: RequestParameters) throws -> AXUIElement {
        if let windowID = try params.optionalWindowID() {
            _ = try NativePlatform.ownedWindow(validateIdentity(handle).pid, windowID)
        }
        let value = try snapshot(handle, params.string("snapshotId"))
        let index = try params.elementIdIndex()
        guard let element = value.elements[index] else { throw RequestParameters.invalid("elementId is absent from the selected snapshot") }
        return element
    }
    private func coordinateSnapshot(_ handle: String, _ params: RequestParameters, _ windowID: UInt32) throws {
        guard let id = try params.optionalString("snapshotId") else { return }
        let value = try snapshot(handle, id)
        if let source = value.scope.windowID, source != windowID {
            throw NativeFailure(code: "STALE_SNAPSHOT", message: "Snapshot belongs to window \(source); read getAccessibilityTree on window \(windowID)")
        }
    }
    private func observedCoordinateWindow(_ handle: String, _ identity: ProcessIdentity, _ windowID: UInt32, budget: inout AXChildRecoveryBudget,
                                          forClick: Bool = false) throws -> (window: WindowInfo, element: AXUIElement?) {
        let target = try ax().coordinateWindow(identity, windowID, budget: &budget, forClick: forClick)
        try WindowGeometry.validateObservedSize(observed: observedWindowBounds[handle]?[windowID], current: target.window.bounds)
        return target
    }
    static var actionResult: JSONValue { .object(["dispatched": .bool(true)]) }
    /// Select the element's default action; Press takes precedence over Pick.
    static func defaultAction(_ advertised: [String]) -> String? {
        advertised.contains("AXPress") ? "AXPress" : advertised.contains("AXPick") ? "AXPick" : nil
    }

    // Only observation failures allow a fresh read. Input failures can follow
    // partial effects and keep their original classification.
    static func observationFailure(_ failure: NativeFailure) -> NativeFailure {
        guard failure.accessibilityError == AXError.invalidUIElement.rawValue
                || failure.accessibilityError == AXError.cannotComplete.rawValue else { return failure }
        return NativeFailure(code: "AX_OBSERVATION_UNAVAILABLE",
                             message: "Accessibility observation failed: \(failure.message). Read fresh state or use a screenshot; do not repeat input automatically",
                             accessibilityError: failure.accessibilityError, attribute: failure.attribute)
    }

    func execute(_ method: String, deadline: ContinuousClock.Instant, params: RequestParameters, catalog: ApplicationCatalogSnapshot, installed: InstalledApplication? = nil,
                 trace: ScreenshotTrace? = nil, keyboardActivity: KeyboardActivity? = nil,
                 pointerDown: (@MainActor @Sendable () -> Void)? = nil) async throws -> DriverOutcome {
        try cancellation.check()
        guard !closed else { throw NativeFailure(code: "NATIVE_CLOSED", message: "Helper is closing") }
        if method == "getActionSchema" {
            return .result(try ActionSchema.parameter(action: params.string("action")))
        }
        var recovery = AXChildRecoveryBudget(maxElements: NativeProtocol.elementRange.upperBound, timeout: axTimeout)
        func prepareKey(_ recipient: Int32) -> (() -> Void)? {
            guard let keyboardActivity, let handle = params.values["appHandle"]?.string else { return nil }
            let pid = params.values["useSystemInput"] == .bool(true) ? NativePlatform.frontPID() : recipient
            guard let pid, let process = try? NativePlatform.identity(pid),
                  pid == recipient || keyboardActivity.watchedProcesses.contains(process),
                  let target = keyboardTarget(process) else { return nil }
            return { keyboardActivity.report(target, pid == recipient ? handle : nil, nil) }
        }
        if method == "sendKeyEvent", try params.string("direction") == "up" {
            let handle = try params.string("appHandle")
            let dispatched = try inputs().0.keyUp(params.string("key"), app: handle, useSystemInput: params.optionalBoolean("useSystemInput") ?? false, preparePost: prepareKey) {
                try NativePlatform.requireUnlocked(observeSession())
                try NativePlatform.requireAccessibility()
                return try ax().keyboardRecipient(validateIdentity(handle), catalog: catalog, budget: &recovery)
            }
            return .result(.object(["dispatched": .bool(dispatched)]))
        }
        let locked = observeSession()
        if method == "getCapabilities" {
            return .result(.object(["permissions": .object([
                "accessibility": .bool(AXIsProcessTrusted()), "screenRecording": .bool(CGPreflightScreenCaptureAccess())]),
                "sessionLocked": locked.map(JSONValue.bool) ?? .null]))
        }
        if method == "listApps" {
            // listApps enumerates running applications only, so each entry reports its running state.
            return .result(.array(catalog.selectableApplications.map { app in
                var value = app.json.object ?? [:]
                value["isRunning"] = .bool(true)
                value["identity"] = app.identity.map(JSONValue.string) ?? .null
                return .object(value)
            }))
        }
        try NativePlatform.requireUnlocked(locked)
        if method == "getApp" {
            let selector = try params.string("selector")
            let candidates = catalog.selectableApplications
            let matches = installed.map { candidates.filter($0.matchesProcess) } ?? candidates.filter { $0.matches(selector) }
            if matches.isEmpty, let installed {
                let authorization = try ApplicationAuthorization.describeInstalled(installed)
                let previous = targets.filter { if case .pending(let app, _) = $0.value { return app.path == installed.path }; return false }
                if let same = previous.first(where: { if case .pending(_, let value) = $0.value { return value == authorization }; return false }) {
                    return .result(pendingApplication(installed, handle: same.key, authorization: authorization))
                }
                for (handle, _) in previous { forget(handle) }
                let handle = try identifier("app")
                targets[handle] = .pending(installed, authorization)
                return .result(pendingApplication(installed, handle: handle, authorization: authorization))
            }
            guard !matches.isEmpty else { throw NativeFailure(code: "APP_UNAVAILABLE", message: "No running or installed application matches selector") }
            guard matches.count == 1, let app = matches.first else { throw Self.ambiguousApplication }
            let identity = try NativePlatform.identity(app.pid)
            let authorization = try ApplicationAuthorization.describe(identity, name: app.name ?? selector, expectedExecutablePath: app.executablePath)
            let handle = try acquire(identity, authorization: authorization)
            var response = app.json.object ?? [:]
            response["running"] = .bool(true)
            response["appHandle"] = .string(handle)
            response["authorization"] = authorization
            return .result(.object(response))
        }
        let handle = try params.string("appHandle")
        if method == "launchApp" {
            guard let target = targets[handle] else {
                throw NativeFailure(code: "STALE_APP", message: "Application selection expired; call getApp again")
            }
            switch target {
            case .pending(let app, let authorization):
                guard try ApplicationAuthorization.describeInstalled(app) == authorization else {
                    forget(handle)
                    throw NativeFailure(code: "STALE_APP", message: "Application executable changed before launch; select it again")
                }
                guard catalog.selectableApplications.filter(app.matchesProcess).count <= 1 else {
                    forget(handle)
                    throw Self.ambiguousApplication
                }
                return .launch(ApplicationLaunch(handle: handle, application: app, authorization: authorization, source: nil))
            case .running(let identity, let authorization):
                do { try NativePlatform.verify(identity) }
                catch { forget(handle); throw error }
                guard let process = catalog.application(identity.pid) else {
                    throw NativeFailure(code: "APP_UNAVAILABLE", message: "Application is no longer running; select the application again")
                }
                let application = try ApplicationDiscovery.installedApplication(for: process)
                try ApplicationAuthorization.requireLaunchSelection(authorization, application: application)
                return .launch(ApplicationLaunch(handle: handle, application: application, authorization: authorization, source: identity))
            }
        }
        let identity = try validateIdentity(handle)
        if method == "listWindows" {
            let windows = NativePlatform.applicationWindows(identity.pid)
            // Remove closed window scopes using the current WindowServer identity set.
            let ids = Set(windows.map(\.windowID))
            snapshots = snapshots.filter { key, _ in key.appHandle != handle || (key.windowID.map { ids.contains($0) } ?? true) }
            observedWindowBounds[handle] = observedWindowBounds[handle]?.filter { ids.contains($0.key) }
            return .result(.array(windows.map(\.json)))
        }
        var previousTree: AXTreeBaseline?
        if method == "getState" {
            let windowID = try params.optionalWindowID()
            let scope = SnapshotScope(appHandle: handle, windowID: windowID)
            previousTree = snapshots[scope]?.tree
            discardSnapshot(scope)
        }
        if method != "screenshot" { try NativePlatform.requireAccessibility() }
        switch method {
        case "show":
            let shelf = try await StageManagerShelf.current()
            let result = try await showWindow(params.optionalWindowID(), owner: identity, access: ax(), cancellation: cancellation,
                                              deadline: deadline, sessionState: sessionState, shelf: shelf)
            _ = try validateIdentity(handle)
            try NativePlatform.requireUnlocked(observeSession())
            return .result(result)
        case "activate":
            return .foreground(ForegroundPlan(appHandle: handle, identity: identity))
        case "getState":
            let window = try params.optionalWindowID()
            if let window { _ = try NativePlatform.ownedWindow(identity.pid, window) }
            let options = try AXTreeReadOptions(params)
            let showDiff = try params.optionalBoolean("showDiff") ?? false
            let numbered = showDiff || previousTree != nil
            var projection: AXProjection
            do {
                projection = try ax().project(identity: identity, windowID: window,
                    maxElements: options.maxElements, maxDepth: options.maxDepth,
                    includeMenus: options.includeMenus, details: options.details, numbered: numbered)
            } catch let failure as NativeFailure {
                throw Self.observationFailure(failure)
            }
            if let window, projection.frame == .noWindowRoot,
               WindowSpaces().memberships(windowIDs: [window])[window]?.onCurrentSpace == false {
                throw NativeFailure(code: "WINDOW_ON_OTHER_SPACE", message: "Accessibility does not expose window \(window) on another Space. Inspect its getScreenshot() and verify the effect of each coordinate input, or ask the user to switch to its Space.")
            }
            _ = try validateIdentity(handle)
            try NativePlatform.requireUnlocked(observeSession())
            try NativePlatform.requireAccessibility()
            if let window { _ = try NativePlatform.ownedWindow(identity.pid, window) }
            try cancellation.check()
            let observedWindows = NativePlatform.applicationWindows(identity.pid)
            let id = try identifier("snapshot")
            let scope = SnapshotScope(appHandle: handle, windowID: window)
            let tree = numbered ? try AXTreeBaseline.observe(&projection, options: options, previous: showDiff ? previousTree : nil,
                windowTitle: window.flatMap { id in observedWindows.first { $0.windowID == id }?.title }, checkCancellation: { try self.cancellation.check() }) : nil
            try cancellation.check()
            snapshots[scope] = NativeSnapshot(id: id, scope: scope, elements: projection.indexed, tree: tree)
            for observed in observedWindows where window == nil || observed.windowID == window {
                observedWindowBounds[handle, default: [:]][observed.windowID] = observed.bounds
            }
            var state: [String: JSONValue] = ["appHandle": .string(handle),
                "windowId": window.map { .string(String($0)) } ?? .null,
                "focusedWindowId": projection.focusedWindowID.map { .string(String($0)) } ?? .null,
                "snapshotId": .string(id), "tree": .string(projection.tree), "elements": .array(projection.elements),
                "windows": .array(observedWindows.map(\.json)), "truncated": .bool(projection.truncated)]
            if projection.hasUnreadableElements { state["hasUnreadableElements"] = .bool(true) }
            return .result(.object(state))
        case "screenshot":
            trace?.mark("screen-permission.begin")
            try NativePlatform.requireScreenRecording()
            trace?.mark("screen-permission.end")
            trace?.mark("geometry.before.begin")
            let window = try ax().coordinateWindow(identity, params.windowID(), budget: &recovery, trace: trace).window
            trace?.mark("geometry.before.end")
            return .capture(CaptureTarget(appHandle: handle, process: identity, window: window, recovery: recovery))
        case "listActions":
            return .result(.array(try ax().listActions(element(handle, params)).map { .string($0) }))
        case "paste":
            return .paste(PastePlan(handle: handle, text: try params.string("text"), format: try params.optionalString("format") ?? "text",
                                   maxBytes: try params.integer("maxClipboardBytes", in: 1024...Int.max),
                                   readTimeout: .milliseconds(try params.integer("pasteReadTimeoutMs", in: 1...2147483647)),
                                   maxElements: try params.integer("maxElements", in: NativeProtocol.elementRange), maxDepth: try params.integer("maxDepth", in: NativeProtocol.depthRange)))
        case "sendKeyEvent":
            let system = try params.optionalBoolean("useSystemInput") ?? false
            try inputs().0.keyDown(params.string("key"), app: handle, useSystemInput: system, preparePost: prepareKey) {
                if system { return identity }
                return try ax().keyboardRecipient(identity, catalog: catalog, budget: &recovery)
            }
        case "typeText", "pressKey":
            let system = try method == "pressKey" && (params.optionalBoolean("useSystemInput") ?? false)
            let recipient = system ? identity : try ax().keyboardRecipient(identity, catalog: catalog, budget: &recovery)
            try NativePlatform.verify(recipient)
            if method == "typeText" {
                let text = try params.string("text")
                let changes = keyboardActivity != nil && !text.isEmpty ? TextFocusChanges(pid: recipient.pid) : nil
                defer { changes?.close() }
                var activity = TextWindowActivity()
                try inputs().0.typeText(text, to: recipient.pid) { last in
                    guard let keyboardActivity else { return }
                    activity.post(last: last, duration: keyboardActivity.duration, changed: changes.map { observer in observer.takeChange },
                                  resolve: { self.keyboardTarget(recipient) }, report: { use in keyboardActivity.report(use.target, handle, use) })
                }
            } else {
                try inputs().0.pressKey(params.string("key"), modifiers: params.modifiers(), to: recipient.pid, useSystemInput: system,
                                        willPost: { prepareKey($0)?() })
            }
        case "setValue": try ax().setAttribute(element(handle, params), "AXValue", params.values["value"])
        case "performAction":
            try ax().performAction(element(handle, params), action: params.string("action"), argument: params.values["argument"])
        case "invoke":
            let target = try element(handle, params)
            let advertised = try ax().actions(target, requireKnown: true)
            guard let action = Self.defaultAction(advertised) else {
                return .result(.object(["dispatched": .bool(false)]))
            }
            try ax().perform(target, action)
            return .result(Self.actionResult)
        case "selectText":
            try ax().selectText(element(handle, params), text: params.string("text"), prefix: params.optionalString("prefix"),
                                suffix: params.optionalString("suffix"), mode: params.optionalString("selectionType") ?? "text")
        case "toggleMouse":
            let id = try params.windowID()
            _ = try NativePlatform.ownedWindow(identity.pid, id)
            guard NativePlatform.frontPID() == identity.pid else {
                throw NativeFailure(code: "FOREGROUND_REQUIRED", message: "Pressing a mouse button requires the selected application in front. "
                    + WindowPointerInput.foregroundAdvice(windowID: id, appInFront: false,
                                                          onCurrentSpace: WindowPointerInput.currentSpaceMembership(id)))
            }
            let window = try ax().coordinateWindow(identity, id, budget: &recovery).window
            let route = WindowRoute(owner: identity, windowID: id, bounds: window.bounds)
            if try params.optionalBoolean("useSystemInput") == true {
                return .systemButtonDown(route, try WindowPointerInput.button(params.string("mouseButton")))
            }
            try await inputs().1.mouseDown(owner: .init(connection: connectionID, app: handle),
                                          in: route, button: params.string("mouseButton"))
        case "click", "mouseMove":
            let useSystemInput = try params.optionalBoolean("useSystemInput") ?? false
            let holdMs = params.contains("holdMs") ? try params.integer("holdMs", in: 0...maxClickHoldMs) : nil
            let button = try params.optionalString("mouseButton") ?? "left"
            let count = params.contains("clickCount") ? try params.integer("clickCount", in: 1...2) : 1
            guard button == "left" || (["right", "middle"].contains(button) && count == 1) else { throw RequestParameters.invalid("Unsupported mouse button or click count") }
            let modifiers = try params.modifiers()
            let window: WindowInfo
            let point: WindowPoint
            var elementWindow: AXUIElement?
            if params.contains("elementId") {
                guard !params.contains("x"), !params.contains("y") else { throw RequestParameters.invalid("Element and coordinate targets cannot be combined") }
                let requestedWindow = try params.optionalWindowID()
                if let requestedWindow { try coordinateSnapshot(handle, params, requestedWindow) }
                let selected = try element(handle, params)
                let enclosing = try ax().enclosingWindow(selected)
                if let requestedWindow, enclosing.id != requestedWindow {
                    throw NativeFailure(code: "STALE_SNAPSHOT", message: "Element belongs to window \(enclosing.id); select that window and read its tree")
                }
                if method == "mouseMove" {
                    _ = try NativePlatform.ownedWindow(identity.pid, enclosing.id)
                    if !useSystemInput { return try moveUsingAX(selected, windowID: enclosing.id, handle: handle) }
                } else {
                    try ax().requireEnabled(selected)
                }
                elementWindow = enclosing.element
                guard let bounds = try ax().bounds(selected), bounds.width > 0, bounds.height > 0 else { throw NativeFailure(code: "NATIVE_ERROR", message: "Element has no pointer bounds") }
                window = try WindowGeometry.resolve(owner: identity, windowID: enclosing.id) { try ax().bounds(enclosing.element) }
                point = WindowPoint(x: bounds.x + bounds.width / 2 - window.bounds.x, y: bounds.y + bounds.height / 2 - window.bounds.y)
            } else {
                let id = try params.windowID()
                try coordinateSnapshot(handle, params, id)
                (window, elementWindow) = try observedCoordinateWindow(handle, identity, id, budget: &recovery, forClick: method == "click")
                point = try params.point()
            }
            let route = WindowRoute(owner: identity, windowID: window.windowID, bounds: window.bounds)
            if method == "mouseMove" {
                try WindowPointerInput.validate(point, in: route)
                if !useSystemInput {
                    let hit = try await ax().hoverElement(at: point, in: route, deadline: deadline)
                    return try moveUsingAX(hit, windowID: window.windowID, handle: handle)
                }
                return .mouseMove(route, point)
            }
            var clickRoute = route
            if let node = elementWindow,
               let panel = try ax().filePanelRecipient(node, owner: identity, catalog: catalog, budget: &recovery) {
                let serviceWindow = try NativePlatform.ownedWindow(panel.process.pid, panel.windowID)
                guard serviceWindow.bounds == window.bounds else {
                    throw NativeFailure(code: "WINDOW_CHANGED", message: "File panel and its input window have different frames; read fresh window state")
                }
                try NativePlatform.verify(identity)
                try NativePlatform.verify(panel.process)
                clickRoute = WindowRoute(owner: panel.process, windowID: panel.windowID, bounds: serviceWindow.bounds)
            }
            try await inputs().1.click(in: clickRoute, at: point, button: button, count: count, modifiers: modifiers, holdMs: holdMs, useSystemInput: useSystemInput, pointerDown: pointerDown)
        case "scroll", "drag":
            let id = try params.windowID()
            try coordinateSnapshot(handle, params, id)
            let window = try observedCoordinateWindow(handle, identity, id, budget: &recovery).window
            let route = WindowRoute(owner: identity, windowID: id, bounds: window.bounds)
            if method == "scroll" {
                let dx = params.contains("deltaLinesX") ? try params.integer("deltaLinesX", in: -10...10) : 0
                let dy = params.contains("deltaLinesY") ? try params.integer("deltaLinesY", in: -10...10) : 0
                try inputs().1.scroll(in: route, at: params.point(), deltaLinesX: Int32(dx), deltaLinesY: Int32(dy))
            } else {
                try await inputs().1.drag(in: route, from: params.point("fromX", "fromY"), to: params.point("toX", "toY"),
                    durationMs: params.integer("durationMs", in: 1...5000), steps: params.integer("steps", in: 1...240),
                    button: params.optionalString("mouseButton") ?? "left", modifiers: params.modifiers(),
                    useSystemInput: params.optionalBoolean("useSystemInput") ?? false, pointerDown: pointerDown)
            }
        default: throw NativeFailure(code: "UNSUPPORTED", message: method)
        }
        return .result(Self.actionResult)
    }

    private func keyboardTarget(_ process: ProcessIdentity) -> ActivityTarget? {
        guard let id = try? keyFocus.focusedWindowID(process.pid),
              ExternalInputMonitor.windowOwner(id) == process.pid else { return nil }
        return ActivityTarget(process: process, windowID: id)
    }

    func performPaste(_ plan: PastePlan, observeWindow: Bool, beforeDispatch: @MainActor @Sendable () throws -> Void) async throws -> ActivityTarget? {
        let identity = try validateIdentity(plan.handle)
        let command = try ax().pasteCommand(identity.pid, maxElements: plan.maxElements, maxDepth: plan.maxDepth)
        try await beforeDispatch()
        try cancellation.check()
        _ = try validateIdentity(plan.handle)
        try NativePlatform.requireUnlocked(observeSession())
        let target = observeWindow ? keyboardTarget(identity) : nil
        try ax().perform(command, "AXPress")
        return target
    }

    private static let ambiguousApplication = NativeFailure(code: "AMBIGUOUS_APP", message: "Select an exact PID from listApps")

    private func pendingApplication(_ app: InstalledApplication, handle: String, authorization: JSONValue) -> JSONValue {
        var value: [String: JSONValue] = ["appHandle": .string(handle), "running": .bool(false), "name": .string(app.name), "authorization": authorization]
        if let bundleID = app.bundleID { value["bundleId"] = .string(bundleID) }
        return .object(value)
    }
    func finishLaunch(_ plan: ApplicationLaunch, pid: Int32, catalog: ApplicationCatalogSnapshot) throws -> JSONValue {
        if let source = plan.source {
            try cancellation.check()
            guard try validateIdentity(plan.handle) == source else {
                throw NativeFailure(code: "STALE_APP", message: "Application process changed during launch; select the application again")
            }
            guard pid > 0 else { throw NativeFailure(code: "APP_UNAVAILABLE", message: "Application exited during launch") }
            return Self.actionResult
        }
        do {
            try cancellation.check()
            guard case .pending(let app, let original)? = targets[plan.handle], app == plan.application, original == plan.authorization,
                  try ApplicationAuthorization.describeInstalled(app) == original else {
                throw NativeFailure(code: "STALE_APP", message: "Application selection changed during launch")
            }
            guard !catalog.selectableApplications.contains(where: { $0.pid != pid && app.matchesProcess($0) }) else {
                throw Self.ambiguousApplication
            }
            let identity = try NativePlatform.identity(pid)
            let actual = try ApplicationAuthorization.describe(identity, name: app.name, expectedExecutablePath: app.executablePath)
            if actual["id"] != original["id"] {
                throw NativeFailure(code: "STALE_APP", message: "Launched application does not match the approved application identity")
            }
            guard try acquire(identity, authorization: actual, pendingHandle: plan.handle) == plan.handle else {
                throw NativeFailure(code: "STALE_APP", message: "This connection already has a handle for this process. Use the existing handle or retrieve it with getApp")
            }
            var value: [String: JSONValue] = ["appHandle": .string(plan.handle), "running": .bool(true), "name": .string(app.name)]
            if let bundleID = app.bundleID { value["bundleId"] = .string(bundleID) }
            return .object(value)
        } catch {
            forget(plan.handle)
            throw error
        }
    }

    func foregroundObservation(_ plan: ForegroundPlan) throws -> ForegroundObservation {
        _ = try validateIdentity(plan.appHandle)
        try NativePlatform.requireUnlocked(observeSession())
        let top = NativePlatform.windows().first { $0.isOnScreen }
        return ForegroundObservation(frontPID: NativePlatform.frontPID(), focusedWindowID: try ax().focusedWindowID(plan.identity.pid),
                                     frontWindowID: top?.windowID, frontWindowPID: top?.pid)
    }
    func finishCapture(_ target: CaptureTarget, image: CapturedPNG, trace: ScreenshotTrace? = nil) throws -> JSONValue {
        trace?.mark("postflight.begin")
        try cancellation.check()
        let identity = try validateIdentity(target.appHandle)
        guard identity == target.process else { throw NativeFailure(code: "STALE_APP", message: "Capture process identity changed") }
        try NativePlatform.requireUnlocked(observeSession())
        try NativePlatform.requireScreenRecording()
        trace?.mark("geometry.after.begin")
        var recovery = target.recovery
        let after = try ax().coordinateWindow(identity, target.window.windowID, budget: &recovery, trace: trace).window
        trace?.mark("geometry.after.end")
        guard after.bounds == target.window.bounds else { throw NativeFailure(code: "WINDOW_CHANGED", message: "Window moved or resized during capture; observe again") }
        observedWindowBounds[target.appHandle, default: [:]][after.windowID] = after.bounds
        trace?.mark("base64.begin")
        let encoded = image.bytes.base64EncodedString()
        trace?.mark("base64.end")
        trace?.mark("postflight.end")
        return .object(["mimeType": .string("image/png"), "data": .string(encoded),
            "pixelWidth": .number(Double(image.width)), "pixelHeight": .number(Double(image.height)), "bounds": after.bounds.json,
            "coordinateSpace": .string("window-points"), "windowId": .string(String(after.windowID))])
    }
    static func mouseMoveResult(route: String, pointerMoved: Bool) -> JSONValue {
        .object(["dispatched": .bool(true), "hoverRoute": .string(route), "systemPointerMoved": .bool(pointerMoved)])
    }
    func shutdown() {
        closed = true; snapshots.removeAll(); observedWindowBounds.removeAll(); targets.removeAll(); hovers.removeAll()
        access = nil; keyboard = nil; pointer = nil
    }
}
