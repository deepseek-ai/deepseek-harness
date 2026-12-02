// WindowServer Space queries and display Space switching adapted from DSH's MIT-licensed Cua Driver integration.
import ApplicationServices
import CoreFoundation
import Darwin
import Foundation

/// A window's Space list and the active Space on its associated display.
struct WindowSpaceMembership: Sendable {
    let spaceIDs: [UInt64]?
    let currentSpaceID: UInt64?

    var onCurrentSpace: Bool? {
        guard let spaceIDs, !spaceIDs.isEmpty, let currentSpaceID, currentSpaceID != 0 else { return nil }
        return spaceIDs.contains(currentSpaceID)
    }
}

/// Reads and changes the active Space of one display.
protocol DisplaySpaces: AnyObject {
    func currentSpace(display: String) -> UInt64?
    /// Request the switch; callers confirm its effect through currentSpace.
    func switchSpace(display: String, from origin: UInt64, to target: UInt64)
}

/// Instance-owned SPI access. No foreground or Space state is cached.
final class WindowSpaces: DisplaySpaces {
    private typealias ConnectionID = @convention(c) () -> UInt32
    private typealias CopySpaces = @convention(c) (UInt32, Int32, CFArray) -> UnsafeMutableRawPointer?
    private typealias CopyDisplay = @convention(c) (UInt32, UInt32) -> UnsafeMutableRawPointer?
    private typealias CopySpaceDisplay = @convention(c) (UInt32, UInt64) -> UnsafeMutableRawPointer?
    private typealias CopyDisplaySpaces = @convention(c) (UInt32) -> UnsafeMutableRawPointer?
    private typealias DisplaySpace = @convention(c) (UInt32, CFString) -> UInt64
    private typealias SetDisplaySpace = @convention(c) (UInt32, CFString, UInt64) -> Int32
    private typealias ChangeSpaces = @convention(c) (UInt32, CFArray) -> Int32
    private typealias OrderedIn = @convention(c) (UInt32, UInt32, UnsafeMutablePointer<Bool>) -> Int32
    private typealias FrontProcess = @convention(c) (UnsafeMutablePointer<ProcessSerialNumber>) -> OSStatus
    private typealias ProcessPID = @convention(c) (UnsafePointer<ProcessSerialNumber>, UnsafeMutablePointer<pid_t>) -> OSStatus

    private let library: UnsafeMutableRawPointer?
    private let connectionID: ConnectionID?
    private let copySpaces: CopySpaces?
    private let copyDisplay: CopyDisplay?
    private let copySpaceDisplay: CopySpaceDisplay?
    private let copyDisplaySpaces: CopyDisplaySpaces?
    private let displaySpace: DisplaySpace?
    private let setDisplaySpace: SetDisplaySpace?
    private let showSpaces: ChangeSpaces?
    private let hideSpaces: ChangeSpaces?
    private let orderedIn: OrderedIn?
    private let frontProcess: FrontProcess?
    private let processPID: ProcessPID?

    init() {
        let library = dlopen(
            "/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight",
            RTLD_LAZY | RTLD_LOCAL
        )
        self.library = library
        func load<T>(_ names: [String], as type: T.Type) -> T? {
            Self.symbol(names, library: library).map { unsafeBitCast($0, to: type) }
        }
        connectionID = load(["CGSMainConnectionID"], as: ConnectionID.self)
        copySpaces = load(["SLSCopySpacesForWindows", "CGSCopySpacesForWindows"], as: CopySpaces.self)
        copyDisplay = load(["SLSCopyManagedDisplayForWindow", "CGSCopyManagedDisplayForWindow"], as: CopyDisplay.self)
        copySpaceDisplay = load(["SLSCopyManagedDisplayForSpace", "CGSCopyManagedDisplayForSpace"], as: CopySpaceDisplay.self)
        copyDisplaySpaces = load(["SLSCopyManagedDisplaySpaces", "CGSCopyManagedDisplaySpaces"], as: CopyDisplaySpaces.self)
        displaySpace = load(["SLSManagedDisplayGetCurrentSpace", "CGSManagedDisplayGetCurrentSpace"], as: DisplaySpace.self)
        setDisplaySpace = load(["SLSManagedDisplaySetCurrentSpace", "CGSManagedDisplaySetCurrentSpace"], as: SetDisplaySpace.self)
        showSpaces = load(["SLSShowSpaces", "CGSShowSpaces"], as: ChangeSpaces.self)
        hideSpaces = load(["SLSHideSpaces", "CGSHideSpaces"], as: ChangeSpaces.self)
        orderedIn = load(["SLSWindowIsOrderedIn", "CGSWindowIsOrderedIn"], as: OrderedIn.self)
        frontProcess = load(["_SLPSGetFrontProcess"], as: FrontProcess.self)
        // ApplicationServices/HIServices/Processes.h defines this public read-only conversion.
        processPID = load(["GetProcessPID"], as: ProcessPID.self)
    }

    deinit {
        if let library { dlclose(library) }
    }

    /// Return one entry per requested ID; missing SPI, malformed results and empty lists remain unknown.
    func memberships(windowIDs: [UInt32]) -> [UInt32: WindowSpaceMembership] {
        withExtendedLifetime(self) {
            var results: [UInt32: WindowSpaceMembership] = [:]
            guard !windowIDs.isEmpty else { return results }
            let connection = connectionID?()
            for windowID in windowIDs where results[windowID] == nil {
                guard let connection else {
                    results[windowID] = WindowSpaceMembership(spaceIDs: nil, currentSpaceID: nil)
                    continue
                }
                let spaces = spaces(for: windowID, connection: connection)
                let current = spaces == nil ? nil : currentSpace(for: windowID, connection: connection)
                results[windowID] = WindowSpaceMembership(spaceIDs: spaces, currentSpaceID: current)
            }
            return results
        }
    }

    /// Whether WindowServer displays the window on its Space. Minimized, hidden and closed windows are ordered out.
    func isOrderedIn(_ windowID: UInt32) -> Bool? {
        withExtendedLifetime(self) {
            guard let connection = connectionID?(), let orderedIn else { return nil }
            var ordered = false
            return orderedIn(connection, windowID, &ordered) == 0 ? ordered : nil
        }
    }

    /// The single Space holding the window and the display showing that Space.
    func location(of windowID: UInt32) -> (space: UInt64, display: String)? {
        withExtendedLifetime(self) {
            guard let connection = connectionID?(), let copySpaceDisplay,
                  let spaces = spaces(for: windowID, connection: connection), spaces.count == 1, let space = spaces.first,
                  let raw = copySpaceDisplay(connection, space) else { return nil }
            let display = Unmanaged<CFString>.fromOpaque(raw).takeRetainedValue()
            guard CFGetTypeID(display) == CFStringGetTypeID() else { return nil }
            return (space, display as String)
        }
    }

    /// Active Space of each managed display, keyed by display identifier.
    func currentSpaces() -> [String: UInt64] {
        withExtendedLifetime(self) {
            guard let connection = connectionID?(), let copyDisplaySpaces, let raw = copyDisplaySpaces(connection) else { return [:] }
            let value = Unmanaged<CFArray>.fromOpaque(raw).takeRetainedValue()
            guard CFGetTypeID(value) == CFArrayGetTypeID(), let displays = value as? [[String: Any]] else { return [:] }
            var result: [String: UInt64] = [:]
            for display in displays {
                guard let id = display["Display Identifier"] as? String,
                      let current = (display["Current Space"] as? [String: Any])?["ManagedSpaceID"] as? NSNumber else { continue }
                result[id] = current.uint64Value
            }
            return result
        }
    }

    func currentSpace(display: String) -> UInt64? {
        withExtendedLifetime(self) {
            guard let connection = connectionID?(), let displaySpace else { return nil }
            let current = displaySpace(connection, display as CFString)
            return current == 0 ? nil : current
        }
    }

    /// Switch only this display, without Dock or Mission Control; the caller restores the origin Space.
    func switchSpace(display: String, from origin: UInt64, to target: UInt64) {
        withExtendedLifetime(self) {
            guard let connection = connectionID?(), let showSpaces, let hideSpaces, let setDisplaySpace else { return }
            _ = showSpaces(connection, [NSNumber(value: target)] as CFArray)
            _ = hideSpaces(connection, [NSNumber(value: origin)] as CFArray)
            _ = setDisplaySpace(connection, display as CFString, target)
        }
    }

    /// Read WindowServer's current front PID directly, without NSWorkspace's activation cache.
    func frontPID() -> Int32? {
        withExtendedLifetime(self) {
            guard let frontProcess, let processPID else { return nil }
            var serial = ProcessSerialNumber(highLongOfPSN: 0, lowLongOfPSN: 0)
            var pid: pid_t = 0
            guard frontProcess(&serial) == 0, processPID(&serial, &pid) == 0, pid > 0 else { return nil }
            return pid
        }
    }

    private func spaces(for windowID: UInt32, connection: UInt32) -> [UInt64]? {
        guard let copySpaces else { return nil }
        // This SPI returns the union for all supplied windows, so each query contains exactly one ID.
        let windows = [NSNumber(value: windowID)] as CFArray
        guard let raw = copySpaces(connection, 0x7, windows) else { return nil }
        // Copy returns +1. Swift owns that retain through this local reference.
        let values = Unmanaged<CFArray>.fromOpaque(raw).takeRetainedValue()
        guard CFGetTypeID(values) == CFArrayGetTypeID() else { return nil }
        var result: [UInt64] = []
        for index in 0..<CFArrayGetCount(values) {
            guard let pointer = CFArrayGetValueAtIndex(values, index) else { return nil }
            let value = Unmanaged<CFTypeRef>.fromOpaque(pointer).takeUnretainedValue()
            guard CFGetTypeID(value) == CFNumberGetTypeID() else { return nil }
            let number = Unmanaged<CFNumber>.fromOpaque(pointer).takeUnretainedValue()
            var spaceID: Int64 = 0
            guard CFNumberGetValue(number, .sInt64Type, &spaceID), spaceID >= 0 else { return nil }
            if spaceID != 0 { result.append(UInt64(spaceID)) }
        }
        return result.isEmpty ? nil : result
    }

    private func currentSpace(for windowID: UInt32, connection: UInt32) -> UInt64? {
        guard let copyDisplay, let displaySpace,
              let raw = copyDisplay(connection, windowID) else { return nil }
        let display = Unmanaged<CFString>.fromOpaque(raw).takeRetainedValue()
        guard CFGetTypeID(display) == CFStringGetTypeID() else { return nil }
        let current = displaySpace(connection, display)
        return current == 0 ? nil : current
    }

    private static func symbol(_ names: [String], library: UnsafeMutableRawPointer?) -> UnsafeMutableRawPointer? {
        for name in names {
            if let library, let address = dlsym(library, name) { return address }
            if let address = dlsym(UnsafeMutableRawPointer(bitPattern: -2), name) { return address }
        }
        return nil
    }
}
