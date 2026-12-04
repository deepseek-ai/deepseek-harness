import CoreGraphics
import ScreenCaptureKit

struct SelectedWindow {
    let window: SCWindow
    let filter: SCContentFilter
    let pid: Int32
    /// Start time of the owning process, in the format that dsh_app_cast_process_matches compares.
    let ownerStart: String

    var available: Bool {
        guard let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, window.windowID) as? [[String: Any]],
              rows.first?[kCGWindowOwnerPID as String] as? Int32 == pid else { return false }
        return dsh_app_cast_process_matches(pid, ownerStart) != 0
    }
}

func resolveWindow(_ windowId: String) async throws -> SelectedWindow {
    guard CGPreflightScreenCaptureAccess() else { throw HelperFailure.permission }
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
    let capacity = 64
    var start = [CChar](repeating: 0, count: capacity)
    guard let id = UInt32(windowId), let window = content.windows.first(where: { $0.windowID == id }),
          window.frame.width.isFinite, window.frame.height.isFinite, window.frame.width > 0, window.frame.height > 0,
          let pid = window.owningApplication?.processID, dsh_app_cast_process_start(pid, &start, capacity) != 0 else {
        throw HelperFailure(code: "window-not-found", message: "The selected window is no longer available.")
    }
    return SelectedWindow(window: window, filter: SCContentFilter(desktopIndependentWindow: window), pid: pid,
                          ownerStart: String(cString: start))
}
