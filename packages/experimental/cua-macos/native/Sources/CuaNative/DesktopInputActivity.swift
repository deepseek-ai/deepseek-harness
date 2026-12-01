// Quartz HID activity is desktop-wide. Agent window activity is tracked separately by the shared helper.
import CoreGraphics
import Foundation

/// All connections share the last helper post and any user activity it displaced in the HID timer.
final class SystemInputEvents: @unchecked Sendable {
    struct Sample {
        let occurredAt: Double
        let observedThrough: Double
        var age: Double { observedThrough - occurredAt }
    }

    // The C constant kCGAnyInputEventType is the all-ones value for this Quartz query.
    private static let anyInput = CGEventType(rawValue: UInt32.max)!
    private let lock = NSLock()
    private var postedThrough: Double?
    private var previousUserInput: Double?
    private let now: () -> Double
    private let idleSeconds: (CGEventSourceStateID, CGEventType) -> Double
    private let deliver: (CGEvent) -> Void

    init(now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime },
         idleSeconds: @escaping (CGEventSourceStateID, CGEventType) -> Double = CGEventSource.secondsSinceLastEventType(_:eventType:),
         deliver: @escaping (CGEvent) -> Void = { $0.post(tap: .cghidEventTap) }) {
        self.now = now
        self.idleSeconds = idleSeconds
        self.deliver = deliver
    }

    func post(_ event: CGEvent) {
        lock.withLock {
            previousUserInput = userInputTime()
            event.timestamp = DispatchTime.now().uptimeNanoseconds
            deliver(event)
            postedThrough = now()
        }
    }

    private func userInputTime() -> Double? {
        let start = now()
        let age = idleSeconds(.hidSystemState, Self.anyInput)
        guard age.isFinite, age >= 0 else { return nil }
        // Sampling the clock before the query gives a lower bound on when the input occurred.
        let occurredAt = start - age
        if let postedThrough, occurredAt <= postedThrough { return previousUserInput }
        return occurredAt
    }

    func latest() -> Sample? {
        lock.withLock {
            guard let time = userInputTime() else { return nil }
            return Sample(occurredAt: time, observedThrough: now())
        }
    }
}

/// A takeover remains detectable if the user's single input is already older than the admission threshold.
struct SystemInputWatch: Sendable {
    let method: String
    let since: Double
    let sample: @Sendable () -> SystemInputEvents.Sample?

    struct Interruption: Error {
        let method: String
        let observedThrough: Double
        var failure: NativeFailure {
            NativeFailure(code: "USER_ACTIVE", message: "User input interrupted \(method) on this Mac. Some input may already have been dispatched. Inspect the current state before retrying.")
        }
    }

    func interruption() -> Interruption? {
        guard let input = sample(), input.occurredAt > since else { return nil }
        return Interruption(method: method, observedThrough: input.observedThrough)
    }
}

@MainActor final class DesktopInputActivity {
    private let sample: @MainActor () -> SystemInputEvents.Sample?
    private let threshold: Double
    private let delay: Duration
    private let backoff: (Duration) async throws -> Void
    private var reportedThrough = -Double.infinity
    private var dispatchedAfterWait: [JSONValue] = []

    init(thresholdMs: Int, backoffMs: Int, sample: @escaping @MainActor () -> SystemInputEvents.Sample?,
         backoff: @escaping (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        threshold = Double(thresholdMs) / 1000
        delay = .milliseconds(backoffMs)
        self.sample = sample
        self.backoff = backoff
    }

    enum Protection { case background, window, system }

    static func protection(_ method: String, params: RequestParameters) -> Protection {
        if method == "activate" || method == "show" { return .window }
        if ["sendKeyEvent", "toggleMouse"].contains(method), params.values["direction"] == .string("up") { return .background }
        return params.values["useSystemInput"] == .bool(true) ? .system : .background
    }

    /// Each check runs after acquiring the desktop slot. A busy result releases it before sleeping.
    func perform(_ method: String, id: String, protection: Protection,
                 submit: (_ check: @escaping @MainActor () throws -> Void) async throws -> JSONValue) async throws -> JSONValue {
        struct Busy: Error { let observedThrough: Double }
        let check: @MainActor () throws -> Void = {
            if protection != .background, let input = self.sample(), input.age < self.threshold {
                if protection == .system {
                    self.reportedThrough = max(self.reportedThrough, input.observedThrough)
                    throw NativeFailure(code: "USER_ACTIVE", message: "The user is actively using this Mac. \(method) was not performed.")
                }
                throw Busy(observedThrough: input.observedThrough)
            }
        }
        let initial: Busy
        do { return try await submit(check) } catch let busy as Busy { initial = busy }
        try await backoff(delay)
        try Task.checkCancellation()
        do {
            let result = try await submit(check)
            let dispatched = method == "activate" ? result["foreground"]["activationRequested"] : result["dispatched"]
            if dispatched == .bool(true) {
                dispatchedAfterWait.append(.object(["id": .string(id), "method": .string(method)]))
                reportedThrough = max(reportedThrough, initial.observedThrough)
            }
            return result
        } catch let busy as Busy {
            reportedThrough = max(reportedThrough, busy.observedThrough)
            throw NativeFailure(code: "USER_ACTIVE", message: "The user is actively using this Mac. \(method) was not performed.")
        }
    }

    /// Report newly observed input and identify dispatched retries since the last model step.
    func take(lookbackMs: Int?) -> JSONValue {
        var fields: [String: JSONValue] = ["dispatchedAfterWait": .array(dispatchedAfterWait)]
        dispatchedAfterWait.removeAll()
        if let lookbackMs, let input = sample(), input.age <= Double(lookbackMs) / 1000,
           input.occurredAt > reportedThrough {
            fields["ageSeconds"] = .number(input.age.rounded(.down))
            reportedThrough = input.observedThrough
        }
        return .object(fields)
    }

    func reported(_ interruption: SystemInputWatch.Interruption) {
        reportedThrough = max(reportedThrough, interruption.observedThrough)
    }

    func clear() { dispatchedAfterWait.removeAll() }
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
