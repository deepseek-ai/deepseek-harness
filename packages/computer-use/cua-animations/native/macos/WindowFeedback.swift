import AppKit
import QuartzCore

@MainActor private final class FeedbackPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect {
        frameRect
    }
}

@MainActor final class WindowFeedback: NSObject {
    static let shared = WindowFeedback()
    let sharing = CursorSharing()
    @MainActor private final class Entry {
        var cue: CursorCue?
        var pointerOwner: String?
        let panel = FeedbackPanel(
            contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered,
            defer: false)
        let border = WindowBorder()
        let hint = WindowHint()
        let pointer = FeedbackPointer()
        /// Process that owned the window when its first instruction arrived; a reused window identifier draws nothing.
        let pid: Int32
        /// The owners of the border and of the pointer, and the fade of each after its last owner leaves.
        var lit = Presence()
        var hinted = HintPresence()
        var pointed = Presence()
        /// Owners whose pointer action has not finished; `finishedInput` starts the stay of their pointer.
        var activePointers = Set<String>()
        /// When the latest pointer action dispatched its input, whether it pressed, and the seconds from dispatch
        /// until its release starts (a click's hold or a drag's slide).
        var holdEnd = ContinuousClock.now
        var pressed = false
        var releaseDelay = 0.0
        var lastSize: CGSize?
        var radius: CGFloat = 0
        var hintState = WindowHint.State.automating

        @MainActor init(pid: Int32) {
            self.pid = pid
            panel.isOpaque = false
            panel.backgroundColor = .clear
            panel.hasShadow = false
            panel.ignoresMouseEvents = true
            panel.sharingType = .none
            panel.hidesOnDeactivate = false
            panel.isReleasedWhenClosed = false
            panel.collectionBehavior = [
                .ignoresCycle, .fullScreenAuxiliary, .transient, .moveToActiveSpace,
            ]
            let host = NSView()
            let root = CALayer()
            host.layer = root
            host.wantsLayer = true
            panel.contentView = host
            root.addSublayer(border.layer)
            root.addSublayer(hint.layer)
            root.addSublayer(pointer.layer)
            pointer.layer.isHidden = true
        }
    }
    private struct HintOverride: Equatable {
        let text: String
        let shortText: String?
        let paused: Bool
    }
    private var entries: [UInt32: Entry] = [:]
    private var ownerHints: [String: HintOverride] = [:]
    private var defaultHint: String?
    private var defaultShortHint: String?
    private var expiry: (deadline: ContinuousClock.Instant, task: Task<Void, Never>)?
    private var dragMonitor: Any?
    private var followLink: CADisplayLink?
    private var followUntil = ContinuousClock.now
    private var pending = false
    private var reducedMotion = false
    private let server = FeedbackWindowServer()

    private var animated: Bool {
        !reducedMotion && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
    }

    func configure(reducedMotion: Bool, defaultHint: String? = nil, defaultShortHint: String? = nil) {
        let nextDefault = defaultHint ?? self.defaultHint
        let nextShort = defaultShortHint ?? self.defaultShortHint
        guard self.reducedMotion != reducedMotion || self.defaultHint != nextDefault || self.defaultShortHint != nextShort else { return }
        self.reducedMotion = reducedMotion
        self.defaultHint = nextDefault
        self.defaultShortHint = nextShort
        refresh()
    }

    func setHint(_ text: String?, shortText: String? = nil, paused: Bool = false, owner: String) {
        let now = ContinuousClock.now
        let wasPaused = ownerHints[owner]?.paused == true
        let normalizedShort = shortText.flatMap { $0.isEmpty ? nil : $0 }
        let next = text.flatMap { $0.isEmpty ? nil : HintOverride(text: $0, shortText: normalizedShort, paused: paused) }
        let isPaused = next?.paused == true
        guard ownerHints[owner] != next else { return }
        ownerHints[owner] = next
        if isPaused && !wasPaused {
            for entry in entries.values { entry.lit.pause(owner, at: now) }
        } else if !isPaused && wasPaused {
            for entry in entries.values { entry.lit.resume(owner, at: now) }
        }
        refresh()
    }

    private func resolvedHint(for entry: Entry) -> WindowHint.State {
        // Any active running owner keeps the window in the running state; paused shows only when all owners are paused.
        if entry.lit.hasRunningOwners {
            return WindowHint.State(text: defaultHint, shortText: defaultShortHint, paused: false)
        }
        var selectedOwner: String?
        var selected: HintOverride?
        for owner in entry.lit.activeOwners {
            guard let override = ownerHints[owner] else { continue }
            if let current = selectedOwner, owner >= current { continue }
            selectedOwner = owner
            selected = override
        }
        if let selected {
            return WindowHint.State(text: selected.text, shortText: selected.shortText, paused: selected.paused)
        }
        return WindowHint.State(text: defaultHint, shortText: defaultShortHint, paused: false)
    }

    /// Only show overlays on windows that WindowServer can track.
    private func entry(_ window: UInt32) -> Entry? {
        if let current = entries[window] { return current }
        guard let rows = CGWindowListCopyWindowInfo([.optionIncludingWindow], window) as? [[String: Any]],
            let pid = rows.first?[kCGWindowOwnerPID as String] as? Int32
        else { return nil }
        let new = Entry(pid: pid)
        if let warning = server.excludeFromScreenshotSelection(new.panel.windowNumber) {
            fputs("NATIVE_FEEDBACK_CAPTURE: \(warning)\n", stderr)
        }
        entries[window] = new
        guard updateTracking() else { return nil }
        if dragMonitor == nil {
            dragMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDragged, .leftMouseUp]) { [weak self] _ in
                Task { @MainActor in self?.invalidate() }
            }
        }
        return new
    }

    /// Seconds a border stays after the operation that lit it, and a pointer after its action; each then fades.
    private static let glow = 60.0
    private static let stay = 30.0

    func light(_ window: UInt32, owner: String) {
        let now = ContinuousClock.now
        if let target = entry(window) {
            target.lit.hold(owner, until: now.advanced(by: .seconds(Self.glow)))
            if ownerHints[owner]?.paused == true {
                target.lit.pause(owner, at: now)
            }
        }
        refresh()
    }

    func finishedInput(owner: String) {
        for entry in entries.values where entry.activePointers.remove(owner) != nil {
            entry.pointed.hold(owner, until: .now.advanced(by: .seconds(Self.stay)))
        }
    }

    /// The owner's borders and pointers fade out, unless another owner keeps them.
    func clear(owner: String) {
        ownerHints.removeValue(forKey: owner)
        for entry in entries.values {
            if entry.pointerOwner == owner { entry.pointerOwner = nil }
            entry.lit.release(owner)
            entry.activePointers.remove(owner)
            entry.pointed.release(owner)
        }
        refresh()
    }

    fileprivate func changed(window: UInt32, destroyed: Bool) {
        guard window == 0 || server.observes(window) else { return }
        if destroyed { entries.removeValue(forKey: window)?.panel.close() }
        invalidate()
    }
    // Interactive resize can deliver move notifications in batches. Sample only during a geometry burst.
    private func follow(_ view: NSView) {
        followUntil = .now.advanced(by: .milliseconds(100))
        guard followLink == nil else { return }
        let link = view.displayLink(target: self, selector: #selector(followFrame))
        link.add(to: .main, forMode: .common)
        followLink = link
    }

    @objc private func followFrame() {
        if ContinuousClock.now >= followUntil {
            followLink?.invalidate()
            followLink = nil
        } else {
            invalidate()
        }
    }
    private func invalidate() {
        guard !pending else { return }
        pending = true
        DispatchQueue.main.async {
            self.pending = false
            self.refresh()
        }
    }

    /// Match App Cast's default minimum window size in points, so the sharing indicator gets no overlay.
    nonisolated static func canDraw(in size: CGSize) -> Bool {
        size.width >= 80 && size.height >= 80
    }

    /// Read the target and document from the same WindowServer snapshot and check their common owner.
    private func geometry(of window: UInt32, pid: Int32, in rows: [[String: Any]]) -> (row: Int, frame: CGRect)? {
        guard
            let i = rows.firstIndex(where: {
                ($0[kCGWindowNumber as String] as? UInt32) == window
            }),
            rows[i][kCGWindowOwnerPID as String] as? Int32 == pid,
            let bounds = rows[i][kCGWindowBounds as String] as? NSDictionary,
            let cg = CGRect(dictionaryRepresentation: bounds)
        else { return nil }
        // Quartz and AppKit use opposite Y directions anchored to the primary display.
        let frame = CGRect(
            origin: CGPoint(x: cg.minX, y: CGDisplayBounds(CGMainDisplayID()).height - cg.maxY), size: cg.size)
        return (i, frame)
    }

    private func placement(of window: UInt32, pid: Int32, in rows: [[String: Any]]) -> (row: Int, frame: CGRect, screen: NSScreen)? {
        guard let (i, frame) = geometry(of: window, pid: pid, in: rows), Self.canDraw(in: frame.size) else { return nil }
        let screens = NSScreen.screens.map { ($0, $0.frame.intersection(frame)) }.filter {
            !$0.1.isEmpty
        }
        guard let screen = screens.max(by: { $0.1.width * $0.1.height < $1.1.width * $1.1.height })?.0
        else { return nil }
        return (i, frame, screen)
    }

    func refresh() {
        let now = ContinuousClock.now
        // A locked session shows no window.
        let rows =
            sessionLocked()
            ? nil : CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], 0) as? [[String: Any]]
        let animated = self.animated
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for (window, e) in entries {
            let place = rows.flatMap { placement(of: window, pid: e.pid, in: $0) }
            // Only a drawing that is on screen fades; one whose window has left is gone with it.
            let fades = animated && place != nil && e.panel.isVisible
            let lit = e.lit.phase(at: now, fades: fades)
            let pointed = e.pointed.phase(at: now, fades: fades)
            if lit == .gone && pointed == .gone {
                e.panel.close()
                entries.removeValue(forKey: window)
                continue
            }
            if lit == .shown { e.hintState = resolvedHint(for: e) }
            let hintStep = e.hinted.phase(for: lit, paused: e.hintState.paused, at: now, fades: fades)
            guard let (i, frame, screen) = place else {
                e.panel.orderOut(nil)
                e.border.layout(nil, animated: false)
                if lit == .gone {
                    e.hintState = WindowHint.State(text: defaultHint, shortText: defaultShortHint, paused: false)
                }
                e.hint.hide()
                e.pointer.show(false, animated: false)
                continue
            }
            if e.panel.frame != frame {
                if e.panel.isVisible, let view = e.panel.contentView { follow(view) }
                e.panel.setFrame(frame, display: false)
            }
            if e.lastSize != frame.size {
                e.lastSize = frame.size
                e.radius =
                    server.radius(window)
                    ?? {
                        if #available(macOS 26, *) { return 16 }
                        return 8
                    }()
            }
            if lit == .gone {
                e.border.layout(nil, animated: false)
                e.hintState = WindowHint.State(text: defaultHint, shortText: defaultShortHint, paused: false)
                e.hint.hide()
            } else {
                let radius = frame.contains(screen.frame) ? 0 : e.radius
                // A fading border keeps the frame it shows, and a border lit again during its fade continues from it.
                e.border.frozen = lit != .shown
                e.border.layout(
                    BorderGrid(size: frame.size, scale: screen.backingScaleFactor, radius: radius,
                               paused: e.hintState.paused),
                    animated: animated)
                if hintStep.phase == .gone {
                    e.hint.hide()
                } else {
                    e.hint.layout(
                        size: frame.size, scale: screen.backingScaleFactor, radius: radius,
                        text: e.hintState.text, shortText: e.hintState.shortText, paused: e.hintState.paused,
                        animated: animated, playEntrance: hintStep.enter)
                }
            }
            e.border.layer.play(lit)
            e.hint.layer.play(hintStep.phase)
            if pointed != .gone { e.pointer.prepare(size: frame.size, scale: screen.backingScaleFactor) }
            let shared = pointed != .gone && sharing.requested(window, by: e.pointerOwner)
            e.pointer.show(pointed != .gone, animated: animated && !shared)
            e.pointer.layer.play(pointed)
            let level = NSWindow.Level(rawValue: rows?[i][kCGWindowLayer as String] as? Int ?? 0)
            if e.panel.level != level { e.panel.level = level }
            if !e.panel.isVisible || i == 0
                || rows?[i - 1][kCGWindowNumber as String] as? Int != e.panel.windowNumber
            {
                e.panel.order(.above, relativeTo: Int(window))
            }
        }
        CATransaction.commit()
        let tracking = updateTracking()
        publishPointers(rows)
        guard tracking else { return }
        let next = entries.values.lazy.flatMap { [$0.lit.expiry, $0.hinted.expiry, $0.pointed.expiry] }.compactMap { $0 }.min()
        guard next != expiry?.deadline else { return }
        expiry?.task.cancel()
        expiry = next.map { deadline in
            let task = Task { [weak self] in
                do { try await Task.sleep(until: deadline, clock: .continuous) } catch { return }
                guard !Task.isCancelled else { return }
                self?.expiry = nil
                self?.refresh()
            }
            return (deadline, task)
        }
    }

    @objc private nonisolated func displayOptionsChanged(_ notification: Notification) {
        Task { @MainActor [weak self] in self?.invalidate() }
    }

    /// A partial subscription could leave the overlay pointing at the wrong window.
    private func updateTracking() -> Bool {
        let wasTracking = server.tracking
        server.observe(sharing.trackedWindows(Set(entries.keys)))
        if !entries.isEmpty && server.tracking {
            if !wasTracking {
                NSWorkspace.shared.notificationCenter.addObserver(
                    self, selector: #selector(displayOptionsChanged(_:)),
                    name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
            }
            return true
        }
        if wasTracking {
            NSWorkspace.shared.notificationCenter.removeObserver(
                self, name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
        }
        for entry in entries.values { entry.panel.close() }
        entries.removeAll()
        server.observe([])
        expiry?.task.cancel()
        expiry = nil
        followLink?.invalidate()
        followLink = nil
        if let dragMonitor {
            NSEvent.removeMonitor(dragMonitor)
            self.dragMonitor = nil
        }
        return false
    }

    private func publishPointers(_ rows: [[String: Any]]?) {
        sharing.update { target, owner, document in
            guard let entry = entries[target], entry.pointerOwner == owner, let cue = entry.cue,
                entry.panel.isVisible, !entry.pointer.layer.isHidden else { return nil }
            var parent: CGRect?
            if let document {
                guard let rows, let bounds = geometry(of: document, pid: entry.pid, in: rows) else { return nil }
                parent = bounds.frame
            }
            return CursorPanel(cue, frame: entry.panel.frame, document: parent)
        }
    }

    func point(
        _ window: UInt32, at pt: CGPoint, gesture: PointerGesture, owner: String, sequence: Int,
        deadline: ContinuousClock.Instant
    ) async throws {
        guard let e = entry(window) else { return }
        if e.pointerOwner != owner { e.cue = nil }
        e.pointerOwner = owner
        e.activePointers.insert(owner)
        // A pointer that is fading out stays and plays this action from where it rests.
        e.pointed.hold(owner, until: deadline.advanced(by: .seconds(Self.stay)))
        refresh()
        guard e.panel.isVisible else { return }
        var taps = 0
        var hold: Double?
        var drag: (end: CGPoint, milliseconds: Int)?
        switch gesture {
        case .move: break
        case .click(let count, let milliseconds):
            taps = count
            if count == 1, milliseconds > 0 { hold = Double(milliseconds) / 1000 }
        case .drag(let end, let milliseconds):
            taps = 1
            drag = (end, milliseconds)
            hold =
                PointerMotion.grip
                + PointerMotion.duration(distance: hypot(end.x - pt.x, end.y - pt.y), drag: milliseconds)
        }
        func act<T>(_ body: () -> T) -> T {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            defer { CATransaction.commit() }
            return body()
        }
        func publish(travel: Double, reducedMotion: Bool) {
            let from = e.cue?.end ?? pt
            e.cue = CursorCue(sequence: sequence, from: from, point: pt, end: drag?.end ?? pt,
                              travelMs: travel * 1000, dragMs: Double(drag?.milliseconds ?? 0),
                              clicks: taps, holdMs: drag == nil ? Int(((hold ?? 0) * 1000).rounded()) : 0,
                              reducedMotion: reducedMotion)
            if sharing.requested(window, by: owner) { invalidate() }
        }
        // Reduced motion never holds the input event; a newer action replaces this one's static state.
        if !animated {
            act { e.pointer.still(at: pt, pressed: taps > 0, to: drag?.end) }
            publish(travel: 0, reducedMotion: true)
            e.pressed = false
            e.releaseDelay = 0
            return
        }
        var next = ContinuousClock.now
        func wait(_ seconds: Double) async throws {
            next = next.advanced(by: .seconds(seconds))
            try await Task.sleep(until: min(next, deadline), clock: .continuous)
            try Task.checkCancellation()
            guard e.pointerOwner == owner else { throw CancellationError() }
        }
        try await wait(
            PointerMotion.cooldown(
                elapsed: e.holdEnd.duration(to: next) / .seconds(1), pressed: e.pressed, releaseDelay: e.releaseDelay))
        let travel = act { e.pointer.move(to: pt) }
        publish(travel: travel, reducedMotion: false)
        try await wait(travel)
        var elapsed = 0.0
        func reach(_ offset: Double) async throws {
            try await wait(offset - elapsed)
            elapsed = offset
        }
        if taps > 0 { act { e.pointer.press(count: taps, hold: hold) } }
        for contact in PointerMotion.contacts(count: taps) {
            try await reach(contact.at)
            act { e.pointer.ripple(size: contact.size) }
        }
        var releaseDelay = hold ?? 0
        if let drag {
            try await reach(PointerMotion.hold(count: taps, drag: true))
            releaseDelay = act {
                let seconds = e.pointer.move(to: drag.end, drag: drag.milliseconds)
                if seconds > 0 { e.pointer.tether(from: pt, to: drag.end, duration: seconds) }
                return seconds
            }
        } else {
            try await reach(PointerMotion.hold(count: taps))
        }
        e.holdEnd = .now
        e.pressed = taps > 0
        e.releaseDelay = releaseDelay
    }
}

extension CALayer {
    /// Fade this layer out over what is left of `phase`, or end a fade at full opacity. A layer that has started
    /// its fade keeps playing it, so each `fading` phase after the first changes nothing.
    func play(_ phase: Presence.Phase) {
        guard case .fading(let remaining) = phase else {
            removeAnimation(forKey: "fade")
            opacity = 1
            return
        }
        guard opacity != 0 else { return }
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = remaining
        fade.toValue = 0
        fade.duration = remaining * Presence.fade
        // The layer stays transparent after the animation, until the phase that follows hides or restores it.
        opacity = 0
        add(fade, forKey: "fade")
    }
}

/// Whether the login session is locked, or its state cannot be read.
private func sessionLocked() -> Bool {
    guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return true }
    func flag(_ key: String) -> Bool { (session[key] as? NSNumber)?.boolValue == true }
    return flag("CGSSessionScreenIsLocked") || !flag("kCGSSessionOnConsoleKey") || !flag("kCGSessionLoginDoneKey")
}

/// WindowServer's optional corner metadata; regular windows use the platform radius when unavailable.
private typealias FeedbackNotify =
    @convention(c) (UInt32, UnsafeRawPointer?, Int, UnsafeMutableRawPointer?) -> Void

private func feedbackNotification(
    _ kind: UInt32, _ data: UnsafeRawPointer?, _ length: Int, _ context: UnsafeMutableRawPointer?
) {
    let window = length >= 4 ? data?.loadUnaligned(as: UInt32.self) ?? 0 : 0
    Task { @MainActor in WindowFeedback.shared.changed(window: kind == 1401 ? 0 : window, destroyed: kind == 804) }
}

/// The picker can select a click-through panel even when sharing is disabled. Ask it to skip the panel
/// before its first order-in. Unsupported systems can still draw feedback and track the target.
struct ScreenshotSelectionExclusion {
    typealias SetProperty = @convention(c) (Int32, UInt32, CFString, CFTypeRef) -> Int32
    let setProperty: SetProperty?

    func apply(to panel: Int, connection: Int32?) -> String? {
        guard let window = UInt32(exactly: panel), window != 0 else {
            return "Cannot exclude an unnumbered panel from screenshot selection."
        }
        guard let connection, let setProperty else {
            return "SkyLight screenshot selection exclusion unavailable."
        }
        let status = setProperty(connection, window, "IgnoreForScreencaptureWindowSelection" as CFString, kCFBooleanTrue)
        guard status == 0 else { return "SkyLight screenshot selection exclusion failed status=\(status)" }
        return nil
    }
}

private final class FeedbackWindowServer {
    typealias SelectWindows = @convention(c) (Int32, UnsafePointer<UInt32>?, Int32) -> Int32
    typealias Subscribe = @convention(c) (FeedbackNotify, UInt32, UnsafeMutableRawPointer?) -> Int32
    private lazy var select = symbol("SLSRequestNotificationsForWindows", SelectWindows.self)
    private lazy var subscribe = symbol("SLSRegisterNotifyProc", Subscribe.self)
    private lazy var unsubscribe = symbol("SLSRemoveNotifyProc", Subscribe.self)
    private var watched: Set<UInt32> = []
    private var registrations: [UInt32] = []
    private(set) var tracking = false

    func observes(_ window: UInt32) -> Bool { watched.contains(window) }

    func observe(_ windows: Set<UInt32>) {
        guard windows != watched else { return }
        watched = windows
        tracking = false
        guard let select, let connection, let subscribe, let unsubscribe else {
            if !windows.isEmpty { fputs("NATIVE_TRACKING_SYMBOLS: SkyLight window notifications unavailable.\n", stderr) }
            return
        }
        if windows.isEmpty {
            for kind in registrations { _ = unsubscribe(feedbackNotification, kind, nil) }
            registrations.removeAll()

        } else if registrations.isEmpty {
            // Window destruction, move/resize, ordering, visibility, and Space transitions.
            registrations = Self.events.filter { kind in
                let status = subscribe(feedbackNotification, kind, nil)
                if status != 0 {
                    fputs("NATIVE_TRACKING_SUBSCRIBE: SkyLight event=\(kind) status=\(status)\n", stderr)
                }
                return status == 0
            }
        }
        let ids = Array(windows)
        let result = ids.withUnsafeBufferPointer {
            select(connection(), $0.baseAddress, Int32($0.count))
        }
        if !windows.isEmpty && result != 0 {
            fputs("NATIVE_TRACKING_SELECT: SkyLight window selection failed status=\(result)\n", stderr)
        }
        tracking = result == 0 && registrations.count == Self.events.count
    }
    private static let events: [UInt32] = [804, 806, 807, 808, 811, 815, 816, 1401]
    typealias Connection = @convention(c) () -> Int32
    typealias Query = @convention(c) (Int32, CFArray, UInt32) -> Unmanaged<CFTypeRef>?
    typealias CopyObject = @convention(c) (CFTypeRef) -> Unmanaged<CFTypeRef>?
    typealias Advance = @convention(c) (CFTypeRef) -> Bool
    private let library = dlopen(
        "/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY)
    private func symbol<T>(_ name: String, _: T.Type) -> T? {
        library.flatMap { dlsym($0, name) }.map { unsafeBitCast($0, to: T.self) }
    }
    private lazy var connection = symbol("SLSMainConnectionID", Connection.self)
    private lazy var screenshotExclusion = ScreenshotSelectionExclusion(
        setProperty: symbol("SLSSetWindowProperty", ScreenshotSelectionExclusion.SetProperty.self))

    func excludeFromScreenshotSelection(_ panel: Int) -> String? {
        screenshotExclusion.apply(to: panel, connection: connection?())
    }

    private lazy var query = symbol("SLSWindowQueryWindows", Query.self)
    private lazy var iterator = symbol("SLSWindowQueryResultCopyWindows", CopyObject.self)
    private lazy var advance = symbol("SLSWindowIteratorAdvance", Advance.self)
    private lazy var corners = symbol("SLSWindowIteratorGetCornerRadii", CopyObject.self)
    func radius(_ id: UInt32) -> CGFloat? {
        guard let connection, let query, let iterator, let advance, let corners,
            let result = query(connection(), [NSNumber(value: id)] as CFArray, 0)?.takeRetainedValue(),
            let list = iterator(result)?.takeRetainedValue(), advance(list),
            let values = corners(list)?.takeRetainedValue() as? [NSNumber], values.count == 4,
            let first = values.first?.doubleValue, first.isFinite, first >= 0
        else { return nil }
        return first
    }
    deinit { if let library { dlclose(library) } }
}
