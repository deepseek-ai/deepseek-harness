// Quartz HID activity is desktop-wide. Agent window activity is tracked separately by the shared helper.
import CoreGraphics
import Foundation

/// All connections share the user timestamps displaced by helper posts in the Quartz timers.
final class SystemInputEvents: @unchecked Sendable {
    // The C constant kCGAnyInputEventType is the all-ones value for this Quartz query.
    private static let anyInput = CGEventType(rawValue: UInt32.max)!
    enum Scope: String, Sendable { case all, keyboard }
    private static let keyboardTypes: [CGEventType] = [.keyDown, .keyUp, .flagsChanged]
    private struct Post {
        let through: Double
        let previousUserInput: Double?
    }
    private let lock = NSLock()
    private var posts: [CGEventType: Post] = [:]
    // Each probe excludes just one connection, so the two most recent distinct senders suffice.
    private struct SimulatedTimes {
        var latest: (owner: UUID, time: Double)?
        var previous: Double?

        mutating func record(_ owner: UUID, at time: Double) {
            if latest?.owner != owner { previous = latest?.time }
            latest = (owner, time)
        }

        func last(excluding owner: UUID?) -> Double? {
            latest?.owner == owner ? previous : latest?.time
        }
    }
    private var simulated: [Scope: SimulatedTimes] = [:]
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

    func postPointerModifier(_ event: CGEvent, simulator: UUID?) {
        post(event)
        if let simulator { recordSimulatedInput(owner: simulator, keyboard: true) }
    }

    /// The input worker records posts synchronously, including partial typing before cancellation.
    func recordSimulatedInput(owner: UUID, keyboard: Bool) {
        lock.withLock {
            let time = now()
            simulated[.all, default: SimulatedTimes()].record(owner, at: time)
            if keyboard { simulated[.keyboard, default: SimulatedTimes()].record(owner, at: time) }
        }
    }

    func idleTime(_ scope: Scope, excluding owner: UUID? = nil) -> Double? {
        lock.withLock {
            var last: Double?
            switch scope {
            case .all: last = userInputTime(Self.anyInput)
            case .keyboard: last = Self.keyboardTypes.compactMap(userInputTime).max()
            }
            if let time = simulated[scope]?.last(excluding: owner) {
                last = max(last ?? time, time)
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
        let gap: InputGap
        switch protection {
        case .background: return try await submit(nil) {}
        case .system: gap = configuration.inputGap.useSystemInput
        case .window: gap = method == "activate" ? configuration.inputGap.activate : configuration.inputGap.show
        }
        switch try await findGap(quietFor: gap.quietForMs, maxWait: gap.maxWaitMs, type: gap.events, submit: submit) {
        case .success(let result): return result
        case .failed:
            let input = gap.events == .all ? "user input" : "keyboard activity"
            throw NativeFailure(code: "USER_ACTIVE", message: "Recent \(input) on this Mac. \(method) was not performed.")
        }
    }

    /// Takes the desktop slot for `turn` once the input gap that `protection` asks for is confirmed. Throws what
    /// `perform` throws for a request that finds no gap or gets no slot; `turn` then holds nothing.
    func admit(_ turn: DesktopTurn, method: String, protection: Protection, cancellation: CancellationLatch) async throws {
        _ = try await perform(method, protection: protection) { deadline, check in
            try await turn.enter(cancellation: cancellation, queueDeadline: deadline)
            do { try check() } catch {
                turn.leave()
                throw error
            }
            return .null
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
