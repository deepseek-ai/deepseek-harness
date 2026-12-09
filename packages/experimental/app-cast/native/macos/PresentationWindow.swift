import ApplicationServices
import Darwin
import Foundation

// AX exposes the enclosing window as an element; ScreenCaptureKit selects it by Quartz window number.
private typealias WindowNumber = @convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError
private let windowNumber: WindowNumber? = {
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "_AXUIElementGetWindow") else { return nil }
    return unsafeBitCast(symbol, to: WindowNumber.self)
}()

private func windowInfo(_ id: CGWindowID) -> [String: Any]? {
    (CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]])?.first
}

/// Resolve only explicit accessibility relationships within the accessed process. Normal-layer windows can
/// still be captured when the application has no AX representation; a detached menu has no document to infer.
func presentationWindow(_ id: CGWindowID, timeoutMs: UInt32, axTimeoutMs: UInt32) throws -> CGWindowID? {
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

    let app = AXUIElementCreateApplication(pid)
    var isTransient = false
    var owners = Set<CGWindowID>()
    var independent = false
    for root in try attribute(app, "AXWindows") as? [AXUIElement] ?? [] {
        guard let rootID = try number(root) else { continue }
        if rootID == id {
            isTransient = try transient(root)
            independent = try !isTransient && attribute(root, "AXRole") as? String == "AXWindow"
            if isTransient {
                for key in ["AXWindow", "AXParent"] {
                    guard let parent = try attribute(root, key), CFGetTypeID(parent) == AXUIElementGetTypeID() else { continue }
                    let element = parent as! AXUIElement
                    if try attribute(element, "AXRole") as? String == "AXWindow", let owner = try number(element), owner != id {
                        owners.insert(owner)
                    }
                }
            }
        } else if try attribute(root, "AXRole") as? String == "AXWindow", try containsTransient(root, id) {
            owners.insert(rootID)
        }
    }
    if owners.count == 1, let owner = owners.first, windowInfo(owner)?[kCGWindowOwnerPID as String] as? pid_t == pid {
        return owner
    }
    guard owners.isEmpty && !isTransient else { return nil }
    return independent || info[kCGWindowLayer as String] as? Int == 0 ? id : nil
}
