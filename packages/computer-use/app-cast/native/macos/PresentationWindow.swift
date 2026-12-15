import ApplicationServices
import Darwin
import Foundation

private func symbol<T>(_ name: String, _ type: T.Type) -> T? {
    guard let address = dlsym(UnsafeMutableRawPointer(bitPattern: -2), name) else { return nil }
    return unsafeBitCast(address, to: type)
}

// AX exposes the enclosing window as an element; ScreenCaptureKit selects it by Quartz window number.
private typealias WindowNumber = @convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError
private let windowNumber = symbol("_AXUIElementGetWindow", WindowNumber.self)

// ScreenCaptureKit composites attached windows even when AX exposes them as independent windows.
// If WindowServer's private query is unavailable, AX can still identify menus and sheets.
private let windowParent: ((CGWindowID) -> CGWindowID?)? = {
    typealias Connection = @convention(c) () -> UInt32
    typealias Query = @convention(c) (UInt32, CFArray, Int32) -> Unmanaged<CFTypeRef>?
    typealias Iterator = @convention(c) (CFTypeRef) -> Unmanaged<CFTypeRef>?
    typealias Advance = @convention(c) (CFTypeRef) -> Bool
    typealias WindowID = @convention(c) (CFTypeRef) -> CGWindowID
    guard let connection = symbol("CGSMainConnectionID", Connection.self),
          let query = symbol("SLSWindowQueryWindows", Query.self),
          let iterator = symbol("SLSWindowQueryResultCopyWindows", Iterator.self),
          let advance = symbol("SLSWindowIteratorAdvance", Advance.self),
          let window = symbol("SLSWindowIteratorGetWindowID", WindowID.self),
          let parent = symbol("SLSWindowIteratorGetParentID", WindowID.self) else { return nil }
    return { id in
        guard let result = query(connection(), [NSNumber(value: id)] as CFArray, 1)?.takeRetainedValue(),
              let row = iterator(result)?.takeRetainedValue(), advance(row), window(row) == id else { return nil }
        return parent(row)
    }
}()

/// Accessibility title of the single button in the system's window-sharing indicator.
private let sharingIndicatorButton = "WindowSharingSessionButton"

private func windowInfo(_ id: CGWindowID) -> [String: Any]? {
    (CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]])?.first
}

/// Follow WindowServer parents and accessibility relationships within the accessed process. Normal-layer windows can
/// still be captured when the application has no AX representation; a detached menu has no document to infer.
/// The window-sharing indicator that the system adds to the captured application while its window is shared
/// presents the window it marks, not a document of its own.
/// - Parameters:
///   - accessed: Window that the operation accessed.
///   - timeoutMs: Deadline for the whole lookup.
///   - axTimeoutMs: Longest wait for one accessibility message.
///   - minSize: Smallest width and height, in points, of a window that a preview presents.
/// - Returns: The window whose preview presents the access, or nil when none qualifies.
func presentationWindow(_ accessed: CGWindowID, timeoutMs: UInt32, axTimeoutMs: UInt32, minSize: Double) throws -> CGWindowID? {
    guard var info = windowInfo(accessed), let pid = info[kCGWindowOwnerPID as String] as? pid_t else {
        throw HelperFailure(code: "window-not-found", message: "The selected window is unavailable.")
    }
    let deadline = ProcessInfo.processInfo.systemUptime + Double(timeoutMs) / 1000
    func remainingTime() throws -> TimeInterval {
        try Task.checkCancellation()
        let remaining = deadline - ProcessInfo.processInfo.systemUptime
        guard remaining > 0 else { throw HelperFailure(code: "native-error", message: "Window lookup timed out.") }
        return remaining
    }

    var id = accessed
    var visited: Set<CGWindowID> = [id]
    while let parent = windowParent?(id), parent != 0 {
        _ = try remainingTime()
        guard visited.insert(parent).inserted, let owner = windowInfo(parent),
              owner[kCGWindowOwnerPID as String] as? pid_t == pid else { return nil }
        id = parent
        info = owner
    }

    func prepare(_ element: AXUIElement) throws {
        let timeout = Float(min(Double(axTimeoutMs) / 1000, try remainingTime()))
        guard AXUIElementSetMessagingTimeout(element, timeout) == .success else {
            throw HelperFailure(code: "native-error", message: "Could not set the window lookup deadline.")
        }
    }

    func number(_ element: AXUIElement) throws -> CGWindowID? {
        try prepare(element)
        var id: CGWindowID = 0
        guard windowNumber?(element, &id) == .success, id != 0 else { return nil }
        return id
    }

    func attribute(_ element: AXUIElement, _ key: String) throws -> CFTypeRef? {
        try prepare(element)
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
        return value
    }

    func transient(_ element: AXUIElement) throws -> Bool {
        switch try attribute(element, "AXRole") as? String {
        case "AXSheet", "AXPopover", "AXMenu": return true
        default: return false
        }
    }

    /// The indicator carries its button as a direct child, in place of window controls.
    func isSharingIndicator(_ root: AXUIElement) throws -> Bool {
        try (attribute(root, "AXChildren") as? [AXUIElement] ?? []).contains { child in
            try attribute(child, "AXRole") as? String == "AXButton"
                && attribute(child, "AXTitle") as? String == sharingIndicatorButton
        }
    }

    func frame(_ element: AXUIElement) throws -> CGRect? {
        guard let position = try attribute(element, "AXPosition"), CFGetTypeID(position) == AXValueGetTypeID(),
              let size = try attribute(element, "AXSize"), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
        var origin = CGPoint.zero
        var extent = CGSize.zero
        guard AXValueGetValue(position as! AXValue, .cgPoint, &origin), AXValueGetValue(size as! AXValue, .cgSize, &extent) else { return nil }
        return CGRect(origin: origin, size: extent)
    }

    func containsTransient(_ root: AXUIElement, _ id: CGWindowID) throws -> Bool {
        var parents = [root]
        var seen = Set<AXUIElement>([root])
        while let parent = parents.popLast() {
            let sheets = try attribute(parent, "AXSheets") as? [AXUIElement] ?? []
            let children = try attribute(parent, "AXChildren") as? [AXUIElement] ?? []
            for child in sheets + children where seen.insert(child).inserted {
                guard try transient(child) else { continue }
                if try number(child) == id { return true }
                parents.append(child)
            }
        }
        return false
    }

    // A window below minSize presents no preview by any access; the default excludes system accessories.
    func presentable(_ window: CGWindowID) -> CGWindowID? {
        guard let representation = windowInfo(window)?[kCGWindowBounds as String] as? [String: Any],
              let bounds = CGRect(dictionaryRepresentation: representation as CFDictionary),
              bounds.width >= minSize, bounds.height >= minSize else { return nil }
        return window
    }

    let app = AXUIElementCreateApplication(pid)
    var roots: [(element: AXUIElement, id: CGWindowID)] = []
    for root in try attribute(app, "AXWindows") as? [AXUIElement] ?? [] {
        guard let rootID = try number(root) else { continue }
        roots.append((root, rootID))
    }
    var isTransient = false
    var independent = false
    var indicator = false
    var accessor: AXUIElement?
    for root in roots where root.id == id {
        accessor = root.element
        isTransient = try transient(root.element)
        independent = try !isTransient && attribute(root.element, "AXRole") as? String == "AXWindow"
        indicator = try !isTransient && isSharingIndicator(root.element)
        break
    }
    if indicator {
        // The indicator has no accessibility relationship to what it marks; it sits inside the shared window.
        guard let accessor, let marked = try frame(accessor) else { return nil }
        var containers = Set<CGWindowID>()
        for root in roots where root.id != id {
            guard let bounds = try frame(root.element), bounds.contains(marked),
                  windowInfo(root.id)?[kCGWindowOwnerPID as String] as? pid_t == pid else { continue }
            containers.insert(root.id)
        }
        return containers.count == 1 ? containers.first.flatMap(presentable) : nil
    }
    var owners = Set<CGWindowID>()
    for root in roots where root.id != id {
        guard try attribute(root.element, "AXRole") as? String == "AXWindow", try containsTransient(root.element, id) else { continue }
        owners.insert(root.id)
    }
    if isTransient, let accessor {
        for key in ["AXWindow", "AXParent"] {
            guard let parent = try attribute(accessor, key), CFGetTypeID(parent) == AXUIElementGetTypeID() else { continue }
            let element = parent as! AXUIElement
            if try attribute(element, "AXRole") as? String == "AXWindow", let owner = try number(element), owner != id {
                owners.insert(owner)
            }
        }
    }
    if owners.count == 1, let owner = owners.first, windowInfo(owner)?[kCGWindowOwnerPID as String] as? pid_t == pid {
        return presentable(owner)
    }
    guard owners.isEmpty && !isTransient else { return nil }
    guard independent || info[kCGWindowLayer as String] as? Int == 0 else { return nil }
    return presentable(id)
}
