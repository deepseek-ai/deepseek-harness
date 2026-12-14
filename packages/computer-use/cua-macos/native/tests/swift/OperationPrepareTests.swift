// A request that sends a prepare frame resolves first, waits for the client within its bound, and makes its checks again before it acts.
import Darwin
import Foundation
import Testing
@testable import CuaNative

@MainActor @Test func prepareWaitReturnsWhenTheClientAnswers() async {
    let operationPrepare = OperationPrepare()
    var sent = 0
    let started = ContinuousClock.now
    let waiting = Task { @MainActor in
        await operationPrepare.wait(until: .now.advanced(by: .seconds(30))) { sent += 1 }
    }
    // The wait registers before it sends, so an answer that follows the frame always finds it.
    while sent == 0 { await Task.yield() }
    operationPrepare.dispatch()
    await waiting.value
    #expect(sent == 1)
    #expect(ContinuousClock.now - started < .seconds(10))
}

@MainActor @Test func prepareWaitEndsAtItsDeadlineWithoutAnAnswer() async {
    let operationPrepare = OperationPrepare()
    let latest = ContinuousClock.now.advanced(by: .milliseconds(50))
    await operationPrepare.wait(until: latest) {}
    #expect(ContinuousClock.now >= latest)
    // An answer that arrives after the wait ended is ignored.
    operationPrepare.dispatch()
}

@MainActor @Test func prepareWaitEndsWhenTheRequestIsCancelled() async {
    let operationPrepare = OperationPrepare()
    var sent = false
    let started = ContinuousClock.now
    let waiting = Task { @MainActor in
        await operationPrepare.wait(until: .now.advanced(by: .seconds(30))) { sent = true }
    }
    while !sent { await Task.yield() }
    waiting.cancel()
    await waiting.value
    #expect(ContinuousClock.now - started < .seconds(10))
}

@Test(arguments: [
    (PointerGesture.move, JSONValue.object(["kind": .string("move")])),
    (.click(count: 2, holdMs: 150), .object(["kind": .string("click"), "count": .number(2), "holdMs": .number(150)])),
    (.drag(to: WindowPoint(x: 40.5, y: 30), durationMs: 200),
     .object(["kind": .string("drag"), "toX": .number(40.5), "toY": .number(30), "durationMs": .number(200)])),
])
func prepareFrameNamesTheRequestWhetherItWaitsAndItsPointerInput(_ gesture: PointerGesture, _ expected: JSONValue) {
    let target = PointerTarget(windowID: 7, position: WindowPoint(x: 12.5, y: 30), gesture: gesture)
    #expect(OperationPrepare.frame(requestID: "call-1", target: target, wait: true) == .object([
        "type": .string("prepare"), "requestId": .string("call-1"), "wait": .bool(true),
        "pointer": .object(["x": .number(12.5), "y": .number(30), "gesture": expected]),
    ]))
}

@Test func prepareFrameWithoutPointerInputCarriesNone() {
    #expect(OperationPrepare.frame(requestID: "call-1", target: nil, wait: false) == .object([
        "type": .string("prepare"), "requestId": .string("call-1"), "wait": .bool(false),
    ]))
}

@Test func prepareWaitLastsAtMostTwoSecondsAndLeavesTimeForTheGesture() {
    let now = ContinuousClock.now
    #expect(OperationPrepare.waitDeadline(now.advanced(by: .seconds(60)), for: .move, from: now) == now.advanced(by: .seconds(2)))
    #expect(OperationPrepare.waitDeadline(now.advanced(by: .seconds(3)), for: .move, from: now) == now.advanced(by: .seconds(2)))
    let deadline = now.advanced(by: .milliseconds(2750))
    #expect(OperationPrepare.waitDeadline(deadline, for: .move, from: now) == deadline.advanced(by: .milliseconds(-1000)))
    #expect(OperationPrepare.waitDeadline(deadline, for: .click(count: 2, holdMs: 300), from: now) == deadline.advanced(by: .milliseconds(-1600)))
    #expect(OperationPrepare.waitDeadline(deadline, for: .drag(to: WindowPoint(x: 10, y: 20), durationMs: 750), from: now)
        == deadline.advanced(by: .milliseconds(-1750)))
}

@Test(arguments: [(0.0, 0.0, true), (299.5, 199.5, true), (300.0, 100.0, false), (100.0, 200.0, false), (-1.0, 100.0, false), (100.0, -1.0, false)])
func onlyAPositionInsideTheWindowIsPointerInput(_ x: Double, _ y: Double, _ inside: Bool) {
    let target = PointerTarget(windowID: 7, position: WindowPoint(x: x, y: y), gesture: .move)
    #expect(OperationPrepare.inWindow(target, width: 300, height: 200) == inside)
}

/// What one run of an operation did, in order, and how long each prepare frame that waits could wait for its answer.
@MainActor private final class Steps {
    var values: [String] = []
    var waits: [Duration] = []
}

/// Runs one operation whose request has `remaining` until its deadline. The first resolve returns "operation" and
/// the one after a wait returns "current"; `during` runs while the request waits for the client's answer.
@MainActor private func run(_ steps: Steps, sendsPrepare: Bool = true, target: PointerTarget? = nil,
                            remaining: Duration = .seconds(5), resolve: () throws -> Void = {},
                            verify: () throws -> Void = {}, during: @escaping @MainActor () throws -> Void = {}) async throws -> String {
    let now = ContinuousClock.now
    let sendPrepare: OperationPrepare.Send = { @MainActor target, latest in
        steps.values.append("prepare" + (target.map { " \($0.windowID)" } ?? "") + (latest == nil ? "" : " waiting"))
        guard let latest else { return }
        steps.waits.append(now.duration(to: latest))
        try during()
    }
    var resolved = 0
    return try await OperationPrepare.execute(
        sendPrepare: sendsPrepare ? sendPrepare : nil, deadline: now.advanced(by: remaining), now: { now },
        resolve: { () throws -> String in
            steps.values.append("resolve")
            try resolve()
            resolved += 1
            return resolved == 1 ? "operation" : "current"
        },
        target: { (operation: String) throws -> PointerTarget? in steps.values.append("target \(operation)"); return target },
        verify: { (operation: String) throws -> Void in steps.values.append("verify \(operation)"); try verify() },
        perform: { (operation: String) throws -> String in steps.values.append("perform \(operation)"); return "result" })
}

private let pointer = PointerTarget(windowID: 7, position: WindowPoint(x: 20, y: 30), gesture: .move)

@MainActor @Test func aRequestWithPointerInputResolvesWaitsVerifiesResolvesAgainThenPerforms() async throws {
    let steps = Steps()
    #expect(try await run(steps, target: pointer) == "result")
    #expect(steps.values == ["resolve", "target operation", "prepare 7 waiting", "verify operation", "resolve", "perform current"])
    #expect(steps.waits == [.seconds(2)])
    steps.values = []
    steps.waits = []
    #expect(try await run(steps, target: pointer, remaining: .milliseconds(2500)) == "result")
    #expect(steps.waits == [.milliseconds(1500)])
}

@MainActor @Test func aCheckThatFailsAfterTheWaitRefusesTheOperationBeforeItActs() async throws {
    // Another application takes the foreground while the request waits for the client's answer.
    let target = try NativePlatform.identity(getpid())
    var front: Int32? = target.pid
    let keyboard = KeyboardInput(post: { _, _ in Issue.record("Input was posted") }, textEventInterval: 0, held: HeldInputs(), connection: UUID(),
        system: SystemKeyboardInput(post: { _ in Issue.record("Input was posted") }, keyState: { _ in false }, foreground: { front }))
    let steps = Steps()
    await #expect(throws: NativeFailure.self) {
        try await run(steps, target: pointer, resolve: {
            _ = try keyboard.validateKeyDown("a", app: "editor", useSystemInput: true, recipient: { target })
        }, during: { front = target.pid + 1 })
    }
    #expect(steps.values == ["resolve", "target operation", "prepare 7 waiting", "verify operation", "resolve"])
}

@MainActor @Test func aRequestThatIsRefusedATurnAfterTheWaitChecksAndPostsNothing() async {
    let steps = Steps()
    await #expect(throws: NativeFailure.self) {
        try await run(steps, target: pointer, during: {
            throw NativeFailure(code: "USER_ACTIVE", message: "Recent user input on this Mac. click was not performed.")
        })
    }
    #expect(steps.values == ["resolve", "target operation", "prepare 7 waiting"])
}

@MainActor @Test func aRequestThatAskedForNoPrepareFrameSendsNoneAndReadsNoTarget() async throws {
    let steps = Steps()
    #expect(try await run(steps, sendsPrepare: false, target: pointer) == "result")
    #expect(steps.values == ["resolve", "perform operation"])
}

@MainActor @Test func anOperationWithoutAPositionOrTimeToWaitSendsItsFrameAndPerformsAtOnce() async throws {
    let steps = Steps()
    #expect(try await run(steps) == "result")
    #expect(steps.values == ["resolve", "target operation", "prepare", "perform operation"])
    steps.values = []
    #expect(try await run(steps, target: pointer, remaining: .seconds(1)) == "result")
    #expect(steps.values == ["resolve", "target operation", "prepare 7", "perform operation"])
    steps.values = []
    let drag = PointerTarget(windowID: 7, position: pointer.position, gesture: .drag(to: WindowPoint(x: 40, y: 30), durationMs: 4000))
    #expect(try await run(steps, target: drag) == "result")
    #expect(steps.values == ["resolve", "target operation", "prepare 7", "perform operation"])
    #expect(steps.waits.isEmpty)
}

@MainActor @Test func anOperationWithNothingToResolveSendsItsFrameThenPerforms() async throws {
    let steps = Steps()
    let sendPrepare: OperationPrepare.Send = { @MainActor target, latest in
        steps.values.append(target == nil && latest == nil ? "prepare" : "unexpected")
    }
    #expect(try await OperationPrepare.execute(sendPrepare: sendPrepare) { steps.values.append("perform"); return "result" } == "result")
    #expect(try await OperationPrepare.execute(sendPrepare: nil) { steps.values.append("perform"); return "result" } == "result")
    #expect(steps.values == ["prepare", "perform", "perform"])
}

@MainActor @Test func aCheckThatFailsInResolveSendsNoPrepare() async {
    let steps = Steps()
    await #expect(throws: NativeFailure.self) {
        try await run(steps, target: pointer, resolve: { throw NativeFailure(code: "INVALID_ARGUMENT", message: "Point is outside the selected window") })
    }
    #expect(steps.values == ["resolve"])
}

@MainActor @Test func aWindowThatChangedDuringTheWaitRefusesTheOperation() async {
    let steps = Steps()
    await #expect(throws: NativeFailure.self) {
        try await run(steps, target: pointer, verify: { throw NativeFailure(code: "WINDOW_CHANGED", message: "Window moved or resized") })
    }
    #expect(steps.values == ["resolve", "target operation", "prepare 7 waiting", "verify operation"])
}
