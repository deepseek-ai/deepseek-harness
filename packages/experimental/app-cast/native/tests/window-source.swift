// A test window that repaints on command and whose process survives closing it; prints its window identifier.
import AppKit

final class SourceView: NSView {
    var shade: CGFloat = 0.2
    override func draw(_ dirtyRect: NSRect) {
        NSColor(red: shade, green: 0.4, blue: 0.8, alpha: 1).setFill()
        dirtyRect.fill()
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let window = NSWindow(contentRect: NSRect(x: 40, y: 120, width: 320, height: 240), styleMask: [.borderless],
                      backing: .buffered, defer: false)
window.title = "DSH capture test"
window.level = .floating
let view = SourceView(frame: window.contentView!.bounds)
view.autoresizingMask = [.width, .height]
window.contentView?.addSubview(view)
window.orderFrontRegardless()
print("{\"windowId\":\"\(window.windowNumber)\",\"scale\":\(window.backingScaleFactor)}")
fflush(stdout)
DispatchQueue.global().async {
    while let line = readLine() {
        DispatchQueue.main.async {
            if line.hasPrefix("u") { view.shade = min(1, view.shade + 0.2); view.needsDisplay = true }
            if line.hasPrefix("c") { window.close(); print("{\"closed\":true}"); fflush(stdout) }
        }
    }
    DispatchQueue.main.async { app.terminate(nil) }
}
app.run()
