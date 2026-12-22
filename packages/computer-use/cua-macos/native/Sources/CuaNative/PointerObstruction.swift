// Explain which window receives system-pointer input instead of the selected window, and where it covers that window.
import AppKit
import CoreGraphics

/// A window that receives the system pointer at a point inside the selected window.
struct PointerObstruction: Equatable {
    enum Owner: Equatable {
        case dock
        /// A window of another process above the normal application layer, such as system interface or a floating panel.
        case aboveApplications(name: String)
        case application(name: String)
        case selectedApplication(windowID: UInt32)
        case unknown(windowID: Int)
    }

    /// Inclusive window ranges in integer thousandths of the window width and height, the `normalized: true` coordinate space.
    struct RelativeArea: Equatable {
        let x: ClosedRange<Int>
        let y: ClosedRange<Int>
    }

    /// Where the rejected input would act; the alternatives in the message must be executable for that input.
    enum Gesture: Equatable {
        /// A click, drag or absolute move with a target point.
        case target
        /// toggleMouse down, which presses at the current pointer position on both routes and accepts no target point.
        case currentPointer
        case motion
    }

    static let motionAdvice = "Move the pointer to a visible point in that window using absolute mouseMove with useSystemInput: true, or ask the user to move it."

    let owner: Owner
    let covered: RelativeArea?
    let gesture: Gesture

    /// Bundle identifier of the Dock process, whose interface is drawn in one full-display window.
    static let dockBundleID = "com.apple.dock"

    static func owner(hitWindowID: Int, hit: WindowInfo?, bundleID: String?, selectedPID: Int32) -> Owner {
        guard let hit else { return .unknown(windowID: hitWindowID) }
        if hit.pid == selectedPID { return .selectedApplication(windowID: hit.windowID) }
        if bundleID == dockBundleID { return .dock }
        let name = hit.appName.isEmpty ? "another process" : hit.appName
        return hit.layer == 0 ? .application(name: name) : .aboveApplications(name: name)
    }

    /// The largest offset in 0...limit reached from 0 through covered offsets, at one-point resolution.
    /// Doubling steps can pass a gap narrower than the step, so the result assumes contiguous coverage along the axis.
    static func extent(limit: Int, covered: (Int) -> Bool) -> Int {
        var inside = 0
        var step = 1
        var outside: Int?
        while inside < limit, outside == nil {
            let next = min(inside + step, limit)
            if covered(next) {
                inside = next
                step *= 2
            } else {
                outside = next
            }
        }
        guard var high = outside else { return inside }
        while high - inside > 1 {
            let middle = inside + (high - inside) / 2
            if covered(middle) { inside = middle } else { high = middle }
        }
        return inside
    }

    /// Measure the covered row and column through a window-local point; `covered` receives window-local probe points.
    static func coveredArea(size: (width: Double, height: Double), at point: WindowPoint,
                            covered: (WindowPoint) -> Bool) -> RelativeArea? {
        guard size.width >= 1, size.height >= 1 else { return nil }
        // Coverage that reaches the last probe before a window edge is reported through that edge.
        func span(_ value: Double, _ length: Double, probe: (Double) -> Bool) -> ClosedRange<Int> {
            let lowerLimit = max(0, Int(value.rounded(.down)))
            let upperLimit = max(0, Int((length - 1 - value).rounded(.down)))
            let lowerOffset = extent(limit: lowerLimit) { probe(value - Double($0)) }
            let upperOffset = extent(limit: upperLimit) { probe(value + Double($0)) }
            let lower = lowerOffset == lowerLimit ? 0 : value - Double(lowerOffset)
            let upper = upperOffset == upperLimit ? length : value + Double(upperOffset)
            func relative(_ local: Double) -> Int { min(999, max(0, Int((local / length * 1000).rounded(.down)))) }
            return relative(lower)...relative(upper)
        }
        return RelativeArea(x: span(point.x, size.width) { covered(WindowPoint(x: $0, y: point.y)) },
                            y: span(point.y, size.height) { covered(WindowPoint(x: point.x, y: $0)) })
    }

    /// Hit-test probes use the same AppKit query as pointer admission, so transparent Dock regions are not reported as covered.
    @MainActor static func observe(hitWindowID: Int, route: WindowRoute, at screen: CGPoint, gesture: Gesture) -> PointerObstruction {
        let hit = hitWindowID > 0 ? NativePlatform.windows(allLayers: true).first { Int($0.windowID) == hitWindowID } : nil
        let bundleID = hit.flatMap { NSRunningApplication(processIdentifier: $0.pid)?.bundleIdentifier }
        let owner = owner(hitWindowID: hitWindowID, hit: hit, bundleID: bundleID, selectedPID: route.owner.pid)
        if case .unknown = owner { return PointerObstruction(owner: owner, covered: nil, gesture: gesture) }
        let local = WindowPoint(x: screen.x - route.bounds.x, y: screen.y - route.bounds.y)
        let covered = coveredArea(size: (route.bounds.width, route.bounds.height), at: local) { probe in
            NativePlatform.mouseWindow(at: CGPoint(x: route.bounds.x + probe.x, y: route.bounds.y + probe.y)) == hitWindowID
        }
        return PointerObstruction(owner: owner, covered: covered, gesture: gesture)
    }

    var failure: NativeFailure {
        let area = covered.map { " It covers the window at normalized x \($0.x.lowerBound)-\($0.x.upperBound), y \($0.y.lowerBound)-\($0.y.upperBound)." } ?? ""
        let alternatives: String
        let visiblePoint: String
        switch gesture {
        case .target:
            alternatives = "Choose a target outside that area, use an advertised accessibility action such as app.invoke(id), or repeat the call without useSystemInput; otherwise scroll or move the content out of that area and observe again"
            visiblePoint = "choose a visible point of the selected window"
        case .motion:
            return NativeFailure(code: "WINDOW_OBSCURED", message: "The selected window is obscured at the current pointer.\(area) " + Self.motionAdvice)
        case .currentPointer:
            alternatives = "Before pressing, move the pointer outside that area with mouseMove and useSystemInput: true, or use an advertised accessibility action such as app.invoke(id); otherwise scroll or move the content out of that area and observe again"
            visiblePoint = "move the pointer to a visible point of the selected window with mouseMove and useSystemInput: true"
        }
        let message: String
        switch owner {
        case .dock:
            message = "The Dock covers the target point.\(area) Activating the application does not move the Dock. \(alternatives)"
        case let .aboveApplications(name):
            message = "A \(name) window that stays above application windows covers the target point.\(area) Activating the application does not move it. \(alternatives)"
        case let .application(name):
            message = "A \(name) window covers the target point.\(area) Use performAction with an advertised AXRaise on the selected window or call app.activate(), then observe again"
        case let .selectedApplication(windowID):
            message = "Window \(windowID) of the selected application covers the target point.\(area) Select window \(windowID) and read its state, or dismiss it, then observe again"
        case let .unknown(windowID):
            let receiver = windowID > 0 ? "Window \(windowID)" : "No window"
            message = "\(receiver) receives the pointer at the target point instead of the selected window. Take a fresh screenshot and \(visiblePoint)"
        }
        return NativeFailure(code: "WINDOW_OBSCURED", message: message)
    }
}
