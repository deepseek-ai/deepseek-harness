// Native action and hover replies use the field names consumed by the shared CUA client.
using System.Text.Json.Serialization;

namespace DeepSeek.Cua.Windows;

internal sealed record ActionResult(bool Dispatched, bool? ForegroundChanged);

internal sealed record HoverResult(bool Dispatched, HoverRoute HoverRoute, bool SystemPointerMoved);

[JsonConverter(typeof(JsonStringEnumConverter<HoverRoute>))]
internal enum HoverRoute
{
    [JsonStringEnumMemberName("window-message")] WindowMessage,
    [JsonStringEnumMemberName("system-pointer")] SystemPointer,
}
