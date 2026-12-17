// Watch intervals use event time on the monotonic clock, including time spent asleep.
import CoreGraphics
import Foundation
import Testing
@testable import CuaNative

private let process = ProcessIdentity(pid: 42, startedSeconds: 1, startedMicroseconds: 0)
private let target = ActivityTarget(process: process, windowID: 10)
private let otherWindow = ActivityTarget(process: process, windowID: 11)
private let second: UInt64 = 1_000_000_000

@Test @MainActor func firstOtherInputConsumesEachOwnersWindowWatch() {
    var time = second
    let history = RecentActivity(now: { time }, uptime: { time }, monitoring: { _ in })
    let a = UUID(), b = UUID()
    history.connect(a, durationMs: 30_000)
    history.connect(b, durationMs: 30_000)
    history.dispatched(target, handle: "a", owner: a)
    history.arm(otherWindow, handle: "a", owner: a)
    time += 29 * second
    history.dispatched(target, handle: "a", owner: a)
    time += 2 * second
    history.arm(target, handle: "b", owner: b)
    #expect(history.take(owner: a).isEmpty && history.take(owner: b).isEmpty)
    history.dispatched(target, handle: "b", owner: b)
    history.recordExternal(target, eventUptime: time)
    history.recordExternal(target, eventUptime: time)
    history.recordExternal(otherWindow, eventUptime: time)
    #expect(history.take(owner: a).map { $0["source"] } == [.string("agent")])
    #expect(history.take(owner: b).map { $0["source"] } == [.string("external-input")])
    history.arm(target, handle: "a", owner: a)
    history.arm(otherWindow, handle: "a", owner: a)
    history.dispatched(otherWindow, handle: "unwatched", owner: UUID())
    history.recordExternal(target, eventUptime: time)
    #expect(history.take(owner: a).map { $0["windowId"] } == [.string("11"), .string("10")])
    #expect(!history.hasInterests)
}

@Test(arguments: [0, 30_000]) @MainActor func simulatedDispatchAffectsOnlyPeerWatchesAndInputGaps(duration: Int) {
    var time = 10.0
    let events = SystemInputEvents(now: { time }, idleSeconds: { _, _ in time })
    let history = RecentActivity(monitoring: { _ in })
    let reader = UUID(), actor = UUID()
    history.connect(reader, durationMs: 30_000)
    history.connect(actor, durationMs: duration, simulation: events)
    defer { history.disconnect(reader); history.disconnect(actor) }
    history.arm(target, handle: "reader", owner: reader)
    history.arm(target, handle: "actor", owner: actor)
    let down = history.beginAction(target, owner: actor)
    #expect(events.idleTime(.all, excluding: reader) == 10)
    #expect(history.take(owner: reader).isEmpty)
    down()
    #expect(history.take(owner: reader).map { $0["source"] } == [.string("external-input")])
    #expect(events.idleTime(.all, excluding: reader) == 0)
    #expect(events.idleTime(.keyboard, excluding: reader) == 10)
    #expect(events.idleTime(.all, excluding: actor) == 10)
    history.arm(target, handle: "reader", owner: reader)
    history.dispatched(target, handle: "actor", owner: actor)
    #expect(history.take(owner: reader).map { $0["source"] } == [.string("external-input")])
    #expect(history.take(owner: actor).isEmpty)
    #expect(history.hasInterests == (duration > 0))
    time += 1
    history.beginAction(target, owner: reader)()
    #expect(events.idleTime(.all, excluding: UUID()) == 1)
}

@Test func eachProbeExcludesOnlyItsOwnConnectionAcrossRepeatedPosts() {
    var time = 10.0
    let events = SystemInputEvents(now: { time }, idleSeconds: { _, _ in time })
    let a = UUID(), b = UUID()
    events.recordSimulatedInput(owner: a, keyboard: true)
    time += 0.25
    events.recordSimulatedInput(owner: b, keyboard: true)
    time += 0.125
    events.recordSimulatedInput(owner: b, keyboard: true)
    #expect(events.idleTime(.keyboard, excluding: b) == 0.375)
    #expect(events.idleTime(.all, excluding: b) == 0.375)
    time += 0.125
    events.recordSimulatedInput(owner: a, keyboard: false)
    #expect(events.idleTime(.all, excluding: a) == 0.125)
    #expect(events.idleTime(.keyboard, excluding: b) == 0.5)
    #expect(events.idleTime(.all, excluding: UUID()) == 0)
}

@Test @MainActor func cancelledSimulatedTypingRestartsTheKeyboardGapWithoutWindowWatches() async throws {
    var time = 10.0
    var hardware = 0.0
    let events = SystemInputEvents(now: { time }, idleSeconds: { _, _ in time - hardware })
    let reader = UUID(), actor = UUID()
    let cancellation = CancellationLatch()
    var posted: [CGEventType] = []
    let keys = KeyboardInput(post: { event, _ in
        posted.append(event.type)
        time += 0.25
        if posted.count == 3 { cancellation.cancel() }
    }, textEventInterval: 0, connection: actor, simulation: events, checkCancellation: cancellation.check)
    let text = try keys.resolveText("abc", to: process.pid)
    #expect(events.idleTime(.keyboard, excluding: reader) == 10)
    #expect(throws: NativeFailure.self) { try keys.post(text) }
    #expect(posted == [.keyDown, .keyUp, .keyDown, .keyUp])
    #expect(events.idleTime(.keyboard, excluding: actor) == 11)
    #expect(events.idleTime(.all, excluding: reader) == 0)
    var tick = ContinuousClock.now
    var waits: [Duration] = []
    let desktop = DesktopInputActivity(configuration: try HelperConfiguration(arguments: []), sample: { scope in
        events.idleTime(scope, excluding: reader)
    }, now: { tick }, backoff: { delay in
        waits.append(delay)
        tick += delay
        time += 1
    })
    _ = try await desktop.perform("activate", protection: .window) { _, check in try check(); return .null }
    #expect(waits == [.seconds(1)])
    hardware = time - 0.5
    #expect(events.idleTime(.keyboard, excluding: reader) == 0.5)
    #expect(events.idleTime(.keyboard, excluding: actor) == 0.5)
}

@Test @MainActor func windowWatchUsesTheEventTimeAndProcessLifetime() throws {
    var current = second, awake = second
    let history = RecentActivity(now: { current }, uptime: { awake }, monitoring: { _ in })
    let owner = UUID()
    #expect(try HelperConfiguration(arguments: []).recentActivityWindowMs == 30_000)
    history.connect(owner, durationMs: 1001)
    history.arm(target, handle: "app", owner: owner)
    history.recordExternal(target, eventUptime: awake - 1)
    history.recordExternal(target, eventUptime: awake + 1)
    let reused = ActivityTarget(process: .init(pid: 42, startedSeconds: 2, startedMicroseconds: 0), windowID: 10)
    history.dispatched(reused, handle: "new", owner: UUID())
    current += 1_001_000_000
    history.recordExternal(target, eventUptime: awake)
    #expect(history.take(owner: owner).isEmpty)
    history.arm(target, handle: "app", owner: owner)
    current += 1_001_000_000
    awake += 1_001_000_000
    history.recordExternal(target, eventUptime: awake - 1)
    #expect(history.take(owner: owner).map { $0["source"] } == [.string("external-input")])
    history.arm(target, handle: "app", owner: owner)
    history.disconnect(owner)
    history.dispatched(target, handle: "off", owner: UUID())
    #expect(!history.hasInterests)
    #expect(history.take(owner: owner).isEmpty)
}

@Test(.timeLimit(.minutes(1))) @MainActor func idleWatchReleasesTheMonitorAtExpiry() async throws {
    let ended = AsyncStream<Void>.makeStream()
    let history = RecentActivity { if !$0 { ended.continuation.finish() } }
    let owner = UUID()
    history.connect(owner, durationMs: 1)
    history.arm(target, handle: "app", owner: owner)
    #expect(history.hasInterests)
    for await _ in ended.stream {}
    #expect(!history.hasInterests)
}

@Test @MainActor func attributedExternalClicksAndScrollingConsumeAWatch() throws {
    var time = second
    let history = RecentActivity(now: { time }, uptime: { time }, monitoring: { _ in })
    let owner = UUID()
    let target = ActivityTarget(process: try NativePlatform.identity(getpid()), windowID: 10)
    history.connect(owner, durationMs: 30_000)
    history.arm(target, handle: "app", owner: owner)
    let monitor = ExternalInputMonitor(activity: history, ownerOfWindow: { $0 == 10 ? getpid() : nil })
    let event = try #require(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: .zero, mouseButton: .left))
    event.setIntegerValueField(.eventTargetUnixProcessID, value: Int64(getpid()))
    time += second
    event.timestamp = time
    event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: 10)
    event.setIntegerValueField(.eventSourceUnixProcessID, value: Int64(getpid()))
    monitor.receive(.leftMouseDown, event: event)
    event.setIntegerValueField(.eventSourceUnixProcessID, value: 0)
    event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: 0)
    monitor.receive(.scrollWheel, event: event)
    #expect(history.take(owner: owner).isEmpty)
    event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: 10)
    monitor.receive(.leftMouseDown, event: event)
    monitor.receive(.scrollWheel, event: event)
    #expect(history.take(owner: owner).map { $0["source"] } == [.string("external-input")])
}

@Test @MainActor func externalTypingUsesTheKeyWindowOfTheReceivingProcess() throws {
    let time = second
    let history = RecentActivity(now: { time }, uptime: { time }, monitoring: { _ in })
    let owner = UUID(), pid = getpid()
    let process = try NativePlatform.identity(pid)
    history.connect(owner, durationMs: 30_000)
    for id: UInt32 in [10, 11] { history.arm(ActivityTarget(process: process, windowID: id), handle: "app", owner: owner) }
    var focused: UInt32? = nil
    let monitor = ExternalInputMonitor(activity: history, ownerOfWindow: { id in [10, 11].contains(id) ? pid : nil },
                                       keyWindow: { $0 == pid ? focused : nil })
    let key = try #require(CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true))
    key.timestamp = time
    key.setIntegerValueField(.eventSourceUnixProcessID, value: 0)
    key.setIntegerValueField(.eventTargetUnixProcessID, value: Int64(pid))
    key.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: 10)
    monitor.receive(.keyDown, event: key)
    focused = 12
    monitor.receive(.keyDown, event: key)
    focused = 11
    key.setIntegerValueField(.eventSourceUnixProcessID, value: Int64(pid))
    monitor.receive(.keyDown, event: key)
    #expect(history.take(owner: owner).isEmpty)
    key.setIntegerValueField(.eventSourceUnixProcessID, value: 0)
    monitor.receive(.keyDown, event: key)
    monitor.receive(.keyUp, event: key)
    #expect(history.take(owner: owner).map { $0["windowId"] } == [.string("11")])
    focused = 10
    monitor.receive(.flagsChanged, event: key)
    #expect(history.take(owner: owner).map { $0["windowId"] } == [.string("10")])
}

@Test @MainActor func lateActionCompletionMatchesTheWatchAtDispatch() {
    var time = second
    let history = RecentActivity(now: { time }, monitoring: { _ in })
    let a = UUID(), b = UUID(), reader = UUID(), key = UUID()
    history.connect(a, durationMs: 30_000, readKey: key)
    history.arm(target, handle: "a", owner: a)
    time += 29 * second
    let pressed = history.beginAction(target, owner: b)
    time += 5 * second
    pressed()
    pressed()
    #expect(history.take(owner: reader, readKey: UUID()).isEmpty)
    #expect(history.take(owner: reader, readKey: key).count == 1)
    #expect(history.take(owner: a).isEmpty)
}

@Test @MainActor func anActionReachesAWatchThatBeganBeforeItsDispatch() {
    var time = second
    let history = RecentActivity(now: { time }, monitoring: { _ in })
    let a = UUID(), b = UUID()
    history.connect(a, durationMs: 30_000)
    let pressed = history.beginAction(target, owner: b)
    // Another client reads the window while the acting request waits for its client's answer.
    time += second
    history.arm(target, handle: "a", owner: a)
    time += second
    pressed()
    pressed()
    #expect(history.take(owner: a).count == 1)
    #expect(history.take(owner: b).isEmpty)
}

@Test @MainActor func readsCaptureInterveningInputAndRestoreThePreviousWatchOnFailure() async throws {
    var time = second
    let history = RecentActivity(now: { time }, uptime: { time }, monitoring: { _ in })
    let owner = UUID()
    history.connect(owner, durationMs: 1000)
    func read(fail: Bool, input: Bool) async throws {
        _ = try await history.withObservation(target, handle: "app", owner: owner) {
            time += 1
            if input { history.recordExternal(target, eventUptime: time) }
            if fail { throw CancellationError() }
            return .null
        }
    }
    await #expect(throws: CancellationError.self) { try await read(fail: true, input: true) }
    #expect(history.take(owner: owner).isEmpty && !history.hasInterests)
    try await read(fail: false, input: true)
    #expect(history.take(owner: owner).count == 1 && !history.hasInterests)
    history.arm(target, handle: "app", owner: owner)
    await #expect(throws: CancellationError.self) { try await read(fail: true, input: false) }
    #expect(history.hasInterests)
    try await read(fail: false, input: true)
    #expect(history.take(owner: owner).count == 1 && !history.hasInterests)
    history.arm(target, handle: "app", owner: owner)
    time += second
    await #expect(throws: CancellationError.self) { try await read(fail: true, input: true) }
    #expect(history.take(owner: owner).isEmpty)
}

@Test(.timeLimit(.minutes(1))) @MainActor func aDispatchedActionSurvivesActualTimerCleanupUntilConfirmed() async {
    let expired = AsyncStream<Void>.makeStream()
    let history = RecentActivity { if !$0 { expired.continuation.finish() } }
    let a = UUID()
    history.connect(a, durationMs: 1)
    history.arm(target, handle: "a", owner: a)
    let dispatched = history.beginAction(target, owner: UUID())
    for await _ in expired.stream {}
    #expect(!history.hasInterests)
    dispatched()
    #expect(history.take(owner: a).count == 1)
}

@Test @MainActor func longTextQueriesAndArmsOncePerFocusedWindow() throws {
    for switchFocus in [false, true] {
        var queries = 0, reports = 0, downs = 0, time = second
        var changed = true
        var focus = target
        let owner = UUID()
        let history = RecentActivity(now: { time }, monitoring: { _ in })
        history.connect(owner, durationMs: 30_000)
        var tracker = TextWindowActivity()
        let keys = KeyboardInput(post: { event, _ in
            if event.type == .keyDown {
                downs += 1
                if switchFocus && downs == 100 { focus = otherWindow; changed = true }
            }
        }, textEventInterval: 0)
        try keys.post(keys.resolveText(String(repeating: "a", count: 200), to: process.pid)) { last in
            time += 1
            let invalidated = changed
            changed = false
            tracker.post(last: last, duration: 30 * second, changed: invalidated,
                         resolve: { queries += 1; return focus }, report: { use in
                reports += 1
                history.dispatched(use.target, handle: "app", owner: owner, typing: use)
            }, now: { time })
        }
        #expect(downs == 200)
        #expect(queries == (switchFocus ? 2 : 1))
        #expect(reports == queries)
        history.dispatched(target, handle: nil, owner: UUID())
        history.dispatched(otherWindow, handle: nil, owner: UUID())
        #expect(history.take(owner: owner).map { $0["windowId"] } == (switchFocus ? [.string("10"), .string("11")] : [.string("10")]))
    }
}

@Test @MainActor func textWatchExpiresFromItsLastPostAndRearmsAfterConsumption() {
    var time = second
    let history = RecentActivity(now: { time }, uptime: { time }, monitoring: { _ in })
    let owner = UUID()
    history.connect(owner, durationMs: 1000)
    var tracker = TextWindowActivity()
    var reports = 0
    func post() {
        tracker.post(last: false, duration: second, changed: reports == 0, resolve: { target }, report: { use in
            reports += 1
            history.dispatched(target, handle: "app", owner: owner, typing: use)
        }, now: { time })
    }
    post()
    time += second - 1
    post()
    time += 2
    history.recordExternal(target, eventUptime: time)
    #expect(reports == 1 && history.take(owner: owner).count == 1)
    post()
    #expect(reports == 2)
    time += second - 1
    post()
    // A Quartz event can arrive after a subsequent character has already been posted.
    history.recordExternal(target, eventUptime: time - 1)
    history.recordExternal(target, eventUptime: time)
    #expect(history.take(owner: owner).count == 2)
    post()
    time += second
    history.recordExternal(target, eventUptime: time)
    #expect(history.take(owner: owner).isEmpty)
}

@Test func unobservableTextFocusOnlyReportsIndependentlyVerifiedEndpoints() {
    var tracker = TextWindowActivity(), queries = 0
    var windows: [UInt32] = []
    for i in 0..<200 {
        tracker.post(last: i == 199, duration: second, changed: nil, resolve: {
            queries += 1
            return i == 0 ? target : otherWindow
        }, report: { windows.append($0.target.windowID) })
    }
    #expect(queries == 2 && windows == [10, 11])
}
