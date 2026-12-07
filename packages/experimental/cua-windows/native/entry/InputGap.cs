// Admission uses a monotonic deadline shared by quiet-interval checks and desktop queue waits.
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
        if (method is "activate" or "launchApp") return Activate;
        if (method == "show") return Show;
        if (method is "sendKeyEvent" or "toggleMouse" && parameters.GetProperty("direction").GetString() == "up") return null;
        // Windows always sends system input for these methods, even without an explicit route option.
        if (method is "typeText" or "paste" or "scroll") return UseSystemInput;
        return parameters.TryGetProperty("useSystemInput", out var input) && input.GetBoolean() ? UseSystemInput : null;
    }
}

internal sealed class InputGap(Func<long> now, Func<InputEvents, long?> idleTime, Func<int, CancellationToken, Task> backoff)
{
    private sealed class Busy : Exception { }
    private static NativeFailure Expired() => new("INPUT_GAP_TIMEOUT", "The input gap was not confirmed by the deadline. The requested action was not performed.");

    internal async Task<T> FindGap<T>(string method, InputGapPolicy? policy,
        Func<long?, Action, Task<T>> submit, CancellationToken cancellation)
    {
        if (policy is null) return await submit(null, () => { });
        var deadline = now() + policy.MaxWaitMs;
        var finalCheck = policy.MaxWaitMs == 0;
        while (true)
        {
            cancellation.ThrowIfCancellationRequested();
            var last = finalCheck;
            try
            {
                return await submit(deadline, () =>
                {
                    var late = now() - deadline;
                    if (late > 0 && !last) throw Expired();
                    if (idleTime(policy.Events) is { } age)
                    {
                        if (age < policy.QuietForMs) throw new Busy();
                        if (last && policy.MaxWaitMs > 0 && late > 0 && age - policy.QuietForMs < late) throw Expired();
                    }
                });
            }
            catch (Busy)
            {
                var remaining = deadline - now();
                if (finalCheck || remaining <= 0)
                {
                    var input = policy.Events == InputEvents.All ? "user input" : "keyboard activity";
                    throw new NativeFailure("USER_ACTIVE", $"Recent {input} on this PC. {method} was not performed.");
                }
                var interval = (int)Math.Min(policy.QuietForMs, remaining);
                finalCheck = interval == remaining;
                await backoff(interval, cancellation);
            }
        }
    }
}

internal static class DesktopQueue
{
    private static NativeFailure Expired() => new("DESKTOP_QUEUE_TIMEOUT", "The desktop queue was busy through the wait deadline. The requested action was not performed.");

    internal static async Task<T> Run<T>(SemaphoreSlim slot, Func<long> now, long? deadline, CancellationToken cancellation, Func<Task<T>> operation)
    {
        cancellation.ThrowIfCancellationRequested();
        if (!slot.Wait(0))
        {
            var remaining = deadline is { } end ? Math.Max(0, Math.Min(int.MaxValue, end - now())) : Timeout.Infinite;
            if (!await slot.WaitAsync((int)remaining, cancellation)) throw Expired();
            if (deadline is { } due && now() > due) { slot.Release(); throw Expired(); }
        }
        try { cancellation.ThrowIfCancellationRequested(); return await operation(); }
        finally { slot.Release(); }
    }
}
