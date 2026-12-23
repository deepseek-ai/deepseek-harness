// Native input identities retain keypad keys and button/modifier distinctions.
import CoreGraphics
import Testing
@testable import CuaNative

@Test(arguments: [("KP_0", 82), ("KP_1", 83), ("KP_9", 92), ("KP_Enter", 76),
                  ("KP_Add", 69), ("KP_Subtract", 78), ("KP_Multiply", 67), ("KP_Divide", 75),
                  ("KP_Decimal", 65), ("KP_Separator", 95), ("KP_Equal", 81), ("KP_Clear", 71)])
func keypadKeysRetainTheirPhysicalIdentity(_ key: String, _ code: UInt16) throws {
    #expect(try KeyboardInput.keyCode(key) == code)
}

@Test func keypadEnterDiffersFromReturnAndKeypadZeroDiffersFromZero() throws {
    #expect(try KeyboardInput.keyCode("KP_Enter") != KeyboardInput.keyCode("Return"))
    #expect(try KeyboardInput.keyCode("KP_0") != KeyboardInput.keyCode("0"))
    #expect(try KeyboardInput.modifierFlags(["shift", "cmd"]) == [.maskShift, .maskCommand])
    #expect(throws: NativeFailure.self) { try KeyboardInput.modifierFlags(["unsupported"]) }
}

@Test(arguments: [("Numpad1", "KP_1"), ("numpad_0", "KP_0"), ("Keypad7", "KP_7"), ("KP9", "KP_9"),
                  ("NumpadAdd", "KP_Add"), ("NumpadDecimal", "KP_Decimal"), ("NumpadEnter", "KP_Enter"),
                  ("KP_Plus", "KP_Add"), ("KP_Minus", "KP_Subtract"), ("KP_Period", "KP_Decimal"),
                  ("ArrowLeft", "Left"), ("ArrowRight", "Right"), ("ArrowUp", "Up"), ("ArrowDown", "Down"),
                  ("Page_Up", "PageUp"), ("Page_Down", "PageDown"), ("minus", "-"),
                  ("Delete", "Backspace"), ("Forward_Delete", "ForwardDelete")])
func aliasNamesTheSameKey(_ alias: String, _ name: String) throws {
    let key = try KeyNames.key(alias)
    let other = try KeyNames.key(name)
    #expect(key.name == other.name)
    #expect(key.code == other.code)
}

@Test(arguments: [
    ("Numpad", "Unknown key name: Numpad"), ("KP", "Unknown key name: KP"), ("NumpadHome", "Unknown key name: NumpadHome"),
    ("?", "Key '?' needs Shift. Send shift and '/' as separate key events, or use pressKey."),
    ("Plus", "Key 'Plus' needs Shift. Send shift and '=' as separate key events, or use pressKey."),
])
func keyWithoutAKeyCodeIsRefusedAsWritten(_ key: String, _ message: String) {
    do {
        _ = try KeyboardInput.keyCode(key)
        Issue.record("Resolved a key code for \(key)")
    } catch let error as NativeFailure {
        #expect(error.code == "INVALID_ARGUMENT")
        #expect(error.message == message)
    } catch { Issue.record("Unexpected error: \(error)") }
}

@Test func middleGestureRetainsItsButtonAndEventFamily() throws {
    let button = try WindowPointerInput.button("middle")
    #expect(button == .center)
    #expect(WindowPointerInput.down(button) == .otherMouseDown)
    #expect(WindowPointerInput.dragged(button) == .otherMouseDragged)
    #expect(WindowPointerInput.up(button) == .otherMouseUp)
    #expect(throws: NativeFailure.self) { try WindowPointerInput.button("unsupported") }
}

@Test func everyDeclaredPointerButtonHasANativeMapping() throws {
    let buttons = try #require(NativeProtocol.stringEnums["click"]?["mouseButton"])
    for button in buttons { _ = try WindowPointerInput.button(button) }
}

@Test func macOSPointerModifiersMapToTheirEventFlags() throws {
    let modifiers: [(String, CGEventFlags)] = [
        ("command", .maskCommand), ("control", .maskControl), ("ctrl", .maskControl),
        ("option", .maskAlternate), ("alt", .maskAlternate), ("shift", .maskShift), ("fn", .maskSecondaryFn),
    ]
    for (name, flag) in modifiers { #expect(try KeyboardInput.modifierFlags([name]) == flag) }
    do {
        _ = try KeyboardInput.modifierFlags(["win"])
        Issue.record("Accepted the Win modifier on macOS")
    } catch let error as NativeFailure {
        #expect(error.code == "INVALID_ARGUMENT")
    }
}
