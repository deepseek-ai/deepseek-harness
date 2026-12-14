import AppKit

extension PointerGesture: Decodable {
    private enum Key: String, CodingKey { case kind, count, holdMs, toX, toY, durationMs }

    /// The `gesture` object of a `point` instruction, with the fields of the Computer Use helper's `prepare` frame.
    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: Key.self)
        switch try fields.decode(String.self, forKey: .kind) {
        case "move": self = .move
        case "click":
            self = .click(count: try fields.decode(Int.self, forKey: .count), hold: try fields.decode(Int.self, forKey: .holdMs))
        case "drag":
            self = .drag(
                to: CGPoint(x: try fields.decode(Double.self, forKey: .toX), y: try fields.decode(Double.self, forKey: .toY)),
                milliseconds: try fields.decode(Int.self, forKey: .durationMs))
        default: throw DecodingError.dataCorruptedError(forKey: .kind, in: fields, debugDescription: "Unknown gesture kind")
        }
    }
}

/// One JSON line from the Host. `configure` requires `reducedMotion`; `point` requires `owner`, `window`, `pointer`
/// and `timeoutMs`; `settle` requires `owner` and `window`; `clear` requires `owner`.
/// `watch` requires `watch`, `owner` and `window`. Its optional `document` is the origin for a transient.
/// `unwatch` requires only `watch` in addition to the instruction ID and method.
/// A matching `play` supplies the plan for a suspended `point`.
struct Instruction: Decodable {
    struct Pointer: Decodable {
        let x: Double
        let y: Double
        let gesture: PointerGesture
    }
    let id: Int
    let method: String
    let owner: String?
    let window: String?
    let document: String?
    let pointer: Pointer?
    let timeoutMs: Int?
    let reducedMotion: Bool?
    let watch: Int?
    let plan: PointerMotion.Plan?
}

/// Runs each instruction and answers it with one JSON line: `{"id"}`, or `{"id","error"}` for a refused instruction.
@MainActor final class Animator {
    private let reply: ([String: Any]) -> Void

    private var waiting: [Int: AsyncStream<PointerMotion.Plan>.Continuation] = [:]

    private func plan(_ id: Int, sample: [String: Any], until deadline: ContinuousClock.Instant) async -> PointerMotion.Plan? {
        let (stream, continuation) = AsyncStream<PointerMotion.Plan>.makeStream()
        waiting[id] = continuation
        let expiry = Task {
            do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
            continuation.finish()
        }
        defer {
            expiry.cancel()
            waiting[id] = nil
            continuation.finish()
        }
        reply(sample)
        var iterator = stream.makeAsyncIterator()
        return await iterator.next()
    }

    init(reply: @escaping ([String: Any]) -> Void) { self.reply = reply }

    func accept(_ line: String) {
        let data = Data(line.utf8)
        guard let instruction = try? JSONDecoder().decode(Instruction.self, from: data) else {
            if let id = ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["id"] as? Int {
                reply(["id": id, "error": "The instruction has a missing or invalid field."])
            } else {
                fputs("dsh-cua-animator: ignored a line without a numeric id.\n", stderr)
            }
            return
        }
        let id = instruction.id
        let window = instruction.window.flatMap { UInt32($0) }
        switch instruction.method {
        case "watch":
            let document = instruction.document.flatMap { UInt32($0) }
            guard let key = instruction.watch, key > 0, let owner = instruction.owner, let window,
                  instruction.document == nil || document != nil else { break }
            WindowFeedback.shared.sharing.watch(key, owner: owner, target: window, document: document)
            WindowFeedback.shared.refresh()
            reply(["id": id])
            return
        case "unwatch":
            guard let key = instruction.watch, key > 0 else { break }
            WindowFeedback.shared.sharing.unwatch(key)
            WindowFeedback.shared.refresh()
            reply(["id": id])
            return
        case "configure":
            guard let reducedMotion = instruction.reducedMotion else { break }
            WindowFeedback.shared.setReducedMotion(reducedMotion)
            reply(["id": id])
            return
        case "play":
            if let plan = instruction.plan, plan.valid { waiting[id]?.yield(plan) }
            waiting[id]?.finish()
            return
        case "point":
            guard let owner = instruction.owner, let window, let pointer = instruction.pointer,
                let timeout = instruction.timeoutMs, timeout > 0
            else { break }
            let latest = ContinuousClock.now.advanced(by: .milliseconds(timeout))
            Task {
                try? await WindowFeedback.shared.point(
                    window, at: CGPoint(x: pointer.x, y: pointer.y), gesture: pointer.gesture, owner: owner, sequence: id,
                    deadline: latest, planFor: { sample in await self.plan(id, sample: sample, until: latest) })
                reply(["id": id])
            }
            return
        case "settle":
            guard let owner = instruction.owner, let window else { break }
            WindowFeedback.shared.finishedInput(owner: owner)
            WindowFeedback.shared.light(window, owner: owner)
            reply(["id": id])
            return
        case "clear":
            guard let owner = instruction.owner else { break }
            WindowFeedback.shared.clear(owner: owner)
            reply(["id": id])
            return
        default: break
        }
        reply(["id": id, "error": "Unknown method, or a missing or invalid field."])
    }
}

@main private enum AnimatorMain {
    @MainActor static func main() {
        signal(SIGPIPE, SIG_IGN)
        let application = NSApplication.shared
        application.setActivationPolicy(.accessory)
        func write(_ answer: [String: Any]) {
            guard var line = try? JSONSerialization.data(withJSONObject: answer) else { return }
            line.append(0x0A)
            // A Host that has gone closes standard input next, which ends this process.
            try? FileHandle.standardOutput.write(contentsOf: line)
        }
        let animator = Animator(reply: write)
        WindowFeedback.shared.sharing.publish = { watch, panel in
            var event: [String: Any] = ["event": "cursor", "watch": watch, "cursor": NSNull()]
            if let cue = panel?.cue {
                let data: [String: Any] = [
                    "sequence": cue.sequence, "startedAt": cue.startedAt, "reducedMotion": cue.reducedMotion,
                    "fromX": cue.from.x, "fromY": cue.from.y, "x": cue.point.x, "y": cue.point.y,
                    "toX": cue.end.x, "toY": cue.end.y, "travelMs": cue.travelMs, "drag": cue.drag,
                    "clicks": cue.clicks, "contactMs": cue.contactMs, "dispatchMs": cue.dispatchMs,
                    "releaseMs": cue.releaseMs,
                ]
                event["cursor"] = data
            }
            if let rect = panel?.rect {
                event["rect"] = ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height]
            }
            write(event)
        }
        DispatchQueue.global(qos: .userInitiated).async {
            while let line = readLine(strippingNewline: true) {
                DispatchQueue.main.async { MainActor.assumeIsolated { animator.accept(line) } }
            }
            // The Host closed the connection: every border and pointer leaves with the process.
            exit(0)
        }
        application.run()
    }
}
