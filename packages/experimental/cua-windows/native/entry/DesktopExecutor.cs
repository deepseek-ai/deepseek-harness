// The shared Host policy authorizes handles before these platform operations execute.
using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed class ClientState
{
    internal WindowNotifications? Notifications { get; set; }
    internal Guid Connection { get; } = Guid.NewGuid();
    internal Dictionary<string, AppState> Apps { get; } = new(StringComparer.Ordinal);
    internal AppState App(string handle) => Apps.GetValueOrDefault(handle)
        ?? throw new NativeFailure("STALE_APP", "Select the application again on this connection");
    internal void Clear() { foreach (var app in Apps.Values) app.Dispose(); Apps.Clear(); }
}

internal sealed class DesktopExecutor(MtaDispatcher mta, StaDispatcher sta, DesktopActivity desktop, StaDispatcher inputThread,
    WindowActivity activity, WindowInputMonitor monitor) : IAsyncDisposable
{
    private readonly HeldInputs inputs = new(input => Input.Send(input));
    private readonly WindowCapture capture = new();
    private readonly ClipboardPaste clipboard = new();
    private readonly SemaphoreSlim queue = new(1);

    private static object ActionResult(nint before = 0, bool dispatched = true) => new
    {
        dispatched,
        foregroundChanged = before == 0 || Win32.GetForegroundWindow() == 0 ? (bool?)null : before != Win32.GetForegroundWindow(),
    };
    private static string String(JsonElement value, string key) => value.GetProperty(key).GetString()!;
    private static string? OptionalString(JsonElement value, string key) => value.TryGetProperty(key, out var item) ? item.GetString() : null;
    private static bool Flag(JsonElement value, string key) => value.TryGetProperty(key, out var item) && item.GetBoolean();
    private static nint ParseWindowId(JsonElement value) => nint.TryParse(value.GetString(), CultureInfo.InvariantCulture, out var id)
        ? id : throw new NativeFailure("INVALID_ARGUMENT", "windowId is outside the native handle range");
    private static nint? WindowId(JsonElement value) => value.TryGetProperty("windowId", out var id) ? ParseWindowId(id) : null;
    private static string[] Modifiers(JsonElement value) => value.TryGetProperty("modifiers", out var items) ? items.EnumerateArray().Select(item => item.GetString()!).ToArray() : [];

    // Window-scoped operations use the HWND admitted to the selected application.
    private static WindowState Selected(AppState app, JsonElement parameters, RequestContext context)
    {
        if (!parameters.TryGetProperty("windowId", out var raw))
            throw new NativeFailure("UNSUPPORTED", "This operation requires a window target; select a window with getWindows and pass its windowId");
        var window = Windows.Resolve(app, ParseWindowId(raw), context);
        window.RequireControl();
        return window;
    }

    private static (WindowState Window, double X, double Y) Coordinate(AppState app, JsonElement parameters, RequestContext context)
    {
        var window = Selected(app, parameters, context);
        if (OptionalString(parameters, "snapshotId") is { } snapshot) Accessibility.RequireSnapshot(app, snapshot, window.Id);
        return (window, parameters.GetProperty("x").GetDouble(), parameters.GetProperty("y").GetDouble());
    }

    internal async Task<object> Execute(NativeRequest request, ClientState state, NativeConfig config, CancellationToken cancellation,
        Action<NativeFailure> reportFailure)
    {
        async Task<object> Observe(AppState app, WindowState window, Func<string?, Task<object>> read)
        {
            if (config.RecentActivityWindowMs == 0) return await read(null);
            return await activity.Observe(state.Connection, app.Handle, window.Id, window.ProcessId, () => window.IsCurrent, async receipt =>
            {
                await inputThread.Invoke(monitor.Update, cancellation);
                return await read(receipt);
            });
        }
        RequestContext Context(Action check) => new(config, cancellation, mta, sta, reportFailure, inputs, new InputAdmission(check));
        try
        {
            cancellation.ThrowIfCancellationRequested();
            if (request.Method == "clearWindowActivity") { activity.Clear(state.Connection); return new { }; }
            if (request.Method == "takeWindowActivity")
            {
                var handle = String(request.Params, "appHandle");
                state.App(handle);
                var observations = new Dictionary<string, long>();
                foreach (var pair in request.Params.GetProperty("observations").EnumerateObject())
                    if (long.TryParse(pair.Value.GetString(), out var receipt)) observations.Add(pair.Name, receipt);
                return activity.Take(state.Connection, handle, observations, config.RecentActivityWindowMs)
                    .Select(row => new { windowId = row.WindowId, ageSeconds = row.AgeSeconds, source = row.Source }).ToArray();
            }
            if (request.Method == "screenshot")
            {
                var context = Context(() => { });
                var target = await DesktopQueue.Run(queue, DesktopActivity.GetTickCount64, null, cancellation, () =>
                {
                    DesktopSession.RequireInteractive();
                    var app = state.App(String(request.Params, "appHandle"));
                    var window = Windows.Resolve(app, ParseWindowId(request.Params.GetProperty("windowId")), context);
                    return Task.FromResult((app, window));
                });
                return await Observe(target.app, target.window, receipt => capture.Capture(target.app, target.window, context, receipt));
            }
            var gap = new InputGap(DesktopActivity.GetTickCount64, desktop.IdleTime, Task.Delay);
            return await gap.FindGap(request.Method, config.InputGap.For(request.Method, request.Params),
                (deadline, check) => DesktopQueue.Run(queue, DesktopActivity.GetTickCount64, deadline, cancellation, () =>
                {
                    var context = Context(check);
                    context.BeginDesktopEffect();
                    return ExecuteAdmitted(request, state, context, Observe);
                }), cancellation);
        }
        finally { await inputThread.Invoke(monitor.Update, CancellationToken.None); }
    }

    private async Task<object> ExecuteAdmitted(NativeRequest request, ClientState state, RequestContext context,
        Func<AppState, WindowState, Func<string?, Task<object>>, Task<object>> observe)
    {
        var config = context.Config;
        var cancellation = context.Cancellation;
        void Record(WindowState? window)
        {
            if (window != null) activity.Record(state.Connection, window.Id, window.ProcessId);
        }
        object Completed(WindowState? window, nint before = 0, bool dispatched = true)
        {
            if (dispatched) Record(window);
            return ActionResult(before, dispatched);
        }
        context.Check();
        var parameters = request.Params;
            if (request.Method == "permissionStatus") return DesktopSession.Status(WindowCapture.IsSupported);
            if (request.Method == "applicationIcons") return await sta.Invoke(_ => Applications.Icons(parameters, context), cancellation);
            if (request.Method == "getCapabilities")
            {
                var locked = DesktopSession.Locked();
                return new { permissions = new { accessibility = locked == false,
                    screenRecording = locked == false && WindowCapture.IsSupported },
                    sessionLocked = locked };
            }
            if (request.Method == "getActionSchema") return PatternActions.Schema(String(parameters, "action"));
            if (request.Method is "requestPermission" or "openPermissionSettings")
                throw new NativeFailure("UNSUPPORTED", "Windows desktop access has no macOS permission switches; inspect the Windows session status");
            if (request.Method == "getHeldInputs") return inputs.Get(state.Connection);
            if (request.Method == "releaseHeldInputs")
                return inputs.Release(state.Connection, cancellation);

            if (request.Method == "sendKeyEvent")
            {
                var handle = String(parameters, "appHandle");
                if (!Flag(parameters, "useSystemInput"))
                {
                    var recipient = state.App(handle);
                    var target = Selected(recipient, parameters, context);
                    await sta.Invoke(() => Input.SendWindowKeyEvent(target, String(parameters, "key"),
                        String(parameters, "direction") == "down", context), cancellation);
                    return Completed(target);
                }
                var name = Input.HoldKeyName(String(parameters, "key"));
                if (String(parameters, "direction") == "up")
                {
                    inputs.Up(state.Connection, handle, WindowId(parameters), name, true);
                    return Completed(state.App(handle).Windows.GetValueOrDefault(WindowId(parameters) ?? 0));
                }
                var systemApp = state.App(handle);
                var before = Win32.GetForegroundWindow();
                var systemWindow = Selected(systemApp, parameters, context);
                return Completed(systemWindow, before, Input.KeyDown(state.Connection, systemApp, systemWindow, name, context));
            }
            if (request.Method == "pressKey")
            {
                var recipient = state.App(String(parameters, "appHandle"));
                var target = Selected(recipient, parameters, context);
                if (Flag(parameters, "useSystemInput"))
                {
                    var before = Win32.GetForegroundWindow();
                    Input.Press(recipient, target, String(parameters, "key"), Modifiers(parameters), context);
                    return Completed(target, before);
                }
                await sta.Invoke(() => Input.PressWindowKey(target, String(parameters, "key"), Modifiers(parameters), context), cancellation);
                return Completed(target);
            }
            if (request.Method == "toggleMouse")
            {
                var handle = String(parameters, "appHandle");
                var name = String(parameters, "mouseButton");
                if (!Flag(parameters, "useSystemInput"))
                {
                    var mouseApp = state.App(handle);
                    var mouseWindow = Selected(mouseApp, parameters, context);
                    await sta.Invoke(() => Input.ToggleWindowMouse(mouseApp, mouseWindow, name,
                        String(parameters, "direction") == "down", context), cancellation);
                    return Completed(mouseWindow);
                }
                if (String(parameters, "direction") == "up")
                {
                    inputs.Up(state.Connection, handle, WindowId(parameters), name, false);
                    return Completed(state.App(handle).Windows.GetValueOrDefault(WindowId(parameters) ?? 0));
                }
                var recipient = state.App(handle);
                var before = Win32.GetForegroundWindow();
                var target = Selected(recipient, parameters, context);
                return Completed(target, before, Input.ButtonDown(state.Connection, recipient, target, name, context));
            }
            if (request.Method == "mouseMove")
            {
                var recipient = state.App(String(parameters, "appHandle"));
                var target = Selected(recipient, parameters, context);
                (WindowState Window, double X, double Y) pointer;
                if (parameters.TryGetProperty("elementId", out _))
                {
                    pointer = await mta.Invoke(() =>
                    {
                        var element = Accessibility.Element(recipient, target, String(parameters, "snapshotId"), String(parameters, "elementId"), context);
                        var bounds = context.Ax(() => element.Element.Current.BoundingRectangle);
                        if (bounds.IsEmpty) throw new NativeFailure("UNSUPPORTED", "The element has no pointer bounds");
                        var geometry = element.Window.RequireObservation(recipient, context);
                        return (element.Window, bounds.X + bounds.Width / 2 - geometry.Pixels.Left,
                            bounds.Y + bounds.Height / 2 - geometry.Pixels.Top);
                    }, cancellation);
                }
                else pointer = Coordinate(recipient, parameters, context);
                var result = Flag(parameters, "useSystemInput")
                    ? Input.MouseMove(recipient, pointer.Window, pointer.X, pointer.Y, context)
                    : await sta.Invoke(_ => Input.MoveWindowMouse(recipient, pointer.Window, pointer.X, pointer.Y, context), cancellation);
                Record(pointer.Window);
                return result;
            }
            if (request.Method == "click")
            {
                var recipient = state.App(String(parameters, "appHandle"));
                var target = Selected(recipient, parameters, context);
                int? hold = null;
                if (parameters.TryGetProperty("holdMs", out var duration))
                {
                    if (!duration.TryGetInt32(out var value) || value > config.MaxClickHoldMs)
                        throw new NativeFailure("INVALID_ARGUMENT", "The requested click exceeds maxClickHoldMs");
                    hold = value;
                }
                var name = OptionalString(parameters, "mouseButton") ?? "left";
                var count = parameters.TryGetProperty("clickCount", out var clickCount) ? clickCount.GetInt32() : 1;
                var modifiers = Modifiers(parameters);
                (WindowState Window, double X, double Y) pointer;
                if (parameters.TryGetProperty("elementId", out _))
                {
                    pointer = await mta.Invoke(() =>
                    {
                        var element = Accessibility.Element(recipient, target, String(parameters, "snapshotId"), String(parameters, "elementId"), context);
                        var bounds = context.Ax(() => element.Element.Current.BoundingRectangle);
                        if (bounds.IsEmpty) throw new NativeFailure("UNSUPPORTED", "The element has no pointer bounds");
                        var geometry = element.Window.RequireObservation(recipient, context);
                        return (element.Window, bounds.X + bounds.Width / 2 - geometry.Pixels.Left,
                            bounds.Y + bounds.Height / 2 - geometry.Pixels.Top);
                    }, cancellation);
                }
                else pointer = Coordinate(recipient, parameters, context);
                if (Flag(parameters, "useSystemInput"))
                {
                    var before = Win32.GetForegroundWindow();
                    DesktopSession.RequireInteractive();
                    if (hold is { } held) await Input.HoldClick(recipient, pointer.Window, pointer.X, pointer.Y, name, count, modifiers, held, context);
                    else Input.Click(recipient, pointer.Window, pointer.X, pointer.Y, name, count, modifiers, context);
                    return Completed(target, before);
                }
                await sta.Invoke(() => Input.ClickWindowMouse(recipient, pointer.Window, pointer.X, pointer.Y, name, count, modifiers, hold, context), cancellation);
                return Completed(target);
            }
            if (request.Method == "drag")
            {
                var recipient = state.App(String(parameters, "appHandle"));
                var target = Selected(recipient, parameters, context);
                if (OptionalString(parameters, "snapshotId") is { } snapshot) Accessibility.RequireSnapshot(recipient, snapshot, target.Id);
                var name = OptionalString(parameters, "mouseButton") ?? "left";
                var modifiers = Modifiers(parameters);
                var fromX = parameters.GetProperty("fromX").GetDouble();
                var fromY = parameters.GetProperty("fromY").GetDouble();
                var toX = parameters.GetProperty("toX").GetDouble();
                var toY = parameters.GetProperty("toY").GetDouble();
                var durationMs = parameters.GetProperty("durationMs").GetInt32();
                var steps = parameters.GetProperty("steps").GetInt32();
                if (Flag(parameters, "useSystemInput"))
                {
                    var before = Win32.GetForegroundWindow();
                    DesktopSession.RequireInteractive();
                    await Input.Drag(recipient, target, fromX, fromY, toX, toY, name, modifiers, durationMs, steps, context);
                    return Completed(target, before);
                }
                await sta.Invoke(() => Input.DragWindowMouse(recipient, target, fromX, fromY, toX, toY, name, modifiers, durationMs, steps, context), cancellation);
                return Completed(target);
            }
            DesktopSession.RequireInteractive();
            if (request.Method == "listApps") return DesktopWindows.ListApps(context);
            if (request.Method == "findApps")
                return await DesktopWindows.FindApps(parameters.GetProperty("query").GetString(), parameters.GetProperty("maxAppMatches").GetInt32(), context);
            if (request.Method == "getApp")
            {
                var selected = await DesktopWindows.Select(String(parameters, "selector"), context);
                var authorization = DesktopWindows.ReadAuthorization(selected, context);
                state.Apps[selected.Handle] = selected;
                var result = new Dictionary<string, object> { ["appHandle"] = selected.Handle, ["name"] = selected.Name,
                    ["running"] = selected.IsRunning, ["authorization"] = authorization };
                var icon = await sta.Invoke(_ => ApplicationIcons.Read(selected.Authorization.IconPath) ?? ApplicationIcons.Generic(), cancellation);
                if (icon is not null) result["applicationIcon"] = icon;
                return result;
            }
            var app = state.App(String(parameters, "appHandle"));
            var foreground = Win32.GetForegroundWindow();
            switch (request.Method)
            {
                case "launchApp":
                {
                    var before = Windows.Refresh(app, context)
                        .Select(window => window.Handle).ToHashSet();
                    await sta.Invoke(() => { context.BeginDesktopEffect(); ShellBroker.Launch(app.LaunchTarget); }, cancellation);
                    var elapsed = Stopwatch.StartNew();
                    WindowState[] windows;
                    while (true)
                    {
                        windows = Windows.Refresh(app, context);
                        if (!before.SetEquals(windows.Select(window => window.Handle))) break;
                        var remaining = config.LaunchWaitMs - elapsed.ElapsedMilliseconds;
                        if (remaining <= 0) break;
                        await Task.Delay((int)Math.Min(config.PollIntervalMs, remaining), cancellation);
                    }
                    context.Check();
                    return new { appHandle = app.Handle, name = app.Name, running = windows.Length != 0, dispatched = true };
                }
                case "listWindows":
                    return Windows.DescribeAll(app, Windows.Refresh(app, context), context).Values;
                case "getState":
                {
                    var target = Selected(app, parameters, context);
                    var showDiff = Flag(parameters, "showDiff");
                    if (showDiff) state.Notifications ??= new WindowNotifications(config.MaxDiffNotifications);
                    return await observe(app, target, receipt => mta.Invoke(() => Accessibility.State(app, target.Id, parameters.GetProperty("maxElements").GetInt32(),
                        parameters.GetProperty("maxDepth").GetInt32(), Flag(parameters, "includeMenus"), Flag(parameters, "details"), showDiff, state.Notifications, context, receipt), cancellation));
                }
                case "activate":
                {
                    var target = Windows.ShowTarget(app, null, context);
                    if (Windows.Activate(app, target, context)) Record(target);
                    return ActionResult(foreground);
                }
                case "show":
                {
                    var target = Windows.ShowTarget(app, WindowId(parameters), context);
                    var result = Windows.Show(app, target, context);
                    Record(target);
                    return result;
                }
                case "typeText":
                {
                    var target = Selected(app, parameters, context);
                    var text = String(parameters, "text");
                    await Input.Type(app, target, text, context);
                    if (text.Length > 0) Record(target);
                    return ActionResult(foreground);
                }
                case "paste":
                {
                    var target = Selected(app, parameters, context);
                    await clipboard.Paste(app, target, String(parameters, "text"), OptionalString(parameters, "format") ?? "text",
                        parameters.GetProperty("maxClipboardBytes").GetInt32(), context);
                    return Completed(target, foreground);
                }
                case "scroll":
                {
                    var target = Coordinate(app, parameters, context);
                    Input.Scroll(app, target.Window, target.X, target.Y, parameters.GetProperty("deltaLinesX").GetInt32(),
                        parameters.GetProperty("deltaLinesY").GetInt32(), context);
                    return Completed(target.Window, foreground);
                }
                case "listActions":
                {
                    var target = Selected(app, parameters, context);
                    return await mta.Invoke(() => AccessibilityActions.Actions(
                        Accessibility.Element(app, target, String(parameters, "snapshotId"), String(parameters, "elementId"), context), context), cancellation);
                }
                case "performAction":
                {
                    var target = Selected(app, parameters, context);
                    var argument = parameters.TryGetProperty("argument", out var raw) ? raw : (JsonElement?)null;
                    await mta.Invoke(() =>
                    {
                        var element = Accessibility.Element(app, target, String(parameters, "snapshotId"), String(parameters, "elementId"), context);
                        AccessibilityActions.Perform(element, String(parameters, "action"), argument, context);
                        return true;
                    }, cancellation);
                    return Completed(target, foreground);
                }
                case "invoke":
                {
                    var target = Selected(app, parameters, context);
                    var dispatched = await mta.Invoke(() => AccessibilityActions.Invoke(
                        Accessibility.Element(app, target, String(parameters, "snapshotId"), String(parameters, "elementId"), context), context), cancellation);
                    if (dispatched) Record(target);
                    return new { dispatched };
                }
                case "setValue":
                {
                    var target = Selected(app, parameters, context);
                    await mta.Invoke(() =>
                    {
                        var element = Accessibility.Element(app, target, String(parameters, "snapshotId"), String(parameters, "elementId"), context);
                        AccessibilityActions.SetValue(element, parameters.GetProperty("value"), context);
                        return true;
                    }, cancellation);
                    return Completed(target, foreground);
                }
                case "selectText":
                {
                    var target = Selected(app, parameters, context);
                    await mta.Invoke(() =>
                    {
                        var element = Accessibility.Element(app, target, String(parameters, "snapshotId"), String(parameters, "elementId"), context);
                        AccessibilityActions.SelectText(element, String(parameters, "text"), OptionalString(parameters, "prefix"), OptionalString(parameters, "suffix"),
                            OptionalString(parameters, "selectionType") ?? "text", context);
                        return true;
                    }, cancellation);
                    return Completed(target, foreground);
                }
                default: throw new NativeFailure("UNSUPPORTED", "Unknown native CUA operation");
            }
    }

    internal async Task ReleaseConnection(ClientState state, int graceMs)
    {
        activity.Clear(state.Connection);
        await inputThread.Invoke(monitor.Update, CancellationToken.None);
        await inputs.ReleaseOnDisconnect(state.Connection, queue, graceMs);
        var windows = state.Apps.Values.SelectMany(app => app.Windows.Values).ToArray();
        if (windows.Length != 0)
        {
            try { await sta.Invoke(() => Input.ReleaseWindowInputs(windows), CancellationToken.None); }
            catch (Exception error) { _ = error; /* The disconnected owner cannot retry a background release. */ }
        }
        if (state.Notifications is { } notifications)
        {
            var removal = mta.Invoke(() => { notifications.Stop(); return true; }, CancellationToken.None);
            _ = NotificationCleanup.ObserveRemovalAsync(removal, error => NativeServer.Report("NATIVE_CLEANUP", error));
        }
    }

    public async ValueTask DisposeAsync()
    {
        queue.Dispose();
        await inputThread.Invoke(() => { try { monitor.Dispose(); } finally { desktop.Dispose(); } }, CancellationToken.None);
    }
}
