// Quartz HID activity is desktop-wide. Agent window activity is tracked separately by the shared helper.
import CoreGraphics
import Foundation

@MainActor final class DesktopInputActivity {
    struct Sample {
        let type: CGEventType
        let count: UInt32
        let age: Double
    }

    private static let types: [CGEventType] = [
        .keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel, .mouseMoved,
        .leftMouseDragged, .rightMouseDragged, .otherMouseDragged,
    ]
    private let sample: @MainActor () -> Sample?
    private let backoff: () async throws -> Void
    private var reported: (CGEventType, UInt32)?
    private var skipped = Set<String>()

    init(sample: @escaping @MainActor () -> Sample? = DesktopInputActivity.latest,
         backoff: @escaping () async throws -> Void = { try await Task.sleep(for: .seconds(2)) }) {
        self.sample = sample
        self.backoff = backoff
    }

    static func latest() -> Sample? {
        var latest: Sample?
        for type in types {
            let count = CGEventSource.counterForEventType(.hidSystemState, eventType: type)
            guard count != 0 else { continue }
            let age = CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: type)
            if age.isFinite && age >= 0 && age < (latest?.age ?? .infinity) {
                latest = Sample(type: type, count: count, age: age)
            }
        }
        return latest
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
            if guarded, let input = self.sample(), input.age < 0.3 { throw Busy() }
        }
        do { return try await submit(check) } catch is Busy {
            // Release the desktop slot before waiting for the next check.
        }
        try await backoff()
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
    /// Agent events update the login session's state. The HID state is reserved for physical input.
    static func agentInput() throws -> CGEventSource {
        guard let source = CGEventSource(stateID: .combinedSessionState) else {
            throw NativeFailure(code: "NATIVE_ERROR", message: "Could not create an Agent input event source")
        }
        return source
    }
}
