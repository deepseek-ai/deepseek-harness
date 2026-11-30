import AppKit
import Darwin

/// AppKit normally keeps titled windows above the Dock; this fixture places its bottom edge under the Dock.
final class UnderDockWindow: NSWindow {
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

final class RecordingView: NSView {
    var received: (NSPoint) -> Void = { _ in }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { received(event.locationInWindow) }
}

/// Publishes the window, a Dock-covered point found by AppKit hit testing, an uncovered point, and received presses.
final class DockObscuredFixture: NSObject, NSApplicationDelegate {
    let statePath: String
    var window: UnderDockWindow!
    var presses: [[CGFloat]] = []
    var observer: Timer?
    var pointerControl: DispatchSourceSignal?
    var pointerAtDock = false

    init(statePath: String) { self.statePath = statePath }
    func applicationDidFinishLaunching(_ notification: Notification) {
        let screen = NSScreen.screens[0].frame
        window = UnderDockWindow(contentRect: NSRect(x: 0, y: 0, width: screen.width, height: 220),
                                 styleMask: [.titled], backing: .buffered, defer: false)
        window.title = "Dock obscured fixture"
        window.isReleasedWhenClosed = false
        window.animationBehavior = .none
        let view = RecordingView()
        view.received = { [weak self] point in
            guard let self else { return }
            self.presses.append([point.x, self.window.frame.height - point.y])
            self.persist()
        }
        window.contentView = view
        window.makeKeyAndOrderFront(nil)
        window.setFrame(NSRect(x: screen.minX, y: screen.minY, width: screen.width, height: 252), display: true)
        NSApplication.shared.activate(ignoringOtherApps: true)
        signal(SIGUSR1, SIG_IGN)
        let warp = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)
        warp.setEventHandler { [weak self] in self?.warpPointerToDock() }
        warp.resume()
        pointerControl = warp
        // WindowServer stacking and the Dock frame settle after AppKit requests return.
        observer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in self?.persist() }
        persist()
        print("READY")
        fflush(stdout)
    }
    func receiver(_ local: [CGFloat]) -> (windowID: Int, bundleID: String?) {
        let frame = window.frame
        let id = NSWindow.windowNumber(at: NSPoint(x: frame.minX + local[0], y: frame.maxY - local[1]), belowWindowWithWindowNumber: 0)
        let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(max(0, id))) as? [[String: Any]] ?? []
        let pid = (rows.first?[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value
        return (id, pid.flatMap { NSRunningApplication(processIdentifier: $0)?.bundleIdentifier })
    }
    /// toggleMouse presses at the current pointer, which the helper cannot move into the Dock-covered area.
    func warpPointerToDock() {
        guard let point = dockPoint() else { return }
        let frame = window.frame
        let screenHeight = NSScreen.screens[0].frame.maxY
        CGWarpMouseCursorPosition(CGPoint(x: frame.minX + point[0], y: screenHeight - frame.maxY + point[1]))
        pointerAtDock = true
        persist()
    }
    func dockPoint() -> [CGFloat]? {
        let size = window.frame.size
        return [[size.width / 2, size.height - 20], [size.width / 2, size.height - 8], [size.width / 3, size.height - 20]]
            .first { receiver($0).bundleID == "com.apple.dock" }
    }
    func persist() {
        let size = window.frame.size
        let dockPoint = dockPoint()
        let openPoint: [CGFloat] = [size.width / 2, 80]
        let data = try! JSONSerialization.data(withJSONObject: [
            "pid": getpid(), "windowId": String(window.windowNumber), "size": [size.width, size.height],
            "dockPoint": dockPoint.map { $0 as Any } ?? NSNull(), "openPoint": openPoint,
            "openPointReceivesPointer": receiver(openPoint).windowID == window.windowNumber,
            "active": NSApplication.shared.isActive, "presses": presses, "pointerAtDock": pointerAtDock,
        ])
        try! data.write(to: URL(fileURLWithPath: statePath), options: .atomic)
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let fixture = DockObscuredFixture(statePath: CommandLine.arguments[1])
app.delegate = fixture
app.run()
