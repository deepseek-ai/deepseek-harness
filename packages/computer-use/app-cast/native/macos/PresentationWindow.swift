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

/// ScreenCaptureKit can composite the parent into a child-only preview when window grouping is enabled.
func includeChildWindows(for window: CGWindowID) -> Bool {
    (windowParent?(window) ?? 0) == 0
}

/// Accessibility title of the single button in the system's window-sharing indicator.
private let sharingIndicatorButton = "WindowSharingSessionButton"

private func windowInfo(_ id: CGWindowID) -> [String: Any]? {
    (CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]])?.first
}

/// The requested window may be too small for a preview but still belongs to a visible ancestor.
struct PresentationWindow {
    let id: CGWindowID?
    let ancestors: Set<CGWindowID>
}

/// Follow only child-to-parent links. A shared ancestor does not make two siblings ancestors of each other.
func windowAncestors(_ accessed: CGWindowID, axOwners: [CGWindowID: Set<CGWindowID>],
                     serverParent: (CGWindowID) -> CGWindowID?, sameProcess: (CGWindowID) throws -> Bool) rethrows -> Set<CGWindowID> {
    var pending = [accessed]
    var seen: Set<CGWindowID> = [accessed]
    while let id = pending.popLast() {
        let owners = axOwners[id]
        let axParent = owners?.count == 1 ? owners?.first : nil
        for case let parent? in [axParent, serverParent(id)] where parent != 0 && !seen.contains(parent) {
            guard try sameProcess(parent) else { continue }
            seen.insert(parent)
            pending.append(parent)
        }
    }
    seen.remove(accessed)
    return seen
}

/// Resolve eligibility and same-process ancestors independently of which previews this viewer already has.
/// - Parameters:
///   - accessed: Window that the operation accessed.
///   - timeoutMs: Deadline for the whole lookup.
///   - axTimeoutMs: Longest wait for one accessibility message.
///   - minSize: Smallest width and height, in points, of a window that a preview presents.
/// - Returns: The eligible target and its ancestor IDs for the Host's preview selection.
func presentationWindow(_ accessed: CGWindowID, timeoutMs: UInt32, axTimeoutMs: UInt32, minSize: Double) throws -> PresentationWindow {
    guard let pid = windowInfo(accessed)?[kCGWindowOwnerPID as String] as? pid_t else {
        throw HelperFailure(code: "window-not-found", message: "The selected window is unavailable.")
    }
    let deadline = ProcessInfo.processInfo.systemUptime + Double(timeoutMs) / 1000
    func remainingTime() throws -> TimeInterval {
        try Task.checkCancellation()
        let remaining = deadline - ProcessInfo.processInfo.systemUptime
        guard remaining > 0 else { throw HelperFailure(code: "native-error", message: "Window lookup timed out.") }
        return remaining
    }

    func sameProcess(_ id: CGWindowID) throws -> Bool {
        _ = try remainingTime()
        return windowInfo(id)?[kCGWindowOwnerPID as String] as? pid_t == pid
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

    func transient(_ role: String?) -> Bool {
        switch role {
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

    var axOwners: [CGWindowID: Set<CGWindowID>] = [:]
    func collectTransients(_ root: AXUIElement, owner: CGWindowID) throws {
        var parents = [(root, owner)]
        var seen = Set<AXUIElement>([root])
        while let (parent, parentID) = parents.popLast() {
            let sheets = try attribute(parent, "AXSheets") as? [AXUIElement] ?? []
            let children = try attribute(parent, "AXChildren") as? [AXUIElement] ?? []
            for child in sheets + children where seen.insert(child).inserted {
                guard try transient(attribute(child, "AXRole") as? String) else { continue }
                let id = try number(child) ?? parentID
                if id != parentID { axOwners[id, default: []].insert(parentID) }
                parents.append((child, id))
            }
        }
    }

    func presentable(_ window: CGWindowID) -> CGWindowID? {
        guard let info = windowInfo(window), info[kCGWindowOwnerPID as String] as? pid_t == pid,
              let representation = info[kCGWindowBounds as String] as? [String: Any],
              let bounds = CGRect(dictionaryRepresentation: representation as CFDictionary),
              bounds.width >= minSize, bounds.height >= minSize else { return nil }
        return window
    }

    let app = AXUIElementCreateApplication(pid)
    var roots: [(element: AXUIElement, id: CGWindowID, role: String?)] = []
    for root in try attribute(app, "AXWindows") as? [AXUIElement] ?? [] {
        guard let id = try number(root) else { continue }
        let role = try attribute(root, "AXRole") as? String
        roots.append((root, id, role))
        if role == "AXWindow" { try collectTransients(root, owner: id) }
        guard transient(role) || role == "AXWindow" else { continue }
        for key in ["AXWindow", "AXParent"] {
            guard let parent = try attribute(root, key), CFGetTypeID(parent) == AXUIElementGetTypeID() else { continue }
            let element = parent as! AXUIElement
            if try attribute(element, "AXRole") as? String == "AXWindow", let owner = try number(element), owner != id {
                axOwners[id, default: []].insert(owner)
            }
        }
    }

    let selected = roots.first { $0.id == accessed }
    let indicator = try selected.map { try isSharingIndicator($0.element) } ?? false
    if indicator, let selected, let marked = try frame(selected.element) {
        // The sharing indicator has no AX owner. Only a unique enclosing window can identify it.
        for root in roots where root.id != accessed {
            guard let bounds = try frame(root.element), bounds.contains(marked), try sameProcess(root.id) else { continue }
            axOwners[accessed, default: []].insert(root.id)
        }
    }
    let ancestors = try windowAncestors(accessed, axOwners: axOwners, serverParent: { windowParent?($0) }, sameProcess: sameProcess)
    let standalone = selected?.role == "AXWindow" || windowInfo(accessed)?[kCGWindowLayer as String] as? Int == 0
    guard !indicator, !ancestors.isEmpty || (standalone && !transient(selected?.role)) else {
        return PresentationWindow(id: nil, ancestors: ancestors)
    }
    return PresentationWindow(id: presentable(accessed), ancestors: ancestors)
}
