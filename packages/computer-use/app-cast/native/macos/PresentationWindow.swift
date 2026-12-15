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

/// A unique AX owner joins two WindowServer groups, even if only an attached child reports that owner.
/// Joining representatives in stable order makes the result independent of which window was accessed first.
struct PresentationGroups {
    private var links: [CGWindowID: CGWindowID] = [:]

    init(axOwners: [CGWindowID: Set<CGWindowID>], serverRoot: (CGWindowID) throws -> CGWindowID?) rethrows {
        for child in axOwners.keys.sorted() {
            guard let owners = axOwners[child], owners.count == 1, let owner = owners.first,
                  let source = try serverRoot(child), let target = try serverRoot(owner) else { continue }
            let from = document(source), to = document(target)
            if from != to { links[from] = to }
        }
    }

    func document(_ serverRoot: CGWindowID) -> CGWindowID {
        var id = serverRoot
        while let owner = links[id] { id = owner }
        return id
    }
}

/// Resolve same-process WindowServer and accessibility relationships independently. Normal-layer windows can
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

    var serverRoots: [CGWindowID: CGWindowID] = [:]
    func serverRoot(_ window: CGWindowID) throws -> CGWindowID? {
        var id = window
        var visited = Set<CGWindowID>()
        while serverRoots[id] == nil {
            _ = try remainingTime()
            guard visited.insert(id).inserted, windowInfo(id)?[kCGWindowOwnerPID as String] as? pid_t == pid else { return nil }
            guard let parent = windowParent?(id), parent != 0 else { break }
            id = parent
        }
        let root = serverRoots[id] ?? id
        for member in visited { serverRoots[member] = root }
        return root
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
        var parents = [root]
        var seen = Set<AXUIElement>([root])
        while let parent = parents.popLast() {
            let sheets = try attribute(parent, "AXSheets") as? [AXUIElement] ?? []
            let children = try attribute(parent, "AXChildren") as? [AXUIElement] ?? []
            for child in sheets + children where seen.insert(child).inserted {
                guard try transient(attribute(child, "AXRole") as? String) else { continue }
                if let id = try number(child), id != owner { axOwners[id, default: []].insert(owner) }
                parents.append(child)
            }
        }
    }

    // A window below minSize presents no preview by any access; the default excludes system accessories.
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

    guard let root = try serverRoot(accessed) else { return nil }
    let groups = try PresentationGroups(axOwners: axOwners, serverRoot: serverRoot)
    let id = groups.document(root)
    let selected = roots.first { $0.id == id }
    guard !transient(selected?.role) else { return nil }
    if let selected, try isSharingIndicator(selected.element) {
        // The sharing indicator has no AX owner. Its containers must agree on one document.
        guard let marked = try frame(selected.element) else { return nil }
        var containers = Set<CGWindowID>()
        for root in roots where root.id != id {
            guard let bounds = try frame(root.element), bounds.contains(marked),
                  let container = try serverRoot(root.id) else { continue }
            let document = groups.document(container)
            if document != id { containers.insert(document) }
        }
        return containers.count == 1 ? containers.first.flatMap(presentable) : nil
    }
    guard selected?.role == "AXWindow" || windowInfo(id)?[kCGWindowLayer as String] as? Int == 0 else { return nil }
    return presentable(id)
}
