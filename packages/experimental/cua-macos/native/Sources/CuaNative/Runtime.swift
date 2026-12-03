// Bounded line I/O and cooperative termination independent of the AX executor.
import Foundation
import Dispatch
import Darwin

final class CancellationLatch: @unchecked Sendable {
    // Blocking AX calls and synchronous input loops also observe connection cancellation.
    @TaskLocal private static var ignoringCancellation = false
    private let lock = NSLock()
    private var cancelled = false
    private var systemInputWatch: SystemInputWatch?
    func watch(_ input: SystemInputWatch?) { lock.withLock { systemInputWatch = input } }
    func cancel() { lock.withLock { cancelled = true } }
    func check() throws {
        if Self.ignoringCancellation { return }
        if Task.isCancelled || lock.withLock({ cancelled }) { throw NativeFailure(code: "NATIVE_CANCELLED", message: "Helper operation cancelled") }
        if let interruption = lock.withLock({ systemInputWatch })?.interruption() { throw interruption }
    }
    var isCancelled: Bool { lock.withLock { cancelled } }

    /// Run bounded cleanup without aborting on task or connection cancellation.
    static func forCleanup<T>(isolation: isolated (any Actor)? = #isolation,
                              _ body: () async throws -> T) async rethrows -> T {
        try await $ignoringCancellation.withValue(true, operation: body, isolation: isolation)
    }

    /// Wait between polls, completing after cancellation inside `forCleanup`.
    func pause(milliseconds: Int) async throws {
        try check()
        if Self.ignoringCancellation {
            await pauseIgnoringCancellation(milliseconds: milliseconds)
        } else {
            do { try await Task.sleep(for: .milliseconds(milliseconds)) }
            catch is CancellationError { try check() }
        }
    }
}

/// Sleep that completes after task cancellation, for bounded cleanup of requests already sent.
func pauseIgnoringCancellation(milliseconds: Int) async {
    await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
        DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(milliseconds)) { continuation.resume() }
    }
}

struct HelperConfiguration: Sendable {
    var maxRequestBytes = 1024 * 1024
    var maxResponseBytes = 32 * 1024 * 1024
    var axTimeoutSeconds: Float = 30
    var shutdownGraceSeconds: Double = 3
    var textEventIntervalSeconds: Double = 0.00025
    var maxClickHoldMs = 5000
    var activateThresholdMs = 1000
    var activateBackoffMs = 4000
    var userActiveThresholdMs = 500
    var userActiveBackoffMs = 2000
    var systemInputPollMs = 50
    var systemInputBackoffMs = 1000
    var recentActivityWindowMs: Int? = 60_000
    var timeoutSeconds: Double = 30
    var screenshotTimeoutSeconds: Double = 5
    private static let timingOptions = [
        "userActiveThresholdMs": "--user-active-threshold-ms", "userActiveBackoffMs": "--user-active-backoff-ms",
        "activateThresholdMs": "--activate-threshold-ms", "activateBackoffMs": "--activate-backoff-ms",
        "systemInputPollMs": "--system-input-poll-ms", "systemInputBackoffMs": "--system-input-backoff-ms",
    ]

    init(arguments: [String]) throws {
        var index = 0
        while index < arguments.count {
            guard index + 1 < arguments.count else { throw RequestParameters.invalid("Missing value for \(arguments[index])") }
            let key = arguments[index]
            let text = arguments[index + 1]
            switch key {
            case "--recent-activity-window-ms":
                if text == "off" { recentActivityWindowMs = nil; break }
                guard let value = Int(text), (1...2147483647).contains(value) else {
                    throw RequestParameters.invalid("Recent activity window must be off or an integer from 1 to 2147483647 milliseconds")
                }
                recentActivityWindowMs = value
            case "--user-active-threshold-ms", "--user-active-backoff-ms", "--activate-threshold-ms", "--activate-backoff-ms", "--system-input-poll-ms", "--system-input-backoff-ms":
                guard let value = Int(text), (1...2147483647).contains(value) else {
                    throw RequestParameters.invalid("\(key) must be an integer from 1 to 2147483647 milliseconds")
                }
                switch key {
                case "--user-active-threshold-ms": userActiveThresholdMs = value
                case "--user-active-backoff-ms": userActiveBackoffMs = value
                case "--activate-threshold-ms": activateThresholdMs = value
                case "--activate-backoff-ms": activateBackoffMs = value
                case "--system-input-backoff-ms": systemInputBackoffMs = value
                default: systemInputPollMs = value
                }
            case "--max-click-hold-ms":
                guard let value = Int(text), (0...2147483647).contains(value) else {
                    throw RequestParameters.invalid("Maximum click hold must be a nonnegative integer within 2147483647 milliseconds")
                }
                maxClickHoldMs = value
            case "--max-request-bytes", "--max-response-bytes":
                guard let value = Int(text), value >= 1024, value < Int.max else { throw RequestParameters.invalid("\(key) must be a positive byte limit") }
                if key == "--max-request-bytes" { maxRequestBytes = value } else { maxResponseBytes = value }
            case "--ax-timeout-ms":
                guard let value = Float(text), value.isFinite, value > 0 else { throw RequestParameters.invalid("AX timeout must be positive") }
                axTimeoutSeconds = value / 1000
            case "--text-event-interval-ms":
                guard let value = Double(text), value.isFinite, (0...1000).contains(value) else {
                    throw RequestParameters.invalid("Text event interval must be between 0 and 1000 milliseconds")
                }
                textEventIntervalSeconds = value / 1000
            case "--shutdown-grace-ms":
                guard let value = Double(text), value.isFinite, value > 0 else { throw RequestParameters.invalid("Shutdown grace must be positive") }
                shutdownGraceSeconds = value / 1000
            case "--timeout-ms", "--screenshot-timeout-ms":
                guard let value = Double(text), value.isFinite, value > 0 else { throw RequestParameters.invalid("Operation timeout must be positive") }
                if key == "--timeout-ms" { timeoutSeconds = value / 1000 }
                else { screenshotTimeoutSeconds = value / 1000 }
            default: throw RequestParameters.invalid("Unknown helper option \(key)")
            }
            index += 2
        }
    }

    init(hello: Data, runtimeKey: String) throws {
        let decoded = try JSONDecoder().decode(JSONValue.self, from: hello)
        guard let fields = decoded.object, Set(fields.keys) == ["type", "protocol", "runtimeKey", "config"],
              fields["type"] == .string("hello"), fields["protocol"] == .number(1),
              fields["runtimeKey"] == .string(runtimeKey), let config = fields["config"]?.object,
              Set(config.keys).subtracting(Self.timingOptions.keys) == ["maxRequestBytes", "maxResponseBytes", "axTimeoutMs", "textEventIntervalMs", "maxClickHoldMs", "screenshotTimeoutMs", "timeoutMs", "graceMs", "recentActivityWindowMs"] else {
            throw NativeFailure(code: "NATIVE_PROTOCOL", message: "Expected shared helper protocol 1 hello for this runtime")
        }
        func number(_ name: String) throws -> String {
            guard let number = config[name]?.number, number.isFinite else { throw RequestParameters.invalid("\(name) must be finite") }
            if Self.timingOptions[name] != nil || ["maxRequestBytes", "maxResponseBytes", "maxClickHoldMs", "recentActivityWindowMs"].contains(name) {
                guard let integer = Int(exactly: number) else { throw RequestParameters.invalid("\(name) must be an integer") }
                return String(integer)
            }
            return String(number)
        }
        var args = try [
            "--max-request-bytes", number("maxRequestBytes"), "--max-response-bytes", number("maxResponseBytes"),
            "--ax-timeout-ms", number("axTimeoutMs"), "--text-event-interval-ms", number("textEventIntervalMs"),
            "--max-click-hold-ms", number("maxClickHoldMs"),
            "--screenshot-timeout-ms", number("screenshotTimeoutMs"), "--timeout-ms", number("timeoutMs"),
            "--shutdown-grace-ms", number("graceMs"), "--recent-activity-window-ms", config["recentActivityWindowMs"] == .string("off") ? "off" : number("recentActivityWindowMs"),
        ]
        for (field, option) in Self.timingOptions where config[field] != nil {
            args += [option, try number(field)]
        }
        try self.init(arguments: args)
    }
}

final class JSONLInput: Sendable {
    // Buffer and reads belong exclusively to queue; stop state uses the shared latch.
    private let queue = DispatchQueue(label: "dsh.cua.socket-input")
    private let cancellation: CancellationLatch
    private let limit: Int
    private let channel: SharedSocket
    init(limit: Int, cancellation: CancellationLatch, channel: SharedSocket) {
        self.limit = limit; self.cancellation = cancellation; self.channel = channel
    }
    func start(onFrame: @escaping @Sendable (Data) -> Void, onEOF: @escaping @Sendable () -> Void,
               onFailure: @escaping @Sendable (NativeFailure) -> Void) {
        queue.async {
            var buffer = Data()
            do {
                while !self.cancellation.isCancelled {
                    if let newline = buffer.firstIndex(of: 10) {
                        let frame = Data(buffer[..<newline])
                        buffer.removeSubrange(...newline)
                        guard frame.count + 1 <= self.limit else { throw NativeFailure(code: "NATIVE_REQUEST_LIMIT", message: "Request exceeded helper byte limit") }
                        onFrame(frame)
                        continue
                    }
                    guard buffer.count <= self.limit else { throw NativeFailure(code: "NATIVE_REQUEST_LIMIT", message: "Request exceeded helper byte limit") }
                    // POSIX read returns available socket bytes without waiting for full capacity.
                    var chunk = [UInt8](repeating: 0, count: min(65536, self.limit + 1 - buffer.count))
                    let count = try chunk.withUnsafeMutableBytes { try self.channel.read(into: $0) }
                    if count == 0 {
                        if !buffer.isEmpty { onFrame(buffer) }
                        onEOF()
                        return
                    }
                    buffer.append(contentsOf: chunk.prefix(count))
                }
            } catch let error as NativeFailure { onFailure(error) }
            catch { onFailure(NativeFailure(code: "NATIVE_IO", message: "Reading helper socket failed: \(error.localizedDescription)")) }
        }
    }
    func stop() { channel.stopReading() }
}

final class JSONLWriter: Sendable {
    private let queue = DispatchQueue(label: "dsh.cua.socket-output")
    let limit: Int
    private let channel: SharedSocket
    private let writeTimeout: Double
    init(limit: Int, channel: SharedSocket, writeTimeout: Double) {
        self.limit = limit; self.channel = channel; self.writeTimeout = writeTimeout
    }

    func diagnostic(_ value: JSONValue) {
        queue.async { [self] in
            // The operation reply owns transport failures; diagnostics remain best effort.
            try? send(value)
        }
    }

    private func send(_ value: JSONValue) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        var frame = try encoder.encode(value)
        frame.append(10)
        guard frame.count <= limit else { throw NativeFailure(code: "NATIVE_RESPONSE_LIMIT", message: "Reply exceeded helper byte limit") }
        try channel.write(frame, timeout: writeTimeout)
    }
    func write(_ response: JSONValue, trace: ScreenshotTrace? = nil) async throws {
        let limit = self.limit
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
            queue.async {
                do {
                    func mark(_ stage: String) {
                        guard let trace else { return }
                        try? self.send(trace.diagnosticValue(stage))
                    }
                    mark("response.encode.begin")
                    let encoder = JSONEncoder()
                    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
                    var frame = try encoder.encode(response)
                    frame.append(10)
                    guard frame.count <= limit else { throw NativeFailure(code: "NATIVE_RESPONSE_LIMIT", message: "Reply exceeded helper byte limit") }
                    mark("response.encode.end")
                    mark("response.write.begin")
                    try self.channel.write(frame, timeout: self.writeTimeout)
                    mark("response.write.end")
                    continuation.resume()
                } catch let error as NativeFailure { continuation.resume(throwing: error) }
                catch { continuation.resume(throwing: NativeFailure(code: "NATIVE_IO", message: "Encoding or writing helper reply failed")) }
            }
        }
    }
}
