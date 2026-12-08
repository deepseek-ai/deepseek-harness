// Passive input metadata only. Unmarked events may come from people or other automation.
import AppKit
import CoreGraphics
import Foundation

@MainActor final class ExternalInputMonitor {
    private let activity: RecentActivity
    private let ownerOfWindow: (UInt32) -> Int32?
    private let keyWindow: (Int32) -> UInt32?
    private static let mouseTypes: [CGEventType] = [.leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel]
    private static let keyTypes: [CGEventType] = [.keyDown, .keyUp, .flagsChanged]
    private var tap: CFMachPort?
    private var source: CFRunLoopSource?

    init(activity: RecentActivity, ownerOfWindow: @escaping (UInt32) -> Int32? = ExternalInputMonitor.windowOwner,
         keyWindow: ((Int32) -> UInt32?)? = nil) {
        self.activity = activity
        self.ownerOfWindow = ownerOfWindow
        let ax = AXAccess.forInputObservation()
        self.keyWindow = keyWindow ?? { try? ax.focusedWindowID($0) }
    }

    func start() {
        if let tap {
            if !CGEvent.tapIsEnabled(tap: tap) { CGEvent.tapEnable(tap: tap, enable: true) }
            return
        }
        let mask = (Self.mouseTypes + Self.keyTypes).reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
        guard let created = CGEvent.tapCreate(tap: .cgAnnotatedSessionEventTap, place: .tailAppendEventTap,
            options: .listenOnly, eventsOfInterest: mask, callback: { _, type, event, info in
                guard let info else { return Unmanaged.passUnretained(event) }
                MainActor.assumeIsolated {
                    let monitor = Unmanaged<ExternalInputMonitor>.fromOpaque(info).takeUnretainedValue()
                    monitor.receive(type, event: event)
                }
                return Unmanaged.passUnretained(event)
            }, userInfo: Unmanaged.passUnretained(self).toOpaque()),
              let runLoopSource = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, created, 0) else { return }
        tap = created
        source = runLoopSource
        CFRunLoopAddSource(CFRunLoopGetMain(), runLoopSource, .commonModes)
        CGEvent.tapEnable(tap: created, enable: true)
    }

    func stop() {
        if let source { CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes) }
        if let tap { CGEvent.tapEnable(tap: tap, enable: false); CFMachPortInvalidate(tap) }
        source = nil
        tap = nil
    }

    func receive(_ type: CGEventType, event: CGEvent) {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            return
        }
        guard event.getIntegerValueField(.eventSourceUnixProcessID) != Int64(getpid()) else { return }
        let rawPID = event.getIntegerValueField(.eventTargetUnixProcessID)
        guard let pid = Int32(exactly: rawPID), pid > 0, let process = try? NativePlatform.identity(pid),
              activity.isTracked(process) else { return }
        let window: UInt32?
        if Self.keyTypes.contains(type) {
            let number = NSEvent(cgEvent: event)?.windowNumber ?? 0
            window = number == 0 ? keyWindow(pid) : UInt32(exactly: number)
        } else if Self.mouseTypes.contains(type) {
            window = UInt32(exactly: event.getIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent))
        } else { return }
        guard let id = window, id > 0, ownerOfWindow(id) == pid else { return }
        activity.recordExternal(ActivityTarget(process: process, windowID: id), eventUptime: event.timestamp)
    }

    nonisolated static func windowOwner(_ id: UInt32) -> Int32? {
        // WindowServer expects unboxed window IDs, not CFNumber objects.
        var identifier = UnsafeRawPointer(bitPattern: UInt(id))
        let identifiers = CFArrayCreate(kCFAllocatorDefault, &identifier, 1, nil)
        guard let rows = CGWindowListCreateDescriptionFromArray(identifiers) as? [[String: Any]],
              let row = rows.first, (row[kCGWindowNumber as String] as? NSNumber)?.uint32Value == id else { return nil }
        return (row[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value
    }
}
