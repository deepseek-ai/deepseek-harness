import ApplicationServices
import Darwin
import Foundation

// AX exposes the enclosing window as an element; ScreenCaptureKit selects it by Quartz window number.
private typealias WindowNumber = @convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError
private let windowNumber: WindowNumber? = {
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "_AXUIElementGetWindow") else { return nil }
    return unsafeBitCast(symbol, to: WindowNumber.self)
}()

private func number(_ element: AXUIElement) -> CGWindowID? {
    var id: CGWindowID = 0
    guard windowNumber?(element, &id) == .success, id != 0 else { return nil }
    return id
}

private func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value
}

private func transient(_ element: AXUIElement) -> Bool {
    switch attribute(element, "AXRole") as? String {
    case "AXSheet", "AXPopover", "AXMenu": return true
    default: return false
    }
}

private func windowInfo(_ id: CGWindowID) -> [String: Any]? {
    (CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]])?.first
}

private func containsTransient(_ root: AXUIElement, _ id: CGWindowID) -> Bool {
    var parents = [root]
    var seen = Set<AXUIElement>([root])
    while let parent = parents.popLast() {
        let sheets = attribute(parent, "AXSheets") as? [AXUIElement] ?? []
        let children = attribute(parent, "AXChildren") as? [AXUIElement] ?? []
        for child in sheets + children where seen.insert(child).inserted && transient(child) {
            if number(child) == id { return true }
            parents.append(child)
        }
    }
    return false
}

/// Resolve only explicit accessibility relationships within the accessed process. Normal-layer windows can
/// still be captured when the application has no AX representation; a detached menu has no document to infer.
func presentationWindow(_ id: CGWindowID) throws -> CGWindowID? {
    guard CGPreflightScreenCaptureAccess() else { throw HelperFailure.permission }
    guard let info = windowInfo(id), let pid = info[kCGWindowOwnerPID as String] as? pid_t else {
        throw HelperFailure(code: "window-not-found", message: "The selected window is unavailable.")
    }
    let app = AXUIElementCreateApplication(pid)
    var isTransient = false
    var owners = Set<CGWindowID>()
    var independent = false
    for root in attribute(app, "AXWindows") as? [AXUIElement] ?? [] {
        guard let rootID = number(root) else { continue }
        if rootID == id {
            isTransient = transient(root)
            independent = !isTransient && attribute(root, "AXRole") as? String == "AXWindow"
            if isTransient {
                for key in ["AXWindow", "AXParent"] {
                    guard let parent = attribute(root, key), CFGetTypeID(parent) == AXUIElementGetTypeID() else { continue }
                    let element = parent as! AXUIElement
                    if attribute(element, "AXRole") as? String == "AXWindow", let owner = number(element), owner != id {
                        owners.insert(owner)
                    }
                }
            }
        } else if attribute(root, "AXRole") as? String == "AXWindow", containsTransient(root, id) {
            owners.insert(rootID)
        }
    }
    if owners.count == 1, let owner = owners.first, windowInfo(owner)?[kCGWindowOwnerPID as String] as? pid_t == pid {
        return owner
    }
    guard owners.isEmpty && !isTransient else { return nil }
    return independent || info[kCGWindowLayer as String] as? Int == 0 ? id : nil
}
