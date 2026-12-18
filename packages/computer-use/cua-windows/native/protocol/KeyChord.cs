using System.Text.RegularExpressions;

namespace DeepSeek.Cua.Protocol;

public static class KeyChord
{
    public static string[] ModifiersForPress(string key, IEnumerable<string> names)
    {
        var modifiers = names.Select(NormalizeModifier).Distinct().ToArray();
        var name = key.ToLowerInvariant();
        if (modifiers.Contains("win") || name == "printscreen" || modifiers.Contains("alt") && name is "tab" or "escape" or "esc"
            || modifiers.Contains("ctrl") && name is "escape" or "esc"
            || modifiers.Contains("ctrl") && modifiers.Contains("alt") && name == "delete")
            throw new NativeFailure("UNSUPPORTED", "This shortcut acts on the system rather than the selected application");
        return modifiers;
    }

    /// <summary>The lower-case name under which every accepted spelling of one key resolves and is held.</summary>
    public static string NormalizeKey(string value) =>
        Regex.Replace(value.ToLowerInvariant(), "^(?:numpad|keypad|kp)_?", "kp_") switch
        {
            "control" => "ctrl",
            "return" => "enter",
            "esc" => "escape",
            "forwarddelete" => "delete",
            "arrowleft" => "left", "arrowright" => "right", "arrowup" => "up", "arrowdown" => "down",
            "page_up" => "pageup", "page_down" => "pagedown",
            "kp_plus" => "kp_add", "kp_minus" => "kp_subtract", "kp_period" => "kp_decimal",
            "plus" => "+", "minus" => "-",
            var key => key,
        };

    public static string NormalizeModifier(string value) => value.ToLowerInvariant() switch
    {
        "ctrl" or "control" => "ctrl",
        "shift" => "shift",
        "alt" => "alt",
        "win" => "win",
        "fn" => throw new NativeFailure("UNSUPPORTED", "Fn is typically handled by keyboard firmware rather than exposed as a distinct key in the Windows input layer"),
        _ => throw new NativeFailure("INVALID_ARGUMENT", "Unknown key modifier"),
    };
}
