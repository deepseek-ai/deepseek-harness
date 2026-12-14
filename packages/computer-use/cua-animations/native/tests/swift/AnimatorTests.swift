import CoreGraphics
import Foundation
import Testing
@testable import CuaAnimator

@Test func screenshotSelectionSkipsTheFeedbackPanel() {
    let exclusion = ScreenshotSelectionExclusion { connection, window, key, value in
        #expect(connection == 17)
        #expect(window == 42)
        #expect(key as String == "IgnoreForScreencaptureWindowSelection")
        #expect(value === kCFBooleanTrue)
        return 0
    }
    #expect(exclusion.apply(to: 42, connection: 17) == nil)
}

@Test func screenshotSelectionReportsUnavailableOrRejectedProperties() {
    let unavailable = ScreenshotSelectionExclusion(setProperty: nil)
    #expect(unavailable.apply(to: 42, connection: 17)?.contains("unavailable") == true)
    let rejected = ScreenshotSelectionExclusion { _, _, _, _ in -50 }
    #expect(rejected.apply(to: 42, connection: nil)?.contains("unavailable") == true)
    #expect(rejected.apply(to: 42, connection: 17)?.contains("status=-50") == true)
    for panel in [-1, 0, Int.max] {
        #expect(rejected.apply(to: panel, connection: 17)?.contains("unnumbered") == true)
    }
}

@Test func feedbackRequiresBothWindowDimensionsToReachEightyPoints() {
    #expect(!WindowFeedback.canDraw(in: CGSize(width: 66, height: 20)))
    #expect(!WindowFeedback.canDraw(in: CGSize(width: 79, height: 120)))
    #expect(!WindowFeedback.canDraw(in: CGSize(width: 120, height: 79)))
    #expect(WindowFeedback.canDraw(in: CGSize(width: 80, height: 80)))
}

@Test func pointInstructionCarriesTheGestureOfThePrepareFrame() throws {
    func gesture(_ json: String) throws -> PointerGesture {
        let line = #"{"id":7,"method":"point","owner":"session","window":"42","pointer":{"x":10.5,"y":20,"gesture":\#(json)},"timeoutMs":9000}"#
        let instruction = try JSONDecoder().decode(Instruction.self, from: Data(line.utf8))
        #expect(instruction.id == 7 && instruction.owner == "session" && instruction.window == "42" && instruction.timeoutMs == 9000)
        #expect(instruction.pointer?.x == 10.5 && instruction.pointer?.y == 20)
        return try #require(instruction.pointer?.gesture)
    }
    guard case .move = try gesture(#"{"kind":"move"}"#) else { Issue.record("move"); return }
    guard case .click(2, 150) = try gesture(#"{"kind":"click","count":2,"holdMs":150}"#) else { Issue.record("click"); return }
    guard case .drag(CGPoint(x: 30, y: 40), 250) = try gesture(#"{"kind":"drag","toX":30,"toY":40,"durationMs":250}"#) else {
        Issue.record("drag")
        return
    }
    #expect(throws: DecodingError.self) { try gesture(#"{"kind":"spin"}"#) }
    #expect(throws: DecodingError.self) { try gesture(#"{"kind":"click","count":2}"#) }
}

@Test func playbackUsesThePointIdAndMonotoneMilestones() throws {
    func play(_ dispatch: Int) throws -> PointerMotion.Plan {
        let line = #"{"id":7,"method":"play","plan":{"travelMs":0,"contactMs":75,"dispatchMs":\#(dispatch),"releaseMs":575,"restMs":700,"approach":[],"slide":[],"press":null}}"#
        let request = try JSONDecoder().decode(Instruction.self, from: Data(line.utf8))
        #expect(request.id == 7)
        return try #require(request.plan)
    }
    let valid = try play(75)
    let early = try play(74)
    #expect(valid.valid && !early.valid)
}

@MainActor @Test func everyLineWithAnIdentifierIsAnsweredOnce() {
    var answers: [[String: Any]] = []
    let animator = Animator { answers.append($0) }
    animator.accept(#"{"id":1,"method":"point","owner":"session","window":"42"}"#)
    animator.accept(#"{"id":2,"method":"settle","owner":"session","window":"not a window"}"#)
    animator.accept(#"{"id":3,"method":"spin","owner":"session"}"#)
    animator.accept(#"{"id":4,"method":"point"}"#)
    animator.accept("not an instruction")
    animator.accept(#"{"id":5,"method":"clear","owner":"session"}"#)
    // A window that does not exist draws nothing and is not a failure.
    animator.accept(#"{"id":6,"method":"settle","owner":"session","window":"4294967295"}"#)
    animator.accept(#"{"id":7,"method":"configure","reducedMotion":true}"#)
    animator.accept(#"{"id":8,"method":"configure","reducedMotion":false}"#)
    animator.accept(#"{"id":9,"method":"configure"}"#)
    animator.accept(#"{"id":10,"method":"configure","reducedMotion":"yes"}"#)
    #expect(answers.map { $0["id"] as? Int } == [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    #expect(answers.map { $0["error"] != nil } == [true, true, true, true, false, false, false, false, true, true])
}

private func motion(_ sequence: Int) -> CursorCue {
    CursorCue(sequence: sequence, from: .zero, point: .zero, end: .zero, travelMs: 0, contactMs: 0,
              dispatchMs: 0, releaseMs: 0, clicks: 0, drag: false, reducedMotion: false)
}

@MainActor @Test func cursorWatchesPublishChangesOnlyForTheMatchingOwnerAndWindow() {
    let sharing = CursorSharing()
    var updates: [String] = []
    sharing.publish = { key, panel in updates.append("\(key):\(panel?.cue.sequence ?? 0)") }
    sharing.watch(1, owner: "a", target: 42, document: nil)
    sharing.watch(2, owner: "b", target: 42, document: nil)
    #expect(sharing.requested(42, by: "a"))
    #expect(!sharing.requested(24, by: "a"))
    #expect(!sharing.requested(42, by: nil))
    let first = motion(7)
    for _ in 0..<2 { sharing.update { _, owner, _ in owner == "a" ? CursorPanel(first, frame: .zero, document: nil) : nil } }
    sharing.update { _, owner, _ in owner == "b" ? CursorPanel(motion(9), frame: .zero, document: nil) : nil }
    sharing.unwatch(2)
    sharing.update { _, _, _ in nil }
    #expect(updates.sorted() == ["1:0", "1:7", "2:9"])
    #expect(!sharing.requested(42, by: "b"))
}

@MainActor @Test func transientFollowsBothWindowsAndReportsOnlyRelativeChanges() {
    let sharing = CursorSharing()
    var updates: [CGRect] = []
    sharing.publish = { _, panel in if let rect = panel?.rect { updates.append(rect) } }
    sharing.watch(7, owner: "a", target: 42, document: 21)
    #expect(sharing.trackedWindows([42]) == [42, 21])
    var frame = CGRect(x: 60, y: 140, width: 140, height: 100)
    var document = CGRect(x: 20, y: 40, width: 640, height: 400)
    let cue = motion(9)
    func refresh() {
        sharing.update { target, _, parent in
            #expect(target == 42 && parent == 21)
            return CursorPanel(cue, frame: frame, document: document)
        }
    }
    refresh()
    frame.origin.x += 100
    refresh()
    document.origin.y -= 30
    refresh()
    frame.size.height += 50
    refresh()
    frame.origin.x -= 50
    document.origin.x -= 50
    refresh()
    #expect(updates == [
        CGRect(x: 40, y: 200, width: 140, height: 100),
        CGRect(x: 140, y: 200, width: 140, height: 100),
        CGRect(x: 140, y: 170, width: 140, height: 100),
        CGRect(x: 140, y: 120, width: 140, height: 150),
    ])
    sharing.unwatch(7)
    #expect(sharing.trackedWindows([42]) == [42])
}
