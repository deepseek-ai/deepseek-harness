// Per-connection limits from the Windows helper handshake.
using System.Text.Json;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed record NativeConfig(int MaxRequestBytes, int MaxResponseBytes, int AxTimeoutMs,
    double TextEventIntervalMs, int ScreenshotTimeoutMs, int TimeoutMs, int GraceMs, int PollIntervalMs,
    int MaxClickHoldMs, int MaxDiffNotifications, InputGapConfig InputGap, int ActivationWaitMs,
    int RecentActivityWindowMs = 30_000, Guid? ActivityReadKey = null, bool SimulateUserInput = false)
{
    internal static NativeConfig Parse(JsonElement value)
    {
        string[] required = ["maxRequestBytes", "maxResponseBytes", "axTimeoutMs", "textEventIntervalMs", "screenshotTimeoutMs", "timeoutMs", "graceMs", "pollIntervalMs", "maxClickHoldMs", "inputGap"];
        if (value.ValueKind != JsonValueKind.Object || value.EnumerateObject().Any(item => item.Name is not ("recentActivityWindowMs" or "maxDiffNotifications" or "activityReadKey" or "simulateUserInput" or "activationWaitMs") && !required.Contains(item.Name))
            || required.Any(field => !value.TryGetProperty(field, out _))) throw new NativeFailure("INVALID_CONFIG", "Expected explicit native resource limits");
        int Positive(string field)
        {
            var property = value.GetProperty(field);
            if (property.ValueKind != JsonValueKind.Number || !property.TryGetInt32(out var number) || number <= 0)
                throw new NativeFailure("INVALID_CONFIG", field + " must be a positive Int32");
            return number;
        }
        var interval = value.GetProperty("textEventIntervalMs").GetDouble();
        if (!double.IsFinite(interval) || interval < 0 || interval > 1000) throw new NativeFailure("INVALID_CONFIG", "Invalid text event interval");
        if (value.TryGetProperty("simulateUserInput", out var simulation) && simulation.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
            throw new NativeFailure("INVALID_CONFIG", "simulateUserInput must be a boolean");
        Guid? readKey = null;
        if (value.TryGetProperty("activityReadKey", out var key))
        {
            if (key.ValueKind != JsonValueKind.String || !Guid.TryParseExact(key.GetString(), "D", out var parsed))
                throw new NativeFailure("INVALID_CONFIG", "activityReadKey must be a UUID");
            readKey = parsed;
        }
        return new(Positive("maxRequestBytes"), Positive("maxResponseBytes"), Positive("axTimeoutMs"), interval,
            Positive("screenshotTimeoutMs"), Positive("timeoutMs"), Positive("graceMs"), Positive("pollIntervalMs"),
            Positive("maxClickHoldMs"), value.TryGetProperty("maxDiffNotifications", out _) ? Positive("maxDiffNotifications") : 50,
            InputGapConfig.Parse(value.GetProperty("inputGap")),
            value.TryGetProperty("activationWaitMs", out _) ? Positive("activationWaitMs") : 2000,
            !value.TryGetProperty("recentActivityWindowMs", out var history) ? 30_000
                : history.ValueKind == JsonValueKind.String && history.GetString() == "off" ? 0 : Positive("recentActivityWindowMs"), readKey,
            simulation.ValueKind == JsonValueKind.True);
    }
}
