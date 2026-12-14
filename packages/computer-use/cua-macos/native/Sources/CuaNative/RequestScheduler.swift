// Desktop operations hold one process-wide slot; socket writes do not hold it, and neither does a request while it
// waits for the client's answer to a prepare frame.
import Foundation
import Dispatch

@MainActor final class RequestScheduler {
    private struct Waiting {
        let id: UUID
        let continuation: CheckedContinuation<Bool, any Error>
        let expiry: Task<Void, Never>?
    }
    let heldInputs = HeldInputs()
    lazy var systemPointer = SystemPointerInput(held: heldInputs)
    private var owner: UUID?
    private var waiting: [Waiting] = []

    func perform(cancellation: CancellationLatch, queueDeadline: ContinuousClock.Instant? = nil,
                 operation: @MainActor () async throws -> JSONValue) async throws -> JSONValue {
        let id = try await enter(cancellation: cancellation, queueDeadline: queueDeadline)
        defer { leave(id) }
        return try await operation()
    }

    /// Takes the slot, after every request that holds it or waits for it. Throws `NATIVE_CANCELLED` for a cancelled
    /// request and `DESKTOP_QUEUE_TIMEOUT` once `queueDeadline` passes; a request that throws holds nothing. Returns
    /// the identity to pass to `leave`.
    func enter(cancellation: CancellationLatch, queueDeadline: ContinuousClock.Instant? = nil) async throws -> UUID {
        let id = UUID()
        let queued = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Bool, any Error>) in
                if cancellation.isCancelled || Task.isCancelled {
                    continuation.resume(throwing: NativeFailure(code: "NATIVE_CANCELLED", message: "Queued operation cancelled"))
                } else if owner == nil {
                    owner = id
                    continuation.resume(returning: false)
                } else if let queueDeadline, ContinuousClock.now >= queueDeadline {
                    continuation.resume(throwing: Self.queueTimeout)
                } else {
                    let expiry = queueDeadline.map { deadline in
                        Task { [weak self] in
                            do { try await ContinuousClock().sleep(until: deadline) } catch { return }
                            self?.reject(id, Self.queueTimeout)
                        }
                    }
                    waiting.append(Waiting(id: id, continuation: continuation, expiry: expiry))
                }
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                self?.reject(id, NativeFailure(code: "NATIVE_CANCELLED", message: "Queued operation cancelled"))
            }
        }
        do {
            try cancellation.check()
            // A late wake can win the race against the expiry task. Refuse before any desktop effect.
            if queued, let queueDeadline, ContinuousClock.now > queueDeadline { throw Self.queueTimeout }
        } catch {
            leave(id)
            throw error
        }
        return id
    }

    private static var queueTimeout: NativeFailure {
        NativeFailure(code: "DESKTOP_QUEUE_TIMEOUT", message: "The desktop queue was busy through the wait deadline. The requested action was not performed.")
    }

    private func reject(_ id: UUID, _ failure: NativeFailure) {
        guard let index = waiting.firstIndex(where: { $0.id == id }) else { return }
        let item = waiting.remove(at: index)
        item.expiry?.cancel()
        item.continuation.resume(throwing: failure)
    }

    /// Gives the slot that `enter` returned `id` for to the request that has waited longest.
    func leave(_ id: UUID) {
        precondition(owner == id)
        if waiting.isEmpty { owner = nil }
        else {
            let next = waiting.removeFirst()
            next.expiry?.cancel()
            owner = next.id
            next.continuation.resume(returning: true)
        }
    }
}

/// One request's turn at the desktop: it holds the scheduler's slot from each `enter` until the next `leave`.
@MainActor final class DesktopTurn {
    private let scheduler: RequestScheduler
    private var id: UUID?

    init(_ scheduler: RequestScheduler) { self.scheduler = scheduler }

    /// Takes the slot as `RequestScheduler.enter` does. The request must not hold it.
    func enter(cancellation: CancellationLatch, queueDeadline: ContinuousClock.Instant?) async throws {
        precondition(id == nil)
        id = try await scheduler.enter(cancellation: cancellation, queueDeadline: queueDeadline)
    }

    /// Gives up the slot; does nothing for a request that does not hold it.
    func leave() {
        guard let id else { return }
        self.id = nil
        scheduler.leave(id)
    }
}

final class NativeDeadline: @unchecked Sendable {
    private let lock = NSLock()
    private var pending = true

    init(seconds: Double, expired: @escaping @Sendable () -> Void) {
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + seconds) { [self] in
            if take() { expired() }
        }
    }
    func cancel() { _ = take() }
    private func take() -> Bool {
        lock.withLock {
            guard pending else { return false }
            pending = false
            return true
        }
    }
}

final class NativeRequestControl: @unchecked Sendable {
    private let lock = NSLock()
    private var task: Task<Void, Never>?
    private var reason: NativeFailure?
    private var operationStarted = false
    private var operationDone = false
    private var completed = false

    var failure: NativeFailure? { lock.withLock { reason } }
    func attach(_ task: Task<Void, Never>) {
        let cancel = lock.withLock { self.task = task; return reason != nil }
        if cancel { task.cancel() }
    }
    func finishOperation() { lock.withLock { operationDone = true } }
    func startOperation() { lock.withLock { operationStarted = true } }
    func finish() { lock.withLock { completed = true; task = nil } }

    func cancel(_ failure: NativeFailure, grace: Double, axTimeout: Double,
                unresponsive: @escaping @Sendable () -> Void, blockedReply: @escaping @Sendable () -> Void) {
        let cancellation: (Bool, Task<Void, Never>?) = lock.withLock {
            guard !completed, reason == nil else { return (false, nil) }
            reason = failure
            return (true, task)
        }
        guard cancellation.0 else { return }
        cancellation.1?.cancel()
        _ = NativeDeadline(seconds: grace) { [self] in
            let state = lock.withLock { (completed, operationStarted, operationDone) }
            if !state.0 && (!state.1 || state.2) { blockedReply() }
        }
        _ = NativeDeadline(seconds: axTimeout + grace) { [self] in
            let state = lock.withLock { (completed, operationStarted, operationDone) }
            guard !state.0 else { return }
            if state.1 && !state.2 { unresponsive() }
            else { blockedReply() }
        }
    }
}
