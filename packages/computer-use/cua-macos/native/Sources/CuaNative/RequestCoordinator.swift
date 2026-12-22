// Each connection retains one request through reply delivery; desktop work uses the shared scheduler.
import Foundation
import AppKit
import Dispatch
import Darwin

/// A client may cancel after the worker publishes a snapshot, even while the success reply is in flight.
struct AXReadDelivery {
    let id: String
    let scope: SnapshotScope
    let control: NativeRequestControl
    var refused = false

    init?(_ request: NativeRequest?, control: NativeRequestControl) {
        guard let request, request.method == "getState", let params = try? RequestParameters(request),
              let app = try? params.string("appHandle") else { return nil }
        id = request.id
        scope = SnapshotScope(appHandle: app, windowID: try? params.optionalWindowID())
        self.control = control
    }

    var scopeToDiscard: SnapshotScope? { refused || control.failure != nil ? scope : nil }
}

@MainActor final class RequestCoordinator {
    private let configuration: HelperConfiguration
    private let cancellation: CancellationLatch
    private let worker: AXWorker
    private let capture: WindowCapture
    private let permissions: SystemPermissions
    private let connectionID: UUID
    private let activity: RecentActivity
    private let desktopInput: DesktopInputActivity
    private let clipboard = ClipboardPaste()
    private let input: JSONLInput
    private let writer: JSONLWriter
    private let channel: SharedSocket
    private let scheduler: RequestScheduler
    private let onClose: @MainActor @Sendable () -> Void
    private let onFatal: @Sendable (NativeFailure, Double) -> Void
    private var deadline: NativeDeadline?
    private var active: UUID?
    private var operation: Task<Void, Never>?
    private var companion: CompanionLaunch?
    private let operationPrepare = OperationPrepare()
    private var stopping = false
    private var requestControl: NativeRequestControl?
    private var lastRead: AXReadDelivery?
    private var activeRequestID: String?
    private var replying = false
    private var nextFrame: Data?
    private var nextCancelled = false

    init(configuration: HelperConfiguration, capture: WindowCapture, channel: SharedSocket,
         cancellation: CancellationLatch, scheduler: RequestScheduler, writer: JSONLWriter, permissions: SystemPermissions, connectionID: UUID,
         activity: RecentActivity,
         onClose: @escaping @MainActor @Sendable () -> Void,
         onFatal: @escaping @Sendable (NativeFailure, Double) -> Void) {
        self.configuration = configuration
        self.capture = capture
        self.permissions = permissions
        self.connectionID = connectionID
        let systemEvents = scheduler.heldInputs.systemEvents
        let simulation = configuration.simulateUserInput ? systemEvents : nil
        self.desktopInput = DesktopInputActivity(configuration: configuration, sample: { scope in
            systemEvents.idleTime(scope, excluding: connectionID)
        })
        self.activity = activity
        activity.connect(connectionID, durationMs: configuration.recentActivityWindowMs ?? 0,
                         readKey: configuration.activityReadKey, simulation: simulation)
        self.cancellation = cancellation
        self.channel = channel
        self.scheduler = scheduler
        self.onClose = onClose
        self.onFatal = onFatal
        worker = AXWorker(cancellation: cancellation, axTimeout: configuration.axTimeoutSeconds,
                          textEventInterval: configuration.textEventIntervalSeconds, maxClickHoldMs: configuration.maxClickHoldMs,
                          heldInputs: scheduler.heldInputs, connectionID: connectionID,
                          simulatedActivity: configuration.simulateUserInput ? activity : nil)
        input = JSONLInput(limit: configuration.maxRequestBytes, cancellation: cancellation, channel: channel)
        self.writer = writer
    }
    func start() {
        let latch = cancellation
        input.start(onFrame: { [weak self] frame in
            DispatchQueue.main.async { self?.receive(frame) }
        }, onEOF: { [weak self] in
            latch.cancel()
            DispatchQueue.main.async { self?.shutdown() }
        }, onFailure: { [weak self] failure in
            latch.cancel()
            DispatchQueue.main.async { self?.transportFailed(failure) }
        })
    }
    private func receive(_ data: Data) {
        guard !stopping else { return }
        if let control = try? JSONDecoder().decode(JSONValue.self, from: data).object,
           Set(control.keys) == ["type", "id"], let type = control["type"]?.string, ["cancel", "dispatch"].contains(type),
           let id = control["id"]?.string {
            if type == "dispatch" {
                if id == activeRequestID { operationPrepare.dispatch() }
                return
            }
            if lastRead?.id == id { lastRead?.refused = true }
            if id == activeRequestID { cancelRequest(NativeFailure(code: "NATIVE_CANCELLED", message: "Native operation cancelled")) }
            if let nextFrame, (try? NativeRequest(data: nextFrame).id) == id { nextCancelled = true }
            return
        }
        if active != nil, replying, nextFrame == nil { nextFrame = data; return }
        guard active == nil else { transportFailed(NativeFailure(code: "NATIVE_PROTOCOL", message: "Concurrent helper request admission")); return }
        let token = UUID()
        active = token
        let parsed = try? NativeRequest(data: data)
        activeRequestID = parsed?.id
        let control = NativeRequestControl()
        let discard = lastRead?.scopeToDiscard
        lastRead = AXReadDelivery(parsed, control: control)
        requestControl = control
        let trace: ScreenshotTrace?
        if let parsed, parsed.method == "screenshot" {
            let writer = self.writer
            trace = ScreenshotTrace(requestID: parsed.id, report: { writer.interim($0) })
            trace?.mark("helper.received")
        } else { trace = nil }
        let seconds = parsed?.method == "screenshot"
            ? min(configuration.timeoutSeconds, configuration.screenshotTimeoutSeconds) : configuration.timeoutSeconds
        let grace = configuration.shutdownGraceSeconds
        let axTimeout = Double(configuration.axTimeoutSeconds)
        let onFatal = self.onFatal
        let channel = self.channel
        let requestDeadline = ContinuousClock.now + .seconds(seconds)
        deadline = NativeDeadline(seconds: seconds) {
            trace?.mark("helper.deadline", errorCode: "NATIVE_TIMEOUT")
            control.cancel(NativeFailure(code: "NATIVE_TIMEOUT", message: "Native operation exceeded its deadline"), grace: grace, axTimeout: axTimeout,
                unresponsive: {
                    onFatal(NativeFailure(code: "NATIVE_UNRESPONSIVE", message: "Native operation did not stop after cancellation"), grace)
                }, blockedReply: { channel.shutdown() })
        }
        operation = Task { [weak self] in
            guard let self else { return }
            defer { control.finish() }
            if let discard { await self.worker.discardSnapshot(discard) }
            var requestID: JSONValue = .null
            let response: JSONValue
            do {
                let request = try NativeRequest(data: data)
                requestID = .string(request.id)
                let params = try RequestParameters(request)
                if request.method == "screenshot" { try self.capture.requireAvailable() }
                let result: JSONValue
                if request.method == "takeWindowActivity" {
                    let key = try params.optionalString("readKey")
                    if let key, UUID(uuidString: key) == nil { throw RequestParameters.invalid("Invalid window activity read key") }
                    result = .array(activity.take(owner: connectionID, readKey: key.flatMap(UUID.init(uuidString:))))
                } else if request.method == "startCompanion" {
                    // Starting a child touches no desktop state, so it does not wait for another client's operation.
                    let params = try RequestParameters(request)
                    guard companion == nil else { throw RequestParameters.invalid("This connection already started its companion") }
                    let child = try CompanionLaunch.start(kind: params.string("kind"), socket: params.string("socket"))
                    companion = child
                    do { try await child.waitUntilReady() }
                    catch {
                        await child.stop()
                        throw error
                    }
                    result = .object(["ready": .bool(true)])
                } else {
                    let protection = DesktopInputActivity.protection(request.method, params: params)
                    let turn = DesktopTurn(scheduler)
                    let admit: @MainActor () async throws -> Void = {
                        try await self.desktopInput.admit(turn, method: request.method, protection: protection, cancellation: self.cancellation)
                    }
                    try await admit()
                    defer { turn.leave() }
                    control.startOperation()
                    // The wait for the client's answer to a prepare frame runs without the desktop slot, so that other
                    // connections' requests proceed. The request then passes the same admission again: other requests
                    // and the user may have acted during the wait.
                    result = try await self.execute(request, params: params, deadline: requestDeadline, trace: trace) { wait in
                        turn.leave()
                        await wait()
                        try await admit()
                    }
                }
                if let failure = control.failure { throw failure }
                response = .object(["id": requestID, "result": result])
            } catch let error as NativeFailure {
                let failure = control.failure ?? error
                trace?.mark("helper.failed", errorCode: failure.code)
                response = .object(["id": requestID, "error": .object(["code": .string(failure.code), "message": .string(failure.message)])])
            } catch {
                let failure = control.failure ?? NativeFailure(code: requestID == .null ? "INVALID_REQUEST" : "NATIVE_ERROR", message: error.localizedDescription)
                trace?.mark("helper.failed", errorCode: failure.code)
                response = .object(["id": requestID, "error": .object([
                    "code": .string(failure.code), "message": .string(failure.message)])])
            }
            if response["error"] != .null { self.lastRead?.refused = true }
            control.finishOperation()
            guard !self.stopping, self.active == token else { return }
            self.replying = true
            do { try await self.writer.write(response, trace: trace) }
            catch let failure as NativeFailure {
                if failure.code == "NATIVE_RESPONSE_LIMIT" {
                    // The bounded writer rejects before emitting any bytes, so one small
                    // error frame can identify the limit before this helper is invalidated.
                    try? await self.writer.write(.object(["id": requestID, "error": .object([
                        "code": .string(failure.code), "message": .string(failure.message),
                    ])]))
                }
                self.transportFailed(failure)
                return
            }
            catch { self.transportFailed(NativeFailure(code: "NATIVE_IO", message: error.localizedDescription)); return }
            guard !self.stopping, self.active == token else { return }
            self.deadline?.cancel()
            self.deadline = nil
            self.active = nil
            self.activeRequestID = nil
            self.requestControl = nil
            self.operation = nil
            self.replying = false
            if let next = self.nextFrame {
                self.nextFrame = nil
                let cancelled = self.nextCancelled
                self.nextCancelled = false
                self.receive(next)
                if cancelled { self.cancelRequest(NativeFailure(code: "NATIVE_CANCELLED", message: "Native operation cancelled")) }
            }
        }
        if let operation { control.attach(operation) }
    }

    /// Tells the client that the active request is about to act. Given an instant, waits through `outside` for the
    /// client's answer until then.
    private func sendPrepare(_ target: PointerTarget?, until latest: ContinuousClock.Instant?,
                             outside: OperationPrepare.Outside) async throws {
        guard let id = activeRequestID else { return }
        let writer = self.writer
        let frame = OperationPrepare.frame(requestID: id, target: target, wait: latest != nil)
        guard let latest else { writer.interim(frame); return }
        let operationPrepare = self.operationPrepare
        try await outside { await operationPrepare.wait(until: latest) { writer.interim(frame) } }
    }

    private func cancelRequest(_ failure: NativeFailure) {
        let grace = configuration.shutdownGraceSeconds
        let onFatal = self.onFatal
        let channel = self.channel
        requestControl?.cancel(failure, grace: grace, axTimeout: Double(configuration.axTimeoutSeconds), unresponsive: {
            onFatal(NativeFailure(code: "NATIVE_UNRESPONSIVE", message: "Native operation did not stop after cancellation"), grace)
        }, blockedReply: { channel.shutdown() })
    }
    private func execute(_ request: NativeRequest, params: RequestParameters, deadline: ContinuousClock.Instant, trace: ScreenshotTrace?,
                         outside: @escaping OperationPrepare.Outside) async throws -> JSONValue {
        try cancellation.check()
        if request.method == "getHeldInputs" {
            return try scheduler.heldInputs.held(connection: connectionID)
        }
        if request.method == "releaseHeldInputs" {
            return .array(try activity.release(scheduler.heldInputs, owner: connectionID))
        }
        if request.method == "screenshot" { try capture.requireAvailable() }
        // A dispatched action can invalidate the snapshot that identifies its window.
        let track = configuration.recentActivityWindowMs != nil || activity.hasInterests
        let trackAction = track || configuration.simulateUserInput
        let target = trackAction && !params.usesAppKeyboard && params.contains("appHandle") ? await worker.activityTarget(params) : nil
        let keyboardActivity: KeyboardActivity?
        if track && params.usesAppKeyboard {
            let systemRelease = request.method == "sendKeyEvent" && params.values["direction"] == .string("up")
                && params.values["useSystemInput"] == .bool(true)
            let duration = configuration.recentActivityWindowMs.map { UInt64($0) * 1_000_000 } ?? UInt64.max
            keyboardActivity = KeyboardActivity(watchedProcesses: systemRelease ? activity.watchedProcesses : [],
                                                duration: duration) { [activity, connectionID] target, handle, typing in
                DispatchQueue.main.async { activity.dispatched(target, handle: handle, owner: connectionID, typing: typing) }
            }
        } else { keyboardActivity = nil }
        if let target, request.method == "getState" || request.method == "screenshot" {
            return try await activity.withObservation(target, handle: params.string("appHandle"), owner: connectionID) {
                try await self.dispatch(request, params: params, deadline: deadline, trace: trace, keyboardActivity: nil, outside: outside)
            }
        }
        let didDispatch = target.map { activity.beginAction($0, owner: connectionID) }
        let result = try await dispatch(request, params: params, deadline: deadline, trace: trace, keyboardActivity: keyboardActivity,
                                        pointerDown: didDispatch, outside: outside)
        if result["dispatched"] == .bool(true), !params.usesAppKeyboard {
            // App-level show and activate may identify the affected window only in the reply.
            var affected = target
            if affected == nil, configuration.simulateUserInput, let id = result["windowId"].string.flatMap(UInt32.init) {
                affected = await worker.activityTarget(params, reportedWindow: id)
            }
            if let affected {
                let confirm = didDispatch ?? activity.beginAction(affected, owner: connectionID)
                confirm()
                activity.arm(affected, handle: try params.string("appHandle"), owner: connectionID)
            } else {
                activity.simulatedAction(owner: connectionID)
            }
        }
        return result
    }
    private func dispatch(_ request: NativeRequest, params: RequestParameters, deadline: ContinuousClock.Instant, trace: ScreenshotTrace?, keyboardActivity: KeyboardActivity?, pointerDown: (@MainActor @Sendable () -> Void)? = nil,
                          outside: @escaping OperationPrepare.Outside) async throws -> JSONValue {
        let requiresCatalog = ["getApp", "launchApp", "listApps", "findApps", "typeText", "pressKey", "sendKeyEvent", "click"].contains(request.method)
        let catalog = requiresCatalog ? ApplicationCatalog.snapshot() : ApplicationCatalogSnapshot(applications: [], frontPID: nil)
        let result: JSONValue
        var send: OperationPrepare.Send?
        if request.prepare { send = { [weak self] target, latest in try await self?.sendPrepare(target, until: latest, outside: outside) } }
        if request.method == "toggleMouse", try params.string("direction") == "up" {
            let owner = HeldInputs.Owner(connection: connectionID, app: try params.string("appHandle"))
            let window = try params.windowID()
            let button = try WindowPointerInput.button(params.string("mouseButton"))
            // A release must reach its button, so nothing more refuses it here.
            let held = scheduler.heldInputs
            return try await OperationPrepare.execute(sendPrepare: send) {
                .object(["dispatched": .bool(try held.pointerUp(owner: owner, window: window, button: button))])
            }
        }
        if request.method == "permissionStatus" {
            result = permissions.status()
        } else if request.method == "applicationIcons" {
            var icons: [String: JSONValue] = [:]
            for path in try params.strings("paths") {
                try cancellation.check()
                if let icon = ApplicationCatalog.icon(at: path) { icons[path] = .string(icon) }
            }
            result = .object(icons)
        } else if request.method == "requestPermission" {
            let text = try PermissionGuideText(instruction: params.string("instruction"), backLabel: params.string("backLabel"),
                finderLabel: params.string("finderLabel"), unavailableMessage: params.string("unavailableMessage"),
                settingsMessage: params.string("settingsMessage"))
            result = try permissions.request(params.string("permission"), owner: connectionID, text: text,
                interval: Double(params.integer("pollIntervalMs", in: 100...Int(Int32.max))) / 1000)
        } else if request.method == "openPermissionSettings" {
            result = try permissions.openSettings(params.string("permission"), failureMessage: params.string("settingsMessage"))
        } else if request.method == "findApps" {
            let query = try (params.values["query"] == .null ? "" : params.string("query"))
            let limit = try params.integer("maxAppMatches", in: 1...1000)
            let cancellation = self.cancellation
            result = try await OperationPrepare.execute(sendPrepare: send) {
                .array(try ApplicationDiscovery.applications(matching: query, exact: false, limit: limit,
                                                             cancellation: cancellation).map { $0.json(catalog: catalog) })
            }
        } else {
            var installed: InstalledApplication?
            if request.method == "getApp" {
                let selector = try params.string("selector")
                if !catalog.selectableApplications.contains(where: { $0.matches(selector) }) && Int32(selector) == nil {
                    installed = try ApplicationDiscovery.applications(matching: selector, exact: true, limit: 1,
                                                                       cancellation: cancellation).first
                }
            }
            trace?.mark("worker.begin")
            let outcome = try await worker.execute(request.method, deadline: deadline, params: params, catalog: catalog, installed: installed, trace: trace, keyboardActivity: keyboardActivity, pointerDown: pointerDown, sendPrepare: send)
            trace?.mark("worker.end")
            switch outcome {
            case .result(let value):
                if request.method == "getApp", var fields = value.object {
                    let running = catalog.applications.first { Double($0.pid) == value["pid"].number }
                    if let icon = ApplicationCatalog.icon(candidates: [installed?.path, running?.path, running?.executablePath,
                                                                       fields["authorization"]?["executablePath"].string]) {
                        fields["applicationIcon"] = .string(icon)
                    }
                    result = .object(fields)
                } else { result = value }
            case .capture(let target):
                let image = try await capture.capture(target, cancellation: cancellation, trace: trace)
                result = try await worker.finishCapture(target, image: image, trace: trace)
            case .foreground(let plan): result = try await performForeground(plan, requestID: request.id, deadline: deadline)
            case .mouseMove(let route, let movement):
                let latch = cancellation
                let owner = HeldInputs.Owner(connection: connectionID, app: try params.string("appHandle"))
                try scheduler.systemPointer.move(owner: owner, in: route, movement: movement, checkCancellation: { try latch.check() })
                result = AXWorker.mouseMoveResult(route: "system-pointer", pointerMoved: movement.delta == nil)
            case .systemButtonDown(let route, let button):
                try scheduler.systemPointer.down(owner: .init(connection: connectionID, app: params.string("appHandle")), in: route, button: button,
                                                 checkCancellation: { try cancellation.check() })
                result = AXWorker.actionResult
            case .paste(let plan):
                try await clipboard.perform(text: plan.text, format: plan.format, maxBytes: plan.maxBytes, readTimeout: plan.readTimeout,
                    checkCancellation: { try cancellation.check() }) { requireClipboard in
                    if let destination = try await worker.performPaste(plan, observeWindow: keyboardActivity != nil, beforeDispatch: requireClipboard) {
                        keyboardActivity?.report(destination, plan.handle, nil)
                    }
                }
                result = AXWorker.actionResult
            case .launch(let plan):
                if plan.source != nil {
                    try ApplicationAuthorization.requireLaunchSelection(plan.authorization, application: plan.application)
                }
                let pid = try await ApplicationDiscovery.launch(plan.application, newInstance: plan.source != nil, cancellation: cancellation) {
                    activity.simulatedAction(owner: connectionID)
                }
                result = try await worker.finishLaunch(plan, pid: pid, catalog: ApplicationCatalog.snapshot())
            }
        }
        return result
    }
    private func performForeground(_ plan: ForegroundPlan, requestID: String, deadline: ContinuousClock.Instant) async throws -> JSONValue {
        let before = try await worker.foregroundObservation(plan)
        let activationRequested = before.frontPID != plan.identity.pid
        if activationRequested {
            try cancellation.check()
            try ApplicationCatalog.activate(plan.identity)
            if configuration.simulateUserInput {
                let front = NativePlatform.foregroundAppWindow()
                let window = front.pid == plan.identity.pid ? front.windowID : nil
                activity.simulatedAction(owner: connectionID, target: window.map { ActivityTarget(process: plan.identity, windowID: $0) })
            }
            try await settleActivation(plan, deadline: deadline)
        }
        let after = try await worker.foregroundObservation(plan)
        let changed = ForegroundObservation.change(beforePID: before.frontPID, beforeWindow: before.frontWindowID,
                                                   afterPID: after.frontPID, afterWindow: after.frontWindowID)
        return .object(["dispatched": .bool(activationRequested), "foregroundChanged": changed,
                        "windowId": after.frontWindow(of: plan.identity.pid), "foreground": .object([
            "requestId": .string(requestID), "targetPid": .number(Double(plan.identity.pid)),
            "before": before.json, "after": after.json, "activationRequested": .bool(activationRequested),
        ])])
    }
    /// Wait for the front app, its frontmost window and every display's Space to settle, reading WindowServer only.
    /// The wait ends after four animation durations or one animation duration before the request deadline; the reply
    /// then uses the last sample.
    private func settleActivation(_ plan: ForegroundPlan, deadline: ContinuousClock.Instant) async throws {
        let animation = Duration.seconds(ApplicationCatalog.animationDuration)
        let start = ContinuousClock.now
        let bound = min(start + animation * 4, deadline - animation)
        var settlement = ActivationSettlement(targetPID: plan.identity.pid, animation: animation, start: start)
        let spaces = WindowSpaces()
        while true {
            try cancellation.check()
            let front = NativePlatform.foregroundAppWindow()
            let sample = ActivationSettlement.Sample(frontPID: front.pid, frontWindowID: front.windowID, spaces: spaces.currentSpaces())
            let now = ContinuousClock.now
            if settlement.settled(after: sample, at: now) || now >= bound { return }
            try await Task.sleep(for: .milliseconds(16))
        }
    }
    private func transportFailed(_ failure: NativeFailure) {
        if let bytes = "\(failure.code): \(failure.message)\n".data(using: .utf8) { try? FileHandle.standardError.write(contentsOf: bytes) }
        shutdown()
    }
    func close() { shutdown() }

    private func shutdown() {
        guard !stopping else { return }
        stopping = true
        permissions.closeGuide(owner: connectionID)
        cancellation.cancel()
        deadline?.cancel()
        deadline = nil
        cancelRequest(NativeFailure(code: "NATIVE_CANCELLED", message: "Native client disconnected"))
        input.stop()
        do { try clipboard.cancel() }
        catch { fputs("Clipboard restoration failed during shutdown: \(error.localizedDescription)\n", stderr) }
        active = nil
        let pending = operation
        operation = nil
        pending?.cancel()
        Task { [self] in
            await pending?.value
            await companion?.stop()
            deadline?.cancel()
            deadline = nil
            do { try activity.release(scheduler.heldInputs, owner: connectionID) }
            catch { fputs("Could not confirm input release on disconnect: \(error)\n", stderr) }
            await worker.shutdown()
            onClose()
        }
    }
}
