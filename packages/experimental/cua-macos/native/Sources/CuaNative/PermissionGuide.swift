// A helper-owned drag source accompanies System Settings without requiring Accessibility access.
import AppKit
import ApplicationServices
import Foundation

struct PermissionGuideText: Sendable {
    let instruction: String
    let backLabel: String
    let finderLabel: String
    let unavailableMessage: String
    let settingsMessage: String
}

struct PermissionGuideApplication: Sendable {
    let url: URL
    let identifier: String
    var name: String { url.lastPathComponent }

    func validatedURL() throws(NativeFailure) -> URL {
        guard url.isFileURL, url.pathExtension == "app",
              let application = InstalledApplication.read(url), application.bundleID == identifier,
              FileManager.default.isExecutableFile(atPath: application.executablePath) else {
            throw NativeFailure(code: "APPLICATION_UNAVAILABLE", message: "The permission application is unavailable; enable Computer Use again")
        }
        return url
    }
}

@MainActor protocol PermissionGuidePresenting: AnyObject {
    func show(application: PermissionGuideApplication, text: PermissionGuideText, owner: UUID,
              interval: TimeInterval, granted: @escaping @MainActor () -> Bool) throws(NativeFailure)
    func reportSettingsFailure()
    func dismiss()
    func close(owner: UUID)
}

struct PermissionGuideWindow {
    let id: CGWindowID
    let frame: CGRect
}

enum PermissionGuidePlacement {
    /// Bind to the largest settings window once; dialogs never replace an existing anchor.
    static func target(in windows: [PermissionGuideWindow], pinned: CGWindowID?) -> PermissionGuideWindow? {
        if let pinned { return windows.first { $0.id == pinned } }
        return windows.max { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }
    }

    /// Keep the guide adjacent to its parent without repeating an already satisfied WindowServer order.
    static func needsOrdering(guide: CGWindowID, above target: CGWindowID, frontToBack: [CGWindowID]) -> Bool {
        guard let targetIndex = frontToBack.firstIndex(of: target) else { return false }
        guard let guideIndex = frontToBack.firstIndex(of: guide) else { return true }
        return guideIndex + 1 != targetIndex
    }

    /// Prefer a free edge on the Settings display. In a crowded display, leave the list footer exposed.
    static func frame(settings: CGRect?, visible: CGRect, size: CGSize) -> CGRect {
        let available = visible.insetBy(dx: 12, dy: 12)
        let width = min(size.width, available.width)
        let height = min(size.height, available.height)
        let x = min(max((settings?.midX ?? visible.midX) - width / 2, available.minX), available.maxX - width)
        guard let settings else {
            return CGRect(x: x, y: available.minY, width: width, height: height)
        }
        let gap: CGFloat = 4
        let y = min(max(settings.midY - height / 2, available.minY), available.maxY - height)
        let origins = [
            CGPoint(x: x, y: settings.minY - gap - height),
            CGPoint(x: x, y: settings.maxY + gap),
            CGPoint(x: settings.maxX + gap, y: y),
            CGPoint(x: settings.minX - gap - width, y: y),
        ]
        let panelSize = CGSize(width: width, height: height)
        for origin in origins {
            let frame = CGRect(origin: origin, size: panelSize)
            if available.contains(frame) { return frame }
        }
        return CGRect(x: x, y: min(max(settings.maxY + gap, available.minY), available.maxY - height),
                      width: width, height: height)
    }
}

/// Coalesces pointer drags delivered to the pinned Settings window on the guide's display clock.
@MainActor final class PermissionGuideWindowFollow: NSObject {
    let windowID: CGWindowID
    private(set) var isDragging = false
    private let align: () -> Void
    private var link: CADisplayLink?
    private var monitor: Any?

    init(windowID: CGWindowID, panel: NSPanel, align: @escaping () -> Void) {
        self.windowID = windowID
        self.align = align
        super.init()
        let link = panel.displayLink(target: self, selector: #selector(displayFrame))
        link.isPaused = true
        link.add(to: .main, forMode: .common)
        self.link = link
        monitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDragged, .leftMouseUp]) { [weak self] event in
            self?.receive(event.type, windowNumber: event.windowNumber)
        }
    }

    func receive(_ type: NSEvent.EventType, windowNumber: Int) {
        guard let link else { return }
        if type == .leftMouseDragged && windowNumber == Int(windowID) {
            isDragging = true
            link.isPaused = false
        } else if type == .leftMouseUp {
            finishDrag()
        }
    }

    func finishDrag() {
        guard isDragging else { return }
        isDragging = false
        link?.isPaused = true
        align()
    }

    @objc func displayFrame() {
        guard let link, !link.isPaused else { return }
        link.isPaused = true
        align()
    }

    func invalidate() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        link?.invalidate()
        link = nil
        isDragging = false
    }
}

@MainActor final class PermissionGuide: NSObject, PermissionGuidePresenting, NSWindowDelegate {
    private var panel: PermissionGuidePanel?
    private var timer: Timer?
    private var owner: UUID?
    private var returnApplication: NSRunningApplication?
    private var granted: (@MainActor () -> Bool)?
    private var failureLabel: NSTextField?
    private var instructionLabel: NSTextField?
    private var text: PermissionGuideText?
    private var windowFollow: PermissionGuideWindowFollow?
    private var dragging = false
    private var settingsOpenFailed = false

    func show(application: PermissionGuideApplication, text: PermissionGuideText, owner: UUID,
              interval: TimeInterval, granted: @escaping @MainActor () -> Bool) throws(NativeFailure) {
        let previousApplication = NSWorkspace.shared.frontmostApplication
        dismiss(activatePrevious: false)
        _ = try application.validatedURL()
        self.owner = owner
        self.text = text
        self.granted = granted
        returnApplication = previousApplication?.bundleIdentifier == "com.apple.systempreferences" ? nil : previousApplication
        dragging = false
        settingsOpenFailed = false

        let panel = PermissionGuidePanel(contentRect: NSRect(x: 0, y: 0, width: 620, height: 128),
            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.delegate = self
        panel.title = application.name
        panel.isReleasedWhenClosed = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.level = .normal
        panel.isFloatingPanel = false
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
        panel.onDismiss = { [weak self] in self?.dismiss(activatePrevious: true) }
        panel.setAccessibilityLabel(text.instruction.replacingOccurrences(of: "{application}", with: application.name))

        let surface = NSVisualEffectView()
        surface.material = .popover
        surface.blendingMode = .behindWindow
        surface.state = .active
        surface.wantsLayer = true
        surface.layer?.cornerRadius = 18
        surface.layer?.borderWidth = 0.5
        surface.layer?.borderColor = NSColor.separatorColor.cgColor
        surface.layer?.masksToBounds = true
        surface.maskImage = PermissionGuideAppearance.materialMask()
        let backdrop = PermissionGuideBackdrop()
        panel.contentView = backdrop
        let inset = PermissionGuideBackdrop.inset
        surface.translatesAutoresizingMaskIntoConstraints = false
        backdrop.addSubview(surface)
        NSLayoutConstraint.activate([
            surface.leadingAnchor.constraint(equalTo: backdrop.leadingAnchor, constant: inset),
            surface.trailingAnchor.constraint(equalTo: backdrop.trailingAnchor, constant: -inset),
            surface.topAnchor.constraint(equalTo: backdrop.topAnchor, constant: inset),
            surface.bottomAnchor.constraint(equalTo: backdrop.bottomAnchor, constant: -inset),
        ])

        let gesture = NSImageView()
        gesture.image = NSImage(systemSymbolName: "hand.draw", accessibilityDescription: nil)?
            .withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 27, weight: .semibold))
        gesture.contentTintColor = .systemBlue
        gesture.translatesAutoresizingMaskIntoConstraints = false
        let instruction = NSTextField(wrappingLabelWithString:
            text.instruction.replacingOccurrences(of: "{application}", with: application.name))
        instruction.font = .systemFont(ofSize: 14)
        instruction.textColor = .secondaryLabelColor
        instruction.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        let headingInset = NSView()
        headingInset.translatesAutoresizingMaskIntoConstraints = false
        let heading = NSStackView(views: [headingInset, gesture, instruction])
        heading.orientation = .horizontal
        heading.alignment = .centerY
        heading.spacing = 10

        let back = NSButton(image: NSImage(systemSymbolName: "chevron.left", accessibilityDescription: text.backLabel) ?? NSImage(),
                            target: self, action: #selector(goBack))
        back.bezelStyle = .circular
        back.toolTip = text.backLabel
        back.setAccessibilityLabel(text.backLabel)
        back.translatesAutoresizingMaskIntoConstraints = false
        let item = PermissionApplicationView(application: application, finderLabel: text.finderLabel,
            dragBegan: { [weak self, weak panel] in
                guard let self, let panel, self.panel === panel else { return }
                self.dragging = true
                panel.orderOut(nil)
            }, dragEnded: { [weak self, weak panel] operation in
                guard let self, let panel, self.panel === panel else { return }
                self.dragging = false
                if operation.isEmpty { self.update() }
                else { self.dismiss(activatePrevious: false) }
            }, reportFailure: { [weak self] in self?.showFailure(text.unavailableMessage) })
        panel.initialFirstResponder = item
        let row = NSStackView(views: [back, item])
        row.orientation = .horizontal
        row.alignment = .centerY
        row.spacing = 12
        let failure = NSTextField(wrappingLabelWithString: "")
        failure.font = .systemFont(ofSize: 12)
        failure.textColor = .systemRed
        failure.isHidden = true
        let content = NSStackView(views: [heading, row, failure])
        content.orientation = .vertical
        content.alignment = .leading
        content.spacing = 10
        content.translatesAutoresizingMaskIntoConstraints = false
        surface.addSubview(content)
        NSLayoutConstraint.activate([
            content.leadingAnchor.constraint(equalTo: surface.leadingAnchor, constant: 16),
            content.trailingAnchor.constraint(equalTo: surface.trailingAnchor, constant: -16),
            content.topAnchor.constraint(equalTo: surface.topAnchor, constant: 14),
            content.bottomAnchor.constraint(lessThanOrEqualTo: surface.bottomAnchor, constant: -14),
            heading.widthAnchor.constraint(equalTo: content.widthAnchor),
            row.widthAnchor.constraint(equalTo: content.widthAnchor),
            failure.widthAnchor.constraint(equalTo: content.widthAnchor),
            headingInset.widthAnchor.constraint(equalToConstant: 42),
            gesture.widthAnchor.constraint(equalToConstant: 28), gesture.heightAnchor.constraint(equalToConstant: 32),
            back.widthAnchor.constraint(equalToConstant: 30), back.heightAnchor.constraint(equalToConstant: 30),
            item.heightAnchor.constraint(equalToConstant: 44),
        ])
        self.panel = panel
        failureLabel = failure
        instructionLabel = instruction
        update()
        guard self.panel === panel else { return }
        let timer = Timer(timeInterval: interval, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.update() }
        }
        self.timer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    func reportSettingsFailure() {
        settingsOpenFailed = true
        if let text { showFailure(text.settingsMessage) }
    }

    func dismiss() { dismiss(activatePrevious: false) }

    func close(owner: UUID) {
        guard self.owner == owner else { return }
        dismiss(activatePrevious: false)
    }

    func windowWillClose(_ notification: Notification) {
        guard let window = notification.object as? NSWindow, window === panel else { return }
        dismiss(activatePrevious: false)
    }

    @objc private func goBack() { dismiss(activatePrevious: true) }

    private func dismiss(activatePrevious: Bool) {
        timer?.invalidate()
        timer = nil
        let previous = returnApplication
        returnApplication = nil
        let window = panel
        panel = nil
        owner = nil
        granted = nil
        failureLabel = nil
        instructionLabel = nil
        text = nil
        windowFollow?.invalidate()
        windowFollow = nil
        dragging = false
        settingsOpenFailed = false
        window?.close()
        if activatePrevious, let previous, !previous.isTerminated { _ = previous.activate(options: []) }
    }

    private func showFailure(_ message: String) {
        failureLabel?.stringValue = message
        failureLabel?.isHidden = false
        updatePosition()
    }

    private func update() {
        guard panel != nil, !dragging else { return }
        if granted?() == true { dismiss(activatePrevious: false); return }
        updatePosition()
    }

    private func updatePosition() {
        guard let panel, !dragging, let primary = NSScreen.screens.first else { return }
        let snapshot = Self.settingsWindows(primaryHeight: primary.frame.height)
        let target = PermissionGuidePlacement.target(in: snapshot.targets, pinned: windowFollow?.windowID)
        if let target, windowFollow == nil {
            let id = target.id
            windowFollow = PermissionGuideWindowFollow(windowID: id, panel: panel) { [weak self] in
                self?.alignToWindow(id)
            }
        } else if target == nil && windowFollow != nil { dismiss(activatePrevious: false); return }
        else if target == nil && !settingsOpenFailed { return }
        if let follow = windowFollow, follow.isDragging {
            // A release delivered to this helper is outside the global monitor's scope.
            if NSEvent.pressedMouseButtons & 1 == 0 { follow.finishDrag() }
        } else {
            position(panel, settings: target?.frame, primary: primary)
        }
        if let target {
            if PermissionGuidePlacement.needsOrdering(guide: CGWindowID(panel.windowNumber), above: target.id, frontToBack: snapshot.order) {
                panel.order(.above, relativeTo: Int(target.id))
            }
        } else if !panel.isVisible { panel.orderFrontRegardless() }
    }

    private func alignToWindow(_ id: CGWindowID) {
        guard !dragging, let panel, let primary = NSScreen.screens.first,
              let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]],
              let row = rows.first, let frame = Self.settingsFrame(row, primaryHeight: primary.frame.height) else { return }
        position(panel, settings: frame, primary: primary)
    }

    private func position(_ panel: NSPanel, settings: CGRect?, primary: NSScreen) {
        let screen = NSScreen.screens.max { left, right in
            let target = settings ?? primary.frame
            let a = left.frame.intersection(target), b = right.frame.intersection(target)
            return (a.isNull ? 0 : a.width * a.height) < (b.isNull ? 0 : b.width * b.height)
        } ?? primary
        let padding = 2 * PermissionGuideBackdrop.inset
        let width = min(620, max(360, (settings?.width ?? screen.visibleFrame.width) - 48), screen.visibleFrame.width - 24 - padding)
        instructionLabel?.preferredMaxLayoutWidth = width - 122
        failureLabel?.preferredMaxLayoutWidth = width - 32
        let headingHeight = max(32, instructionLabel?.fittingSize.height ?? 32)
        let failureHeight = failureLabel?.isHidden == false ? 10 + (failureLabel?.fittingSize.height ?? 0) : 0
        let height = max(128, ceil(headingHeight + 10 + 44 + 28 + failureHeight))
        let frame = PermissionGuidePlacement.frame(settings: settings, visible: screen.visibleFrame,
            size: CGSize(width: width + padding, height: height + padding))
        if panel.frame.size != frame.size { panel.setFrame(frame, display: true) }
        else if panel.frame.origin != frame.origin { panel.setFrameOrigin(frame.origin) }
    }

    private static func settingsWindows(primaryHeight: CGFloat) -> (targets: [PermissionGuideWindow], order: [CGWindowID]) {
        guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.systempreferences").first,
              let windows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] else { return ([], []) }
        let order = windows.compactMap { window -> CGWindowID? in
            guard (window[kCGWindowLayer as String] as? NSNumber)?.intValue == 0 else { return nil }
            return (window[kCGWindowNumber as String] as? NSNumber)?.uint32Value
        }
        let targets = windows.compactMap { window -> PermissionGuideWindow? in
            guard (window[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == app.processIdentifier,
                  (window[kCGWindowLayer as String] as? NSNumber)?.intValue == 0,
                  let id = window[kCGWindowNumber as String] as? NSNumber,
                  let frame = settingsFrame(window, primaryHeight: primaryHeight), frame.width > 200, frame.height > 200 else { return nil }
            return PermissionGuideWindow(id: id.uint32Value, frame: frame)
        }
        return (targets, order)
    }

    private static func settingsFrame(_ window: [String: Any], primaryHeight: CGFloat) -> CGRect? {
        guard let bounds = window[kCGWindowBounds as String] as? [String: Any],
              let frame = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { return nil }
        return CGRect(x: frame.minX, y: primaryHeight - frame.maxY, width: frame.width, height: frame.height)
    }
}

@MainActor enum PermissionGuideAppearance {
    /// The mask clips the visual effect at the rounded material edge.
    static func materialMask() -> NSImage {
        let radius: CGFloat = 18
        let size = NSSize(width: radius * 2 + 1, height: radius * 2 + 1)
        let image = NSImage(size: size, flipped: false) { rect in
            NSColor.black.setFill()
            NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius).fill()
            return true
        }
        image.capInsets = NSEdgeInsets(top: radius, left: radius, bottom: radius, right: radius)
        image.resizingMode = .stretch
        return image
    }
}

/// The transparent inset keeps the blue falloff inside the borderless window.
@MainActor final class PermissionGuideBackdrop: NSView {
    static let inset: CGFloat = 12

    override func draw(_ dirtyRect: NSRect) {
        let face = NSBezierPath(roundedRect: bounds.insetBy(dx: Self.inset, dy: Self.inset), xRadius: 18, yRadius: 18)
        let outside = NSBezierPath(rect: bounds)
        outside.append(face)
        outside.windingRule = .evenOdd
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        outside.addClip()
        let shadow = NSShadow()
        shadow.shadowColor = NSColor.systemBlue.withAlphaComponent(0.75)
        shadow.shadowOffset = .zero
        shadow.shadowBlurRadius = 7
        shadow.set()
        NSColor.black.setFill()
        face.fill()
    }
}

@MainActor private final class PermissionGuidePanel: NSPanel {
    var onDismiss: (() -> Void)?
    override var canBecomeKey: Bool { true }
    override func cancelOperation(_ sender: Any?) { onDismiss?() }
}

@MainActor final class PermissionApplicationView: NSView, NSDraggingSource {
    private let application: PermissionGuideApplication
    private let reportFailure: () -> Void
    private let dragBegan: () -> Void
    private let dragEnded: (NSDragOperation) -> Void
    private let icon: NSImage
    private var isHovered = false

    init(application: PermissionGuideApplication, finderLabel: String, dragBegan: @escaping () -> Void,
         dragEnded: @escaping (NSDragOperation) -> Void, reportFailure: @escaping () -> Void) {
        self.application = application
        self.reportFailure = reportFailure
        self.dragBegan = dragBegan
        self.dragEnded = dragEnded
        icon = NSWorkspace.shared.icon(forFile: application.url.path)
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        wantsLayer = true
        layer?.backgroundColor = NSColor.controlBackgroundColor.cgColor
        layer?.cornerRadius = 8
        layer?.borderWidth = 0.5
        layer?.borderColor = NSColor.separatorColor.cgColor
        let image = NSImageView(image: icon)
        let label = NSTextField(labelWithString: application.name)
        label.font = .systemFont(ofSize: 15)
        image.translatesAutoresizingMaskIntoConstraints = false
        label.translatesAutoresizingMaskIntoConstraints = false
        addSubview(image)
        addSubview(label)
        NSLayoutConstraint.activate([
            image.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
            image.centerYAnchor.constraint(equalTo: centerYAnchor),
            image.widthAnchor.constraint(equalToConstant: 30), image.heightAnchor.constraint(equalToConstant: 30),
            label.leadingAnchor.constraint(equalTo: image.trailingAnchor, constant: 10),
            label.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -10),
            label.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.activeAlways, .inVisibleRect, .mouseEnteredAndExited],
                                       owner: self, userInfo: nil))
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel(application.name)
        setAccessibilityHelp(finderLabel)
        let menu = NSMenu()
        let reveal = NSMenuItem(title: finderLabel, action: #selector(showInFinder), keyEquivalent: "")
        reveal.target = self
        menu.addItem(reveal)
        self.menu = menu
    }

    required init?(coder: NSCoder) { return nil }
    override var acceptsFirstResponder: Bool { true }
    override var needsPanelToBecomeKey: Bool { true }
    /// AppKit otherwise spends the first press on the non-key guide making it key, so dragging would need a second press.
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { super.hitTest(point) == nil ? nil : self }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseEntered(with event: NSEvent) {
        isHovered = true
        updateColors()
        NSCursor.openHand.set()
    }

    override func mouseExited(with event: NSEvent) {
        isHovered = false
        updateColors()
        NSCursor.arrow.set()
    }

    override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
    override func viewDidMoveToWindow() { super.viewDidMoveToWindow(); updateColors() }
    override func viewDidChangeEffectiveAppearance() { super.viewDidChangeEffectiveAppearance(); updateColors() }

    private func updateColors() {
        effectiveAppearance.performAsCurrentDrawingAppearance {
            layer?.backgroundColor = NSColor.controlBackgroundColor.cgColor
            layer?.borderColor = (isHovered ? NSColor.systemBlue : NSColor.separatorColor).cgColor
            layer?.borderWidth = isHovered ? 2 : 0.5
        }
    }

    override func mouseDown(with event: NSEvent) { window?.makeFirstResponder(self) }

    override func mouseDragged(with event: NSEvent) {
        do {
            let item = NSDraggingItem(pasteboardWriter: try application.validatedURL() as NSURL)
            item.setDraggingFrame(NSRect(x: 10, y: 7, width: 30, height: 30), contents: icon)
            beginDraggingSession(with: [item], event: event, source: self)
        } catch { reportFailure() }
    }

    override func accessibilityPerformPress() -> Bool { showInFinder(); return true }
    override func keyDown(with event: NSEvent) {
        if event.keyCode == 36 || event.keyCode == 49 { showInFinder() }
        else { super.keyDown(with: event) }
    }

    func draggingSession(_ session: NSDraggingSession, willBeginAt screenPoint: NSPoint) {
        isHovered = false
        updateColors()
        dragBegan()
    }
    func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) { dragEnded(operation) }
    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { .copy }
    func ignoreModifierKeys(for session: NSDraggingSession) -> Bool { true }

    @objc private func showInFinder() {
        do { NSWorkspace.shared.activateFileViewerSelecting([try application.validatedURL()]) }
        catch { reportFailure() }
    }
}
