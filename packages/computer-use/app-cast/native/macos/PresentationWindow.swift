import ApplicationServices
import Darwin
import Foundation

// AX exposes the enclosing window as an element; ScreenCaptureKit selects it by Quartz window number.
private typealias WindowNumber = @convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError
private let windowNumber: WindowNumber? = {
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "_AXUIElementGetWindow") else { return nil }
    return unsafeBitCast(symbol, to: WindowNumber.self)
}()

/// Accessibility title of the single button in the system's window-sharing indicator.
private let sharingIndicatorButton = "WindowSharingSessionButton"

private func windowInfo(_ id: CGWindowID) -> [String: Any]? {
    (CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]])?.first
}

/// Offset of a transient's top-left corner in the document, in the same Quartz points as CUA input.
func presentationOffset(_ target: CGWindowID, in document: CGWindowID) -> CGPoint? {
    func origin(_ window: CGWindowID) -> CGPoint? {
        guard let bounds = windowInfo(window)?[kCGWindowBounds as String] as? [String: Any] else { return nil }
        return CGRect(dictionaryRepresentation: bounds as CFDictionary)?.origin
    }
    guard let target = origin(target), let document = origin(document) else { return nil }
    return CGPoint(x: target.x - document.x, y: target.y - document.y)
}

/// Resolve only explicit accessibility relationships within the accessed process. Normal-layer windows can
/// still be captured when the application has no AX representation; a detached menu has no document to infer.
/// The window-sharing indicator that the system adds to the captured application while its window is shared
/// presents the window it marks, not a document of its own.
/// - Parameters:
///   - id: Window that the operation accessed.
///   - timeoutMs: Deadline for the whole lookup.
///   - axTimeoutMs: Longest wait for one accessibility message.
///   - minSize: Smallest width and height, in points, of a window that a preview presents.
/// - Returns: The window whose preview presents the access, or nil when none qualifies.
func presentationWindow(_ id: CGWindowID, timeoutMs: UInt32, axTimeoutMs: UInt32, minSize: Double) throws -> CGWindowID? {
    guard CGPreflightScreenCaptureAccess() else { throw HelperFailure.permission }
    guard let info = windowInfo(id), let pid = info[kCGWindowOwnerPID as String] as? pid_t else {
        throw HelperFailure(code: "window-not-found", message: "The selected window is unavailable.")
    }
    let deadline = ProcessInfo.processInfo.systemUptime + Double(timeoutMs) / 1000
    func prepare(_ element: AXUIElement) throws {
        try Task.checkCancellation()
        let remaining = deadline - ProcessInfo.processInfo.systemUptime
        guard remaining > 0 else { throw HelperFailure(code: "native-error", message: "Window lookup timed out.") }
        let timeout = Float(min(Double(axTimeoutMs) / 1000, remaining))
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
