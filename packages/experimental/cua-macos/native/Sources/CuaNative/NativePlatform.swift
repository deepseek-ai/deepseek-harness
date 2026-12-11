// Value-only macOS process, session and WindowServer observations.
import Foundation
import AppKit
import ApplicationServices
import Darwin
import UniformTypeIdentifiers

struct ApplicationInfo: Sendable {
    let pid: Int32
    let name: String?
    let bundleID: String?
    let path: String?
    let executablePath: String?
    let regular: Bool
    func matches(_ selector: String) -> Bool {
        name?.caseInsensitiveCompare(selector) == .orderedSame || bundleID == selector || String(pid) == selector
            || (selector.hasPrefix("/") && path.map { URL(fileURLWithPath: $0).resolvingSymlinksInPath().path }
                == URL(fileURLWithPath: selector).resolvingSymlinksInPath().path)
    }
    /// Canonical installation selector when a bundle path is available.
    var identity: String? {
        path.map { URL(fileURLWithPath: $0).resolvingSymlinksInPath().path }
    }
    var json: JSONValue {
        var value: [String: JSONValue] = ["pid": .number(Double(pid))]
        if let name { value["name"] = .string(name) }
        if let bundleID { value["bundleId"] = .string(bundleID) }
        return .object(value)
    }
}
struct ApplicationCatalogSnapshot: Sendable {
    let applications: [ApplicationInfo]
    let frontPID: Int32?
    var selectableApplications: [ApplicationInfo] { applications.filter { $0.regular && $0.name != nil } }
    func application(_ pid: Int32) -> ApplicationInfo? { applications.first { $0.pid == pid } }
}
@MainActor enum ApplicationCatalog {
    static func snapshot() -> ApplicationCatalogSnapshot {
        let apps = NSWorkspace.shared.runningApplications.filter { !$0.isTerminated }.map { app in
            ApplicationInfo(pid: app.processIdentifier, name: app.localizedName, bundleID: app.bundleIdentifier,
                            path: app.bundleURL?.path, executablePath: app.executableURL?.path, regular: app.activationPolicy == .regular)
        }
        return ApplicationCatalogSnapshot(applications: apps, frontPID: NSWorkspace.shared.frontmostApplication?.processIdentifier)
    }
    /// A bounded PNG for human recognition, separate from application authorization.
    static func icon(at path: String) -> String? {
        var url = URL(fileURLWithPath: path)
        while url.path != "/" && url.pathExtension != "app" { url.deleteLastPathComponent() }
        let artworkPath = url.pathExtension == "app" ? url.path : path
        // A vanished bundle or executable must read as unavailable rather than as a generic document.
        guard FileManager.default.fileExists(atPath: artworkPath) else { return nil }
        return encode(NSWorkspace.shared.icon(forFile: artworkPath))
    }
    /// Artwork for a live selection: the first candidate path that still exists, so a stale earlier path such as a moved bundle
    /// does not hide a later one, otherwise the generic application icon.
    static func icon(candidates: [String?]) -> String? {
        candidates.lazy.compactMap { $0.flatMap(icon(at:)) }.first ?? genericIcon
    }
    /// The system's generic application bundle artwork, used when a live process has no readable on-disk bundle or executable.
    static let genericIcon: String? = encode(NSWorkspace.shared.icon(for: .applicationBundle))
    private static func encode(_ image: NSImage) -> String? {
        guard let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 64, pixelsHigh: 64,
                                            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
              let context = NSGraphicsContext(bitmapImageRep: bitmap) else { return nil }
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = context
        image.draw(in: NSRect(x: 0, y: 0, width: 64, height: 64), from: .zero, operation: .copy, fraction: 1)
        return bitmap.representation(using: .png, properties: [:]).map { "data:image/png;base64," + $0.base64EncodedString() }
    }
    /// Only return to the previous app while the application that took focus still owns it.
    static func returnFocus(to previous: ProcessIdentity, from target: ProcessIdentity) throws -> Bool {
        guard NativePlatform.frontPID() == target.pid else { return false }
        try NativePlatform.verify(previous)
        try NativePlatform.verify(target)
        guard let app = NSRunningApplication(processIdentifier: previous.pid), !app.isHidden,
              !app.isTerminated, app.activate(options: []) else {
            throw NativeFailure(code: "BACKGROUND_RESTORE_UNAVAILABLE", message: "The previous application could not regain focus. Inspect the desktop before further input.")
        }
        return true
    }
    static func unhideForShow(_ owner: ProcessIdentity) throws {
        try NativePlatform.verify(owner)
        guard let app = NSRunningApplication(processIdentifier: owner.pid), !app.isTerminated else {
            throw NativeFailure(code: "APP_UNAVAILABLE", message: "The application exited before it could be shown.")
        }
        if app.isHidden { app.unhide() }
    }
    static var animationDuration: Double { NSAnimationContext.current.duration }
    /// The helper has no windows, so holding the foreground does not move any window or Space.
    /// macOS grants this only with activateIgnoringOtherApps, which macOS 14 deprecates; the raw value avoids that warning.
    static func activateHelper() -> Bool {
        NSRunningApplication.current.activate(options: NSApplication.ActivationOptions(rawValue: 1 << 1))
    }
    static func activateForShow(_ target: ProcessIdentity, whileUsing original: ProcessIdentity) throws {
        guard let pid = NativePlatform.frontPID(), pid == original.pid || pid == target.pid else { return }
        try activate(target)
    }
    static func activate(_ identity: ProcessIdentity) throws {
        try NativePlatform.verify(identity)
        guard let app = NSRunningApplication(processIdentifier: identity.pid), !app.isTerminated else {
            throw NativeFailure(code: "APP_UNAVAILABLE", message: "Application exited before activation")
        }
        app.unhide()
        guard app.activate(options: []) else { throw NativeFailure(code: "NATIVE_ERROR", message: "macOS refused application activation") }
    }
}

enum NativePlatform {
    /// Optional libSystem SPI: unavailable attribution stays unknown rather than guessing from parentage.
    static func responsiblePID(_ pid: Int32) -> Int32? {
        typealias Resolve = @convention(c) (pid_t) -> pid_t
        guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "responsibility_get_pid_responsible_for_pid") else { return nil }
        let resolve = unsafeBitCast(symbol, to: Resolve.self)
        let responsible = resolve(pid)
        return responsible > 0 ? responsible : nil
    }
    static func executablePath(_ pid: Int32) -> String? {
        try? executablePathResult(pid).get()
    }
    static func executablePathResult(_ pid: Int32) -> Result<String, NativeFailure> {
        var buffer = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
        errno = 0
        guard proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 else { return .failure(executablePathFailure(errno)) }
        return .success(String(decoding: buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }, as: UTF8.self))
    }
    static func executablePathFailure(_ error: Int32) -> NativeFailure {
        let reason: String
        switch error {
        case ENOENT, ENOTDIR, EIO, ESTALE, ENODEV, ENXIO: reason = "macOS could not resolve the executable's filesystem path"
        case EACCES, EPERM: reason = "macOS denied the executable path query"
        case ENAMETOOLONG, EOVERFLOW: reason = "the executable path exceeds the system query limit"
        case ENOMEM, ENOBUFS, EAGAIN: reason = "macOS lacked resources for the executable path query"
        default: reason = "macOS did not provide an executable path"
        }
        return NativeFailure(code: "APP_PATH_UNAVAILABLE", message: "Executable path unavailable: \(reason) (errno \(error)). Check the application's installation and system access before selecting it again")
    }
    static func processIdentityFailure(_ error: Int32) -> NativeFailure {
        if error == ESRCH {
            return NativeFailure(code: "APP_UNAVAILABLE", message: "macOS could not find the application process; select the application again")
        }
        if error == 0 {
            return NativeFailure(code: "PROCESS_INSPECTION_FAILED", message: "macOS returned incomplete application process information; check system access before selecting it again")
        }
        return NativeFailure(code: "PROCESS_INSPECTION_FAILED", message: "Cannot verify the application process identity (errno \(error): \(String(cString: strerror(error)))). Check system access and resources before selecting it again")
    }
    static func identity(_ pid: Int32) throws -> ProcessIdentity {
        var info = proc_bsdinfo()
        let size = MemoryLayout<proc_bsdinfo>.stride
        errno = 0
        let copied = withUnsafeMutablePointer(to: &info) { pointer in
            proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, pointer, Int32(size))
        }
        guard copied == Int32(size) else { throw processIdentityFailure(copied == 0 ? errno : 0) }
        return ProcessIdentity(pid: pid, startedSeconds: info.pbi_start_tvsec, startedMicroseconds: info.pbi_start_tvusec)
    }
    static func verify(_ identity: ProcessIdentity) throws {
        guard try self.identity(identity.pid) == identity else { throw NativeFailure(code: "STALE_APP", message: "Application process changed; call getApp again") }
    }
    static func sessionLocked() -> Bool? {
        guard let dictionary = CGSessionCopyCurrentDictionary() as? [String: Any] else { return nil }
        func flag(_ key: String) -> Bool? {
            guard let value = dictionary[key], CFGetTypeID(value as CFTypeRef) == CFBooleanGetTypeID() else { return nil }
            return (value as? NSNumber)?.boolValue
        }
        if flag("CGSSessionScreenIsLocked") == true { return true }
        return flag("kCGSSessionOnConsoleKey") == true && flag("kCGSessionLoginDoneKey") == true ? false : nil
    }
    static func requireUnlocked(_ value: Bool?) throws {
        guard value == false else {
            throw NativeFailure(code: value == true ? "SESSION_LOCKED" : "SESSION_UNAVAILABLE",
                                message: value == true ? "macOS is locked; unlock it and read fresh state before resuming" : "No unlocked console session could be verified")
        }
    }
    static func requireAccessibility() throws {
        guard AXIsProcessTrusted() else { throw NativeFailure(code: "PERMISSION_DENIED", message: "Accessibility permission is required for the responsible host/helper") }
    }
    static func requireScreenRecording() throws {
        guard CGPreflightScreenCaptureAccess() else { throw NativeFailure(code: "PERMISSION_DENIED", message: "Screen Recording permission is required for the responsible host/helper") }
    }
    static func windows(allLayers: Bool = false) -> [WindowInfo] {
        let rows = windowRows().filter { allLayers || (($0[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0) == 0 }
        return windowInfo(rows, includeSpaces: !allLayers)
    }
    /// The topmost normal window on screen, of any application. An animator's panel takes the level of the window it
    /// follows and sits directly above it, so the window list holds it; it is no application's front window.
    static func frontWindow() -> WindowInfo? {
        windows().first { $0.isOnScreen && !isAnimator($0.pid) }
    }
    /// Whether `pid` runs the animator that the `dsh-cua-animations` plugin starts, which it names `dsh-cua-animator`.
    static func isAnimator(_ pid: Int32) -> Bool {
        executablePath(pid).map { URL(fileURLWithPath: $0).lastPathComponent } == "dsh-cua-animator"
    }
    /// App observations include floating panels and menus, with the same Space metadata as normal windows.
    static func applicationWindows(_ pid: Int32) -> [WindowInfo] {
        let rows = windowRows().filter { ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid }
        return windowInfo(rows, includeSpaces: true)
    }
    private static func windowRows() -> [[String: Any]] {
        CGWindowListCopyWindowInfo(.excludeDesktopElements, kCGNullWindowID) as? [[String: Any]] ?? []
    }
    private static func windowInfo(_ rows: [[String: Any]], includeSpaces: Bool) -> [WindowInfo] {
        let memberships = includeSpaces
            ? WindowSpaces().memberships(windowIDs: rows.compactMap { ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value }) : [:]
        return rows.compactMap { row in
            guard let id = (row[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
                  let pid = (row[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value else { return nil }
            let raw = row[kCGWindowBounds as String] as? [String: NSNumber] ?? [:]
            let bounds = WindowBounds(x: raw["X"]?.doubleValue ?? 0, y: raw["Y"]?.doubleValue ?? 0,
                                      width: raw["Width"]?.doubleValue ?? 0, height: raw["Height"]?.doubleValue ?? 0)
            return WindowInfo(windowID: id, pid: pid, appName: row[kCGWindowOwnerName as String] as? String ?? "",
                              title: row[kCGWindowName as String] as? String ?? "", bounds: bounds,
                              isOnScreen: (row[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false,
                              onCurrentSpace: memberships[id]?.onCurrentSpace, layer: (row[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0)
        }
    }
    static func frontPID() -> Int32? { WindowSpaces().frontPID() }
    /// A background window can be ordered above another app's windows without becoming its keyboard target.
    static func foregroundAppWindow() -> (pid: Int32?, windowID: UInt32?) {
        let pid = frontPID()
        return (pid, pid.flatMap(topVisibleWindow))
    }
    static func topVisibleWindow(_ pid: Int32) -> UInt32? {
        let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        let top = rows?.first { ($0[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == pid &&
            ($0[kCGWindowLayer as String] as? NSNumber)?.intValue == 0 }
        return (top?[kCGWindowNumber as String] as? NSNumber)?.uint32Value
    }
    /// AppKit excludes input-transparent windows and transparent regions, including system overlays.
    @MainActor static func mouseWindow(at quartzPoint: CGPoint) -> Int {
        let point = WindowGeometry.appKitPoint(quartzPoint, mainDisplayHeight: CGDisplayBounds(CGMainDisplayID()).height)
        return NSWindow.windowNumber(at: point, belowWindowWithWindowNumber: 0)
    }
    static func ownedWindow(_ pid: Int32, _ id: UInt32) throws -> WindowInfo {
        try requireOwnedWindow(pid, windows(allLayers: true).first { $0.windowID == id })
    }
    static func requireOwnedWindow(_ pid: Int32, _ window: WindowInfo?) throws -> WindowInfo {
        guard let window else { throw NativeFailure(code: "WINDOW_UNAVAILABLE", message: "Window closed or is unavailable; refresh getWindows") }
        guard window.pid == pid else { throw NativeFailure(code: "WINDOW_UNAVAILABLE", message: "Window belongs to another application") }
        return window
    }
}
