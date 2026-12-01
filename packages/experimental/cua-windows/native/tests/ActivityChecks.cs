// No wall clock or live desktop is needed to exercise admission and peer attribution.
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class ActivityChecks
{
    internal static async Task Run(Action<bool, string> check)
    {
        using var slot = new SemaphoreSlim(1);
        foreach (var (samples, attempts, waits, effects) in new[]
        {
            (new long[] { 300 }, 1, 0, 1),
            (new long[] { 299, 300, 300 }, 2, 1, 1),
            (new long[] { 0, 299 }, 1, 1, 0),
            (new long[] { 1, 301, 2 }, 2, 1, 0),
        })
        {
            var ages = new Queue<long>(samples);
            var resolved = 0; var delayed = 0; var sent = 0;
            try
            {
                await InputAdmission.Run(slot, ages.Dequeue, (ms, _) =>
                {
                    check(ms == 2000 && slot.CurrentCount == 1, "Wait once outside the shared slot");
                    delayed++;
                    return Task.CompletedTask;
                }, CancellationToken.None, begin =>
                {
                    resolved++;
                    begin();
                    sent++;
                    begin(); // A second side effect cannot turn a dispatched action into a refusal.
                    return Task.FromResult(true);
                });
            }
            catch (NativeFailure e) when (e.Code == "USER_ACTIVE" && effects == 0) { }
            check(resolved == attempts && delayed == waits && sent == effects && ages.Count == 0, "Admission checks the exact time limits and dispatch count");
        }
        using var stop = new CancellationTokenSource();
        var selected = 0;
        try
        {
            await InputAdmission.Run(slot, () => 0, (_, token) =>
            {
                stop.Cancel();
                return Task.FromCanceled(token);
            }, stop.Token, begin => { selected++; begin(); return Task.FromResult(true); });
            throw new Exception("Cancelled wait admitted input");
        }
        catch (OperationCanceledException) { check(selected == 1 && slot.CurrentCount == 1, "Cancellation releases the slot before revalidation"); }
        await InputAdmission.Run(slot, () => throw new Exception("Read or release consulted user activity"),
            Task.Delay, CancellationToken.None, _ => Task.FromResult(true));

        var activity = new WindowActivity();
        var reader = Guid.NewGuid();
        var actor = Guid.NewGuid();
        var receipt = activity.Observe(reader, "editor", 7, 9);
        long? Take(long now = 5000) => activity.Take(reader, "editor", 7, 9, receipt, now, 60_000);
        activity.Record(reader, 7, 9, 2000);
        activity.Record(actor, 8, 9, 2000);
        activity.Record(actor, 7, 10, 2000);
        check(Take() is null, "Own input, sibling HWND and replaced process are excluded");
        activity.Record(actor, 7, 9, 2000);
        activity.Record(reader, 7, 9, 3000);
        check(activity.Take(reader, "editor", 7, 9, "stale", 5000, 60_000) is null, "A stale receipt cannot consume the notice");
        check(Take() == 3 && Take() is null, "Latest peer dispatch survives own input and is delivered once");
        activity.Record(actor, 7, 9, 5000);
        check(Take(65_001) is null, "Expired peer activity is omitted");
        activity.Clear(reader);
        check(activity.Observe(reader, "editor", 7, 9) != receipt, "A new turn gets a distinct receipt");
    }
}
