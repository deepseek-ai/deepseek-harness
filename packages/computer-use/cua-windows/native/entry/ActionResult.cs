// Native action and hover replies use the field names consumed by the shared CUA client.
using System.Text.Json.Serialization;

namespace DeepSeek.Cua.Windows;

internal sealed record ActionResult(bool Dispatched, bool? ForegroundChanged);

/// <summary>The reply of <c>activate</c>: an action reply with the window that the helper brought to the foreground.</summary>
internal sealed record ActivateResult(bool Dispatched, bool? ForegroundChanged, string WindowId)
{
    internal ActivateResult(ActionResult action, nint window)
        : this(action.Dispatched, action.ForegroundChanged, window.ToString(System.Globalization.CultureInfo.InvariantCulture)) { }
}

internal sealed record HoverResult(bool Dispatched, HoverRoute HoverRoute, bool SystemPointerMoved);

[JsonConverter(typeof(JsonStringEnumConverter<HoverRoute>))]
internal enum HoverRoute
{
    [JsonStringEnumMemberName("window-message")] WindowMessage,
    [JsonStringEnumMemberName("system-pointer")] SystemPointer,
}
