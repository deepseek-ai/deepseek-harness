// System-pointer input must not target another app or an obscured window, and must explain what obscures it.
import Testing
import CoreGraphics
@testable import CuaNative

@Test func systemHoverRequiresTheForegroundUnobscuredTarget() throws {
    let owner = ProcessIdentity(pid: 42, startedSeconds: 1, startedMicroseconds: 0)
    let bounds = WindowBounds(x: 100, y: 100, width: 400, height: 300)
    let route = WindowRoute(owner: owner, windowID: 7, bounds: bounds)
    let inside = CGPoint(x: 300, y: 250)
    let dock = PointerObstruction(owner: .dock, covered: nil, gesture: .target)
    func check(_ point: CGPoint, frontPID: Int32?, hitWindowID: Int) throws {
        try WindowPointerInput.requireSystemPointerTarget(route, at: point, frontPID: frontPID, hitWindowID: hitWindowID,
                                                          onCurrentSpace: true) { dock }
    }
    func code(_ point: CGPoint, frontPID: Int32?, hitWindowID: Int) -> String? {
        do { try check(point, frontPID: frontPID, hitWindowID: hitWindowID) } catch let error as NativeFailure { return error.code } catch { return "\(error)" }
        return nil
    }
    try check(inside, frontPID: 42, hitWindowID: 7)
    for pid: Int32? in [nil, 99] {
        #expect(code(inside, frontPID: pid, hitWindowID: 7) == "FOREGROUND_REQUIRED")
        #expect(code(inside, frontPID: pid, hitWindowID: 8) == "FOREGROUND_REQUIRED")
    }
    for outside in [CGPoint(x: 99, y: 250), CGPoint(x: 500, y: 250), CGPoint(x: 300, y: 400)] {
        #expect(code(outside, frontPID: 42, hitWindowID: 8) == "FOREGROUND_REQUIRED")
    }
    for hitWindowID in [0, -1, 8] {
        #expect(code(inside, frontPID: 42, hitWindowID: hitWindowID) == "WINDOW_OBSCURED")
    }
}

@Test func obstructionNamesTheReceivingWindowOwner() {
    func window(pid: Int32, layer: Int, name: String = "Notes") -> WindowInfo {
        WindowInfo(windowID: 9, pid: pid, appName: name, title: "", bounds: WindowBounds(x: 0, y: 0, width: 10, height: 10),
                   isOnScreen: true, onCurrentSpace: true, layer: layer)
    }
    #expect(PointerObstruction.owner(hitWindowID: 9, hit: nil, bundleID: nil, selectedPID: 42) == .unknown(windowID: 9))
    #expect(PointerObstruction.owner(hitWindowID: 9, hit: window(pid: 42, layer: 3), bundleID: nil, selectedPID: 42) == .selectedApplication(windowID: 9))
    #expect(PointerObstruction.owner(hitWindowID: 9, hit: window(pid: 5, layer: 20, name: "程序坞"), bundleID: "com.apple.dock", selectedPID: 42) == .dock)
    #expect(PointerObstruction.owner(hitWindowID: 9, hit: window(pid: 5, layer: 25), bundleID: "com.apple.controlcenter", selectedPID: 42) == .aboveApplications(name: "Notes"))
    #expect(PointerObstruction.owner(hitWindowID: 9, hit: window(pid: 5, layer: 0), bundleID: "com.apple.Notes", selectedPID: 42) == .application(name: "Notes"))
    #expect(PointerObstruction.owner(hitWindowID: 9, hit: window(pid: 5, layer: 0, name: ""), bundleID: nil, selectedPID: 42) == .application(name: "another process"))
}

@Test func obstructionExtentFindsTheContiguousEdgeAtOnePointResolution() {
    for edge in [0, 1, 2, 3, 37, 63, 64, 65, 500] {
        var probes = 0
        let found = PointerObstruction.extent(limit: 500) { offset in probes += 1; return offset <= edge }
        #expect(found == edge)
        #expect(probes <= 20)
    }
    #expect(PointerObstruction.extent(limit: 0) { _ in Issue.record("A zero limit probes nothing"); return true } == 0)
    #expect(PointerObstruction.extent(limit: 7) { _ in true } == 7)
}

@Test func obstructionAreaUsesRelativeThousandthsOfTheWindow() {
    // A Dock bar covering window-local x 38...1473 and y 180...251 of a 1512 x 252 window.
    let area = PointerObstruction.coveredArea(size: (1512, 252), at: WindowPoint(x: 756, y: 227)) { point in
        point.x >= 38 && point.x <= 1473 && point.y >= 180
    }
    #expect(area == PointerObstruction.RelativeArea(x: 25...974, y: 714...999))
    let edge = PointerObstruction.coveredArea(size: (200, 100), at: WindowPoint(x: 0.5, y: 99.5)) { _ in true }
    #expect(edge == PointerObstruction.RelativeArea(x: 0...999, y: 0...999))
    #expect(PointerObstruction.coveredArea(size: (0.5, 100), at: WindowPoint(x: 0, y: 0)) { _ in true } == nil)
}

@Test func obstructionMessagesNameTheCauseAndTheAlternative() {
    let area = PointerObstruction.RelativeArea(x: 25...974, y: 714...999)
    let dock = PointerObstruction(owner: .dock, covered: area, gesture: .target).failure
    #expect(dock.code == "WINDOW_OBSCURED")
    #expect(dock.message == "The Dock covers the target point. It covers the window at normalized x 25-974, y 714-999. Activating the application does not move the Dock. Choose a target outside that area, use an advertised accessibility action such as app.invoke(id), or repeat the call without useSystemInput; otherwise scroll or move the content out of that area and observe again")
    let floating = PointerObstruction(owner: .aboveApplications(name: "Control Center"), covered: area, gesture: .target).failure.message
    #expect(floating.hasPrefix("A Control Center window that stays above application windows covers the target point. It covers the window at normalized x 25-974, y 714-999. Activating the application does not move it."))
    #expect(PointerObstruction(owner: .application(name: "Notes"), covered: nil, gesture: .target).failure.message
        == "A Notes window covers the target point. Use performAction with an advertised AXRaise on the selected window or call app.activate(), then observe again")
    #expect(PointerObstruction(owner: .selectedApplication(windowID: 9), covered: area, gesture: .target).failure.message
        == "Window 9 of the selected application covers the target point. It covers the window at normalized x 25-974, y 714-999. Select window 9 and read its state, or dismiss it, then observe again")
    #expect(PointerObstruction(owner: .unknown(windowID: 0), covered: nil, gesture: .target).failure.message.hasPrefix("No window receives the pointer at the target point"))
    #expect(PointerObstruction(owner: .unknown(windowID: 12), covered: nil, gesture: .target).failure.message.hasPrefix("Window 12 receives the pointer at the target point"))
}

@Test func hoverHitTestingUsesThePrimaryDisplayOriginForEveryDisplay() {
    #expect(WindowGeometry.appKitPoint(CGPoint(x: 120, y: 230), mainDisplayHeight: 900) == CGPoint(x: 120, y: 670))
    #expect(WindowGeometry.appKitPoint(CGPoint(x: -800, y: -200), mainDisplayHeight: 900) == CGPoint(x: -800, y: 1100))
    #expect(WindowGeometry.appKitPoint(CGPoint(x: 2100, y: 1200), mainDisplayHeight: 900) == CGPoint(x: 2100, y: -300))
}

@Test func obscuredMotionExplainsHowToRepositionWithoutSendingAnotherDelta() {
    let failure = PointerObstruction(owner: .dock, covered: nil, gesture: .motion).failure
    #expect(failure.code == "WINDOW_OBSCURED")
    #expect(failure.message.contains("absolute mouseMove with useSystemInput: true"))
    #expect(!failure.message.contains("pressing"))
}

@Test func obstructionAtTheCurrentPointerOffersOnlyPointerMovementAlternatives() {
    let area = PointerObstruction.RelativeArea(x: 25...974, y: 714...999)
    for owner: PointerObstruction.Owner in [.dock, .aboveApplications(name: "Control Center")] {
        let message = PointerObstruction(owner: owner, covered: area, gesture: .currentPointer).failure.message
        #expect(message.hasSuffix("Before pressing, move the pointer outside that area with mouseMove and useSystemInput: true, or use an advertised accessibility action such as app.invoke(id); otherwise scroll or move the content out of that area and observe again"))
        #expect(!message.contains("without useSystemInput"))
        #expect(!message.contains("Choose a target"))
    }
    #expect(PointerObstruction(owner: .unknown(windowID: 12), covered: nil, gesture: .currentPointer).failure.message
        == "Window 12 receives the pointer at the target point instead of the selected window. Take a fresh screenshot and move the pointer to a visible point of the selected window with mouseMove and useSystemInput: true")
}
