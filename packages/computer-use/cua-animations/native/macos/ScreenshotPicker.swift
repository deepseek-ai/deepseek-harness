import CoreGraphics
import Darwin
import Foundation

/// The macOS window picker can select a mouse-transparent panel even when the panel cannot be captured.
/// The picker can cover the display or just the menu bar. Match its owner, since the localized Screenshot
/// app can keep its own windows on screen after the user completes or cancels the selection.
enum ScreenshotPicker {
    private static let command = "screencapture"

    static func isVisible(in rows: [[String: Any]], executable: (pid_t) -> String? = path) -> Bool {
        rows.contains { row in
            guard row[kCGWindowOwnerName as String] as? String == command,
                let pid = row[kCGWindowOwnerPID as String] as? pid_t
            else { return false }
            return executable(pid) == "/usr/sbin/screencapture"
        }
    }

    private static func path(_ pid: pid_t) -> String? {
        var buffer = [UInt8](repeating: 0, count: 4 * Int(MAXPATHLEN))
        let length = proc_pidpath(pid, &buffer, UInt32(buffer.count))
        guard length > 0 else { return nil }
        return String(decoding: buffer.prefix(Int(length)), as: UTF8.self)
    }

    /// Avoid fetching all window descriptions while no screenshot is in progress. A process appearing
    /// between the two sysctl calls can grow the table. On any read failure, check the windows directly.
    static func mayBeRunning() -> Bool {
        var query = [CTL_KERN, KERN_PROC, KERN_PROC_UID, Int32(bitPattern: getuid())]
        var size = 0
        guard sysctl(&query, 4, nil, &size, nil, 0) == 0 else { return true }
        let stride = MemoryLayout<kinfo_proc>.stride
        var processes = [kinfo_proc](repeating: kinfo_proc(), count: size / stride + 1)
        size = processes.count * stride
        let result = processes.withUnsafeMutableBytes { sysctl(&query, 4, $0.baseAddress, &size, nil, 0) }
        guard result == 0 else { return true }
        return processes.prefix(size / stride).contains { process in
            var name = process.kp_proc.p_comm
            return withUnsafeBytes(of: &name) { $0.prefix(while: { $0 != 0 }).elementsEqual(command.utf8) }
        }
    }
}
