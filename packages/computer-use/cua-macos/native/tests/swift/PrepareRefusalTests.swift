// A request that its checks refuse sends no prepare frame: each check below runs as the resolve step of an operation.
import CoreGraphics
import Darwin
import Foundation
import Testing
@testable import CuaNative

/// The prepare frames that one operation sent.
@MainActor private final class Frames {
    var count = 0
}

/// Runs `resolve` as the first step of an operation that asked for its prepare frame. Returns the refusal, and
/// records an issue when the operation was not refused or sent a frame.
@MainActor private func refusal(_ resolve: () throws -> Void) async -> NativeFailure? {
    let frames = Frames()
    let sendPrepare: OperationPrepare.Send = { @MainActor _, _ in frames.count += 1 }
    var failure: NativeFailure?
    do {
        try await OperationPrepare.execute(sendPrepare: sendPrepare, deadline: .now + .seconds(5), resolve: resolve,
                                           target: { _ in nil }, verify: { _ in }, perform: { _ in })
        Issue.record("The operation was not refused")
    } catch let error as NativeFailure {
        failure = error
    } catch {
        Issue.record("Unexpected error: \(error)")
    }
    #expect(frames.count == 0)
    return failure
}

@MainActor @Test func aKeyDownThatTheLedgerRefusesSendsNoPrepareFrame() async throws {
    let held = HeldInputs()
    let target = try NativePlatform.identity(getpid())
    var posted = 0
    func keyboard(_ connection: UUID) -> KeyboardInput {
        KeyboardInput(post: { _, _ in posted += 1 }, textEventInterval: 0, held: held, connection: connection,
                      system: SystemKeyboardInput(post: { _ in posted += 1 }, keyState: { _ in false }, foreground: { target.pid }))
    }
    let holder = UUID()
    let first = keyboard(holder)
    try first.keyDown("a", app: "editor", recipient: { target })
    try first.keyDown("shift", app: "editor", recipient: { target })
    posted = 0

    let another = await refusal { _ = try keyboard(UUID()).validateKeyDown("a", app: "editor", recipient: { target }) }
    #expect(another?.message.contains("is held for this target by another session") == true)
    let route = await refusal { _ = try first.validateKeyDown("a", app: "editor", useSystemInput: true, recipient: { target }) }
    #expect(route?.message == "Match useSystemInput to the held key")
    let modifier = await refusal { _ = try first.validateKeyDown("shift", app: "editor", recipient: { target }) }
    #expect(modifier?.message == "Modifier 'shift' is already held. Send 'up' to release it.")
    #expect(posted == 0)

    // A key that the connection holds repeats to its first recipient, and a free key resolves the given one.
    #expect(try first.validateKeyDown("a", app: "editor", recipient: { target }) == nil)
    #expect(try first.validateKeyDown("b", app: "editor", recipient: { target }) == target)
    #expect(posted == 0)
    guard case .array(let records) = try held.held(connection: holder) else { Issue.record("Held inputs are not a list"); return }
    #expect(records.count == 2)
    try held.release(connection: holder)
}

@MainActor @Test func aSystemKeyDownOutsideTheForegroundOrOnAPressedKeySendsNoPrepareFrame() async throws {
    let held = HeldInputs()
    let target = try NativePlatform.identity(getpid())
    var front: Int32? = target.pid
    var pressed = false
    var posted = 0
    let keyboard = KeyboardInput(post: { _, _ in posted += 1 }, textEventInterval: 0, held: held, connection: UUID(),
        system: SystemKeyboardInput(post: { _ in posted += 1 }, keyState: { _ in pressed }, foreground: { front }))
    #expect(try keyboard.validateKeyDown("a", app: "editor", useSystemInput: true, recipient: { target }) == target)
    front = target.pid + 1
    let background = await refusal { _ = try keyboard.validateKeyDown("a", app: "editor", useSystemInput: true, recipient: { target }) }
    #expect(background?.code == "FOREGROUND_REQUIRED")
    front = target.pid
    pressed = true
    let busy = await refusal { _ = try keyboard.validateKeyDown("a", app: "editor", useSystemInput: true, recipient: { target }) }
    #expect(busy?.code == "INPUT_BUSY")
    #expect(posted == 0)
}

@MainActor @Test func aSystemPointerRequestWhoseWindowIsGoneSendsNoPrepareFrame() async throws {
    let held = HeldInputs()
    let owner = HeldInputs.Owner(connection: UUID(), app: "editor")
    let route = WindowRoute(owner: try NativePlatform.identity(getpid()), windowID: .max, bounds: .init(x: 0, y: 0, width: 100, height: 100))
    #expect(await refusal { try SystemPointerInput.validateMove(held: held, owner: owner, in: route, movement: .to(WindowPoint(x: 10, y: 10))) } != nil)
    #expect(await refusal { try SystemPointerInput.validateMove(held: held, owner: owner, in: route, movement: .to(WindowPoint(x: 100, y: 10))) }?.code == "INVALID_ARGUMENT")
    #expect(await refusal { try SystemPointerInput.validateMove(held: held, owner: owner, in: route, movement: .by(.init(x: 10, y: -5))) } != nil)
    #expect(await refusal { try SystemPointerInput.validateDown(held: held, owner: owner, in: route, button: .left) } != nil)
    #expect(try held.held(connection: owner.connection) == .array([]))
}

@MainActor @Test func aPasteOverTheByteLimitOrInAnUnknownFormatSendsNoPrepareFrame() async throws {
    #expect(await refusal { _ = try ClipboardPaste.content(text: "12345", format: "text", maxBytes: 4) }?.code == "CLIPBOARD_LIMIT")
    #expect(await refusal { _ = try ClipboardPaste.content(text: "1", format: "rtf", maxBytes: 4) }?.code == "INVALID_ARGUMENT")
    let content = try ClipboardPaste.content(text: "1234", format: "html", maxBytes: 4)
    #expect(content.type == .html && content.data == Data("1234".utf8))
}
