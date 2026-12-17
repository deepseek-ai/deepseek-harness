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
            using var slot = new SemaphoreSlim(1, 1);
            var executor = new DesktopExecutor(slot, () => now, scope =>
            {
                check(slot.CurrentCount == 0 && scope == policy.Events, "Each action samples its configured events under the desktop slot");
                return samples++ >= quietAt ? policy.QuietForMs : policy.QuietForMs - 1;
            }, (delay, _) =>
            {
                check(slot.CurrentCount == 1, "Backoff releases the desktop slot");
                waits.Add(delay); now += delay; return Task.CompletedTask;
            }, () => { dispatched++; return Task.FromResult<object>(true); });
            var retries = policy.MaxWaitMs / policy.QuietForMs;
            try
            {
                await executor.Run(method, policy);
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
            using var slot = new SemaphoreSlim(1, 1);
            var executor = new DesktopExecutor(slot, () => now, actual => { check(actual == scope, "Custom events reach the sampler"); return 0; },
                (delay, _) => { waits.Add(delay); now += delay; return Task.CompletedTask; }, () => Task.FromResult<object>(true));
            try { await executor.Run("show", new(100, 225, scope)); throw new Exception("Busy action dispatched"); }
            catch (NativeFailure e) { check(e.Code == "USER_ACTIVE", "Custom policy refuses continued activity"); }
            check(waits.SequenceEqual([100, 100, 25]), "The last interval ends at the configured deadline");
        }
        foreach (var final in new[] { false, true })
        {
            long now = 0, age = 0;
            var waits = 0;
            using var slot = new SemaphoreSlim(1, 1);
            var executor = new DesktopExecutor(slot, () => now, _ => age, (delay, _) =>
            {
                now += delay;
                if (++waits == (final ? 2 : 1)) { now += 3000; age = 1000; }
                return Task.CompletedTask;
            }, () => throw new Exception("Late input gap dispatched"));
            try { await executor.Run("click", policies.UseSystemInput); }
            catch (NativeFailure e) { check(e.Code == "INPUT_GAP_TIMEOUT", "A gap starting after the deadline cannot admit a late wake"); }
        }
        {
            long now = 0;
            var count = 0;
            using var slot = new SemaphoreSlim(1, 1);
            var executor = new DesktopExecutor(slot, () => now, _ => count++ == 0 ? 0 : 2000,
                (_, _) => { now = 1500; return Task.CompletedTask; }, () => Task.FromResult<object>(true));
            check((bool)await executor.Run("click", new(500, 500, InputEvents.All)),
                "A late final probe can confirm a gap that already existed at the deadline");
        }
        {
            using var cancelled = new CancellationTokenSource();
            using var slot = new SemaphoreSlim(1, 1);
            var executor = new DesktopExecutor(slot, () => 0, _ => 0, (_, token) =>
            {
                cancelled.Cancel(); token.ThrowIfCancellationRequested(); return Task.CompletedTask;
            }, () => throw new Exception("Cancelled action dispatched"));
            try { await executor.Run("show", policies.Show, cancelled.Token); throw new Exception("Expected cancellation"); }
            catch (OperationCanceledException) { check(slot.CurrentCount == 1, "Cancellation during backoff leaves the slot free"); }
        }
        foreach (var atDeadline in new[] { false, true })
        {
            long time = atDeadline ? 1000 : 999;
            long input = atDeadline ? 1000 : 500;
            var waits = 0;
            using var slot = new SemaphoreSlim(1, 1);
            var executor = new DesktopExecutor(slot, () => time, _ =>
            {
                if (!atDeadline || waits == 1) time++;
                return time - input;
            }, (ms, _) => { input = 1001; time += ms; waits++; return Task.CompletedTask; }, () => Task.FromResult<object>(time));
            var result = await executor.Run("click", new(500, atDeadline ? 500 : 1000, InputEvents.All));
            check((long)result == (atDeadline ? 1501 : 1000) && waits == (atDeadline ? 1 : 0),
                "An input sample crossing a clock tick uses the sampled idle duration");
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
        await PrepareWaitChecks(check, policies.UseSystemInput);
        await WindowChecks(check);
        await SimulatedInputChecks(check, policies.Activate);
        SimulatedPeerChecks(check);
    }

    private static void SimulatedPeerChecks(Action<bool, string> check)
    {
        long now = 0;
        var history = new WindowActivity(() => now);
        var a = Guid.NewGuid();
        var b = Guid.NewGuid();
        history.Connect(a, 0, null, simulateUserInput: true);
        history.Connect(b, 0, null, simulateUserInput: true);
        history.DispatchWithoutWindow(a, keyboard: true);
        now = 250;
        history.DispatchWithoutWindow(b, keyboard: true);
        now = 375;
        history.DispatchWithoutWindow(b, keyboard: true);
        check(history.IdleTime(b, InputEvents.Keyboard, null) == 375 && history.IdleTime(b, InputEvents.All, null) == 375,
            "Consecutive posts from B preserve A's most recent input");
        now = 500;
        history.DispatchWithoutWindow(a, keyboard: false);
        history.Disconnect(a);
        check(history.IdleTime(b, InputEvents.Keyboard, null) == 500 && history.IdleTime(b, InputEvents.All, null) == 0,
            "A disconnected peer's keyboard and pointer gaps remain independent");
        check(history.IdleTime(Guid.NewGuid(), InputEvents.All, null) == 0, "A new connection counts the last disconnected sender");
        history.Disconnect(b);
    }

    private static async Task SimulatedInputChecks(Action<bool, string> check, InputGapPolicy activate)
    {
        foreach (var duration in new[] { 0, 30_000 })
        {
            long now = 0;
            var history = new WindowActivity(() => now);
            var reader = Guid.NewGuid();
            var actor = Guid.NewGuid();
            history.Connect(reader, 30_000, null);
            history.Connect(actor, duration, null, simulateUserInput: true);
            try
            {
                var user = new WindowActivity.Notice("reader", "7", "external-input");
                history.Dispatch(reader, "reader", 7, 9);
                check(history.IdleTime(actor, InputEvents.All, null) is null, "An ordinary agent leaves desktop input unchanged");
                history.PointerDown(actor, 7, 9);
                history.Dispatch(actor, "actor", 7, 9, notifyPeers: false);
                check(history.Take(reader).SequenceEqual([user]), "A simulated pointer down counts as external input once");
                check(history.IdleTime(reader, InputEvents.All, 5000) == 0 && history.IdleTime(reader, InputEvents.Keyboard, 5000) == 5000,
                    "A pointer affects all-input checks only");
                check(history.IdleTime(actor, InputEvents.All, 5000) == 5000, "The actor ignores its own simulated input");
                await history.Observe(reader, "reader", 7, 9, () => Task.FromResult(true));
                history.Dispatch(actor, "actor", 7, 9, keyboard: true);
                check(history.Take(reader).SequenceEqual([user]) && history.Take(actor).Length == 0, "Only the peer sees simulated typing");
                check(history.HasInterests == (duration > 0), "Disabled watches stay disabled for the actor");
                history.Dispatch(reader, "reader", 7, 9);
                now += 2000;
                history.Posted(actor, 7, 9, keyboard: true);
                history.Posted(actor, 7, 9, keyboard: false);
                check(history.Take(reader).SequenceEqual([user]) && history.IdleTime(reader, InputEvents.Keyboard, 5000) == 0,
                    "A modifier and a partial pointer dispatch count before request completion");
                var last = now;
                history.Disconnect(actor);
                using var slot = new SemaphoreSlim(1, 1);
                var executor = new DesktopExecutor(slot, () => now, events => history.IdleTime(reader, events, 5000),
                    (delay, _) => { now += delay; return Task.CompletedTask; }, () => Task.FromResult<object>(true));
                await executor.Run("activate", activate);
                check(now - last == activate.QuietForMs, "The keyboard interval survives the actor's disconnect");
                check(history.IdleTime(reader, InputEvents.All, 50) == 50, "More recent physical input still counts");
            }
            finally { history.Disconnect(reader); history.Disconnect(actor); }
        }
    }

    private static async Task QueueChecks(Action<bool, string> check)
    {
        using var slot = new SemaphoreSlim(1, 1);
        var entered = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        var finish = new TaskCompletionSource<object>(TaskCreationOptions.RunContinuationsAsynchronously);
        var owner = new DesktopExecutor(slot, () => throw new Exception("Unprotected action read clock"),
            _ => throw new Exception("Unprotected action sampled input"), (_, _) => throw new Exception("Unexpected delay"),
            () => { entered.SetResult(true); return finish.Task; });
        var running = owner.Run("show", null);
        var showing = new DesktopExecutor(slot, () => throw new Exception("Disabled admission read clock"),
            _ => throw new Exception("Disabled admission sampled input"), (_, _) => throw new Exception("Unexpected delay"),
            () => Task.FromResult<object>(true));
        Task<object>? waiting = null;
        try
        {
            await entered.Task;
            var busy = new DesktopExecutor(slot, () => Environment.TickCount64, _ => throw new Exception("Queued action sampled input"),
                (_, _) => throw new Exception("Unexpected delay"), () => throw new Exception("Expired waiter dispatched"));
            try { await busy.Run("click", new(10, 20, InputEvents.All)); throw new Exception("Expected queue timeout"); }
            catch (NativeFailure e) { check(e.Code == "DESKTOP_QUEUE_TIMEOUT", "An occupied queue consumes the wait budget"); }
            using var stop = new CancellationTokenSource();
            var cancelled = busy.Run("show", null, stop.Token);
            stop.Cancel();
            try { await cancelled; throw new Exception("Expected cancellation"); }
            catch (OperationCanceledException) { check(slot.CurrentCount == 0, "Cancelling a waiter leaves the owner's slot held"); }
            waiting = showing.Run("show", null);
            check(!waiting.IsCompleted, "Default show can wait for the owner to finish without an input-gap deadline");
        }
        finally { finish.TrySetResult(true); await running; }
        check((bool)await waiting! && slot.CurrentCount == 1, "Default show dispatches after release and frees the slot");
    }

    // An action that waits for the client's answer to its prepare frame runs that wait outside the desktop slot.
    private static async Task PrepareWaitChecks(Action<bool, string> check, InputGapPolicy policy)
    {
        static Task Unexpected(int delay, CancellationToken token) => throw new Exception("Unexpected delay");
        {
            using var slot = new SemaphoreSlim(1, 1);
            var waiting = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var answer = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            var steps = new List<string>();
            var pointer = new DesktopExecutor(slot, () => 0, _ => 2000, Unexpected, async outside =>
            {
                steps.Add("resolve");
                await outside(() => { waiting.SetResult(true); return answer.Task; });
                check(slot.CurrentCount == 0, "A request holds the desktop slot again after its wait");
                steps.Add("input");
                return true;
            });
            var running = pointer.Run("click", policy);
            await waiting.Task;
            check(slot.CurrentCount == 1, "A request that waits for the client's answer gives up the desktop slot");
            var other = new DesktopExecutor(slot, () => 0, _ => 2000, Unexpected,
                () => { steps.Add("other"); return Task.FromResult<object>(true); });
            check((bool)await other.Run("click", policy) && !running.IsCompleted,
                "Another connection's request with a queue deadline runs while the first request waits");
            answer.SetResult(true);
            check((bool)await running && steps.SequenceEqual(["resolve", "other", "input"]) && slot.CurrentCount == 1,
                "The waiting request acts after the answer and frees the slot");
        }
        foreach (var quietAgain in new[] { false, true })
        {
            long now = 0;
            var active = false;
            var acted = false;
            var waits = new List<int>();
            using var slot = new SemaphoreSlim(1, 1);
            var executor = new DesktopExecutor(slot, () => now, _ => active ? 0 : 2000, (delay, _) =>
            {
                waits.Add(delay); now += delay;
                if (quietAgain) active = false;
                return Task.CompletedTask;
            }, async outside =>
            {
                await outside(() => { active = true; return Task.CompletedTask; });
                acted = true;
                return true;
            });
            try
            {
                await executor.Run("click", policy);
                check(quietAgain && acted && waits.SequenceEqual([policy.QuietForMs]), "A request acts once the user is quiet again after the wait");
            }
            catch (NativeFailure e)
            {
                check(!quietAgain && e.Code == "USER_ACTIVE" && !acted && waits.SequenceEqual([500, 500]),
                    "User input that starts during the wait and continues refuses the request before it acts");
            }
            check(slot.CurrentCount == 1, "A request that was admitted again or refused after its wait frees the slot");
        }
        {
            // Another request holds the slot from the wait through this request's queue deadline.
            var acted = false;
            using var slot = new SemaphoreSlim(1, 1);
            var executor = new DesktopExecutor(slot, () => Environment.TickCount64, _ => 2000, Unexpected, async outside =>
            {
                await outside(() => slot.WaitAsync());
                acted = true;
                return true;
            });
            try { await executor.Run("click", new(10, 20, InputEvents.All)); throw new Exception("Expected queue timeout"); }
            catch (NativeFailure e)
            {
                check(e.Code == "DESKTOP_QUEUE_TIMEOUT" && !acted && slot.CurrentCount == 0,
                    "A request that gets no turn after its wait does not act and leaves the other request's slot held");
            }
        }
        foreach (var during in new[] { true, false })
        {
            // The request is cancelled during the wait, or between the wait and the next turn.
            var acted = false;
            using var cancelled = new CancellationTokenSource();
            using var slot = new SemaphoreSlim(1, 1);
            var executor = new DesktopExecutor(slot, () => 0, _ => 2000, Unexpected, async outside =>
            {
                await outside(() =>
                {
                    cancelled.Cancel();
                    if (during) cancelled.Token.ThrowIfCancellationRequested();
                    return Task.CompletedTask;
                });
                acted = true;
                return true;
            });
            try { await executor.Run("click", policy, cancelled.Token); throw new Exception("Expected cancellation"); }
            catch (OperationCanceledException) { check(!acted && slot.CurrentCount == 1, "A request cancelled during or after its wait does not act and leaves the slot free"); }
        }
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
