// Quartz HID activity is desktop-wide. Agent window activity is tracked separately by the shared helper.
import CoreGraphics
import Foundation

/// All connections share the user timestamps displaced by helper posts in the Quartz timers.
final class SystemInputEvents: @unchecked Sendable {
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

    func idleTime(_ scope: Scope) -> Double? {
        lock.withLock {
            let last: Double?
            switch scope {
            case .all: last = userInputTime(Self.anyInput)
            case .keyboard: last = Self.keyboardTypes.compactMap(userInputTime).max()
            }
            guard let time = last else { return nil }
            return now() - time
        }
    }
}

@MainActor final class DesktopInputActivity {
    private let configuration: HelperConfiguration
    private let sample: @MainActor (SystemInputEvents.Scope) -> Double?
    private let now: () -> ContinuousClock.Instant
    private let backoff: (Duration) async throws -> Void

    init(configuration: HelperConfiguration, sample: @escaping @MainActor (SystemInputEvents.Scope) -> Double?,
         now: @escaping () -> ContinuousClock.Instant = { .now },
         backoff: @escaping (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.configuration = configuration
        self.sample = sample
        self.now = now
        self.backoff = backoff
    }

    enum Protection { case background, window, system }
    enum Gap { case success(JSONValue), failed }
    typealias Submit = (_ queueDeadline: ContinuousClock.Instant?, _ check: @escaping @MainActor () throws -> Void) async throws -> JSONValue

    static func protection(_ method: String, params: RequestParameters) -> Protection {
        if method == "activate" || method == "show" { return .window }
        if ["sendKeyEvent", "toggleMouse"].contains(method), params.values["direction"] == .string("up") { return .background }
        return params.values["useSystemInput"] == .bool(true) ? .system : .background
    }

    /// Check immediately, then at fixed quiet intervals through the wait deadline. Each attempt checks under the desktop slot.
    func findGap(quietFor: Int = 500, maxWait: Int = 2000, type: SystemInputEvents.Scope = .all,
                 submit: Submit = { _, check in try check(); return .null }) async throws -> Gap {
        struct Busy: Error {}
        let quiet = Double(quietFor) / 1000
        let deadline = now() + .milliseconds(maxWait)
        var finalCheck = maxWait == 0
        while true {
            try Task.checkCancellation()
            let last = finalCheck
            do {
                return .success(try await submit(deadline) {
                    let late = deadline.duration(to: self.now())
                    // Timers may wake late. A final probe needs a gap that was already quiet at its scheduled deadline.
                    if late > .zero && !last { throw Self.expired }
                    if let age = self.sample(type) {
                        if age < quiet { throw Busy() }
                        if last && maxWait > 0 && late > .zero && age - quiet < late / .seconds(1) { throw Self.expired }
                    }
                })
            } catch is Busy {
                let remaining = now().duration(to: deadline)
                guard !finalCheck, remaining > .zero else { return .failed }
                let interval = min(.milliseconds(quietFor), remaining)
                finalCheck = interval == remaining
                try await backoff(interval)
            }
        }
    }

    private static var expired: NativeFailure {
        NativeFailure(code: "INPUT_GAP_TIMEOUT", message: "The input gap was not confirmed by the deadline. The requested action was not performed.")
    }

    func perform(_ method: String, protection: Protection, submit: Submit) async throws -> JSONValue {
        let timing: (quiet: Int, budget: Int, scope: SystemInputEvents.Scope)
        switch protection {
        case .background: return try await submit(nil) {}
        case .system: timing = (configuration.userActiveThresholdMs, configuration.systemInputBackoffMs, .all)
        case .window:
            timing = method == "activate" ? (configuration.activateThresholdMs, configuration.activateBackoffMs, .keyboard)
                : (configuration.userActiveThresholdMs, configuration.userActiveBackoffMs, .keyboard)
        }
        switch try await findGap(quietFor: timing.quiet, maxWait: timing.budget, type: timing.scope, submit: submit) {
        case .success(let result): return result
        case .failed:
            let input = protection == .system ? "user input" : "keyboard activity"
            throw NativeFailure(code: "USER_ACTIVE", message: "Recent \(input) on this Mac. \(method) was not performed.")
        }
    }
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
