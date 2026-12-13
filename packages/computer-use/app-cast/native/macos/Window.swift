import CoreGraphics
import ScreenCaptureKit

struct SelectedWindow {
    let window: SCWindow
    let filter: SCContentFilter
    let pid: Int32
    let isOverlay: Bool

    /// Whether the window still exists and belongs to the process that owned it when capture started.
    var available: Bool {
        guard let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, window.windowID) as? [[String: Any]] else { return false }
        return rows.first?[kCGWindowOwnerPID as String] as? Int32 == pid
    }
}

func resolveWindow(_ windowId: String, overlayPid: Int32?) async throws -> SelectedWindow {
    guard CGPreflightScreenCaptureAccess() else { throw HelperFailure.permission }
    let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
    guard let id = UInt32(windowId), let window = content.windows.first(where: { $0.windowID == id }),
          window.frame.width.isFinite, window.frame.height.isFinite, window.frame.width > 0, window.frame.height > 0,
          let pid = window.owningApplication?.processID, overlayPid == nil || overlayPid == pid else {
        throw HelperFailure(code: "window-not-found", message: "The selected window is no longer available.")
    }
    return SelectedWindow(window: window, filter: SCContentFilter(desktopIndependentWindow: window), pid: pid, isOverlay: overlayPid != nil)
}
