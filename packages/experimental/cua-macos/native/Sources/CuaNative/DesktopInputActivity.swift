// Quartz HID activity is desktop-wide. Agent window activity is tracked separately by the shared helper.
import CoreGraphics
import Foundation

/// One helper-wide posting history shared by all workers and connections. Only event types and times are retained.
final class SystemInputEvents: @unchecked Sendable {
    struct Sample {
        let type: CGEventType
        let count: UInt32
        let age: Double
    }
    private struct Reading {
        let count: UInt32
        let time: Double
    }
    private struct Post {
        let through: Double
        let previousUserInput: Reading?
    }
    private static let types: [CGEventType] = [
        .keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel, .mouseMoved,
        .leftMouseDragged, .rightMouseDragged, .otherMouseDragged,
    ]
    private let lock = NSLock()
    private var posts: [CGEventType: Post] = [:]
    private let now: () -> Double
    private let read: (CGEventType) -> (count: UInt32, age: Double)
    private let deliver: (CGEvent) -> Void

    init(now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime },
         read: @escaping (CGEventType) -> (UInt32, Double) = {
             (CGEventSource.counterForEventType(.hidSystemState, eventType: $0),
              CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0))
         },
         deliver: @escaping (CGEvent) -> Void = { $0.post(tap: .cghidEventTap) }) {
        self.now = now
        self.read = read
        self.deliver = deliver
    }

    func post(_ event: CGEvent) {
        lock.withLock {
            let type = event.type
            let tracked = Self.types.contains(type)
            let previous = tracked ? userInput(type) : nil
            event.timestamp = DispatchTime.now().uptimeNanoseconds
            deliver(event)
            if tracked { posts[type] = Post(through: now(), previousUserInput: previous) }
        }
    }

    /// Keep earlier physical input if a helper event replaced the last HID event of that type.
    private func userInput(_ type: CGEventType) -> Reading? {
        let sampledAt = now()
        let (count, age) = read(type)
        guard count != 0, age.isFinite, age >= 0 else { return nil }
        let occurredAt = sampledAt - age
        if let post = posts[type], occurredAt <= post.through { return post.previousUserInput }
        return Reading(count: count, time: occurredAt)
    }

    func latest() -> Sample? {
        lock.withLock {
            var latest: (type: CGEventType, input: Reading)?
            for type in Self.types {
                if let input = userInput(type), input.time > (latest?.input.time ?? -.infinity) {
                    latest = (type, input)
                }
            }
            guard let latest else { return nil }
            return Sample(type: latest.type, count: latest.input.count, age: now() - latest.input.time)
        }
    }
}

@MainActor final class DesktopInputActivity {
    private let sample: @MainActor () -> SystemInputEvents.Sample?
    private let threshold: Double
    private let delay: Duration
    private let backoff: (Duration) async throws -> Void
    private var reported: (CGEventType, UInt32)?
    private var skipped = Set<String>()

    init(thresholdMs: Int, backoffMs: Int, sample: @escaping @MainActor () -> SystemInputEvents.Sample?,
         backoff: @escaping (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        threshold = Double(thresholdMs) / 1000
        delay = .milliseconds(backoffMs)
        self.sample = sample
        self.backoff = backoff
    }

    static func guards(_ method: String, params: RequestParameters) -> Bool {
        if method == "activate" || method == "show" { return true }
        if ["sendKeyEvent", "toggleMouse"].contains(method), params.values["direction"] == .string("up") { return false }
        return params.values["useSystemInput"] == .bool(true)
    }

    /// Each check runs after acquiring the desktop slot. A busy result releases it before sleeping.
    func perform(_ method: String, guarded: Bool,
                 submit: (_ check: @escaping @MainActor () throws -> Void) async throws -> JSONValue) async throws -> JSONValue {
        struct Busy: Error {}
        let check: @MainActor () throws -> Void = {
            if guarded, let input = self.sample(), input.age < self.threshold { throw Busy() }
        }
        do { return try await submit(check) } catch is Busy {
            // Release the desktop slot before waiting for the next check.
        }
        try await backoff(delay)
        try Task.checkCancellation()
        do { return try await submit(check) } catch is Busy {
            skipped.insert(method)
            throw NativeFailure(code: "USER_ACTIVE", message: "The user is actively using this Mac. The requested action was not performed.")
        }
    }

    /// Return each physical input once per connection, together with refusals since the last model step.
    func take(lookbackMs: Int?) -> JSONValue {
        var fields: [String: JSONValue] = ["skipped": .array(skipped.sorted().map(JSONValue.string))]
        skipped.removeAll()
        if let lookbackMs, let input = sample(), input.age <= Double(lookbackMs) / 1000,
           reported?.0 != input.type || reported?.1 != input.count {
            fields["ageSeconds"] = .number(input.age.rounded(.down))
            reported = (input.type, input.count)
        }
        return .object(fields)
    }

    func clear() { skipped.removeAll() }
}

extension CGEventSource {
    /// Generate Agent input with the login session’s event source.
    static func agentInput() throws -> CGEventSource {
        guard let source = CGEventSource(stateID: .combinedSessionState) else {
            throw NativeFailure(code: "NATIVE_ERROR", message: "Could not create an Agent input event source")
        }
        return source
    }
}
