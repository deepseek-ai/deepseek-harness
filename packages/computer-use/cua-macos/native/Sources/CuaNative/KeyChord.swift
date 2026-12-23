// Key names and chord rules are independent of CoreGraphics key codes.
struct KeyChord {
    enum Modifier: String {
        case command, shift, alt, ctrl, fn
    }

    let key: String
    let modifiers: [Modifier]

    private static let preferredNames: [String: String] = {
        var names: [String: String] = [:]
        func add(_ name: String, _ aliases: String...) {
            for spelling in [name] + aliases {
                let previous = names.updateValue(name, forKey: spelling.lowercased())
                precondition(previous == nil, "Duplicate key name: \(spelling)")
            }
        }

        add("command", "cmd")
        add("shift")
        add("alt", "option")
        add("ctrl", "control")
        add("fn")
        add("Enter", "Return")
        add("Tab")
        add("Space")
        add("Escape", "Esc")
        add("Backspace", "Delete")
        add("ForwardDelete", "Del", "Forward_Delete")
        add("Home")
        add("End")
        add("PageUp", "Page_Up")
        add("PageDown", "Page_Down")
        add("ArrowLeft", "Left", "Left_Arrow")
        add("ArrowRight", "Right", "Right_Arrow")
        add("ArrowDown", "Down", "Down_Arrow")
        add("ArrowUp", "Up", "Up_Arrow")
        add("CapsLock")
        add("+", "plus")
        add("-", "minus")
        for number in 1...12 { add("F\(number)") }

        for digit in 0...9 {
            add("Numpad\(digit)", "KP_\(digit)", "Keypad\(digit)", "KP\(digit)")
        }
        add("NumpadEnter", "KP_Enter")
        add("NumpadAdd", "KP_Add")
        add("NumpadSubtract", "KP_Subtract")
        add("NumpadMultiply", "KP_Multiply")
        add("NumpadDivide", "KP_Divide")
        add("NumpadDecimal", "KP_Decimal")
        add("NumpadEqual", "KP_Equal")
        add("KP_Separator")
        add("KP_Clear")
        return names
    }()

    /// Symbols that the US keyboard layout types with Shift, by the unshifted character of their key.
    private static let shiftedKeys: [String: String] = [
        "~": "`", "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
        "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "<": ",", ">": ".", "?": "/",
    ]

    private static func preferredName(_ name: String) -> String {
        let lower = name.lowercased()
        if let preferred = preferredNames[lower] { return preferred }
        return name.count == 1 ? lower : name
    }

    /// A single event cannot press the Shift key on behalf of a symbol.
    static func normalizeKey(_ name: String) throws -> String {
        let key = preferredName(name)
        if let unshifted = shiftedKeys[key] {
            throw RequestParameters.invalid("Key '\(name)' needs Shift. Send shift and '\(unshifted)' as separate key events, or use pressKey.")
        }
        return key
    }

    static func normalizeModifier(_ name: String) throws -> Modifier {
        guard let modifier = Modifier(rawValue: preferredName(name)) else {
            throw NativeFailure(code: "INVALID_ARGUMENT", message: "Unsupported key modifier: \(name)")
        }
        return modifier
    }

    init(_ name: String, modifiers: [String]) throws {
        var held = try modifiers.map(Self.normalizeModifier)
        let preferred = Self.preferredName(name)
        if let base = Self.shiftedKeys[preferred] {
            key = base
            if !held.contains(.shift) { held.append(.shift) }
        } else {
            key = preferred
        }
        self.modifiers = held
    }
}
