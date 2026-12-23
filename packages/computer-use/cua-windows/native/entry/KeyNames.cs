// Named keys have fixed virtual keys. Characters use the target window's keyboard layout.
using DeepSeek.Cua.Protocol;
using Keys = System.Windows.Forms.Keys;

namespace DeepSeek.Cua.Windows;

internal static class KeyNames
{
    internal sealed record Key(string Name, Keys? Code, string[] Aliases, bool Extended = false)
    {
        internal bool IsModifier => Code is Keys.ShiftKey or Keys.ControlKey or Keys.Menu or Keys.LWin;
    }

    private static Key Numpad(string suffix, Keys code, params string[] alternatives)
    {
        var name = "Numpad" + suffix;
        string[] prefixes = ["Numpad", "Numpad_", "Keypad", "Keypad_", "KP", "KP_"];
        var aliases = (from part in new[] { suffix }.Concat(alternatives)
                       from prefix in prefixes
                       where prefix + part != name
                       select prefix + part).ToArray();
        return new(name, code, aliases, code is Keys.Enter or Keys.Divide);
    }

    private static readonly Key[] Definitions =
    [
        new("ctrl", Keys.ControlKey, ["control"]), new("shift", Keys.ShiftKey, []),
        new("alt", Keys.Menu, []), new("win", Keys.LWin, [], true),
        new("Enter", Keys.Enter, ["Return"]), new("Tab", Keys.Tab, []), new("Space", Keys.Space, []),
        new("Backspace", Keys.Back, []), new("ForwardDelete", Keys.Delete, ["Delete"], true),
        new("Escape", Keys.Escape, ["Esc"]), new("CapsLock", Keys.CapsLock, []),
        new("Home", Keys.Home, [], true), new("End", Keys.End, [], true), new("Insert", Keys.Insert, [], true),
        new("PageUp", Keys.PageUp, ["Page_Up"], true), new("PageDown", Keys.PageDown, ["Page_Down"], true),
        new("ArrowLeft", Keys.Left, ["Left"], true), new("ArrowRight", Keys.Right, ["Right"], true),
        new("ArrowDown", Keys.Down, ["Down"], true), new("ArrowUp", Keys.Up, ["Up"], true),
        new("NumLock", Keys.NumLock, [], true), new("ScrollLock", Keys.Scroll, []), new("PrintScreen", Keys.PrintScreen, [], true),
        new("+", null, ["plus"]), new("-", null, ["minus"]),

        .. Enumerable.Range(0, 10).Select(i => Numpad($"{i}", Keys.NumPad0 + i)),
        Numpad("Enter", Keys.Enter), Numpad("Add", Keys.Add, "Plus"), Numpad("Subtract", Keys.Subtract, "Minus"),
        Numpad("Multiply", Keys.Multiply), Numpad("Divide", Keys.Divide), Numpad("Decimal", Keys.Decimal, "Period"),
        .. Enumerable.Range(0, 24).Select(i => new Key($"F{i + 1}", Keys.F1 + i, [])),
    ];

    private static readonly Dictionary<string, Key> ByName =
        (from key in Definitions
         from name in new[] { key.Name }.Concat(key.Aliases)
         select (name, key)).ToDictionary(pair => pair.name, pair => pair.key, StringComparer.OrdinalIgnoreCase);

    // A system key-up matches the recorded name even if the target's layout has since changed.
    internal static Key Lookup(string name)
    {
        if (ByName.TryGetValue(name, out var key)) return key;
        if (name.Length > 1 && (name[0] is 'f' or 'F') && int.TryParse(name[1..], out var n) && n is >= 1 and <= 24)
            return ByName[$"F{n}"];
        if (name.Equals("fn", StringComparison.OrdinalIgnoreCase))
            throw new NativeFailure("UNSUPPORTED", "Fn is typically handled by keyboard firmware rather than exposed as a distinct key in the Windows input layer");
        return new(name.Length == 1 && char.IsAsciiLetter(name[0]) ? name.ToLowerInvariant() : name, null, []);
    }

    internal static Keys Modifier(string name)
    {
        var key = Lookup(name);
        if (key.Code is { } code && key.IsModifier) return code;
        throw new NativeFailure("INVALID_ARGUMENT", "Unknown key modifier");
    }

    internal static Keys[] ModifiersForPress(Key key, IEnumerable<string> names)
    {
        var modifiers = names.Select(Modifier).Distinct().ToArray();
        if (modifiers.Contains(Keys.LWin) || key.Code == Keys.PrintScreen
            || modifiers.Contains(Keys.Menu) && key.Code is Keys.Tab or Keys.Escape
            || modifiers.Contains(Keys.ControlKey) && key.Code == Keys.Escape
            || modifiers.Contains(Keys.ControlKey) && modifiers.Contains(Keys.Menu) && key.Code == Keys.Delete)
            throw new NativeFailure("UNSUPPORTED", "This shortcut acts on the system rather than the selected application");
        return modifiers;
    }
}
