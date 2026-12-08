// Controlled clocks and queue ownership cover admission and observation without touching the desktop.
using System.Text.Json;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class ActivityChecks
{
    internal static async Task Run(Action<bool, string> check)
    {
        var show = new InputGapPolicy(500, 2000, InputEvents.Keyboard);
        var policies = new InputGapConfig(show, new(1000, 4000, InputEvents.Keyboard), new(500, 1000, InputEvents.All));
        foreach (var (method, policy) in new[] { ("show", show), ("activate", policies.Activate), ("click", policies.UseSystemInput) })
        for (var quietAt = 0; quietAt <= 5; quietAt++)
        {
            long now = 0;
            var waits = new List<int>();
            var samples = 0;
            var dispatched = 0;
            var gap = new InputGap(() => now, scope =>
            {
                check(scope == policy.Events, "Each action samples its configured event scope");
                return samples++ >= quietAt ? policy.QuietForMs : policy.QuietForMs - 1;
            }, (delay, _) => { waits.Add(delay); now += delay; return Task.CompletedTask; });
            var retries = policy.MaxWaitMs / policy.QuietForMs;
            try
            {
                await gap.FindGap(method, policy, (_, admit) =>
                {
                    var admission = new InputAdmission(admit);
                    admission.Begin(); admission.Begin();
                    dispatched++;
                    return Task.FromResult(true);
                }, CancellationToken.None);
                check(quietAt <= retries, "Only an observed gap admits a request");
            }
            catch (NativeFailure e) { check(quietAt > retries && e.Code == "USER_ACTIVE", "Busy deadline returns a definite refusal"); }
            check(waits.SequenceEqual(Enumerable.Repeat(policy.QuietForMs, Math.Min(quietAt, retries))), "Checks use the quiet interval through the deadline");
            check(dispatched == (quietAt <= retries ? 1 : 0) && samples == waits.Count + 1, "An admitted request dispatches once");
        }
        foreach (var scope in new[] { InputEvents.All, InputEvents.Keyboard })
        {
            long now = 0;
            var waits = new List<int>();
            var gap = new InputGap(() => now, actual => { check(actual == scope, "Custom events reach the sampler"); return 0; },
                (delay, _) => { waits.Add(delay); now += delay; return Task.CompletedTask; });
            try { await gap.FindGap("show", new(100, 225, scope), (_, admit) => { admit(); return Task.FromResult(true); }, CancellationToken.None); }
            catch (NativeFailure e) { check(e.Code == "USER_ACTIVE", "Custom policy refuses continued activity"); }
            check(waits.SequenceEqual([100, 100, 25]), "The last interval ends at the configured deadline");
        }
        foreach (var final in new[] { false, true })
        {
            long now = 0, age = 0;
            var waits = 0;
            var gap = new InputGap(() => now, _ => age, (delay, _) => { now += delay; waits++; return Task.CompletedTask; });
            try
            {
                await gap.FindGap("click", policies.UseSystemInput, (_, admit) =>
                {
                    if (waits == (final ? 2 : 1)) { now += 3000; age = 1000; }
                    admit();
                    return Task.FromException<bool>(new Exception("Late input gap dispatched"));
                }, CancellationToken.None);
            }
            catch (NativeFailure e) { check(e.Code == "INPUT_GAP_TIMEOUT", "A gap starting after the deadline cannot admit a late wake"); }
        }
        {
            long now = 0;
            var count = 0;
            var gap = new InputGap(() => now, _ => count++ == 0 ? 0 : 2000,
                (_, _) => { now = 1500; return Task.CompletedTask; });
            check(await gap.FindGap("click", new(500, 500, InputEvents.All), (_, admit) => { admit(); return Task.FromResult(true); }, CancellationToken.None),
                "A late final probe can confirm a gap that already existed at the deadline");
        }
        {
            using var cancelled = new CancellationTokenSource();
            var dispatched = false;
            var gap = new InputGap(() => 0, _ => 0, (_, token) => { cancelled.Cancel(); token.ThrowIfCancellationRequested(); return Task.CompletedTask; });
            try { await gap.FindGap("show", policies.Show, (_, admit) => { admit(); dispatched = true; return Task.FromResult(true); }, cancelled.Token); }
            catch (OperationCanceledException) { check(!dispatched, "Cancellation during backoff prevents redispatch"); }
            var samples = 0;
            var admission = new InputAdmission(() => samples++);
            admission.Begin(); admission.Begin();
            check(samples == 1, "Input during a dispatched drag cannot restart its admission");
        }
        var empty = JsonSerializer.SerializeToElement(new { });
        check(policies.For("show", empty) == policies.Show && policies.For("launchApp", empty) == policies.Activate, "Launch uses the activation policy because Windows may bring the app forward");
        check(policies.For("activate", empty) == policies.Activate, "Foreground requests use the activation policy");
        foreach (var method in new[] { "typeText", "paste", "scroll" }) check(policies.For(method, empty) == policies.UseSystemInput, "Implicit Windows system routes are protected");
        foreach (var method in new[] { "sendKeyEvent", "toggleMouse" })
        {
            check(policies.For(method, JsonSerializer.SerializeToElement(new { direction = "up", useSystemInput = true })) is null, "Explicit releases bypass input protection");
            check(policies.For(method, JsonSerializer.SerializeToElement(new { direction = "down", useSystemInput = true })) == policies.UseSystemInput, "System down requires a gap");
        }
        check(policies.For("click", empty) is null && policies.For("getState", empty) is null, "Background actions and reads do not sample desktop input");
        check((policies with { Show = null }).For("show", empty) is null, "Disabled show admission uses the background queue route");
        await QueueChecks(check);
        await WindowChecks(check);
    }

    private static async Task QueueChecks(Action<bool, string> check)
    {
        using var slot = new SemaphoreSlim(1);
        var entered = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var finish = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var owner = DesktopQueue.Run(slot, () => Environment.TickCount64, null, CancellationToken.None, async () => { entered.SetResult(true); return await finish.Task; });
        Task<bool>? showing = null;
        try
        {
            await entered.Task;
            try { await DesktopQueue.Run<bool>(slot, () => Environment.TickCount64, Environment.TickCount64 + 20, CancellationToken.None, () => throw new Exception("Expired queue dispatched")); }
            catch (NativeFailure e) { check(e.Code == "DESKTOP_QUEUE_TIMEOUT", "An occupied queue consumes the wait budget"); }
            using var stop = new CancellationTokenSource();
            var waiting = DesktopQueue.Run(slot, () => Environment.TickCount64, null, stop.Token, () => Task.FromResult(false));
            stop.Cancel();
            try { await waiting; } catch (OperationCanceledException) { check(true, "Queued cancellation settles before the owner releases"); }
            var gap = new InputGap(() => throw new Exception("Disabled admission read the clock"),
                _ => throw new Exception("Disabled admission sampled input"), (_, _) => throw new Exception("Disabled admission backed off"));
            showing = gap.FindGap("show", null, (deadline, admit) =>
            {
                check(deadline is null, "Disabled show admission does not impose a zero-length queue deadline");
                return DesktopQueue.Run(slot, () => Environment.TickCount64, deadline, CancellationToken.None,
                    () => { admit(); return Task.FromResult(true); });
            }, CancellationToken.None);
            check(!showing.IsCompleted, "Show can wait for an occupied desktop slot without checking input");
        }
        finally { finish.TrySetResult(true); await owner; if (showing is not null) await showing; }
        check(await showing!, "Show dispatches after the desktop slot is released");
        check(await DesktopQueue.Run(slot, () => Environment.TickCount64, null, CancellationToken.None, () => Task.FromResult(true)), "Expired waiters leave the desktop queue usable");
    }

    private static async Task WindowChecks(Action<bool, string> check)
    {
        long now = 1000;
        var activity = new WindowActivity(() => now);
        var reader = Guid.NewGuid(); var actor = Guid.NewGuid(); var key = Guid.NewGuid();
        activity.Connect(reader, 30_000, key);
        activity.Connect(actor, 0, null);
        void Use(string app = "editor") => activity.Dispatch(reader, app, 7, 9);
        void Click() => activity.External(7, 9, now);
        WindowActivity.Notice[] Take() => activity.Take(reader);
        var user = new WindowActivity.Notice("editor", "7", "external-input");
        var peer = user with { Source = "agent" };
        Use(); now += 29_000; Use("alias"); now += 29_000;
        activity.External(7, 10, now); activity.External(8, 9, now);
        activity.PointerDown(actor, 7, 9); Click();
        now += 60_000;
        check(activity.Take(actor).Length == 0 && activity.Take(actor, Guid.NewGuid()).Length == 0, "A different connection cannot drain notices without its read key");
        check(activity.Take(actor, key).SequenceEqual([peer with { AppHandle = "alias" }]) && !activity.HasInterests, "First peer hit survives expiry, renewing under an alias keeps one physical window watch");
        Use(); now += 30_000; Click();
        check(Take().Length == 0, "Input at the watch deadline is too late");
        Use(); now++;
        var started = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var finish = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var reading = activity.Observe(reader, "editor", 7, 9, async () => { started.SetResult(true); return await finish.Task; });
        await started.Task; Click();
        check(Take().SequenceEqual([user]), "An existing successful watch remains valid during a refresh");
        finish.SetResult(true); await reading;
        check(Take().Length == 0, "The provisional watch cannot duplicate its predecessor's hit");
        await activity.Observe(reader, "editor", 7, 9, () => { Click(); return Task.FromResult(true); });
        check(Take().SequenceEqual([user]), "Input during a first read is delivered after success");
        try { await activity.Observe<bool>(reader, "editor", 7, 9, () => { Click(); throw new IOException(); }); }
        catch (IOException) { check(Take().Length == 0 && !activity.HasInterests, "Failed first read discards its provisional hit"); }
        Use(); now += 29_000;
        try { await activity.Observe<bool>(reader, "alias", 7, 9, () => throw new IOException()); }
        catch (IOException) { now += 1000; Click(); check(Take().Length == 0, "Failed refresh does not extend the previous deadline"); }
        var typing = new object();
        activity.Dispatch(reader, "editor", 7, 9, typing); var beforePost = now++;
        activity.Dispatch(reader, "editor", 7, 9, typing);
        activity.External(7, 9, beforePost);
        check(Take().SequenceEqual([user]), "An event delivered after a later character can claim the earlier watch");
        activity.Dispatch(actor, "peer", 7, 9);
        check(Take().SequenceEqual([peer]), "The later character remains watched");
        Use(); activity.Dispatch(actor, null, 7, 9);
        check(Take().SequenceEqual([peer]) && !activity.HasInterests, "Release on a different window consumes its peer watch without granting the releasing owner access");
        Use(); Click(); activity.Disconnect(reader); activity.Disconnect(actor);
        check(!activity.HasInterests && activity.Take(actor, key).Length == 0, "Disconnect clears watches, pending hits and private read access");

        var expiring = new WindowActivity(() => Environment.TickCount64);
        expiring.Connect(reader, 5, null);
        expiring.Dispatch(reader, "app", 7, 9);
        try
        {
            using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            while (expiring.HasInterests) await Task.Delay(5, deadline.Token);
            check(expiring.Take(reader).Length == 0, "An idle watch expires without an event or a model request");
        }
        finally { expiring.Disconnect(reader); }
    }
}
