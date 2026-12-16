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
        let document = makeWindow(), overlay = makeWindow(), nested = makeWindow(), sibling = makeWindow(), independent = makeWindow()
        document.addChildWindow(overlay, ordered: .above)
        overlay.addChildWindow(nested, ordered: .above)
        document.addChildWindow(sibling, ordered: .above)
        // Publish the attachments to WindowServer before querying them outside the event loop.
        CATransaction.flush()
        let windows = [document, overlay, sibling, nested, independent]
        defer { for window in windows { window.orderOut(nil) } }
        let ids = windows.map { CGWindowID($0.windowNumber) }
        func visible(_ indices: [Int], ax: [Int: Int] = [:]) throws -> [Int] {
            let owners = Dictionary(uniqueKeysWithValues: ax.map { (ids[$0.key], Set([ids[$0.value]])) })
            let targets = try presentationTargets(Set(indices.map { ids[$0] }), axOwners: owners, sameProcess: ids.contains)
            return indices.filter { targets[ids[$0]] == ids[$0] }
        }
        let result: [String: Any] = [
            "selections": try [[0], [1], [0, 1], [1, 2], [0, 1, 2], [0, 3], [1, 3], [0, 4]].map { try visible($0) },
            // WindowServer hides 1 before AX tests whether 1 can hide 4.
            "ordered": try visible([0, 1, 4], ax: [4: 1]),
            "axOnly": try visible([1, 4], ax: [4: 1]),
            "includeChildren": ids.map { includeChildWindows(for: $0) },
        ]
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
    }
}
