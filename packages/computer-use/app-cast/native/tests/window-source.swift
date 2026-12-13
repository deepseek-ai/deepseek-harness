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
// Keep the auxiliary windows alive for the process lifetime.
var tinyWindow: NSWindow?
var indicatorWindow: NSWindow?
var nestedWindow: NSWindow?
var overlayWindow: NSWindow?
DispatchQueue.global().async {
    while let line = readLine() {
        DispatchQueue.main.async {
            if line.hasPrefix("u") { view.shade = min(1, view.shade + 0.2); view.needsDisplay = true }
            if line.hasPrefix("c") { window.close(); print("{\"closed\":true}"); fflush(stdout) }
            if line.hasPrefix("p") {
                let overlay = NSWindow(contentRect: window.frame, styleMask: [.borderless], backing: .buffered, defer: false)
                overlay.isOpaque = false
                overlay.hasShadow = false
                overlay.backgroundColor = .clear
                overlay.contentView?.addSubview(SourceView(frame: NSRect(x: 296, y: 8, width: 16, height: 16)))
                overlay.orderFrontRegardless()
                overlayWindow = overlay
                print("{\"overlay\":\"\(overlay.windowNumber)\"}"); fflush(stdout)
            }
            if line.hasPrefix("s") {
                let tiny = NSWindow(contentRect: NSRect(x: 600, y: 600, width: 60, height: 50), styleMask: [.titled],
                                    backing: .buffered, defer: false)
                tiny.title = "DSH tiny window"
                tiny.orderFrontRegardless()
                tinyWindow = tiny
                print("{\"tiny\":\"\(tiny.windowNumber)\"}"); fflush(stdout)
            }
            if line.hasPrefix("m") {
                // The shape of the system's window-sharing indicator: an accessory window inside the shared one.
                let indicator = NSWindow(contentRect: NSRect(x: 56, y: 136, width: 66, height: 20), styleMask: [.borderless],
                                         backing: .buffered, defer: false)
                indicator.title = "Window"
                let button = NSButton(title: "WindowSharingSessionButton", target: nil, action: nil)
                button.frame = NSRect(x: 0, y: 0, width: 66, height: 20)
                indicator.contentView?.addSubview(button)
                indicator.orderFrontRegardless()
                indicatorWindow = indicator
                print("{\"indicator\":\"\(indicator.windowNumber)\"}"); fflush(stdout)
            }
            if line.hasPrefix("n") {
                // A document whose own content holds a button with the indicator's title, one accessibility level down.
                let nested = NSWindow(contentRect: NSRect(x: 420, y: 120, width: 200, height: 120), styleMask: [.titled],
                                      backing: .buffered, defer: false)
                nested.title = "DSH nested button window"
                let box = NSBox(frame: NSRect(x: 10, y: 10, width: 180, height: 100))
                let button = NSButton(title: "WindowSharingSessionButton", target: nil, action: nil)
                button.frame = NSRect(x: 10, y: 10, width: 140, height: 30)
                box.contentView?.addSubview(button)
                nested.contentView?.addSubview(box)
                nested.orderFrontRegardless()
                nestedWindow = nested
                print("{\"nested\":\"\(nested.windowNumber)\"}"); fflush(stdout)
            }
        }
    }
    DispatchQueue.main.async { app.terminate(nil) }
}
app.run()
