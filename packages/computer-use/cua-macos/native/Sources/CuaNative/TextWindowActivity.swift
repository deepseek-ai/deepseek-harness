// Focus invalidation and watch timing for a single process-directed typeText operation.
import ApplicationServices
import Foundation

/// The input worker advances the time locally. The main actor retires the watch on consumption or expiry.
final class TextWindowUse: @unchecked Sendable {
    let target: ActivityTarget
    let start: UInt64
    private let lock = NSLock()
    private var latest: UInt64
    private var open = true

    init(_ target: ActivityTarget, at time: UInt64) {
        self.target = target
        start = time
        latest = time
    }
    func extend(at time: UInt64, duration: UInt64) -> Bool {
        lock.withLock {
            guard open, time - latest < duration else { return false }
            latest = time
            return true
        }
    }
    var lastPost: UInt64 { lock.withLock { latest } }
    /// Re-arm from a later confirmed post when delivery of an earlier external event was delayed.
    func consume(at time: UInt64) -> UInt64? {
        lock.withLock {
            if open && latest > time { return latest }
            open = false
            return nil
        }
    }
    func remaining(at time: UInt64, duration: UInt64) -> UInt64 {
        lock.withLock {
            let age = max(time, latest) - latest
            guard age < duration else { open = false; return 0 }
            return duration - age
        }
    }
}

/// The observer is installed, drained and removed on the synchronous text dispatch worker's run loop.
final class TextFocusChanges {
    private let observer: AXObserver
    private let app: AXUIElement
    private let loop = CFRunLoopGetCurrent()
    private let mode = CFRunLoopMode(rawValue: "org.deepseek-harness.cua.text-focus" as CFString)
    private var dirty = true

    init?(pid: Int32) {
        var value: AXObserver?
        let status = AXObserverCreate(pid, { _, _, _, context in
            guard let context else { return }
            Unmanaged<TextFocusChanges>.fromOpaque(context).takeUnretainedValue().dirty = true
        }, &value)
        guard status == .success, let value else { return nil }
        observer = value
        app = AXUIElementCreateApplication(pid)
        let registered = AXObserverAddNotification(observer, app, kAXFocusedWindowChangedNotification as CFString,
                                                   Unmanaged.passUnretained(self).toOpaque())
        guard registered == .success else { return nil }
        CFRunLoopAddSource(loop, AXObserverGetRunLoopSource(observer), mode)
    }
    func takeChange() -> Bool {
        CFRunLoopRunInMode(mode, 0, false)
        defer { dirty = false }
        return dirty
    }
    deinit {
        CFRunLoopRemoveSource(loop, AXObserverGetRunLoopSource(observer), mode)
        AXObserverRemoveNotification(observer, app, kAXFocusedWindowChangedNotification as CFString)
    }
}

/// Only a newly resolved destination, a consumed watch or a gap past expiry needs a new main-actor report.
struct TextWindowActivity {
    private var current: TextWindowUse?
    private var target: ActivityTarget?
    private var first = true

    mutating func post(last: Bool, duration: UInt64, changed: Bool?, resolve: () -> ActivityTarget?,
                       report: (TextWindowUse) -> Void, now: () -> UInt64 = { clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) }) {
        // Without focus notifications only independently sampled endpoints have an attributable receiver.
        let sample = changed ?? (first || last)
        first = false
        if sample { target = resolve() }
        else if changed == nil { return }
        guard let target else { current = nil; return }
        let time = now()
        if let current, current.target == target, current.extend(at: time, duration: duration) { return }
        let use = TextWindowUse(target, at: time)
        current = use
        report(use)
    }
}
