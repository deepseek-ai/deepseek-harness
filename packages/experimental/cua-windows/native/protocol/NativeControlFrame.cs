// Connection controls never enter the model operation schema.
using System.Text.Json;

namespace DeepSeek.Cua.Protocol;

public enum NativeControl { Close, Cancel, CompletedCancel, Dispatch }

/// <summary>Cancellation and dispatch identify the latest request, including a completed request whose reply the client
/// discarded or whose <c>prepare</c> frame the client answered late.</summary>
public static class NativeControlFrame
{
    public static NativeControl Parse(JsonElement value, string? requestId, bool completed = false)
    {
        if (value.ValueKind != JsonValueKind.Object || !value.TryGetProperty("type", out var type)
            || type.ValueKind != JsonValueKind.String)
            throw new NativeFailure("INVALID_REQUEST", "Expected a native connection control");
        if (type.GetString() == "close" && value.EnumerateObject().Count() == 1) return NativeControl.Close;
        if (type.GetString() is "cancel" or "dispatch" && value.EnumerateObject().Count() == 2
            && value.TryGetProperty("id", out var id) && id.ValueKind == JsonValueKind.String
            && !string.IsNullOrEmpty(requestId) && id.GetString() == requestId)
            return type.GetString() == "dispatch" ? NativeControl.Dispatch
                : completed ? NativeControl.CompletedCancel : NativeControl.Cancel;
        throw new NativeFailure("INVALID_REQUEST", "Cancellation and dispatch require a matching request; close accepts no fields");
    }
}
