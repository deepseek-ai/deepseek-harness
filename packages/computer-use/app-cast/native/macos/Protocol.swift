import Foundation
import CoreGraphics
import ScreenCaptureKit

struct HelperFailure: Error {
    let code: String
    let message: String

    static let cancelled = HelperFailure(code: "cancelled", message: "Window sharing was cancelled.")
    static let permission = HelperFailure(code: "permission-denied", message: "Allow Screen Recording for DSH Computer Use in System Settings.")
}

struct Request: Decodable {
    let id: String
    let op: String
    let cast: String?
    let tx: String?
    let windowId: String?
    /// On the optional overlay stream the window must belong to this provider process.
    let overlayPid: Int32?
    let frameRate: Double?
    let lookupTimeoutMs: UInt32?
    let axTimeoutMs: UInt32?
    let minWindowSize: Double?
    let connectTimeoutMs: UInt32?
    let resizeSettleMs: UInt32?
}

/// One lock serializes complete UTF-8 lines from capture queues and the main actor.
final class JSONOutput {
    private let lock = NSLock()

    func send(_ value: [String: Any]) {
        do {
            var data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
            data.append(0x0a)
            lock.lock()
            defer { lock.unlock() }
            try FileHandle.standardOutput.write(contentsOf: data)
        } catch {
            diagnostic("Could not write helper response: \(error.localizedDescription)")
            exit(1)
        }
    }

    func result(_ id: String, _ result: [String: Any] = [:]) {
        send(["id": id, "ok": true, "result": result])
    }

    func failure(_ id: String, _ error: Error) {
        let failure = error as? HelperFailure ?? HelperFailure(code: "native-error", message: error.localizedDescription)
        send(["id": id, "ok": false, "error": ["code": failure.code, "message": failure.message]])
    }
}

func diagnostic(_ text: String) {
    // Diagnostics never include command payloads, TX credentials, or captured pixels.
    FileHandle.standardError.write(Data(("app-cast: " + text + "\n").utf8))
}

/// The SDK invokes cancellation on its connecting thread, not on the main actor.
final class CancellationFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var value = false
    var cancelled: Bool {
        lock.lock()
        defer { lock.unlock() }
        return value
    }
    func cancel() {
        lock.lock()
        value = true
        lock.unlock()
    }
    func check() throws {
        if cancelled { throw HelperFailure.cancelled }
    }
}

func captureFailure(_ error: Error) -> Error {
    let nsError = error as NSError
    if nsError.domain == SCStreamErrorDomain && nsError.code == -3801 {
        return HelperFailure.permission
    }
    return error
}
