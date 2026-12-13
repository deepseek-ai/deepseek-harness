// A request that asks for it tells the client when it is about to act; pointer input then waits for the client's answer.
import Foundation

/// Pointer input that an operation posts: a move, `count` presses of which a single one lasts `holdMs`
/// milliseconds, or a press dragged to `to` over `durationMs` milliseconds.
enum PointerGesture: Sendable {
    case move
    case click(count: Int, holdMs: Int)
    case drag(to: WindowPoint, durationMs: Int)

    /// Milliseconds that the gesture itself takes once it starts: every press of a click, or the drag.
    var milliseconds: Int {
        switch self {
        case .move: return 0
        case .click(let count, let holdMs): return count * holdMs
        case .drag(_, let durationMs): return durationMs
        }
    }
}

/// Where and how an operation acts: a position in the points of window `windowID`, and the gesture there.
struct PointerTarget: Sendable {
    let windowID: UInt32
    let position: WindowPoint
    let gesture: PointerGesture
}

/// One connection's `prepare` frames. A request that carries `prepare: true` sends one frame once it has passed its
/// checks and is about to act. A frame with pointer input says that the request waits, and that request acts after
/// the client answers `dispatch`; every other request acts at once.
@MainActor final class OperationPrepare {
    /// Sends the `prepare` frame of the active request, with its pointer input when it has one. Without an instant the
    /// call returns once the frame is queued. Given an instant, the frame says that the request waits for the client's
    /// answer, until that instant at the latest. The request gives up its turn among the helper's operations for that
    /// wait and takes a turn again before the call returns; the call throws when the request is cancelled or is
    /// refused a turn. Present for a request that asked for its frame.
    typealias Send = @Sendable (PointerTarget?, ContinuousClock.Instant?) async throws -> Void

    /// Runs the wait for the client's answer without the request's turn among the helper's operations, and takes a
    /// turn again before it returns. Throws when the request is cancelled or is refused a turn.
    typealias Outside = @MainActor (_ wait: @MainActor () async -> Void) async throws -> Void

    private var answer: AsyncStream<Void>.Continuation?

    /// The longest that a request waits for the client's answer to its `prepare` frame.
    nonisolated static let maxWait = Duration.seconds(2)

    /// The instant until which a request may wait for the client's answer: `maxWait` after `now`, or earlier when the
    /// request would otherwise pass the instant one second before its deadline, less the time that `gesture` itself
    /// takes.
    nonisolated static func waitDeadline(_ deadline: ContinuousClock.Instant, for gesture: PointerGesture,
                                         from now: ContinuousClock.Instant) -> ContinuousClock.Instant {
        min(deadline.advanced(by: .milliseconds(-1000 - gesture.milliseconds)), now.advanced(by: maxWait))
    }

    /// Whether the position of `target` lies inside a window of the given size. The center of an element can lie
    /// outside its window; the `prepare` frame of such an operation carries no pointer input.
    nonisolated static func inWindow(_ target: PointerTarget, width: Double, height: Double) -> Bool {
        target.position.x >= 0 && target.position.y >= 0 && target.position.x < width && target.position.y < height
    }

    /// Runs every operation. `resolve` makes every check that can refuse the operation before it acts and returns the
    /// operation to perform. A request that asked for a `prepare` frame, for which `sendPrepare` is present, then
    /// sends it with the pointer input that `target` reads from the operation; `target` returns nil for an operation
    /// without a position in a window that the request names. Only a frame with pointer input waits for the client,
    /// and only while the request has time to wait. Other requests can act during that wait, so after it `verify`
    /// refuses an operation whose request was cancelled or whose window changed, and `resolve` runs again and makes
    /// every check again. `perform` acts on the operation resolved last.
    static func execute<Operation, Outcome>(
        sendPrepare: Send?, deadline: ContinuousClock.Instant,
        now: () -> ContinuousClock.Instant = { .now }, isolation: isolated (any Actor)? = #isolation,
        resolve: () async throws -> Operation, target: (Operation) throws -> PointerTarget?,
        verify: (Operation) throws -> Void, perform: (Operation) async throws -> Outcome
    ) async throws -> Outcome {
        var operation = try await resolve()
        // The only place that sends a prepare frame. A request that did not ask for one does not reach target, so
        // it reads no window or element bounds for it.
        if let sendPrepare {
            let pointer = try target(operation)
            let start = now()
            if let latest = pointer.map({ waitDeadline(deadline, for: $0.gesture, from: start) }), start < latest {
                try await sendPrepare(pointer, latest)
                try verify(operation)
                operation = try await resolve()
            } else {
                try await sendPrepare(pointer, nil)
            }
        }
        return try await perform(operation)
    }

    /// Runs an operation that has no position and nothing more to resolve: a request that asked for it sends its
    /// `prepare` frame, and `perform` acts without waiting.
    static func execute<Outcome>(sendPrepare: Send?, isolation: isolated (any Actor)? = #isolation,
                                 perform: () async throws -> Outcome) async throws -> Outcome {
        try await execute(sendPrepare: sendPrepare, deadline: .now, isolation: isolation,
                          resolve: {}, target: { _ in nil }, verify: { _ in }, perform: { _ in try await perform() })
    }

    /// Calls `send`, then returns when the client answers `dispatch`, when `latest` passes, or when the request's
    /// task is cancelled.
    func wait(until latest: ContinuousClock.Instant, send: () -> Void) async {
        let (answers, answer) = AsyncStream<Void>.makeStream()
        self.answer = answer
        defer { self.answer = nil }
        send()
        let expiry = Task {
            try? await Task.sleep(until: latest, clock: .continuous)
            answer.finish()
        }
        defer { expiry.cancel() }
        for await _ in answers { break }
    }

    /// The client answered the `prepare` frame of the active request; a call without a pending wait does nothing.
    func dispatch() { answer?.yield() }

    /// The `prepare` frame of request `requestID`: whether the request waits for the client's answer, and the pointer
    /// input of `target` when the operation has one.
    nonisolated static func frame(requestID: String, target: PointerTarget?, wait: Bool) -> JSONValue {
        var frame: [String: JSONValue] = ["type": .string("prepare"), "requestId": .string(requestID), "wait": .bool(wait)]
        guard let target else { return .object(frame) }
        let gesture: [String: JSONValue]
        switch target.gesture {
        case .move: gesture = ["kind": .string("move")]
        case .click(let count, let holdMs):
            gesture = ["kind": .string("click"), "count": .number(Double(count)), "holdMs": .number(Double(holdMs))]
        case .drag(let to, let durationMs):
            gesture = ["kind": .string("drag"), "toX": .number(to.x), "toY": .number(to.y), "durationMs": .number(Double(durationMs))]
        }
        frame["pointer"] = .object(["x": .number(target.position.x), "y": .number(target.position.y), "gesture": .object(gesture)])
        return .object(frame)
    }
}
