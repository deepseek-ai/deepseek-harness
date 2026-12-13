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

@MainActor @Test func cursorWatchesPublishChangesOnlyForTheMatchingOwnerAndWindow() {
    let sharing = CursorSharing()
    var updates: [String] = []
    sharing.publish = { key, panel in updates.append("\(key):\(panel ?? 0)") }
    sharing.watch(1, owner: "a", target: 42)
    sharing.watch(2, owner: "b", target: 42)
    #expect(sharing.requested(42, by: "a"))
    #expect(!sharing.requested(24, by: "a"))
    #expect(!sharing.requested(42, by: nil))
    for _ in 0..<2 { sharing.update { _, owner in owner == "a" ? 7 : nil } }
    sharing.update { _, owner in owner == "b" ? 9 : nil }
    sharing.unwatch(2)
    sharing.update { _, _ in nil }
    #expect(updates.sorted() == ["1:0", "1:7", "2:9"])
    #expect(!sharing.requested(42, by: "b"))
}
