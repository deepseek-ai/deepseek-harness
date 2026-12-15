import AppKit
import QuartzCore

// Exercise the resolver with real WindowServer relationships without capturing pixels.
@main
enum WindowParents {
    @MainActor
    static func main() throws {
        NSApplication.shared.setActivationPolicy(.accessory)
        func makeWindow() -> NSWindow {
            let window = NSWindow(contentRect: NSRect(x: 40, y: 120, width: 320, height: 240),
                                  styleMask: .borderless, backing: .buffered, defer: false)
            window.isOpaque = false
            window.backgroundColor = .clear
            window.ignoresMouseEvents = true
            window.orderFrontRegardless()
            return window
        }
        let document = makeWindow(), overlay = makeWindow(), nested = makeWindow(), independent = makeWindow()
        document.addChildWindow(overlay, ordered: .above)
        overlay.addChildWindow(nested, ordered: .above)
        // Publish the attachments to WindowServer before querying them outside the event loop.
        CATransaction.flush()
        let windows = [nested, overlay, document, independent]
        defer { for window in windows { window.orderOut(nil) } }
        let ids = windows.map { CGWindowID($0.windowNumber) }
        let resolved = try ids.map { try presentationWindow($0, timeoutMs: 5000, axTimeoutMs: 350, minSize: 80) ?? 0 }

        // Synthetic AX links can disagree with WindowServer even on a runner without AX permission.
        let serverRoots: [CGWindowID: CGWindowID] = [1: 1, 2: 1, 3: 3, 4: 4, 5: 4, 6: 6, 7: 7, 8: 8, 9: 9]
        let groups = PresentationGroups(axOwners: [3: [2], 5: [2], 6: [1, 7], 7: [10], 8: [10], 9: [3]]) { serverRoots[$0] }
        let mixed = serverRoots.keys.sorted().compactMap { serverRoots[$0].map(groups.document) }
        let data = try JSONSerialization.data(withJSONObject: ["ids": ids, "resolved": resolved, "mixed": mixed])
        FileHandle.standardOutput.write(data)
    }
}
