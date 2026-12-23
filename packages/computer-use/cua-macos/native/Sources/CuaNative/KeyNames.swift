// Physical keys use US-layout key codes. Shifted symbols describe chords, not additional physical keys.
import CoreGraphics

enum KeyNames {
    struct Key {
        let name: String
        let code: CGKeyCode
        let aliases: [String]
        let flag: CGEventFlags

        init(_ name: String, _ code: CGKeyCode, _ aliases: [String] = [], flag: CGEventFlags = []) {
            self.name = name
            self.code = code
            self.aliases = aliases
            self.flag = flag
        }
    }

    private static func numpad(_ suffix: String, _ code: CGKeyCode, _ alternatives: String...) -> Key {
        let name = "Numpad" + suffix
        let spellings = ([suffix] + alternatives).flatMap { part in
            ["Numpad", "Numpad_", "Keypad", "Keypad_", "KP", "KP_"].map { $0 + part }
        }
        return Key(name, code, spellings.filter { $0 != name })
    }

    private static let keys: [Key] = [
        Key("command", 55, ["cmd"], flag: .maskCommand), Key("shift", 56, flag: .maskShift),
        Key("alt", 58, ["option"], flag: .maskAlternate), Key("ctrl", 59, ["control"], flag: .maskControl),
        Key("fn", 63, flag: .maskSecondaryFn),

        Key("Enter", 36, ["Return"]), Key("Tab", 48), Key("Space", 49),
        Key("Backspace", 51, ["Delete"]), Key("ForwardDelete", 117, ["Del", "Forward_Delete"]),
        Key("Escape", 53, ["Esc"]), Key("CapsLock", 57), Key("Home", 115), Key("End", 119),
        Key("PageUp", 116, ["Page_Up"]), Key("PageDown", 121, ["Page_Down"]),
        Key("ArrowLeft", 123, ["Left", "Left_Arrow"]), Key("ArrowRight", 124, ["Right", "Right_Arrow"]),
        Key("ArrowDown", 125, ["Down", "Down_Arrow"]), Key("ArrowUp", 126, ["Up", "Up_Arrow"]),

        numpad("0", 82), numpad("1", 83), numpad("2", 84), numpad("3", 85), numpad("4", 86),
        numpad("5", 87), numpad("6", 88), numpad("7", 89), numpad("8", 91), numpad("9", 92),
        numpad("Enter", 76), numpad("Add", 69, "Plus"), numpad("Subtract", 78, "Minus"),
        numpad("Multiply", 67), numpad("Divide", 75), numpad("Decimal", 65, "Period"),
        numpad("Separator", 95), numpad("Equal", 81), numpad("Clear", 71),

        Key("F1", 122), Key("F2", 120), Key("F3", 99), Key("F4", 118), Key("F5", 96), Key("F6", 97),
        Key("F7", 98), Key("F8", 100), Key("F9", 101), Key("F10", 109), Key("F11", 103), Key("F12", 111),

        Key("a", 0), Key("b", 11), Key("c", 8), Key("d", 2), Key("e", 14), Key("f", 3), Key("g", 5),
        Key("h", 4), Key("i", 34), Key("j", 38), Key("k", 40), Key("l", 37), Key("m", 46), Key("n", 45),
        Key("o", 31), Key("p", 35), Key("q", 12), Key("r", 15), Key("s", 1), Key("t", 17), Key("u", 32),
        Key("v", 9), Key("w", 13), Key("x", 7), Key("y", 16), Key("z", 6),
        Key("0", 29), Key("1", 18), Key("2", 19), Key("3", 20), Key("4", 21),
        Key("5", 23), Key("6", 22), Key("7", 26), Key("8", 28), Key("9", 25),
        Key("-", 27, ["minus"]), Key("=", 24), Key("[", 33), Key("]", 30), Key("\\", 42),
        Key(";", 41), Key("'", 39), Key(",", 43), Key(".", 47), Key("/", 44), Key("`", 50),
    ]

    private static let byName = Dictionary(uniqueKeysWithValues: keys.flatMap { key in
        ([key.name] + key.aliases).map { ($0.lowercased(), key) }
    })

    /// Symbols that the US keyboard layout types with Shift, and `plus`, by the unshifted character of their key.
    static let shiftedKeys: [String: String] = [
        "~": "`", "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
        "_": "-", "+": "=", "plus": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "<": ",", ">": ".", "?": "/",
    ]

    static func key(_ name: String) throws -> Key {
        let spelling = name.lowercased()
        if let key = byName[spelling] { return key }
        if let unshifted = shiftedKeys[spelling] {
            throw RequestParameters.invalid("Key '\(name)' needs Shift. Send shift and '\(unshifted)' as separate key events, or use pressKey.")
        }
        throw RequestParameters.invalid("Unknown key name: \(name)")
    }

    static func modifier(_ name: String) throws -> Key {
        guard let key = byName[name.lowercased()], !key.flag.isEmpty else {
            throw NativeFailure(code: "INVALID_ARGUMENT", message: "Unsupported key modifier: \(name)")
        }
        return key
    }
}
