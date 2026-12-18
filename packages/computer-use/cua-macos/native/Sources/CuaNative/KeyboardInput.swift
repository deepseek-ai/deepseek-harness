// Keyboard semantics follow DSH's MIT-licensed Cua Driver adaptation.
import CoreGraphics
import Foundation

/// Process-directed text and chords, with explicit system delivery for keystrokes and held keys.
final class KeyboardInput {
    private struct Key {
        let keyCode: CGKeyCode
        let flag: CGEventFlags
    }

    private let connection: UUID
    private let held: HeldInputs
    private let postProcess: (CGEvent, Int32) -> Void
    private let system: SystemKeyboardInput
    private let simulation: SystemInputEvents?
    private let textEventInterval: Double
    private let checkCancellation: @Sendable () throws -> Void

    init(post: @escaping (CGEvent, Int32) -> Void, textEventInterval: Double, held: HeldInputs = HeldInputs(), connection: UUID = UUID(), system: SystemKeyboardInput? = nil,
         simulation: SystemInputEvents? = nil, checkCancellation: @escaping @Sendable () throws -> Void = {}) {
        self.simulation = simulation
        self.connection = connection
        self.held = held
        self.postProcess = post
        self.system = system ?? SystemKeyboardInput(post: held.systemEvents.post)
        self.textEventInterval = textEventInterval
        self.checkCancellation = checkCancellation
    }

    private func post(_ event: CGEvent, _ pid: Int32, _ useSystemInput: Bool = false) {
        if useSystemInput { system.post(event) }
        else { postProcess(event, pid) }
        simulation?.recordSimulatedInput(owner: connection, keyboard: true)
    }

    /// Refuses a key down that cannot be sent, before anything is sent, and returns the process that a first press
    /// goes to. A key that this connection already holds for `app` repeats to the recipient of its first press, so
    /// it resolves none. `keyDown` makes the same checks again when it sends the key.
    func validateKeyDown(_ name: String, app: String, useSystemInput: Bool = false,
                         recipient: () throws -> ProcessIdentity) throws -> ProcessIdentity? {
        let owner = HeldInputs.Owner(connection: connection, app: app)
        let code = try Self.keyCode(name)
        let down = try Self.keyEvent(source: CGEventSource.agentInput(), code: code, down: true, flags: [])
        if let holder = try held.validateRepeat(owner: owner, name: name, code: code, down: down, system: useSystemInput) {
            try NativePlatform.verify(holder)
            if useSystemInput { try system.validateTarget(holder.pid) }
            return nil
        }
        let target = try recipient()
        try NativePlatform.verify(target)
        if useSystemInput {
            try system.validateTarget(target.pid)
            try system.requireReleased([code])
        }
        try held.requireKeyAvailable(owner: owner, recipient: target, name: name, code: code, system: useSystemInput)
        return target
    }

    func keyDown(_ name: String, app: String, useSystemInput: Bool = false,
                 preparePost: (Int32) -> (() -> Void)? = { _ in nil }, recipient: () throws -> ProcessIdentity) throws {
        let owner = HeldInputs.Owner(connection: connection, app: app)
        let code = try Self.keyCode(name)
        let source = try CGEventSource.agentInput()
        let down = try Self.keyEvent(source: source, code: code, down: true, flags: [])
        try checkCancellation()
        func prepare(_ pid: Int32) throws -> (() -> Void)? {
            let report = preparePost(pid)
            if useSystemInput { try system.validateTarget(pid) }
            return report
        }
        if try held.repeatIfHeld(owner: owner, name: name, code: code, down: down, system: useSystemInput,
                                 preparePost: prepare, checkCancellation: checkCancellation) { return }
        let target = try recipient()
        let up = try Self.keyEvent(source: source, code: code, down: false, flags: [])
        try NativePlatform.verify(target)
        let report = try prepare(target.pid)
        if useSystemInput { try system.requireReleased([code]) }
        try held.keyDown(owner: owner, recipient: target, name: name, code: code, flag: Self.namedModifier(name)?.flag ?? [],
                         down: down, up: up, system: useSystemInput, report: report, checkCancellation: checkCancellation,
                         post: { [postProcess, system, simulation, connection] event in
                             if useSystemInput { system.post(event) } else { postProcess(event, target.pid) }
                             simulation?.recordSimulatedInput(owner: connection, keyboard: true)
                         })
    }

    func keyUp(_ name: String, app: String, useSystemInput: Bool = false,
               preparePost: (Int32) -> (() -> Void)? = { _ in nil }, recipientIfUnheld: () throws -> ProcessIdentity) throws -> Bool {
        try held.keyUp(owner: .init(connection: connection, app: app), name: name, code: Self.keyCode(name), system: useSystemInput,
                       preparePost: preparePost, recipientIfUnheld: recipientIfUnheld)
    }

    /// A chord whose events are prepared and whose keys are free; `post` sends it.
    struct KeyPress {
        fileprivate let events: [(down: CGEvent, up: CGEvent)]
        fileprivate let pid: Int32
        fileprivate let useSystemInput: Bool
    }

    /// A text whose keys are free; `post` types it.
    struct TextInput {
        fileprivate let scalars: String.UnicodeScalarView
        fileprivate let pid: Int32
        fileprivate let source: CGEventSource
        fileprivate let flags: CGEventFlags
    }

    /// Prepare every event of a chord and refuse keys that are held, before anything is sent.
    func resolvePress(_ name: String, modifiers: [String], to pid: Int32, useSystemInput: Bool = false) throws -> KeyPress {
        try checkCancellation()
        var chord = try modifiers.map(Self.modifier)
        let unshifted = Self.shiftedKeys[name.lowercased()]
        if unshifted != nil { chord.append(try Self.modifier("shift")) }
        let code = try Self.keyCode(unshifted ?? name)
        chord.append(Key(keyCode: code, flag: Self.namedModifier(name)?.flag ?? []))
        let alreadyHeld = held.snapshot(pid: pid, system: useSystemInput)
        guard alreadyHeld[code] == nil else {
            throw RequestParameters.invalid("Key '\(name)' is already held for this target. Use pressKey after the holder releases it.")
        }
        var selected = Set(alreadyHeld.keys)
        var flags = alreadyHeld.values.reduce(useSystemInput ? system.currentFlags() : CGEventFlags()) { $0.union($1) }
        var events: [(down: CGEvent, up: CGEvent)] = []
        let source = try CGEventSource.agentInput()
        for key in chord {
            guard selected.insert(key.keyCode).inserted else { continue }
            let releasedFlags = flags
            flags.formUnion(key.flag)
            events.append((
                down: try Self.keyEvent(source: source, code: key.keyCode, down: true, flags: flags),
                up: try Self.keyEvent(source: source, code: key.keyCode, down: false, flags: releasedFlags)
            ))
        }
        if useSystemInput {
            try system.validateTarget(pid)
            try system.requireReleased(events.map { CGKeyCode($0.down.getIntegerValueField(.keyboardEventKeycode)) })
        }
        return KeyPress(events: events, pid: pid, useSystemInput: useSystemInput)
    }

    /// Send a prepared chord. On cancellation, release only the keys this call pressed.
    func post(_ press: KeyPress, willPost: (Int32) -> Void = { _ in }) throws {
        var pressed = 0
        do {
            defer {
                for index in (0..<pressed).reversed() {
                    post(press.events[index].up, press.pid, press.useSystemInput)
                    if index > 0 { Thread.sleep(forTimeInterval: 0.008) }
                }
            }
            for event in press.events {
                try checkCancellation()
                if press.useSystemInput { try system.validateTarget(press.pid) }
                willPost(press.pid)
                post(event.down, press.pid, press.useSystemInput)
                pressed += 1
                Thread.sleep(forTimeInterval: 0.008)
            }
        }
        try checkCancellation()
    }

    /// Refuse a held key that `text` needs, before anything is typed. Line breaks and tabs use their physical keys;
    /// every other Unicode scalar is sent as a down/up pair of key code 0.
    func resolveText(_ text: String, to pid: Int32) throws -> TextInput {
        try checkCancellation()
        let source = try CGEventSource.agentInput()
        let alreadyHeld = held.snapshot(pid: pid)
        let scalars = text.replacingOccurrences(of: "\r\n", with: "\n").unicodeScalars
        for scalar in scalars {
            guard alreadyHeld[try Self.textKeyCode(scalar)] == nil else {
                throw RequestParameters.invalid("Release the held physical key before typing text with its key code")
            }
        }
        return TextInput(scalars: scalars, pid: pid, source: source, flags: alreadyHeld.values.reduce(CGEventFlags()) { $0.union($1) })
    }

    private static func textKeyCode(_ scalar: Unicode.Scalar) throws -> CGKeyCode {
        switch scalar.value {
        case 10, 13: return try keyCode("Return")
        case 9: return try keyCode("Tab")
        default: return 0
        }
    }

    /// Type a resolved text. On cancellation, release the key that is down.
    func post(_ text: TextInput, willPost: (_ last: Bool) -> Void = { _ in }) throws {
        let scalars = text.scalars
        let pid = text.pid
        for index in scalars.indices {
            let scalar = scalars[index]
            try checkCancellation()
            let code = try Self.textKeyCode(scalar)
            let down = try Self.keyEvent(source: text.source, code: code, down: true, flags: text.flags)
            let up = try Self.keyEvent(source: text.source, code: code, down: false, flags: text.flags)
            if code == 0 {
                let units = Array(String(scalar).utf16)
                units.withUnsafeBufferPointer { buffer in
                    // A Unicode scalar always has one or two UTF-16 code units.
                    down.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: buffer.baseAddress!)
                    up.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: buffer.baseAddress!)
                }
            }
            var keyHeld = false
            do {
                defer {
                    if keyHeld {
                        post(up, pid)
                        Thread.sleep(forTimeInterval: textEventInterval)
                    }
                }
                try checkCancellation()
                willPost(scalars.index(after: index) == scalars.endIndex)
                post(down, pid)
                keyHeld = true
                Thread.sleep(forTimeInterval: textEventInterval)
                try checkCancellation()
                post(up, pid)
                keyHeld = false
                Thread.sleep(forTimeInterval: textEventInterval)
            }
        }
        try checkCancellation()
    }

    static func keyEvent(
        source: CGEventSource, code: CGKeyCode, down: Bool, flags: CGEventFlags
    ) throws -> CGEvent {
        // CoreGraphics creates FlagsChanged for modifier virtual keys.
        guard let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down) else {
            throw NativeFailure(code: "NATIVE_ERROR", message: "Could not create keyboard event")
        }
        event.flags = flags
        return event
    }

    private static func namedModifier(_ name: String) -> Key? {
        switch name.lowercased() {
        case "command", "cmd": return Key(keyCode: 55, flag: .maskCommand)
        case "shift": return Key(keyCode: 56, flag: .maskShift)
        case "option", "alt": return Key(keyCode: 58, flag: .maskAlternate)
        case "control", "ctrl": return Key(keyCode: 59, flag: .maskControl)
        case "fn": return Key(keyCode: 63, flag: .maskSecondaryFn)
        default: return nil
        }
    }

    private static func modifier(_ name: String) throws -> Key {
        guard let modifier = namedModifier(name) else {
            throw NativeFailure(code: "INVALID_ARGUMENT", message: "Unsupported key modifier: \(name)")
        }
        return modifier
    }

    static func modifierFlags(_ names: [String]) throws -> CGEventFlags {
        try names.reduce(into: CGEventFlags()) { flags, name in flags.formUnion(try modifier(name).flag) }
    }

    /// Symbols that the US keyboard layout types with Shift, and `plus`, by the unshifted character of their key.
    private static let shiftedKeys: [String: String] = [
        "~": "`", "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0",
        "_": "-", "+": "=", "plus": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "<": ",", ">": ".", "?": "/",
    ]

    static func keyCode(_ key: String) throws -> CGKeyCode {
        if let modifier = namedModifier(key) { return modifier.keyCode }
        // A keypad key also takes the prefix `numpad` or `keypad`, with or without the underscore.
        let name = key.lowercased().replacing(/^(?:numpad|keypad|kp)_?/, with: "kp_")
        switch name {
        case "kp_0": return 82
        case "kp_1": return 83
        case "kp_2": return 84
        case "kp_3": return 85
        case "kp_4": return 86
        case "kp_5": return 87
        case "kp_6": return 88
        case "kp_7": return 89
        case "kp_8": return 91
        case "kp_9": return 92
        case "kp_decimal", "kp_period": return 65
        case "kp_separator": return 95
        case "kp_multiply": return 67
        case "kp_add", "kp_plus": return 69
        case "kp_clear": return 71
        case "kp_divide": return 75
        case "kp_enter": return 76
        case "kp_subtract", "kp_minus": return 78
        case "kp_equal": return 81
        case "return", "enter": return 36
        case "tab": return 48
        case "space": return 49
        case "delete", "backspace": return 51
        case "escape", "esc": return 53
        case "capslock": return 57
        case "home": return 115
        case "pageup", "page_up": return 116
        case "del", "forward_delete": return 117
        case "end": return 119
        case "pagedown", "page_down": return 121
        case "left", "left_arrow", "arrowleft": return 123
        case "right", "right_arrow", "arrowright": return 124
        case "down", "down_arrow", "arrowdown": return 125
        case "up", "up_arrow", "arrowup": return 126
        case "f1": return 122
        case "f2": return 120
        case "f3": return 99
        case "f4": return 118
        case "f5": return 96
        case "f6": return 97
        case "f7": return 98
        case "f8": return 100
        case "f9": return 101
        case "f10": return 109
        case "f11": return 103
        case "f12": return 111
        case "a": return 0
        case "s": return 1
        case "d": return 2
        case "f": return 3
        case "h": return 4
        case "g": return 5
        case "z": return 6
        case "x": return 7
        case "c": return 8
        case "v": return 9
        case "b": return 11
        case "q": return 12
        case "w": return 13
        case "e": return 14
        case "r": return 15
        case "y": return 16
        case "t": return 17
        case "1": return 18
        case "2": return 19
        case "3": return 20
        case "4": return 21
        case "6": return 22
        case "5": return 23
        case "=": return 24
        case "9": return 25
        case "7": return 26
        case "-", "minus": return 27
        case "8": return 28
        case "0": return 29
        case "]": return 30
        case "o": return 31
        case "u": return 32
        case "[": return 33
        case "i": return 34
        case "p": return 35
        case "l": return 37
        case "j": return 38
        case "'": return 39
        case "k": return 40
        case ";": return 41
        case "\\": return 42
        case ",": return 43
        case "/": return 44
        case "n": return 45
        case "m": return 46
        case ".": return 47
        case "`": return 50
        default:
            if let unshifted = shiftedKeys[name] {
                throw RequestParameters.invalid("Key '\(key)' needs Shift. Send shift and '\(unshifted)' as separate key events, or use pressKey.")
            }
            throw RequestParameters.invalid("Unknown key name: \(key)")
        }
    }
}
