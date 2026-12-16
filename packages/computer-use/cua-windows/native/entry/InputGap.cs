// Window and system-input policies accepted in the connection handshake.
using System.Text.Json;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal enum InputEvents { All, Keyboard }
internal sealed record InputGapPolicy(int QuietForMs, int MaxWaitMs, InputEvents Events);
internal sealed record InputGapConfig(InputGapPolicy? Show, InputGapPolicy Activate, InputGapPolicy UseSystemInput)
{
    internal static InputGapConfig Parse(JsonElement value)
    {
        void Fields(JsonElement item, params string[] names)
        {
            if (item.ValueKind != JsonValueKind.Object || !item.EnumerateObject().Select(p => p.Name).Order().SequenceEqual(names.Order()))
                throw new NativeFailure("INVALID_CONFIG", "inputGap requires explicit show, activate and useSystemInput policies");
        }
        InputGapPolicy Policy(string name)
        {
            var item = value.GetProperty(name);
            Fields(item, "quietForMs", "maxWaitMs", "events");
            int Positive(string field) => item.GetProperty(field).ValueKind == JsonValueKind.Number
                && item.GetProperty(field).TryGetInt32(out var number) && number > 0 ? number
                : throw new NativeFailure("INVALID_CONFIG", $"inputGap.{name}.{field} must be a positive Int32");
            var events = item.GetProperty("events").ValueKind == JsonValueKind.String ? item.GetProperty("events").GetString() : null;
            return new(Positive("quietForMs"), Positive("maxWaitMs"), events switch
            {
                "all" => InputEvents.All, "keyboard" => InputEvents.Keyboard,
                _ => throw new NativeFailure("INVALID_CONFIG", $"inputGap.{name}.events must be all or keyboard"),
            });
        }
        Fields(value, "show", "activate", "useSystemInput");
        var show = value.GetProperty("show");
        return new(show.ValueKind == JsonValueKind.String && show.GetString() == "off" ? null : Policy("show"),
            Policy("activate"), Policy("useSystemInput"));
    }

    internal InputGapPolicy? For(string method, JsonElement parameters)
    {
        if (method is "activate" or "launchApp" or "activateOwner") return Activate;
        if (method == "show") return Show;
        if (method is "sendKeyEvent" or "toggleMouse" && parameters.GetProperty("direction").GetString() == "up") return null;
        // Windows always sends system input for these methods, even without an explicit route option.
        if (method is "typeText" or "paste" or "scroll") return UseSystemInput;
        return parameters.TryGetProperty("useSystemInput", out var input) && input.GetBoolean() ? UseSystemInput : null;
    }
}
