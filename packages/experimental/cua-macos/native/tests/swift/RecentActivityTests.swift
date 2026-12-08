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
    var notices: [String] = []
    for (owner, name) in [(a, "A"), (b, "B")] {
        history.connect(owner, durationMs: 30_000) { handle, window, source in
            notices.append("\(name):\(handle):\(window):\(source)")
        }
    }
    history.dispatched(target, handle: "a", owner: a)
    history.arm(otherWindow, handle: "a", owner: a)
    time += 29 * second
    history.dispatched(target, handle: "a", owner: a)
    time += 2 * second
    history.arm(target, handle: "b", owner: b)
    #expect(notices.isEmpty)
    history.dispatched(target, handle: "b", owner: b)
    history.recordExternal(target, eventUptime: time)
    history.recordExternal(target, eventUptime: time)
    history.recordExternal(otherWindow, eventUptime: time)
    #expect(notices == ["A:a:10:agent", "B:b:10:external-input"])
    history.arm(target, handle: "a", owner: a)
    history.arm(otherWindow, handle: "a", owner: a)
    history.dispatched(otherWindow, handle: "unwatched", owner: UUID())
    history.recordExternal(target, eventUptime: time)
    #expect(notices.suffix(2) == ["A:a:11:agent", "A:a:10:external-input"])
    #expect(!history.hasInterests)
}

@Test @MainActor func windowWatchUsesTheEventTimeAndProcessLifetime() throws {
    var current = second, awake = second
    let history = RecentActivity(now: { current }, uptime: { awake }, monitoring: { _ in })
    let owner = UUID()
    var sources: [String] = []
    #expect(try HelperConfiguration(arguments: []).recentActivityWindowMs == 30_000)
    history.connect(owner, durationMs: 1001) { _, _, source in sources.append(source) }
    history.arm(target, handle: "app", owner: owner)
    history.recordExternal(target, eventUptime: awake - 1)
    history.recordExternal(target, eventUptime: awake + 1)
    let reused = ActivityTarget(process: .init(pid: 42, startedSeconds: 2, startedMicroseconds: 0), windowID: 10)
    history.dispatched(reused, handle: "new", owner: UUID())
    current += 1_001_000_000
    history.recordExternal(target, eventUptime: awake)
    #expect(sources.isEmpty)
    history.arm(target, handle: "app", owner: owner)
    current += 1_001_000_000
    awake += 1_001_000_000
    history.recordExternal(target, eventUptime: awake - 1)
    #expect(sources == ["external-input"])
    history.arm(target, handle: "app", owner: owner)
    history.disconnect(owner)
    history.dispatched(target, handle: "off", owner: UUID())
    #expect(!history.hasInterests)
    #expect(sources.count == 1)
}

@Test(.timeLimit(.minutes(1))) @MainActor func idleWatchReleasesTheMonitorAtExpiry() async throws {
    let ended = AsyncStream<Void>.makeStream()
    let history = RecentActivity { if !$0 { ended.continuation.finish() } }
    let owner = UUID()
    history.connect(owner, durationMs: 1) { _, _, _ in Issue.record("Expiry emitted a notice") }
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
    var sources: [String] = []
    history.connect(owner, durationMs: 30_000) { _, _, source in sources.append(source) }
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
    #expect(sources.isEmpty)
    event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: 10)
    monitor.receive(.leftMouseDown, event: event)
    monitor.receive(.scrollWheel, event: event)
    #expect(sources == ["external-input"])
}

@Test @MainActor func externalTypingUsesTheKeyWindowOfTheReceivingProcess() throws {
    let time = second
    let history = RecentActivity(now: { time }, uptime: { time }, monitoring: { _ in })
    let owner = UUID(), pid = getpid()
    let process = try NativePlatform.identity(pid)
    var notices: [UInt32] = []
    history.connect(owner, durationMs: 30_000) { _, window, _ in notices.append(window) }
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
    #expect(notices.isEmpty)
    key.setIntegerValueField(.eventSourceUnixProcessID, value: 0)
    monitor.receive(.keyDown, event: key)
    monitor.receive(.keyUp, event: key)
    #expect(notices == [11])
    focused = 10
    monitor.receive(.flagsChanged, event: key)
    #expect(notices == [11, 10])
}
