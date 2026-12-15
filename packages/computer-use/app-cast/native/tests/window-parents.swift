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
        for window in windows {
            let id = CGWindowID(window.windowNumber)
            let resolved = try presentationWindow(id, timeoutMs: 5000, axTimeoutMs: 350, minSize: 80)
            print("\(id) \(resolved ?? 0)")
        }
    }
}
