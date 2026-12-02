// Quartz HID activity is desktop-wide. Agent window activity is tracked separately by the shared helper.
import CoreGraphics
import Foundation

/// All connections share the user timestamps displaced by helper posts in the Quartz timers.
final class SystemInputEvents: @unchecked Sendable {
    struct Sample {
        let occurredAt: Double
        let observedThrough: Double
        var age: Double { observedThrough - occurredAt }
    }

    // The C constant kCGAnyInputEventType is the all-ones value for this Quartz query.
    private static let anyInput = CGEventType(rawValue: UInt32.max)!
    enum Scope { case all, keyboard }
    private static let keyboardTypes: [CGEventType] = [.keyDown, .keyUp, .flagsChanged]
    private struct Post {
        let through: Double
        let previousUserInput: Double?
    }
    private let lock = NSLock()
    private var posts: [CGEventType: Post] = [:]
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
            let previous = userInputTime(Self.anyInput)
            let type = event.type
            let keyboard = Self.keyboardTypes.contains(type)
            let previousKey = keyboard ? userInputTime(type) : nil
            event.timestamp = DispatchTime.now().uptimeNanoseconds
            deliver(event)
            let through = now()
            posts[Self.anyInput] = Post(through: through, previousUserInput: previous)
            if keyboard { posts[type] = Post(through: through, previousUserInput: previousKey) }
        }
    }

    private func userInputTime(_ type: CGEventType) -> Double? {
        let start = now()
        let age = idleSeconds(.hidSystemState, type)
        guard age.isFinite, age >= 0 else { return nil }
        // Sampling the clock before the query gives a lower bound on when the input occurred.
        let occurredAt = start - age
        if let post = posts[type], occurredAt <= post.through { return post.previousUserInput }
        return occurredAt
    }

    func latest(_ scope: Scope) -> Sample? {
        lock.withLock {
            let last: Double?
            switch scope {
            case .all: last = userInputTime(Self.anyInput)
            case .keyboard: last = Self.keyboardTypes.compactMap(userInputTime).max()
            }
            guard let time = last else { return nil }
            return Sample(occurredAt: time, observedThrough: now())
        }
    }
}

@MainActor final class DesktopInputActivity {
    private let sample: @MainActor (SystemInputEvents.Scope) -> SystemInputEvents.Sample?
    private let configuration: HelperConfiguration
    private let now: () -> ContinuousClock.Instant
    private let backoff: (Duration) async throws -> Void
    private var reportedThrough = -Double.infinity
    private var dispatchedAfterWait: [JSONValue] = []

    init(configuration: HelperConfiguration, sample: @escaping @MainActor (SystemInputEvents.Scope) -> SystemInputEvents.Sample?,
         now: @escaping () -> ContinuousClock.Instant = { .now },
         backoff: @escaping (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.configuration = configuration
        self.sample = sample
        self.now = now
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
        let activation = method == "activate"
        let quietMs = activation ? configuration.activateThresholdMs : configuration.userActiveThresholdMs
        let threshold = Double(quietMs) / 1000
        let check: @MainActor () throws -> Void = {
            if protection != .background, let input = self.sample(protection == .window ? .keyboard : .all), input.age < threshold {
                if protection == .system {
                    self.reportedThrough = max(self.reportedThrough, input.observedThrough)
                    throw NativeFailure(code: "USER_ACTIVE", message: "The user is actively using this Mac. \(method) was not performed.")
                }
                throw Busy(observedThrough: input.observedThrough)
            }
        }
        var lastBusy: Busy
        do { return try await submit(check) } catch let busy as Busy { lastBusy = busy }
        let budgetMs = activation ? configuration.activateBackoffMs : configuration.userActiveBackoffMs
        let deadline = now() + .milliseconds(budgetMs)
        for _ in 0..<4 {
            let remaining = now().duration(to: deadline)
            guard remaining > .zero else { break }
            try await backoff(min(.milliseconds(quietMs), remaining))
            try Task.checkCancellation()
            do {
                let result = try await submit(check)
                let dispatched = activation ? result["foreground"]["activationRequested"] : result["dispatched"]
                if dispatched == .bool(true) {
                    dispatchedAfterWait.append(.object(["id": .string(id), "method": .string(method)]))
                    reportedThrough = max(reportedThrough, lastBusy.observedThrough)
                }
                return result
            } catch let busy as Busy {
                lastBusy = busy
            }
        }
        reportedThrough = max(reportedThrough, lastBusy.observedThrough)
        throw NativeFailure(code: "USER_ACTIVE", message: "Recent keyboard activity on this Mac. \(method) was not performed.")
    }

    /// Report newly observed input and identify dispatched retries since the last model step.
    func take(lookbackMs: Int?) -> JSONValue {
        var fields: [String: JSONValue] = ["dispatchedAfterWait": .array(dispatchedAfterWait)]
        dispatchedAfterWait.removeAll()
        if let lookbackMs, let input = sample(.all), input.age <= Double(lookbackMs) / 1000,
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
