// Window state trusts a valid HWND after its initial application association.
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using DeepSeek.Cua.Protocol;
using Forms = System.Windows.Forms;

namespace DeepSeek.Cua.Windows;

internal readonly record struct Bounds(double X, double Y, double Width, double Height);
internal readonly record struct WindowGeometry(Win32.Rect Pixels, uint Dpi)
{
    internal Bounds Bounds => new(Pixels.Left, Pixels.Top, Pixels.Width, Pixels.Height);
}

internal readonly record struct WindowMouseCapture(nint Recipient, uint Buttons);
internal readonly record struct WindowMouseDown(nint Recipient, string Button, Win32.Point Position, long Time);

internal sealed class WindowState(ResolvedWindow window)
{
    internal nint Id => Handle;
    internal nint Handle { get; } = window.Handle;
    internal uint ProcessId { get; } = window.ProcessId;
    private readonly Lazy<uint?> integrityLevel = new(() => ProcessIntegrity.ReadProcess(window.ProcessId));
    internal bool IsCurrent => Win32.GetWindowThreadProcessId(Handle, out var processId) != 0 && processId == ProcessId;

    internal void RequireControl()
    {
        if (integrityLevel.Value is not { } level)
            throw new NativeFailure("PERMISSION_DENIED", "The window owner's process integrity level could not be determined; only screenshots are allowed");
        var helperLevel = ProcessIntegrity.Read(Win32.GetCurrentProcess())
            ?? throw new NativeFailure("PERMISSION_DENIED", "The CUA helper's process integrity level is unavailable; only screenshots are allowed");
        if (level > helperLevel)
            throw new NativeFailure("PERMISSION_DENIED", "The window belongs to a process with higher privileges than the CUA helper; only screenshots are allowed");
    }

    internal HashSet<Forms.Keys> PressedKeys { get; } = [];
    internal Win32.Point? MousePosition { get; set; }
    internal WindowMouseCapture? MouseCapture { get; set; }
    internal WindowMouseDown? LastMouseDown { get; set; }
    private WindowGeometry? observation;

    internal void RequireCurrent(AppState app, RequestContext context)
    {
        context.Check();
        if (!IsCurrent)
            throw Remove(app, "The selected window is no longer available; read fresh application state");
    }

    // A stale window and its snapshots must not remain selectable after a direct operation detects the change.
    private NativeFailure Remove(AppState app, string message)
    {
        if (app.Windows.TryGetValue(Handle, out var current) && ReferenceEquals(current, this))
        {
            app.Windows.Remove(Handle);
            app.Snapshots.Remove(Handle);
        }
        return new NativeFailure("WINDOW_CHANGED", message);
    }

    internal WindowGeometry Geometry(AppState app, RequestContext context)
    {
        context.Check();
        RequireCurrent(app, context);
        return TryGeometry(out var geometry)
            ? geometry
            : throw new NativeFailure("WINDOW_CHANGED", "The selected window geometry is unavailable; read fresh application state");
    }

    internal bool TryGeometry(out WindowGeometry geometry)
    {
        geometry = default;
        if (Win32.DwmGetWindowAttribute(Handle, 9, out Win32.Rect rectangle, Marshal.SizeOf<Win32.Rect>()) != 0
            && !Win32.GetWindowRect(Handle, out rectangle)) return false;
        var dpi = Win32.GetDpiForWindow(Handle);
        if (dpi == 0 || rectangle.Width <= 0 || rectangle.Height <= 0) return false;
        geometry = new(rectangle, dpi);
        return true;
    }

    internal void Observe(WindowGeometry value) => observation = value;
    internal void InvalidateObservation() => observation = null;

    internal WindowGeometry RequireObservation(AppState app, RequestContext context)
    {
        var current = Geometry(app, context);
        if (observation is not { } previous) throw new NativeFailure("OBSERVATION_REQUIRED", "Read AX state or capture this window before using coordinates");
        if (current.Pixels.Width != previous.Pixels.Width || current.Pixels.Height != previous.Pixels.Height || current.Dpi != previous.Dpi)
            throw new NativeFailure("WINDOW_CHANGED", "The window size or display scale changed; read fresh state before input");
        return current;
    }

    internal static Win32.Point Point(WindowGeometry geometry, double x, double y)
    {
        if (!double.IsFinite(x) || !double.IsFinite(y) || x < 0 || y < 0 || x >= geometry.Bounds.Width || y >= geometry.Bounds.Height)
            throw new NativeFailure("INVALID_ARGUMENT", "Coordinates must be inside the observed window");
        return new()
        {
            X = geometry.Pixels.Left + Math.Min(geometry.Pixels.Width - 1, (int)Math.Round(x)),
            Y = geometry.Pixels.Top + Math.Min(geometry.Pixels.Height - 1, (int)Math.Round(y)),
        };
    }

    internal object Describe(AppState app, RequestContext context)
    {
        RequireCurrent(app, context);
        // A minimized or cloaked window may lack usable capture geometry; keep listing its association.
        var bounds = TryGeometry(out var geometry) ? geometry.Bounds : observation?.Bounds ?? new Bounds(0, 0, 0, 0);
        var length = Win32.GetWindowTextLength(Handle);
        if (length > context.Config.MaxResponseBytes) throw new NativeFailure("NATIVE_RESPONSE_LIMIT", "The window title exceeds the response limit");
        var title = new StringBuilder(length + 1);
        Win32.GetWindowText(Handle, title, title.Capacity);
        return new
        {
            windowId = Id.ToString(CultureInfo.InvariantCulture), appName = app.Name,
            title = title.ToString(), bounds, isOnScreen = IsOnScreen(Handle), onCurrentSpace = (bool?)null,
        };
    }

    internal static bool IsOnScreen(nint handle) => Win32.IsWindowVisible(handle) && !Win32.IsIconic(handle)
        && (Win32.DwmGetWindowAttribute(handle, 14, out int cloaked, sizeof(int)) != 0 || cloaked == 0);
}

internal static class Windows
{
    internal static WindowState[] Refresh(AppState app, RequestContext context)
    {
        context.Check();
        foreach (var handle in app.Windows.Keys.ToArray())
        {
            context.Check();
            if (app.Windows[handle].IsCurrent) continue;
            app.Windows.Remove(handle);
            app.Snapshots.Remove(handle);
        }
        var observation = DesktopWindows.Observe(context, app.Windows.Keys.ToHashSet());
        foreach (var window in observation.Windows)
        {
            context.Check();
            if (!app.Owns(window)) continue;
            app.Snapshots.Remove(window.Handle);
            if (app.Windows.TryGetValue(window.Handle, out var current)) current.InvalidateObservation();
            else app.Windows[window.Handle] = new WindowState(window);
        }
        return app.Windows.Values.OrderBy(window => (long)window.Handle).ToArray();
    }

    internal static WindowState Resolve(AppState app, nint id, RequestContext context)
    {
        if (app.Windows.TryGetValue(id, out var known))
        {
            // Cached windows retain their initial application association while the HWND remains valid.
            known.Geometry(app, context);
            return known;
        }
        context.Check();
        if (!DesktopWindows.Eligible(id))
            throw new NativeFailure("WINDOW_CHANGED", "Select a current window from getWindows");
        var observed = DesktopWindows.ResolveWindow(id, context);
        if (observed is null || !app.Owns(observed))
            throw new NativeFailure("WINDOW_CHANGED", "The window does not belong to the authorized application; read fresh application state");
        // A newly appeared explicit window may join the application; no default target is inferred.
        app.Snapshots.Remove(id);
        var window = new WindowState(observed);
        app.Windows[id] = window;
        return window;
    }

    // A sibling window that disappears during enumeration is omitted with its snapshots; a direct
    // selected target still fails through Resolve with a structured error.
    internal static (object[] Values, WindowState[] Windows) DescribeAll(AppState app, WindowState[] windows,
        RequestContext context)
    {
        var described = new List<object>();
        var surviving = new List<WindowState>();
        foreach (var window in windows)
        {
            context.Check();
            try
            {
                described.Add(window.Describe(app, context));
                surviving.Add(window);
            }
            catch (NativeFailure error) when (error.Code is "WINDOW_CHANGED" or "PERMISSION_DENIED")
            {
                if (app.Windows.TryGetValue(window.Handle, out var current) && ReferenceEquals(current, window))
                {
                    app.Windows.Remove(window.Handle);
                    app.Snapshots.Remove(window.Handle);
                }
            }
        }
        return (described.ToArray(), surviving.ToArray());
    }

    internal static WindowState? Focused(AppState app, WindowState[] windows)
    {
        var foreground = Win32.GetAncestor(Win32.GetForegroundWindow(), Win32.GA_ROOT);
        var front = windows.FirstOrDefault(window => window.Handle == foreground);
        if (front is not null) return front;
        var roots = new HashSet<nint>();
        foreach (var thread in windows.Select(window => Win32.GetWindowThreadProcessId(window.Handle, out _)).Distinct())
        {
            var info = new Win32.GuiThreadInfo { Size = (uint)Marshal.SizeOf<Win32.GuiThreadInfo>() };
            if (Win32.GetGUIThreadInfo(thread, ref info))
            {
                var focused = Win32.GetAncestor(info.Focus != 0 ? info.Focus : info.Active, Win32.GA_ROOT);
                if (focused != 0) roots.Add(focused);
            }
        }
        var matches = windows.Where(window => roots.Contains(window.Handle)).ToArray();
        return matches.Length == 1 ? matches[0] : null;
    }

    internal static WindowState? Default(AppState app, WindowState[] windows)
    {
        var onScreen = windows.Where(window => WindowState.IsOnScreen(window.Handle)).ToArray();
        var focused = Focused(app, onScreen);
        if (focused is not null) return focused;
        if (onScreen.Length == 1) return onScreen[0];
        if (onScreen.Length == 0 && windows.Length <= 1) return windows.SingleOrDefault();
        throw new NativeFailure("AMBIGUOUS_WINDOW", "Select a window explicitly from getWindows");
    }

    /// <summary>The window that <c>show</c> or <c>activate</c> acts on, before either changes anything: the selected
    /// window, or the application's default one. Refuses an application without a window, and a window that is gone or
    /// that this process may not control.</summary>
    internal static WindowState ShowTarget(AppState app, nint? id, RequestContext context)
    {
        var target = id is { } selected
            ? Resolve(app, selected, context)
            : (Default(app, Refresh(app, context)) ?? throw new NativeFailure("WINDOW_NOT_FOUND", "The application has no window to show"));
        RequireControllable(app, target, context);
        return target;
    }

    private static void RequireControllable(AppState app, WindowState target, RequestContext context)
    {
        target.Geometry(app, context);
        target.RequireControl();
    }

    internal static object Show(AppState app, WindowState target, RequestContext context)
    {
        var before = Win32.GetForegroundWindow();
        RequireControllable(app, target, context);
        context.Check();
        if (!Win32.ShowWindowAsync(target.Handle, 4)) throw new NativeFailure("UNSUPPORTED", "Windows refused background restoration; explicitly activate the application if needed");
        var after = Win32.GetForegroundWindow();
        return new { dispatched = true, windowId = target.Id.ToString(CultureInfo.InvariantCulture),
            foregroundChanged = before == 0 || after == 0 ? (bool?)null : before != after };
    }

    /// <summary>Returns false if the window was already visible and in front.</summary>
    internal static async Task<bool> Activate(AppState app, WindowState target, RequestContext context)
    {
        RequireControllable(app, target, context);
        var handle = target.Handle;
        var deadline = context.Elapsed.TotalMilliseconds + context.Config.InputGap.Activate.MaxWaitMs;

        bool InFront() => Win32.GetForegroundWindow() == handle && WindowState.IsOnScreen(handle)
            && Win32.MonitorFromWindow(handle, Win32.MONITOR_DEFAULTTONULL) != 0;

        RequireActivationTarget(app, target, context);
        if (InFront()) return false;

        var minimized = Win32.IsIconic(handle);
        if (minimized || !Win32.IsWindowVisible(handle))
        {
            var command = minimized ? Win32.SW_RESTORE : Win32.SW_SHOWNA;
            if (!Win32.ShowWindowAsync(handle, command)) throw ForegroundDenied();
        }

        RequireActivationTarget(app, target, context);
        if (Win32.GetForegroundWindow() != handle && !Win32.SetForegroundWindow(handle))
            RetryForeground(app, target, context);

        // A restored window on another virtual desktop can stay cloaked until activation.
        while (true)
        {
            RequireActivationTarget(app, target, context);
            if (InFront()) return true;
            var remaining = deadline - context.Elapsed.TotalMilliseconds;
            if (remaining <= 0) throw ForegroundDenied();
            var delay = Math.Min(remaining, context.Config.PollIntervalMs);
            await Task.Delay((int)Math.Ceiling(delay), context.Cancellation);
        }
    }

    private static void RequireActivationTarget(AppState app, WindowState target, RequestContext context)
    {
        target.RequireCurrent(app, context);
        DesktopSession.RequireInteractive();
        if (!Win32.IsWindowEnabled(target.Handle)) throw ForegroundDenied();
    }

    private static void RetryForeground(AppState app, WindowState target, RequestContext context)
    {
        var foreground = Win32.GetForegroundWindow();
        if (foreground == 0 || foreground == target.Handle) return;
        var caller = Win32.GetCurrentThreadId();
        var front = Win32.GetWindowThreadProcessId(foreground, out _);
        var owner = Win32.GetWindowThreadProcessId(target.Handle, out _);
        if (front == 0 || owner == 0 || !Win32.AttachThreadInput(caller, front, true)) return;

        // Both attachments belong to this OS thread. Two windows can share one input queue owner.
        var attachedOwner = false;
        try
        {
            if (owner != front)
            {
                attachedOwner = Win32.AttachThreadInput(caller, owner, true);
                if (!attachedOwner) return;
            }
            RequireActivationTarget(app, target, context);
            if (Win32.GetForegroundWindow() == foreground) Win32.SetForegroundWindow(target.Handle);
        }
        finally
        {
            var ownerDetached = !attachedOwner || Win32.AttachThreadInput(caller, owner, false);
            var frontDetached = Win32.AttachThreadInput(caller, front, false);
            if (!ownerDetached || !frontDetached)
                throw new NativeFailure("NATIVE_CLEANUP", "Windows could not detach the input queues after activation. Check the desktop before sending input.");
        }
    }

    private static NativeFailure ForegroundDenied() => new("FOREGROUND_DENIED",
        "Could not confirm the target window is visible and in front. Check for an open dialog or focus the target before sending input.");

    internal static void RequireForeground(AppState app, WindowState target, RequestContext context)
    {
        context.Check();
        DesktopSession.RequireInteractive();
        target.Geometry(app, context);
        var foreground = Win32.GetForegroundWindow();
        if (Win32.GetAncestor(foreground, Win32.GA_ROOT) != target.Handle)
            throw new NativeFailure("FOREGROUND_REQUIRED", "This input needs the target in front; explain why, explicitly activate or raise it, then observe again");
    }
}
