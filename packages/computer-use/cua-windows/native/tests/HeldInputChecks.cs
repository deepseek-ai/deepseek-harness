// The receiver records accepted dispatches and can refuse an individual down or up.
using System.Text.Json;
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;

internal static class HeldInputChecks
{
    internal static void Run(Action<bool, string> check, Action<Action, string> refuses)
    {
        static Task OnDesktop(Action action, CancellationToken cancellation)
        {
            cancellation.ThrowIfCancellationRequested();
            action();
            return Task.CompletedTask;
        }

        var a = Guid.NewGuid();
        var b = Guid.NewGuid();
        var target = new HeldInputs.Target("app", 72);
        var events = new List<string>();
        var blocked = false;
        void Receive(Win32.Input input)
        {
            if (blocked) throw new NativeFailure("INPUT_BLOCKED", "SendInput returned zero");
            var isKey = input.Type == 1;
            var control = isKey ? input.Data.Keyboard.Key : (ushort)1;
            var up = isKey ? (input.Data.Keyboard.Flags & 2) != 0 : input.Data.Mouse.Flags == 4;
            events.Add($"{control}:{(up ? "up" : "down")}");
        }
        foreach (var disconnect in new[] { false, true })
        {
            long time = 0;
            var history = new WindowActivity(() => time);
            history.Connect(a, 0, null, simulateUserInput: true);
            history.Connect(b, 30_000, null);
            var cleanup = new HeldInputs(_ => { }, (actor, held, keyboard) => history.Posted(actor, held.Window, 9, keyboard));
            using var slot = new SemaphoreSlim(1, 1);
            try
            {
                foreach (var keyboard in new[] { false, true })
                {
                    history.Dispatch(b, "editor", 72, 9);
                    var input = new Win32.Input { Type = keyboard ? 1u : 0u };
                    cleanup.Down(a, target, 1, "test", input, input, default);
                    time += 5000;
                    if (disconnect) cleanup.ReleaseOnDisconnect(a, slot, 1000, OnDesktop).GetAwaiter().GetResult();
                    else cleanup.Release(a, default);
                    check(history.IdleTime(b, InputEvents.All, null) == 0 && (history.IdleTime(b, InputEvents.Keyboard, null) == 0) == keyboard,
                        "A cleanup release refreshes the corresponding input gap");
                    check(history.Take(b).Single().Source == "external-input", "A simulated cleanup release reaches the watched window");
                }
            }
            finally { history.Disconnect(a); history.Disconnect(b); }
        }

        var inputs = new HeldInputs(Receive);

        bool Key(Guid connection, ushort key, string name, CancellationToken cancellation = default)
            => inputs.Down(connection, target, key, name,
                new() { Type = 1, Data = new() { Keyboard = new() { Key = key } } },
                new() { Type = 1, Data = new() { Keyboard = new() { Key = key, Flags = 2 } } },
                cancellation);

        refuses(() => inputs.Up(a, "app", 72, "shift", true), "INPUT_NOT_HELD");
        check(events.Count == 0, "No up is sent for a key the helper never pressed");
        blocked = true;
        refuses(() => Key(a, 16, "shift"), "INPUT_BLOCKED");
        check(inputs.Get(a).Length == 0, "A refused down does not cause an up");
        blocked = false;
        check(Key(a, 16, "shift"), "Record the accepted keyboard down");
        check(inputs.Down(a, target, 1, "left",
            new() { Data = new() { Mouse = new() { Flags = 2 } } },
            new() { Data = new() { Mouse = new() { Flags = 4 } } }, default), "Record the accepted mouse down");
        inputs.RequireMotionRoute(a, "app", 72, true);
        refuses(() => inputs.RequireMotionRoute(a, "app", 72, false), "INPUT_BUSY");
        var local = new HeldInputs(_ => { });
        local.RecordWindowEvent(a, new("app", 72, 71), 1, "left", false, true, () => true);
        local.RequireMotionRoute(a, "app", 72, false);
        refuses(() => local.RequireMotionRoute(a, "app", 72, true), "INPUT_BUSY");
        local.Release(a, default);
        local.RequireMotionRoute(a, "app", 72, true);
        check(Key(a, 87, "w") && !Key(a, 87, "w"), "A repeated key does not duplicate a hold");
        refuses(() => Key(b, 87, "w"), "INPUT_BUSY");
        foreach (var other in new[] { new HeldInputs.Target("app", 73), new HeldInputs.Target("other-app", 72) })
            refuses(() => inputs.Down(a, other, 87, "w",
                new() { Type = 1, Data = new() { Keyboard = new() { Key = 87 } } },
                new() { Type = 1, Data = new() { Keyboard = new() { Key = 87, Flags = 2 } } }, default), "INPUT_BUSY");
        refuses(() => inputs.RequireAvailable(1), "INPUT_BUSY");
        // The check that a down makes before its prepare frame refuses the same holders and records nothing.
        var heldBefore = (inputs.Get(a).Length, events.Count);
        refuses(() => inputs.RequireDownAvailable(b, target, 87, "w"), "INPUT_BUSY");
        refuses(() => inputs.RequireDownAvailable(a, new HeldInputs.Target("app", 73), 87, "w"), "INPUT_BUSY");
        refuses(() => inputs.RequireDownAvailable(a, target, 1, "right"), "INPUT_BUSY");
        inputs.RequireDownAvailable(a, target, 87, "w");
        inputs.RequireDownAvailable(b, target, 68, "d");
        check((inputs.Get(a).Length, events.Count) == heldBefore && inputs.Get(b).Length == 0,
            "Checking whether a down is available records and sends nothing");
        {
            // A down that the ledger refuses while it resolves sends no prepare frame.
            var frames = 0;
            var prepare = new OperationPrepare(_ => { frames++; return Task.CompletedTask; });
            refuses(() => OperationPrepare.Execute(prepare, "call-1", 5000, () => TimeSpan.Zero, CancellationToken.None, wait => wait(),
                () => { inputs.RequireDownAvailable(b, target, 87, "w"); return Task.FromResult(true); },
                _ => null, _ => { }, _ => Task.FromResult(true)).GetAwaiter().GetResult(), "INPUT_BUSY");
            check(frames == 0, "A down that another connection holds is refused before its prepare frame");
        }
        {
            // Another connection presses the left button while a left click waits for the client's answer.
            var buttons = new HeldInputs(_ => { });
            var performed = false;
            OperationPrepare? prepare = null;
            prepare = new(_ =>
            {
                buttons.Down(a, target, 1, "left",
                    new() { Data = new() { Mouse = new() { Flags = 2 } } },
                    new() { Data = new() { Mouse = new() { Flags = 4 } } }, default);
                prepare!.Dispatch();
                return Task.CompletedTask;
            });
            refuses(() => OperationPrepare.Execute(prepare, "call-1", 5000, () => TimeSpan.Zero, CancellationToken.None, wait => wait(),
                () => { buttons.RequireAvailable(1); return Task.FromResult(true); },
                _ => new PointerTarget(72, 10, 10, new PointerGesture.Click(1, 0)), _ => { },
                _ => { performed = true; return Task.FromResult(true); }).GetAwaiter().GetResult(), "INPUT_BUSY");
            check(!performed, "A button that another connection presses during the wait refuses the click before input is posted");
        }
        refuses(() => inputs.Up(b, "app", 72, "w", true), "INPUT_NOT_HELD");
        refuses(() => inputs.Up(a, "app", 73, "w", true), "INPUT_NOT_HELD");
        refuses(() => inputs.Up(a, "other-app", 72, "w", true), "INPUT_NOT_HELD");
        check(inputs.Release(b, default).Length == 0, "Another connection releases nothing");
        check(inputs.Get(b).Length == 0 && inputs.Get(a).Length == 3, "State query is connection-scoped");
        var described = JsonSerializer.SerializeToElement(inputs.Get(a), WireJson.Options);
        check(described[0].GetProperty("windowId").GetString() == "72" && described[0].GetProperty("mode").GetString() == "system",
            "Keyboard reminders identify the window and actual desktop mode");
        inputs.Up(a, "app", 72, "shift", true);
        check(Key(a, 16, "shift"), "Explicit up and repress update the dispatch order");
        check(inputs.Release(a, default).Length == 3
            && events.TakeLast(3).SequenceEqual(["16:up", "87:up", "1:up"]), "Release in mixed reverse order, including repress");
        check(inputs.Release(a, default).Length == 0, "Duplicate connection cleanup sends no up");

        var child = target with { Recipient = 11 };
        bool Post(string message, bool posted = true) { events.Add(message); return posted; }
        Key(a, 65, "a");
        inputs.RecordWindowEvent(a, child, 66, "b", keyboard: true, down: true, () => Post("window:b:up"));
        Key(a, 67, "c");
        described = JsonSerializer.SerializeToElement(inputs.Get(a), WireJson.Options);
        check(described.GetArrayLength() == 3 && described[1].GetProperty("mode").GetString() == "window"
            && described[1].GetProperty("key").GetString() == "b", "The reminder includes the window key between A and C");
        var start = events.Count;
        inputs.Release(a, default);
        check(events.Skip(start).SequenceEqual(["67:up", "window:b:up", "65:up"]) && inputs.Get(a).Length == 0,
            "Dispatch the releases in reverse order across system and window input");

        inputs.RecordWindowEvent(a, child, 1, "left", keyboard: false, down: true, () => throw new Exception("Duplicate mouse up"));
        inputs.RecordWindowEvent(a, child, 1, "left", keyboard: false, down: false, () => false);
        Key(a, 65, "a");
        inputs.RecordWindowEvent(a, child, 2, "right", keyboard: false, down: true, () => Post("window:right:up"));
        inputs.RecordWindowEvent(a, child, 66, "b", keyboard: true, down: true, () => throw new NativeFailure("WINDOW_CHANGED", "Window closed"));
        start = events.Count;
        inputs.Release(a, default);
        check(inputs.Get(a).Length == 0 && events.Skip(start).SequenceEqual(["window:right:up", "65:up"]),
            "A lost key recipient does not block cleanup or repeat an explicit mouse up");

        inputs.RecordWindowEvent(a, target, 66, "b", keyboard: true, down: true, () => true);
        check(inputs.Get(a).Length == 0, "A rejected key down has no recipient and creates no hold");
        Key(a, 65, "a");
        inputs.RecordWindowEvent(a, child, 66, "b", keyboard: true, down: true, () => Post("11:b:up", false));
        var next = target with { Recipient = 22 };
        for (var i = 0; i < 2; i++)
            inputs.RecordWindowEvent(a, next, 66, "b", keyboard: true, down: true, () => Post("22:b:up"));
        start = events.Count;
        check(inputs.Release(a, default).Length == 2 && inputs.Get(a).Length == 0
            && events.Skip(start).SequenceEqual(["22:b:up", "11:b:up", "65:up"]),
            "Release once per recipient, omit rejected posts and continue with the earlier system key");

        Key(a, 87, "w");
        Key(b, 68, "d");
        var beforeRelease = events.Count;
        inputs.Up(a, "app", 72, "w", true);
        check(inputs.Get(b).Length == 1 && events.Skip(beforeRelease).SequenceEqual(["87:up"]),
            "One connection can release W while another holds D");
        inputs.Up(b, "app", 72, "d", true);
        using (var cancelled = new CancellationTokenSource())
        {
            cancelled.Cancel();
            try { Key(a, 87, "w", cancelled.Token); throw new Exception("Expected cancelled down"); }
            catch (OperationCanceledException) { check(inputs.Get(a).Length == 0, "Cancelled down never dispatches"); }
        }
        Key(a, 87, "w");
        blocked = true;
        refuses(() => inputs.Release(a, default), "INPUT_CLEANUP_FAILED");
        check(inputs.Get(a).Length == 1, "A refused release stays recorded for disconnect fallback");
        blocked = false;
        // Another source releases W and presses D at the same receiver.
        Receive(new() { Type = 1, Data = new() { Keyboard = new() { Key = 87, Flags = 2 } } });
        Receive(new() { Type = 1, Data = new() { Keyboard = new() { Key = 68 } } });
        described = JsonSerializer.SerializeToElement(inputs.Get(a), WireJson.Options);
        check(described.GetArrayLength() == 1 && described[0].GetProperty("key").GetString() == "w",
            "The reminder still reports only the helper's W down");
        var count = events.Count;
        using var desktopQueue = new SemaphoreSlim(1, 1);
        inputs.ReleaseOnDisconnect(a, desktopQueue, 1000, OnDesktop).GetAwaiter().GetResult();
        check(inputs.Get(a).Length == 0 && events.Skip(count).SequenceEqual(["87:up"]),
            "Disconnect retries the helper's W release and leaves D alone");

        Key(b, 68, "d");
        foreach (var occupied in new[] { false, true })
        {
            Key(a, 87, "w");
            if (occupied) desktopQueue.Wait();
            blocked = !occupied;
            inputs.ReleaseOnDisconnect(a, desktopQueue, occupied ? 0 : 1000, OnDesktop).GetAwaiter().GetResult();
            blocked = false;
            check(inputs.Get(a).Length == 0 && inputs.Get(b).Length == 1,
                "Refused or expired disconnect cleanup drops only the disconnected owner's records");
            if (occupied) desktopQueue.Release();
        }
        check(Key(b, 87, "w"), "The remaining connection can use W after disconnect cleanup fails");
        inputs.Release(b, default);
    }
}
