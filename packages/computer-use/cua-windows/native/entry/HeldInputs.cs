// One dispatch order covers system input and window messages from all connections to the desktop executor.
using System.Globalization;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed class HeldInputs(Action<Win32.Input> send)
{
    internal readonly record struct Target(string AppHandle, nint Window);
    private sealed record Press(Guid Connection, Target Target, ushort Control, string Name, bool Keyboard,
        bool System, Action Release, Action? Repeat)
    {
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

    // A complete gesture posts its own up. It cannot borrow an explicit press on the same recipient.
    internal void RequireGesture(nint window, string button, bool system)
    {
        lock (gate)
            if (pressed.Any(press => !press.Keyboard && (system && press.System
                || press.Target.Window == window && press.Name == button)))
                throw new NativeFailure("INPUT_BUSY", "Release the held mouse button before clicking or dragging");
    }

    internal void RequireSystemPointer(Guid connection, Target target)
    {
        lock (gate)
            if (pressed.Any(press => press.System && !press.Keyboard
                && (press.Connection != connection || press.Target != target)))
                throw new NativeFailure("INPUT_BUSY", "Another target is holding a system mouse button");
    }

    internal void RequireDownAvailable(Guid connection, Target target, ushort control, string name, bool system = true)
    {
        lock (gate) FindDown(connection, target, control, name, system);
    }

    // Window messages to distinct windows are independent. System input shares one physical control.
    private Press? FindDown(Guid connection, Target target, ushort control, string name, bool system)
    {
        var existing = pressed.Find(press => press.Control == control
            && (press.Target.Window == target.Window || system && press.System));
        if (existing is null) return null;
        if (existing.Connection != connection || existing.Target != target || existing.Name != name)
            throw new NativeFailure("INPUT_BUSY", "This key or button is already held by another input target");
        if (existing.Keyboard && existing.System != system)
            throw new NativeFailure("INVALID_ARGUMENT", "Match useSystemInput to the held key");
        if (existing.Keyboard && name is "ctrl" or "shift" or "alt" or "win")
            throw new NativeFailure("INVALID_ARGUMENT", $"Modifier '{name}' is already held. Send 'up' to release it.");
        return existing;
    }

    internal bool Down(Guid connection, Target target, ushort control, string name, Win32.Input down,
        Win32.Input up, CancellationToken cancellation)
    {
        var keyboard = up.Type == 1;
        return Dispatch(new(connection, target, control, name, keyboard, true, () => send(up),
            keyboard ? () => send(down) : null), () => send(down), cancellation);
    }

    // Window releases run on the desktop STA and retain only the original recipient and its input state.
    internal bool WindowDown(Guid connection, Target target, ushort control, string name, bool keyboard,
        Action down, Action up, Action? repeat, CancellationToken cancellation) =>
        Dispatch(new(connection, target, control, name, keyboard, false, up, repeat), down, cancellation);

    private bool Dispatch(Press press, Action down, CancellationToken cancellation)
    {
        lock (gate)
        {
            cancellation.ThrowIfCancellationRequested();
            var existing = FindDown(press.Connection, press.Target, press.Control, press.Name, press.System);
            if (existing is not null)
            {
                if (existing.Repeat is null) return false;
                existing.Repeat();
                return true;
            }
            pressed.Add(press);
            try { down(); }
            catch (NativeFailure)
            {
                // A single down reports a native failure only before Windows accepts the event.
                pressed.Remove(press);
                throw;
            }
            return true;
        }
    }

    private int FindPress(Guid connection, string app, nint? window, string name, bool keyboard) =>
        pressed.FindIndex(press => press.Connection == connection && press.Target.AppHandle == app
            && press.Target.Window == window && press.Name == name && press.Keyboard == keyboard);

    internal bool IsHeld(Guid connection, string app, nint? window, string name, bool keyboard)
    {
        lock (gate) return FindPress(connection, app, window, name, keyboard) >= 0;
    }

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

    internal void Up(Guid connection, string app, nint? window, string name, bool keyboard)
    {
        lock (gate) ReleaseAt(RequirePress(connection, app, window, name, keyboard));
    }

    internal object[] Get(Guid connection)
    {
        lock (gate)
            return pressed.Where(press => press.Connection == connection).Select(press => press.Describe()).ToArray();
    }

    internal async Task<bool> ReleaseOnDisconnect(Guid connection, SemaphoreSlim desktopQueue, int graceMs,
        Func<Action, CancellationToken, Task> onDesktop)
    {
        lock (gate)
            if (!pressed.Exists(press => press.Connection == connection)) return true;

        using var deadline = new CancellationTokenSource(graceMs);
        try
        {
            await desktopQueue.WaitAsync(deadline.Token);
            try { await onDesktop(() => Release(connection, deadline.Token), deadline.Token); }
            finally { desktopQueue.Release(); }
            return true;
        }
        catch (Exception error)
        {
            _ = error; // Keep the desktop available to peers, but withhold the close acknowledgement.
            lock (gate) pressed.RemoveAll(press => press.Connection == connection);
            return false;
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
                try { ReleaseAt(index); released.Add(press.Describe()); }
                catch (NativeFailure error) { failures.Add(error.Message); }
            }
            if (failures.Count != 0) throw new NativeFailure("INPUT_CLEANUP_FAILED", string.Join("; ", failures));
            return released.ToArray();
        }
    }

    private void ReleaseAt(int index)
    {
        pressed[index].Release();
        pressed.RemoveAt(index);
    }
}
