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
        let targets = try ids.map { try presentationWindow($0, timeoutMs: 5000, axTimeoutMs: 350, minSize: 80) }

        // AX and WindowServer each supply one part of the ancestry. Unrelated siblings stay outside it.
        let server: [CGWindowID: CGWindowID] = [2: 1, 4: 1, 5: 3, 6: 7]
        let owners: [CGWindowID: Set<CGWindowID>] = [3: [2], 4: [1, 2], 7: [6], 8: [10]]
        let mixed = (1...8).map { index in
            windowAncestors(CGWindowID(index), axOwners: owners, serverParent: { server[$0] }, sameProcess: { $0 != 10 }).sorted()
        }
        let result: [String: Any] = ["ids": ids, "resolved": targets.map { $0.id ?? 0 },
                                    "ancestors": targets.map { $0.ancestors.sorted() }, "mixed": mixed,
                                    "includeChildren": ids.map { includeChildWindows(for: $0) }]
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
    }
}
