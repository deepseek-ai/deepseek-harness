// Physical input takes precedence while this connection dispatches or holds system keys and buttons.
import Foundation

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

/// The polling task lives only for a system gesture or a held system input. Releases bypass admission.
@MainActor final class SystemInputSession {
    private let connection: UUID
    private let held: HeldInputs
    private let latch: CancellationLatch
    private let interval: Duration
    private let sample: @Sendable () -> SystemInputEvents.Sample?
    private let report: (SystemInputWatch.Interruption) -> Void
    private var watch: SystemInputWatch?
    private var poll: Task<Void, Never>?
    private var cancelActive: ((NativeFailure) -> Void)?
    private var pending: NativeFailure?

    init(connection: UUID, held: HeldInputs, latch: CancellationLatch, pollMs: Int,
         sample: @escaping @Sendable () -> SystemInputEvents.Sample?, report: @escaping (SystemInputWatch.Interruption) -> Void) {
        self.connection = connection
        self.held = held
        self.latch = latch
        interval = .milliseconds(pollMs)
        self.sample = sample
        self.report = report
    }

    func run(method: String, protection: DesktopInputActivity.Protection, releasing: Bool, submittedAt: Double,
             check: () throws -> Void, cancel: @escaping (NativeFailure) -> Void,
             operation: () async throws -> JSONValue) async throws -> JSONValue {
        if method == "releaseHeldInputs" {
            let result = try await operation()
            stop()
            pending = nil
            return result
        }
        if let pending {
            self.pending = nil
            if releasing {
                // The system hold may have been released by takeover. An application-directed up still has to run.
                do { _ = try await operation() }
                catch let error as NativeFailure where error.code == "INVALID_ARGUMENT" { throw pending }
            }
            throw pending
        }
        defer {
            cancelActive = nil
            latch.watch(nil)
            if !held.hasSystemInput(connection: connection) { stop() }
        }
        do {
            if !releasing, let interruption = watch?.interruption() { throw interruption }
            try check()
            if protection == .system {
                let next = SystemInputWatch(method: method, since: watch?.since ?? submittedAt, sample: sample)
                if let interruption = next.interruption() {
                    report(interruption)
                    throw NativeFailure(code: "USER_ACTIVE", message: "The user is actively using this Mac. \(method) was not performed.")
                }
                watch = next
                startPolling()
            }
            if !releasing {
                cancelActive = cancel
                latch.watch(watch)
                try latch.check()
            }
            let result = try await operation()
            if let interruption = watch?.interruption() { throw interruption }
            if let pending { throw pending }
            return result
        } catch {
            // An in-flight down may finish registering its hold as the polling task cancels the operation.
            if let pending {
                self.pending = nil
                try held.release(connection: connection, systemOnly: true)
                throw pending
            }
            if let interruption = error as? SystemInputWatch.Interruption {
                defer { stop() }
                throw release(interruption)
            }
            throw error
        }
    }

    private func startPolling() {
        guard poll == nil else { return }
        let interval = self.interval
        poll = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: interval) } catch { return }
                guard let self, self.watch != nil else { return }
                if self.checkForTakeover() { return }
            }
        }
    }

    @discardableResult func checkForTakeover() -> Bool {
        guard let interruption = watch?.interruption() else { return false }
        let failure = release(interruption)
        pending = failure
        cancelActive?(failure)
        stop()
        return true
    }

    private func release(_ interruption: SystemInputWatch.Interruption) -> NativeFailure {
        report(interruption)
        do { try held.release(connection: connection, systemOnly: true) }
        catch let error as NativeFailure { return error }
        catch { return NativeFailure(code: "INPUT_CLEANUP_FAILED", message: error.localizedDescription) }
        return interruption.failure
    }

    func stop() {
        latch.watch(nil)
        watch = nil
        poll?.cancel()
        poll = nil
    }
}
