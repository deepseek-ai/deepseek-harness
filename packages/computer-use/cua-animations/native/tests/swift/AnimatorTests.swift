import CoreGraphics
import Foundation
import QuartzCore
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

private func motion(_ sequence: Int) -> CursorCue {
    CursorCue(sequence: sequence, from: .zero, point: .zero, end: .zero, travelMs: 0, dragMs: 0,
              clicks: 0, holdMs: 0, reducedMotion: false)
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

@Test func hintPlacementCentersAboveTheBottomRimAndClampsNarrowWindows() throws {
    let wide = try #require(WindowHint.placement(in: CGSize(width: 680, height: 400), radius: 16, textWidth: 240))
    #expect(wide.height == 26)
    #expect(wide.maxY == 386)
    #expect(wide.width == 281)
    #expect(wide.minX == 200)
    #expect(WindowHint.variant(in: CGSize(width: 360, height: 200), radius: 16) == .full)

    // Between shortMinWidth (220) and fullMinWidth (360), the pill switches to the short variant and still clamps if needed.
    #expect(WindowHint.variant(in: CGSize(width: 359, height: 200), radius: 16) == .short)
    #expect(WindowHint.variant(in: CGSize(width: 220, height: 200), radius: 16) == .short)
    let short = try #require(WindowHint.placement(in: CGSize(width: 300, height: 200), radius: 16, textWidth: 70))
    #expect(short.width == 111)
    #expect(short.minX == 95)

    // Below shortMinWidth (down to the 80x80 window gate), the pill collapses to a centered 26x26 circular icon badge.
    #expect(WindowHint.variant(in: CGSize(width: 219, height: 140), radius: 16) == .iconOnly)
    let iconOnly = try #require(WindowHint.placement(in: CGSize(width: 200, height: 140), radius: 16, textWidth: 240))
    #expect(iconOnly.width == 26 && iconOnly.height == 26)
    #expect(iconOnly.minX == 87 && iconOnly.maxY == 126)

    let minimum = try #require(WindowHint.placement(in: CGSize(width: 80, height: 80), radius: 26, textWidth: 240))
    #expect(minimum.width == 26 && minimum.height == 26)
    #expect(minimum.minX == 27 && minimum.maxY == 66)

    // Excessive corner radius that leaves less than minimumPillWidth also demotes to icon-only.
    #expect(WindowHint.variant(in: CGSize(width: 220, height: 220), radius: 100) == .iconOnly)

    #expect(WindowHint.placement(in: CGSize(width: 79, height: 120), radius: 8, textWidth: 240) == nil)
}

@MainActor @Test func hintShowsAnimatesSwitchesToStaticAndHides() async throws {
    let hint = WindowHint()
    #expect(hint.layer.isHidden)

    let size = CGSize(width: 680, height: 400)
    let automating = "DeepSeek Harness is operating"
    hint.layout(size: size, scale: 2, radius: 16, text: automating, animated: true)
    #expect(!hint.layer.isHidden)
    let pill = try #require(hint.layer.sublayers?.first)
    #expect(pill.animation(forKey: "entranceOpacity") != nil)
    #expect(pill.animation(forKey: "entranceTransform") != nil)

    // Resizing while visible keeps the pill positioned without restarting its entrance.
    hint.layout(size: CGSize(width: 720, height: 420), scale: 2, radius: 16, text: automating, animated: true)
    #expect(abs(pill.position.x - 360) <= 0.5)
    #expect(pill.position.y == 393)

    // Switching to reduced motion cancels active entrance animations immediately.
    hint.layout(size: CGSize(width: 720, height: 420), scale: 2, radius: 16, text: automating, animated: false)
    #expect(pill.animation(forKey: "entranceOpacity") == nil)
    #expect(pill.animation(forKey: "entranceTransform") == nil)
    #expect(pill.opacity == 1)

    // Hiding resets state; reappearing with playEntrance: false stays static.
    hint.hide()
    #expect(hint.layer.isHidden)
    hint.layout(size: size, scale: 2, radius: 16, text: automating, animated: true, playEntrance: false)
    #expect(!hint.layer.isHidden)
    #expect(pill.animation(forKey: "entranceOpacity") == nil)

    // Updating to the paused state fades the old pill to 0 first, then swaps width/palette and fades back in.
    let body = try #require(pill.sublayers?.first)
    let label = try #require(body.sublayers?.compactMap { $0 as? CATextLayer }.first)
    let icon = try #require(body.sublayers?.compactMap { $0 as? CAShapeLayer }.first)
    let defaultWidth = pill.bounds.width
    #expect(!hint.isPaused)
    hint.layout(
        size: size, scale: 2, radius: 16,
        text: "DeepSeek Harness is paused", paused: true, animated: true)
    #expect(hint.isPaused)
    #expect(pill.animation(forKey: "entranceOpacity") == nil)
    #expect(pill.animation(forKey: "paletteFade") != nil)
    #expect(pill.opacity == 0)
    #expect(pill.bounds.width == defaultWidth)
    #expect(label.string as? String == automating)

    try await GpuBorderTests.eventually(within: 4) { pill.opacity == 1 }
    #expect(pill.bounds.width < defaultWidth)
    #expect(label.string as? String == "DeepSeek Harness is paused")

    // Clearing the text back to nil and paused: false in static mode cancels any fade and restores the palette at once.
    hint.layout(size: size, scale: 2, radius: 16, text: nil, paused: false, animated: false)
    #expect(!hint.isPaused)
    #expect(pill.animation(forKey: "paletteFade") == nil)
    #expect(pill.opacity == 1)
    #expect(hint.variant == .full)
    #expect(pill.bounds.width < defaultWidth)
    hint.layout(size: size, scale: 2, radius: 16, text: automating, paused: false, animated: true)
    #expect(pill.bounds.width == defaultWidth)

    // Shrinking past the 360 pt and 220 pt breakpoints transitions to short text and then the 26 pt icon-only badge.
    #expect(!label.isHidden && label.string as? String == "DeepSeek Harness is operating")
    #expect(icon.path != nil)

    hint.layout(size: CGSize(width: 320, height: 240), scale: 2, radius: 16, text: automating, shortText: "DSH operating", paused: false, animated: true)
    #expect(hint.variant == .short)
    #expect(pill.bounds.width > 26 && pill.bounds.width < defaultWidth)
    #expect(!label.isHidden && label.string as? String == "DSH operating")

    hint.layout(size: CGSize(width: 160, height: 160), scale: 2, radius: 16, text: automating, shortText: "DSH operating", paused: false, animated: true)
    #expect(hint.variant == .iconOnly)
    #expect(pill.bounds.width == 26 && pill.bounds.height == 26)
    #expect(label.isHidden && label.string == nil)
    #expect(icon.path != nil)
}

@MainActor @Test func hintInstructionValidatesFieldsAndAnswers() throws {
    var answers: [[String: Any]] = []
    let animator = Animator { answers.append($0) }
    animator.accept(#"{"id":1,"method":"hint","owner":"s1","text":"DeepSeek Harness is paused","shortText":"DSH paused","paused":true}"#)
    animator.accept(#"{"id":2,"method":"hint","owner":"s1","text":null,"shortText":null,"paused":false}"#)
    animator.accept(#"{"id":3,"method":"hint","text":"Missing owner"}"#)
    animator.accept(#"{"id":4,"method":"hint","owner":"s1","text":123}"#)
    animator.accept(#"{"id":5,"method":"hint","owner":"s1","text":"Paused","paused":"yes"}"#)
    animator.accept(#"{"id":6,"method":"configure","reducedMotion":false,"defaultHint":"DeepSeek Harness 正在操作","defaultShortHint":"DSH 操作中"}"#)
    #expect(answers.count == 6)
    #expect(answers[0]["id"] as? Int == 1 && answers[0]["error"] == nil)
    #expect(answers[1]["id"] as? Int == 2 && answers[1]["error"] == nil)
    #expect(answers[2]["id"] as? Int == 3 && answers[2]["error"] != nil)
    #expect(answers[3]["id"] as? Int == 4 && answers[3]["error"] != nil)
    #expect(answers[4]["id"] as? Int == 5 && answers[4]["error"] != nil)
    #expect(answers[5]["id"] as? Int == 6 && answers[5]["error"] == nil)
}
