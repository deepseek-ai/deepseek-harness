// One dispatch order covers system input and window messages from all connections to the desktop executor.
using System.Globalization;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed class HeldInputs(Action<Win32.Input> send)
{
    internal readonly record struct Target(string AppHandle, nint Window, uint ProcessId);
    private sealed record Press(Guid Connection, Target Target, ushort Control, string Name, bool Keyboard,
        Action Release, Action? Repeat, Func<bool>? DiscardIfGone)
    {
        internal bool System => DiscardIfGone is null;

        internal object Describe() => new
        {
            kind = Keyboard ? "key" : "mouse", key = Keyboard ? Name : null,
            button = Keyboard ? null : Name, appHandle = Target.AppHandle,
            windowId = Target.Window.ToString(CultureInfo.InvariantCulture), mode = System ? "system" : "window",
        };
    }

    private readonly object gate = new();
    private readonly List<Press> pressed = [];

    internal void RequireAvailable(ushort control)
    {
        lock (gate)
            if (pressed.Any(press => press.System && press.Control == control))
                throw new NativeFailure("INPUT_BUSY", "This key or button is already held; release it before a complete action uses it");
    }

    // A click or drag has no owner here because it sends its own up. Only explicit system downs
    // from the same connection and window can hold different system buttons together.
    internal void RequirePointerAvailable(Target target, string button, bool system, Guid? connection = null)
    {
        lock (gate)
        {
            PruneWindowHolds();
            CheckPointer(target, button, system, connection);
        }
    }

    private void CheckPointer(Target target, string button, bool system, Guid? connection)
    {
        foreach (var press in pressed)
        {
            if (press.Keyboard) continue;
            var conflict = press.System
                ? !system || press.Connection != connection || press.Target != target || press.Name == button
                : system || (press.Name == button && press.Target.ProcessId == target.ProcessId);
            if (conflict)
                throw new NativeFailure("INPUT_BUSY", "A mouse button is held; release it before dispatching a conflicting gesture");
        }
    }

    internal void RequireSystemPointer(Guid connection, Target target)
    {
        lock (gate)
            if (pressed.Any(press => press.System && !press.Keyboard
                && (press.Connection != connection || press.Target != target)))
                throw new NativeFailure("INPUT_BUSY", "Another target is holding a system mouse button");
    }

    internal void RequireKeyDownAvailable(Guid connection, Target target, ushort control, string name, bool system = true)
    {
        lock (gate) FindKey(connection, target, control, name, system);
    }

    // A layout change can assign the same name a different virtual key. Repeats use the original event.
    internal Func<bool>? ResolveKeyRepeat(Guid connection, Target target, string name, bool system,
        CancellationToken cancellation)
    {
        lock (gate)
        {
            var existing = FindKey(connection, target, null, name, system);
            if (existing is null) return null;
            return () =>
            {
                lock (gate)
                {
                    cancellation.ThrowIfCancellationRequested();
                    if (!pressed.Exists(press => ReferenceEquals(press, existing)))
                        throw new NativeFailure("INPUT_NOT_HELD", "The original key was released before the repeat");
                    existing.Repeat!();
                    return true;
                }
            };
        }
    }

    private Press? FindKey(Guid connection, Target target, ushort? control, string name, bool system)
    {
        PruneWindowHolds();
        var existing = pressed.Find(press => press.Keyboard && press.Connection == connection
            && press.Target == target && press.Name == name);
        if (existing is null)
        {
            if (control.HasValue && pressed.Exists(press => press.Keyboard && press.Control == control.Value
                && (press.Target.ProcessId == target.ProcessId || system && press.System)))
                throw new NativeFailure("INPUT_BUSY", "This key is already held by another input target");
            return null;
        }
        if (existing.System != system)
            throw new NativeFailure("INVALID_ARGUMENT", "Match useSystemInput to the held key");
        if (name is "ctrl" or "shift" or "alt" or "win")
            throw new NativeFailure("INVALID_ARGUMENT", $"Modifier '{name}' is already held. Send 'up' to release it.");
        return existing;
    }

    internal bool Down(Guid connection, Target target, ushort control, string name, Win32.Input down,
        Win32.Input up, CancellationToken cancellation)
    {
        var keyboard = up.Type == 1;
        return Dispatch(new(connection, target, control, name, keyboard, () => send(up),
            keyboard ? () => send(down) : null, null), () => send(down), cancellation);
    }

    // Window releases run on the desktop STA and retain only the original recipient and its input state.
    internal bool WindowDown(Guid connection, Target target, ushort control, string name, bool keyboard,
        Action down, Action up, Action? repeat, Func<bool> discardIfGone, CancellationToken cancellation) =>
        Dispatch(new(connection, target, control, name, keyboard, up, repeat, discardIfGone), down, cancellation);

    private bool Dispatch(Press press, Action down, CancellationToken cancellation)
    {
        lock (gate)
        {
            cancellation.ThrowIfCancellationRequested();
            if (!press.Keyboard) CheckPointer(press.Target, press.Name, press.System, press.Connection);
            else if (FindKey(press.Connection, press.Target, press.Control, press.Name, press.System) is { } existing)
            {
                existing.Repeat!();
                return true;
            }
            pressed.Add(press);
            try { down(); }
            catch (Exception error) when (error is NativeFailure or OperationCanceledException)
            {
                // Single-event posts can refuse or observe cancellation only before accepting the down.
                pressed.Remove(press);
                throw;
            }
            return true;
        }
    }

    private int FindPress(Guid connection, string app, nint? window, string name, bool keyboard) =>
        pressed.FindIndex(press => press.Connection == connection && press.Target.AppHandle == app
            && press.Target.Window == window && press.Name == name && press.Keyboard == keyboard);

    private int RequirePress(Guid connection, string app, nint? window, string name, bool keyboard)
    {
        var index = FindPress(connection, app, window, name, keyboard);
        if (index < 0) throw new NativeFailure("INPUT_NOT_HELD", "This connection did not hold that input on the selected window");
        return index;
    }

    internal bool UsesSystem(Guid connection, string app, nint? window, string name, bool keyboard)
    {
        lock (gate) return pressed[RequirePress(connection, app, window, name, keyboard)].System;
    }

    internal bool Up(Guid connection, string app, nint? window, string name, bool keyboard)
    {
        lock (gate) return ReleaseAt(RequirePress(connection, app, window, name, keyboard));
    }

    private void PruneWindowHolds() => pressed.RemoveAll(press => press.DiscardIfGone?.Invoke() == true);

    internal object[] Get(Guid connection)
    {
        lock (gate)
        {
            PruneWindowHolds();
            return pressed.Where(press => press.Connection == connection).Select(press => press.Describe()).ToArray();
        }
    }

    internal async Task ReleaseOnDisconnect(Guid connection, SemaphoreSlim desktopQueue, int graceMs,
        Func<Action, CancellationToken, Task> onDesktop)
    {
        lock (gate)
            if (!pressed.Exists(press => press.Connection == connection)) return;

        using var deadline = new CancellationTokenSource(graceMs);
        try
        {
            await desktopQueue.WaitAsync(deadline.Token);
            try { await onDesktop(() => Release(connection, deadline.Token), deadline.Token); }
            finally { desktopQueue.Release(); }
        }
        catch (Exception error)
        {
            _ = error; // The disconnected owner cannot retry or receive a cleanup result.
            lock (gate) pressed.RemoveAll(press => press.Connection == connection);
        }
    }

    internal object[] Release(Guid connection, CancellationToken cancellation)
    {
        lock (gate)
        {
            var released = new List<object>();
            var failures = new List<string>();
            for (var index = pressed.Count - 1; index >= 0; index--)
            {
                var press = pressed[index];
                if (press.Connection != connection) continue;
                cancellation.ThrowIfCancellationRequested();
                try { if (ReleaseAt(index)) released.Add(press.Describe()); }
                catch (NativeFailure error) { failures.Add(error.Message); }
            }
            if (failures.Count != 0) throw new NativeFailure("INPUT_CLEANUP_FAILED", string.Join("; ", failures));
            return released.ToArray();
        }
    }

    private bool ReleaseAt(int index)
    {
        var press = pressed[index];
        var sent = false;
        if (press.DiscardIfGone?.Invoke() != true)
        {
            try { press.Release(); sent = true; }
            catch (NativeFailure)
            {
                // The recipient can disappear between validation and the post.
                if (press.DiscardIfGone?.Invoke() != true) throw;
            }
        }
        pressed.RemoveAt(index);
        return sent;
    }
}
