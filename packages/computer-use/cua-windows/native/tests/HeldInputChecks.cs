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
        var target = new HeldInputs.Target("app", 72, 100);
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
        check(Key(a, 87, "w") && Key(a, 87, "w") && events.TakeLast(2).SequenceEqual(["87:down", "87:down"]),
            "A repeated key sends another down without duplicating the hold");
        refuses(() => Key(b, 87, "w"), "INPUT_BUSY");
        foreach (var other in new[] { new HeldInputs.Target("app", 73, 100), new HeldInputs.Target("other-app", 72, 100) })
            refuses(() => inputs.Down(a, other, 87, "w",
                new() { Type = 1, Data = new() { Keyboard = new() { Key = 87 } } },
                new() { Type = 1, Data = new() { Keyboard = new() { Key = 87, Flags = 2 } } }, default), "INPUT_BUSY");
        refuses(() => inputs.RequireAvailable(1), "INPUT_BUSY");
        // The check that a down makes before its prepare frame refuses the same holders and records nothing.
        var heldBefore = (inputs.Get(a).Length, events.Count);
        refuses(() => inputs.RequireKeyDownAvailable(b, target, 87, "w"), "INPUT_BUSY");
        refuses(() => inputs.RequireKeyDownAvailable(a, new HeldInputs.Target("app", 73, 100), 87, "w"), "INPUT_BUSY");
        refuses(() => inputs.RequirePointerAvailable(target, "left", true, a), "INPUT_BUSY");
        inputs.RequireKeyDownAvailable(a, target, 87, "w");
        inputs.RequireKeyDownAvailable(b, target, 68, "d");
        check((inputs.Get(a).Length, events.Count) == heldBefore && inputs.Get(b).Length == 0,
            "Checking whether a down is available records and sends nothing");
        {
            // A down that the ledger refuses while it resolves sends no prepare frame.
            var frames = 0;
            var prepare = new OperationPrepare(_ => { frames++; return Task.CompletedTask; });
            refuses(() => OperationPrepare.Execute(prepare, "call-1", 5000, () => TimeSpan.Zero, CancellationToken.None, wait => wait(),
                () => { inputs.RequireKeyDownAvailable(b, target, 87, "w"); return Task.FromResult(true); },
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
        var start = events.Count;
        Key(a, 65, "a");
        inputs.WindowDown(a, target, 66, "b", true, () => events.Add("window:b:down"),
            () => events.Add("window:b:up"), () => events.Add("window:b:repeat"), () => false, default);
        Key(a, 67, "c");
        inputs.WindowDown(a, target, 99, "b", true, () => throw new Exception("Duplicate window down"),
            () => throw new Exception("Duplicate window up"), null, () => false, default);
        described = JsonSerializer.SerializeToElement(inputs.Get(a), WireJson.Options);
        check(described.GetArrayLength() == 3 && described[1].GetProperty("mode").GetString() == "window"
            && described[1].GetProperty("key").GetString() == "b" && described[1].GetProperty("windowId").GetString() == "72",
            "Window key repeats preserve the original target and position in the reminder");
        refuses(() => Key(a, 66, "b"), "INVALID_ARGUMENT");
        check(inputs.Release(a, default).Length == 3 && events.Skip(start).SequenceEqual([
            "65:down", "window:b:down", "67:down", "window:b:repeat", "67:up", "window:b:up", "65:up"]),
            "Release interleaved system and window input in reverse dispatch order");

        var repeatStart = events.Count;
        Key(a, 220, "backslash");
        var repeat = inputs.ResolveKeyRepeat(a, target, "backslash", true, default);
        check(repeat is not null && repeat(), "Resolve a repeat by name before consulting a new keyboard layout");
        Key(a, 226, "backslash");
        inputs.Up(a, "app", 72, "backslash", true);
        check(inputs.Get(a).Length == 0 && events.Skip(repeatStart).SequenceEqual(["220:down", "220:down", "220:down", "220:up"]),
            "A layout change cannot change the repeat or leave a second hold");
        refuses(() => repeat!(), "INPUT_NOT_HELD");

        using (var interrupted = new CancellationTokenSource())
        {
            try
            {
                inputs.WindowDown(a, target, 1, "left", false, () =>
                {
                    interrupted.Cancel();
                    interrupted.Token.ThrowIfCancellationRequested();
                }, () => throw new Exception("Unposted down has no up"), null, () => false, interrupted.Token);
                throw new Exception("Expected cancellation before window dispatch");
            }
            catch (OperationCanceledException)
            {
                check(inputs.Release(a, default).Length == 0, "Cancellation before posting rolls back the window hold");
            }
        }

        var gone = false;
        var removed = 0;
        bool Discard()
        {
            if (!gone) return false;
            removed++;
            return true;
        }
        void HoldWindowKey() => inputs.WindowDown(a, target, 66, "b", true, () => { },
            () => throw new Exception("Do not post to a destroyed recipient"), () => { }, Discard, default);
        HoldWindowKey();
        gone = true;
        check(!inputs.Up(a, "app", 72, "b", true) && removed == 1 && inputs.Get(a).Length == 0,
            "An explicit up drops the destroyed recipient without claiming a dispatch");
        gone = false;
        HoldWindowKey();
        Key(a, 65, "a");
        gone = true;
        check(inputs.Get(a).Length == 1 && removed == 2 && inputs.Release(a, default).Length == 1 && events.Last() == "65:up",
            "Pruning a destroyed window leaves system input for release");
        gone = false;
        inputs.WindowDown(a, target, 1, "left", false, () => { }, () =>
        {
            gone = true;
            throw new NativeFailure("WINDOW_CHANGED", "Recipient exited during post");
        }, null, Discard, default);
        check(inputs.Release(a, default).Length == 0 && removed == 3 && inputs.Get(a).Length == 0,
            "A window destroyed during release leaves no hold or false release notice");

        var windowBlocked = false;
        bool WindowButton(Guid connection, HeldInputs.Target window) =>
            inputs.WindowDown(connection, window, 1, "left", false, () => events.Add("window:left:down"), () =>
            {
                if (windowBlocked) throw new NativeFailure("INPUT_BLOCKED", "PostMessage failed");
                events.Add("window:left:up");
            }, null, () => false, default);
        bool SystemButton() => inputs.Down(a, target, 1, "left",
            new() { Data = new() { Mouse = new() { Flags = 2 } } },
            new() { Data = new() { Mouse = new() { Flags = 4 } } }, default);
        var otherWindow = new HeldInputs.Target("app", 73, 100);
        var otherProcess = new HeldInputs.Target("peer", 74, 101);
        check(WindowButton(a, target), "Hold a window button");
        refuses(() => WindowButton(a, target), "INPUT_BUSY");
        refuses(() => WindowButton(b, otherWindow), "INPUT_BUSY");
        refuses(() => SystemButton(), "INPUT_BUSY");
        refuses(() => inputs.RequirePointerAvailable(otherProcess, "right", true, b), "INPUT_BUSY");
        inputs.RequirePointerAvailable(otherProcess, "left", false, b);
        inputs.RequirePointerAvailable(target, "right", false);
        check(!inputs.UsesSystem(a, "app", 72, "left", false), "Refused downs preserve the window release");
        inputs.Up(a, "app", 72, "left", false);

        check(SystemButton(), "Hold a system button");
        refuses(() => SystemButton(), "INPUT_BUSY");
        refuses(() => WindowButton(a, target), "INPUT_BUSY");
        refuses(() => WindowButton(b, otherProcess), "INPUT_BUSY");
        refuses(() => inputs.RequirePointerAvailable(target, "right", true), "INPUT_BUSY");
        refuses(() => inputs.RequirePointerAvailable(otherWindow, "right", true, a), "INPUT_BUSY");
        inputs.RequirePointerAvailable(target, "right", true, a);
        inputs.RequireSystemPointer(a, target);
        refuses(() => inputs.RequireSystemPointer(b, otherWindow), "INPUT_BUSY");
        check(inputs.UsesSystem(a, "app", 72, "left", false), "Refused downs preserve the system release");
        inputs.Release(a, default);

        Key(b, 65, "a");
        WindowButton(b, otherWindow);
        refuses(() => SystemButton(), "INPUT_BUSY");
        Key(b, 67, "c");
        windowBlocked = true;
        refuses(() => inputs.Release(b, default), "INPUT_CLEANUP_FAILED");
        check(events.TakeLast(2).SequenceEqual(["67:up", "65:up"]) && inputs.Get(b).Length == 1,
            "A failed window up leaves only that button held and does not skip the earlier system key");
        windowBlocked = false;
        inputs.Release(b, default);
        check(events.Last() == "window:left:up", "A later release uses the original window");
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
            WindowButton(a, target);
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
