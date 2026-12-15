// Held keys and buttons share one dispatch order across all connections to this desktop executor.
using System.Globalization;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed class HeldInputs(Action<Win32.Input> send)
{
    internal readonly record struct Target(string AppHandle, nint Window);
    private sealed record WindowHold(Func<bool> Gone, Action Clear, Action? Repeat);
    private sealed record Press(Guid Connection, Target Target, ushort? Control, string Name, bool Keyboard,
        Action Up, WindowHold? Window = null)
    {
        internal bool DiscardIfGone()
        {
            if (Window is null || !Window.Gone()) return false;
            Window.Clear();
            return true;
        }

        internal object Describe() => new
        {
            kind = Keyboard ? "key" : "mouse", key = Keyboard ? Name : null,
            button = Keyboard ? null : Name, appHandle = Target.AppHandle,
            windowId = Target.Window.ToString(CultureInfo.InvariantCulture), mode = Control.HasValue ? "system" : "window",
        };
    }

    private readonly object gate = new();
    private readonly List<Press> pressed = [];

    internal void RequireAvailable(ushort control)
    {
        lock (gate)
            if (pressed.Any(press => press.Control == control))
                throw new NativeFailure("INPUT_BUSY", "This key or button is already held; release it before a complete action uses it");
    }

    /// <summary>Refuses a down that <c>Down</c> would refuse because another connection, target or name holds the
    /// control, without recording anything. <c>Down</c> checks again under the lock that records the press.</summary>
    internal void RequireDownAvailable(Guid connection, Target target, ushort control, string name)
    {
        lock (gate) Holds(connection, target, control, name);
    }

    // Whether this target already holds the control under this name; any other holder refuses the down.
    private bool Holds(Guid connection, Target target, ushort control, string name)
    {
        var existing = pressed.Find(press => press.Control == control);
        if (existing is null) return false;
        if (existing.Connection == connection && existing.Target == target && existing.Name == name) return true;
        throw new NativeFailure("INPUT_BUSY", "This key or button is already held by another input target");
    }

    internal bool Down(Guid connection, Target target, ushort control, string name, Win32.Input down,
        Win32.Input up, CancellationToken cancellation)
    {
        lock (gate)
        {
            cancellation.ThrowIfCancellationRequested();
            if (Holds(connection, target, control, name)) return false;

            var press = new Press(connection, target, control, name, up.Type == 1, () => send(up));
            pressed.Add(press);
            try { send(down); }
            catch (NativeFailure error) when (error.Code == "INPUT_BLOCKED")
            {
                // SendInput accepted zero events, so there is no corresponding up to send.
                pressed.Remove(press);
                throw;
            }
            return true;
        }
    }

    private static bool Matches(Press press, Guid connection, string app, nint? window, string name, bool keyboard, bool system) =>
        press.Connection == connection && press.Target.AppHandle == app
        && press.Target.Window == window && press.Name == name && press.Keyboard == keyboard && press.Control.HasValue == system;

    // Only system holds reserve a desktop control. Window messages join the same release order after posting.
    internal void RecordWindow(Guid connection, Target target, string name, bool keyboard, Action up,
        Func<bool> gone, Action clear, Action? repeat = null)
    {
        lock (gate)
        {
            if (IsHeld(connection, target.AppHandle, target.Window, name, keyboard, system: false)) return;
            pressed.Add(new(connection, target, null, name, keyboard, up, new WindowHold(gone, clear, repeat)));
        }
    }

    internal Action? WindowKeyRepeat(Guid connection, Target target, string name)
    {
        lock (gate) return pressed.Find(press => Matches(press, connection, target.AppHandle, target.Window, name, true, false))?.Window?.Repeat;
    }

    internal bool IsHeld(Guid connection, string app, nint? window, string name, bool keyboard, bool system = true)
    {
        lock (gate) return pressed.Exists(press => Matches(press, connection, app, window, name, keyboard, system));
    }

    internal bool Up(Guid connection, string app, nint? window, string name, bool keyboard, bool system = true)
    {
        lock (gate)
        {
            var index = pressed.FindIndex(press => Matches(press, connection, app, window, name, keyboard, system));
            if (index < 0) throw new NativeFailure("INPUT_NOT_HELD", "This connection did not hold that input on the selected window");
            return ReleaseAt(index);
        }
    }

    internal object[] Get(Guid connection)
    {
        lock (gate)
        {
            pressed.RemoveAll(press => press.Connection == connection && press.DiscardIfGone());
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
                try { if (ReleaseAt(index, cleanup: true)) released.Add(press.Describe()); }
                catch (NativeFailure error) { failures.Add(error.Message); }
            }
            if (failures.Count != 0) throw new NativeFailure("INPUT_CLEANUP_FAILED", string.Join("; ", failures));
            return released.ToArray();
        }
    }

    private bool ReleaseAt(int index, bool cleanup = false)
    {
        var press = pressed[index];
        var sent = false;
        if (!press.DiscardIfGone())
        {
            try { press.Up(); sent = true; }
            catch (NativeFailure) when (press.Window is { } window && (cleanup || window.Gone()))
            {
                // Window cleanup is best effort. A vanished recipient cannot receive an explicit up either.
                window.Clear();
            }
        }
        pressed.RemoveAt(index);
        return sent;
    }
}
