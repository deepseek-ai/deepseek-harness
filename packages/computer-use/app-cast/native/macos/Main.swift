import AppKit
import ScreenCaptureKit

/// Display text stays far below the Host's 64 KiB control-line limit.
private func bounded(_ text: String?) -> String {
    String(String.UnicodeScalarView((text ?? "").unicodeScalars.prefix(1024)))
}

@MainActor
private final class CastJob {
    let cancellation = CancellationFlag()
    var task: Task<Void, Never>?
    var session: CaptureSession?
    var started = false
    var pendingEnd: (String, String?)?
    var ended = false
}

@MainActor
private final class HelperController {
    private let output = JSONOutput()
    private var casts: [String: CastJob] = [:]
    private var operations: [UUID: Task<Void, Never>] = [:]
    private var lookups: [UUID: Task<CGWindowID?, Error>] = [:]
    private var shuttingDown = false

    func ready() { output.send(["event": "ready", "protocol": 1]) }

    func accept(_ line: String) {
        guard !shuttingDown else { return }
        let data = Data(line.utf8)
        let request: Request
        do {
            request = try JSONDecoder().decode(Request.self, from: data)
            guard !request.id.isEmpty else { throw HelperFailure(code: "invalid-request", message: "A nonempty request id is required.") }
        } catch {
            let id = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["id"] as? String ?? ""
            output.failure(id, HelperFailure(code: "invalid-request", message: "Expected a JSON command with a string id and valid operation fields."))
            return
        }
        if request.op == "start" { start(request); return }
        let operationId = UUID()
        operations[operationId] = Task {
            defer { operations.removeValue(forKey: operationId) }
            do {
                switch request.op {
                case "resolveWindow":
                    guard let raw = request.windowId, let id = UInt32(raw),
                          let timeout = request.lookupTimeoutMs, timeout > 0, let axTimeout = request.axTimeoutMs, axTimeout > 0,
                          let minSize = request.minWindowSize, minSize > 0 else {
                        throw HelperFailure(code: "invalid-request", message: "resolveWindow requires a numeric windowId, positive lookup and AX timeouts, and a positive minimum window size.")
                    }
                    let lookup = Task.detached { try presentationWindow(id, timeoutMs: timeout, axTimeoutMs: axTimeout, minSize: minSize) }
                    lookups[operationId] = lookup
                    defer { lookups.removeValue(forKey: operationId) }
                    if shuttingDown { lookup.cancel() }
                    let window = try await lookup.value
                    var result: [String: Any] = ["windowId": window.map { String($0) as Any } ?? NSNull()]
                    if let window, window != id, let offset = presentationOffset(id, in: window) {
                        result["offset"] = ["x": offset.x, "y": offset.y]
                    }
                    output.result(request.id, result)
                case "stop":
                    guard let cast = request.cast, !cast.isEmpty else {
                        throw HelperFailure(code: "invalid-request", message: "stop requires a nonempty cast id.")
                    }
                    await stop(cast)
                    output.result(request.id)
                default:
                    throw HelperFailure(code: "invalid-request", message: "Unknown helper operation.")
                }
            } catch { output.failure(request.id, error) }
        }
    }

    private func start(_ request: Request) {
        guard let cast = request.cast, !cast.isEmpty, let tx = request.tx, !tx.isEmpty,
              let windowId = request.windowId, !windowId.isEmpty, let settle = request.resizeSettleMs,
              let frameRate = request.frameRate, frameRate.isFinite, frameRate > 0,
              let timeout = request.connectTimeoutMs, timeout > 0 else {
            output.failure(request.id, HelperFailure(code: "invalid-request", message: "start requires cast, tx, a nonempty windowId, a positive frameRate, and a positive connectTimeoutMs."))
            return
        }
        guard casts[cast] == nil else {
            output.failure(request.id, HelperFailure(code: "busy", message: "This cast id is already in use."))
            return
        }
        let job = CastJob()
        casts[cast] = job
        job.task = Task {
            do {
                try job.cancellation.check()
                let selected = try await resolveWindow(windowId, cursorPid: request.cursorPid)
                try job.cancellation.check()
                let session = try CaptureSession(selected: selected, resizeSettleMs: settle, frameRate: frameRate, cast: cast, output: output) { reason, message in
                    Task { @MainActor in
                        if job.started { self.end(cast, job: job, reason: reason, message: message) }
                        else { job.pendingEnd = (reason, message) }
                    }
                }
                job.session = session
                try await session.start(tx: tx, timeout: timeout, cancellation: job.cancellation)
                try job.cancellation.check()
                guard selected.available else {
                    throw HelperFailure(code: "window-not-found", message: "The selected window closed.")
                }
                job.started = true
                let size = selected.window.frame.size
                output.result(request.id, ["title": bounded(selected.window.title), "width": size.width, "height": size.height])
                if let (reason, message) = job.pendingEnd { end(cast, job: job, reason: reason, message: message) }
            } catch {
                if let session = job.session { await session.stop() }
                output.failure(request.id, captureFailure(error))
                job.session = nil
                if casts[cast] === job { casts.removeValue(forKey: cast) }
            }
        }
    }

    private func stop(_ cast: String) async {
        guard let job = casts[cast] else { return }
        job.cancellation.cancel()
        await job.task?.value
        if let session = job.session { await session.stop() }
        end(cast, job: job, reason: "stopped")
    }

    private func end(_ cast: String, job: CastJob, reason: String, message: String? = nil) {
        guard !job.ended else { return }
        job.ended = true
        if casts[cast] === job { casts.removeValue(forKey: cast) }
        var event: [String: Any] = ["event": "ended", "cast": cast, "reason": reason]
        if let message, !message.isEmpty { event["message"] = message }
        if job.started { output.send(event) }
        job.session = nil
    }

    func shutdown() {
        guard !shuttingDown else { return }
        shuttingDown = true
        // Set every cancellation flag before awaiting any one connection.
        for job in casts.values { job.cancellation.cancel() }
        for lookup in lookups.values { lookup.cancel() }
        Task {
            for cast in Array(casts.keys) { await stop(cast) }
            for operation in Array(operations.values) { await operation.value }
            NSApplication.shared.terminate(nil)
        }
    }
}

@main
private enum HelperMain {
    @MainActor
    static func main() {
        signal(SIGPIPE, SIG_IGN)
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let controller = HelperController()
        controller.ready()
        if CommandLine.arguments.dropFirst().first == "--companion" {
            // The Computer Use parent waits on fd 3 before acknowledging startup to the Host.
            let ready = FileHandle(fileDescriptor: 3, closeOnDealloc: true)
            do { try ready.write(contentsOf: Data([1])); try ready.close() }
            catch { diagnostic("Could not confirm companion startup: \(error.localizedDescription)"); exit(1) }
        }
        DispatchQueue.global(qos: .userInitiated).async {
            while let line = readLine(strippingNewline: true) {
                DispatchQueue.main.async { controller.accept(line) }
            }
            DispatchQueue.main.async { controller.shutdown() }
        }
        app.run()
    }
}
