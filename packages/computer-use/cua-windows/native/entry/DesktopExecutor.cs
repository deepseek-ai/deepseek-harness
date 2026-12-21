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
    /// <summary>The connection's <c>prepare</c> frames, present once the client's hello is accepted.</summary>
    internal OperationPrepare? OperationPrepare { get; set; }
    internal Dictionary<string, AppState> Apps { get; } = new(StringComparer.Ordinal);
    internal AppState App(string handle) => Apps.GetValueOrDefault(handle)
        ?? throw new NativeFailure("STALE_APP", "Select the application again on this connection");
    internal void Clear() { foreach (var app in Apps.Values) app.Dispose(); Apps.Clear(); }
}

internal sealed partial class DesktopExecutor(MtaDispatcher mta, StaDispatcher sta, DesktopActivity desktop, StaDispatcher inputThread,
    WindowActivity activity) : IAsyncDisposable
{
    private readonly HeldInputs inputs = new(Input.Send, (owner, target, keyboard) =>
    {
        if (target.Recipient == 0)
        {
            var destination = WindowInputMonitor.ReleaseTarget(keyboard);
            activity.Posted(owner, destination.Window, destination.Process, keyboard);
        }
        else
        {
            Win32.GetWindowThreadProcessId(target.Window, out var process);
            activity.Posted(owner, target.Window, process, keyboard);
        }
    });
    private readonly WindowCapture capture = new();
    private readonly ClipboardPaste clipboard = new();
    private readonly SemaphoreSlim queue = new(1);

    private static long InputClock() => DesktopActivity.GetTickCount64();
    private long? IdleTime(ClientState state, InputEvents events) =>
        activity.IdleTime(state.Connection, events, desktop.IdleTime(events));
    private static Task WaitForProbeAsync(int milliseconds, CancellationToken token) => Task.Delay(milliseconds, token);

    private static ActionResult SampleActionResult(nint before = 0, bool dispatched = true)
    {
        var after = before == 0 ? 0 : Win32.GetForegroundWindow();
        return new ActionResult(dispatched, after == 0 ? null : before != after);
    }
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

    private static (WindowState Window, double X, double Y) Coordinate(AppState app, WindowState window, JsonElement parameters)
    {
        if (OptionalString(parameters, "snapshotId") is { } snapshot) Accessibility.RequireSnapshot(app, snapshot, window.Id);
        return (window, parameters.GetProperty("x").GetDouble(), parameters.GetProperty("y").GetDouble());
    }

    /// <summary>What an operation resolved before it acts: the step that acts and, for a pointer or element
    /// operation with a position in its window, where it acts.</summary>
    private sealed record ResolvedOperation(Func<Task<object>> Perform, PointerSite? Pointer = null);

    /// <summary>Where an operation acts: the window, the geometry that its coordinates were checked against (null
    /// for an element action, which uses none), and the position and gesture in the window.</summary>
    private sealed record PointerSite(AppState App, WindowState Window, WindowGeometry? Geometry, PointerTarget Target);

    private static ResolvedOperation Acting(Func<object> act) => new(() => Task.FromResult(act()));

    private static PointerSite? ElementSite(AppState app, ElementReference element, PointerGesture gesture) =>
        element.ObservedCenter is { } center ? new(app, element.Window, null, new(element.Window.Id, center.X, center.Y, gesture)) : null;

    internal void Connect(ClientState state, NativeConfig config) =>
        activity.Connect(state.Connection, config.RecentActivityWindowMs, config.ActivityReadKey, config.SimulateUserInput);

    /// <summary>Runs one request. Every operation takes the same steps: it resolves, a request that asked for it
    /// sends its <c>prepare</c> frame, and then the resolved step acts.</summary>
    internal async Task<object> Execute(NativeRequest request, ClientState state, NativeConfig config, CancellationToken cancellation,
        Action<NativeFailure> reportFailure)
    {
        cancellation.ThrowIfCancellationRequested();
        if (request.Method == "takeWindowActivity")
        {
            var key = OptionalString(request.Params, "readKey");
            return activity.Take(state.Connection, key is null ? null : Guid.ParseExact(key, "D"))
                .Select(row => new { appHandle = row.AppHandle, windowId = row.WindowId, source = row.Source }).ToArray();
        }
        var context = new RequestContext(config, cancellation, mta, sta, reportFailure, inputs,
            config.SimulateUserInput ? activity : null, state.Connection);
        // A screenshot holds the queue only while it resolves its window; the capture runs beside other operations.
        // It has no position, so it never waits for the client and has no turn to give up.
        if (request.Method == "screenshot")
            return await Prepared(request, state, context, wait => wait(), async () =>
            {
                AppState app;
                WindowState window;
                await EnterDesktopQueueAsync(null, cancellation);
                try
                {
                    cancellation.ThrowIfCancellationRequested();
                    DesktopSession.RequireInteractive();
                    app = state.App(String(request.Params, "appHandle"));
                    window = Windows.Resolve(app, ParseWindowId(request.Params.GetProperty("windowId")), context);
                }
                finally { queue.Release(); }
                return new(() => activity.Observe(state.Connection, app.Handle, window.Id, window.ProcessId,
                    () => capture.Capture(app, window, context)));
            });
        return await ExecuteWithInputGapAsync(request, state, context, config.InputGap.For(request.Method, request.Params), cancellation);
    }

    // The input gap admits a request before it resolves, so a request that the gap refuses sends no prepare frame,
    // and pointer input waits for the client only after the gap is confirmed. outside runs that wait without the
    // desktop slot and admits the request again.
    private Task<object> ExecuteAdmitted(NativeRequest request, ClientState state, RequestContext context,
        Func<Func<Task>, Task> outside) =>
        Prepared(request, state, context, outside, () =>
        {
            context.Check();
            return Resolve(request, state, context);
        });

    private Task<object> Prepared(NativeRequest request, ClientState state, RequestContext context,
        Func<Func<Task>, Task> outside, Func<Task<ResolvedOperation>> resolve)
    {
        WindowGeometry prepared = default;
        return OperationPrepare.Execute(
            request.Prepare ? state.OperationPrepare : null, request.Id,
            context.Config.TimeoutMs, () => context.Elapsed, context.Cancellation, outside, resolve,
            operation =>
            {
                // Every operation with a position selects its window through Selected, so its request names the window.
                if (operation.Pointer is not { } site) return null;
                prepared = site.Geometry ?? site.Window.Geometry(site.App, context);
                return OperationPrepare.InWindow(site.Target, prepared.Pixels.Width, prepared.Pixels.Height) ? site.Target : null;
            },
            operation =>
            {
                var site = operation.Pointer!;
                var current = site.Window.Geometry(site.App, context);
                OperationPrepare.RequireUnchanged(prepared.Pixels, prepared.Dpi, current.Pixels, current.Dpi);
            },
            operation => operation.Perform());
    }

    // Each case makes every check that can refuse the operation before it acts, and returns the step that acts. A read
    // resolves its target and reads in that step. A system release is not refused here, so that it reaches its key.
    private async Task<ResolvedOperation> Resolve(NativeRequest request, ClientState state, RequestContext context)
    {
        var config = context.Config;
        var cancellation = context.Cancellation;
        void Record(WindowState? window)
        {
            if (window != null) activity.Dispatch(state.Connection, String(request.Params, "appHandle"), window.Id, window.ProcessId,
                keyboard: request.Method is "pressKey" or "sendKeyEvent" or "paste");
        }
        ActionResult ReleaseSystem(string handle, string name, bool keyboard)
        {
            var destination = WindowInputMonitor.ReleaseTarget(keyboard);
            inputs.Up(state.Connection, handle, WindowId(request.Params), name, keyboard);
            if (destination.Window != 0 && WindowInputMonitor.ReleaseTarget(keyboard) == destination)
            {
                var known = state.App(handle).Windows.GetValueOrDefault(destination.Window);
                activity.Dispatch(state.Connection, known?.ProcessId == destination.Process ? handle : null,
                    destination.Window, destination.Process, keyboard: keyboard);
            }
            else activity.DispatchWithoutWindow(state.Connection, keyboard);
            return SampleActionResult();
        }
        ActionResult Completed(WindowState? window, nint before = 0, bool dispatched = true)
        {
            if (dispatched) Record(window);
            return SampleActionResult(before, dispatched);
        }
        var parameters = request.Params;
        switch (request.Method)
        {
            case "permissionStatus": return Acting(() => DesktopSession.Status(WindowCapture.IsSupported));
            case "applicationIcons": return new(async () => await sta.Invoke(_ => Applications.Icons(parameters, context), cancellation));
            case "getCapabilities":
                return Acting(() =>
                {
                    var locked = DesktopSession.Locked();
                    return new { permissions = new { accessibility = locked == false,
                        screenRecording = locked == false && WindowCapture.IsSupported },
                        sessionLocked = locked };
                });
            case "getActionSchema": return Acting(() => PatternActions.Schema(String(parameters, "action")));
            case "requestPermission" or "openPermissionSettings":
                throw new NativeFailure("UNSUPPORTED", "Windows desktop access has no macOS permission switches; inspect the Windows session status");
            case "getHeldInputs": return Acting(() => inputs.Get(state.Connection));
            case "releaseHeldInputs":
                return new(async () => await sta.Invoke(_ => inputs.Release(state.Connection, cancellation), cancellation));
            case "sendKeyEvent":
            {
                var handle = String(parameters, "appHandle");
                var down = String(parameters, "direction") == "down";
                if (!Flag(parameters, "useSystemInput"))
                {
                    var target = Selected(state.App(handle), parameters, context);
                    var post = await sta.Invoke(_ => Input.ResolveWindowKeyEvent(state.Connection, handle, target, String(parameters, "key"), down, context), cancellation);
                    return new(async () => { await sta.Invoke(post, cancellation); return Completed(target); });
                }
                var name = Input.HoldKeyName(String(parameters, "key"));
                // A release must reach its key, so nothing here refuses it.
                if (!down) return Acting(() => ReleaseSystem(handle, name, true));
                var app = state.App(handle);
                var before = Win32.GetForegroundWindow();
                var window = Selected(app, parameters, context);
                var press = Input.ResolveKeyDown(state.Connection, app, window, name, context);
                return Acting(() => Completed(window, before, press()));
            }
            case "pressKey":
            {
                var app = state.App(String(parameters, "appHandle"));
                var target = Selected(app, parameters, context);
                if (Flag(parameters, "useSystemInput"))
                {
                    var press = Input.ResolvePress(app, target, String(parameters, "key"), Modifiers(parameters), context);
                    return Acting(() =>
                    {
                        var before = Win32.GetForegroundWindow();
                        press();
                        return Completed(target, before);
                    });
                }
                var post = await sta.Invoke(_ => Input.ResolvePressWindowKey(target, String(parameters, "key"), Modifiers(parameters), context), cancellation);
                return new(async () => { await sta.Invoke(post, cancellation); return Completed(target); });
            }
            case "toggleMouse":
            {
                var handle = String(parameters, "appHandle");
                var name = String(parameters, "mouseButton");
                var down = String(parameters, "direction") == "down";
                var useSystemInput = Flag(parameters, "useSystemInput");
                // A release follows the route of its press, because the Host omits useSystemInput on toggleMouse up.
                if (!down && (useSystemInput || inputs.IsHeld(state.Connection, handle, WindowId(parameters), name, false)))
                    return Acting(() => ReleaseSystem(handle, name, false));
                if (!useSystemInput)
                {
                    var app = state.App(handle);
                    var window = Selected(app, parameters, context);
                    var post = await sta.Invoke(_ => Input.ResolveToggleWindowMouse(state.Connection, app, window, name, down, context), cancellation);
                    return new(async () => { await sta.Invoke(post, cancellation); return Completed(window); });
                }
                var recipient = state.App(handle);
                var before = Win32.GetForegroundWindow();
                var target = Selected(recipient, parameters, context);
                var press = Input.ResolveButtonDown(state.Connection, recipient, target, name, context);
                return Acting(() => Completed(target, before, press()));
            }
            case "mouseMove": return await ResolveMouseMove(state, parameters, context);
            case "click": return await ResolveClick(state, parameters, context);
            case "drag": return await ResolveDrag(state, parameters, context);
            default: return await ResolveInteractive(request, state, context, Record, Completed);
        }
    }

    // Operations of an interactive session.
    private async Task<ResolvedOperation> ResolveInteractive(NativeRequest request, ClientState state, RequestContext context,
        Action<WindowState?> record, Func<WindowState?, nint, bool, ActionResult> completed)
    {
        var config = context.Config;
        var cancellation = context.Cancellation;
        var parameters = request.Params;
        DesktopSession.RequireInteractive();
        if (request.Method == "listApps") return Acting(() => DesktopWindows.ListApps(context));
        if (request.Method == "findApps")
            return new(async () => await DesktopWindows.FindApps(parameters.GetProperty("query").GetString(), parameters.GetProperty("maxAppMatches").GetInt32(), context));
        if (request.Method == "getApp")
            return new(async () =>
            {
                var selected = await DesktopWindows.Select(String(parameters, "selector"), context);
                var authorization = DesktopWindows.ReadAuthorization(selected, context);
                state.Apps[selected.Handle] = selected;
                var result = new Dictionary<string, object> { ["appHandle"] = selected.Handle, ["name"] = selected.Name,
                    ["running"] = selected.IsRunning, ["authorization"] = authorization };
                var icon = await sta.Invoke(_ => ApplicationIcons.Read(selected.Authorization.IconPath) ?? ApplicationIcons.Generic(), cancellation);
                if (icon is not null) result["applicationIcon"] = icon;
                return result;
            });
        var app = state.App(String(parameters, "appHandle"));
        var foreground = Win32.GetForegroundWindow();
        switch (request.Method)
        {
            case "launchApp":
                return new(async () =>
                {
                    var before = Windows.Refresh(app, context)
                        .Select(window => window.Handle).ToHashSet();
                    await sta.Invoke(() =>
                    {
                        context.Check();
                        var process = ShellLaunch.Launch(app.LaunchTarget);
                        activity.DispatchWithoutWindow(state.Connection, keyboard: false);
                        if (process is null) return;
                        try
                        {
                            var identity = DesktopWindows.ReadProcessIdentity(process.DangerousGetHandle(), context);
                            app.AddLaunch(new LaunchedProcess(process, identity));
                        }
                        catch
                        {
                            process.Dispose();
                            throw;
                        }
                    }, cancellation);
                    var elapsed = Stopwatch.StartNew();
                    WindowState[] windows;
                    while (true)
                    {
                        windows = Windows.Refresh(app, context);
                        if (!before.SetEquals(windows.Select(window => window.Handle))) break;

                        // Wait for up to 3 seconds for a new window to appear
                        var remaining = 3_000 - elapsed.ElapsedMilliseconds;
                        if (remaining <= 0) break;
                        await Task.Delay((int)Math.Min(config.PollIntervalMs, remaining), cancellation);
                    }
                    context.Check();
                    return new { appHandle = app.Handle, name = app.Name, running = windows.Length != 0, dispatched = true };
                });
            case "listWindows":
                return Acting(() => Windows.DescribeAll(app, Windows.Refresh(app, context), context).Values);
            case "getState":
            {
                var target = Selected(app, parameters, context);
                var showDiff = Flag(parameters, "showDiff");
                return new(async () =>
                {
                    if (showDiff) state.Notifications ??= new WindowNotifications(config.MaxDiffNotifications);
                    return await activity.Observe(state.Connection, app.Handle, target.Id, target.ProcessId, () => mta.Invoke(() => Accessibility.State(app, target.Id, parameters.GetProperty("maxElements").GetInt32(),
                        parameters.GetProperty("maxDepth").GetInt32(), Flag(parameters, "includeMenus"), Flag(parameters, "details"), showDiff, state.Notifications, context), cancellation));
                });
            }
            case "activate":
            {
                var motionWindow = WindowId(parameters);
                var target = Windows.ShowTarget(app, motionWindow, context);
                return Acting(() =>
                {
                    if (motionWindow.HasValue) Input.MotionPoint(target.Geometry(app, context));
                    if (Windows.Activate(app, target, context)) record(target);
                    return new ActivateResult(SampleActionResult(foreground), target.Id);
                });
            }
            case "show":
            {
                var target = Windows.ShowTarget(app, WindowId(parameters), context);
                return Acting(() =>
                {
                    var result = Windows.Show(app, target, context);
                    record(target);
                    return result;
                });
            }
            case "typeText":
            {
                var target = Selected(app, parameters, context);
                var typing = new object();
                var type = Input.ResolveType(app, target, String(parameters, "text"), context, () =>
                    activity.Dispatch(state.Connection, app.Handle, target.Id, target.ProcessId, typing, keyboard: true));
                return new(async () => { await type(); return SampleActionResult(foreground); });
            }
            case "paste":
            {
                var target = Selected(app, parameters, context);
                var text = String(parameters, "text");
                var format = OptionalString(parameters, "format") ?? "text";
                var maximumBytes = parameters.GetProperty("maxClipboardBytes").GetInt32();
                return new(async () =>
                {
                    await clipboard.Paste(target, text, format, maximumBytes, context);
                    return completed(target, foreground, true);
                });
            }
            case "scroll":
            {
                var pointer = Coordinate(app, Selected(app, parameters, context), parameters);
                var geometry = pointer.Window.RequireObservation(app, context);
                var scroll = Input.ResolveScroll(app, pointer.Window, geometry, pointer.X, pointer.Y,
                    parameters.GetProperty("deltaLinesX").GetInt32(), parameters.GetProperty("deltaLinesY").GetInt32(), context);
                return new(() => { scroll(); return Task.FromResult<object>(completed(pointer.Window, foreground, true)); },
                    new(app, pointer.Window, geometry, new(pointer.Window.Id, pointer.X, pointer.Y, new PointerGesture.Move())));
            }
            case "listActions":
            {
                var target = Selected(app, parameters, context);
                return new(async () => await mta.Invoke(() => AccessibilityActions.Actions(
                    Accessibility.Element(app, target, String(parameters, "snapshotId"), String(parameters, "elementId"), context), context), cancellation));
            }
            case "performAction":
            {
                var target = Selected(app, parameters, context);
                var argument = parameters.TryGetProperty("argument", out var raw) ? raw : (JsonElement?)null;
                var (element, act) = await mta.Invoke(() =>
                {
                    var element = Accessibility.Element(app, target, String(parameters, "snapshotId"), String(parameters, "elementId"), context);
                    return (element, AccessibilityActions.ResolvePerform(element, String(parameters, "action"), argument, context));
                }, cancellation);
                return new(async () => { await mta.Invoke(() => { act(); return true; }, cancellation); return completed(target, foreground, true); },
                    ElementSite(app, element, new PointerGesture.Click(1, 0)));
            }
            case "invoke":
            {
                var target = Selected(app, parameters, context);
                var (element, act) = await mta.Invoke(() =>
                {
                    var element = Accessibility.Element(app, target, String(parameters, "snapshotId"), String(parameters, "elementId"), context);
                    return (element, AccessibilityActions.ResolveInvoke(element, context));
                }, cancellation);
                // An element without a default action receives nothing, so the operation has no position.
                if (act is null) return Acting(() => new { dispatched = false });
                return new(async () =>
                {
                    await mta.Invoke(() => { act(); return true; }, cancellation);
                    record(target);
                    return new { dispatched = true };
                }, ElementSite(app, element, new PointerGesture.Click(1, 0)));
            }
            case "setValue":
            {
                var target = Selected(app, parameters, context);
                var (element, act) = await mta.Invoke(() =>
                {
                    var element = Accessibility.Element(app, target, String(parameters, "snapshotId"), String(parameters, "elementId"), context);
                    return (element, AccessibilityActions.ResolveSetValue(element, parameters.GetProperty("value"), context));
                }, cancellation);
                return new(async () => { await mta.Invoke(() => { act(); return true; }, cancellation); return completed(target, foreground, true); },
                    ElementSite(app, element, new PointerGesture.Move()));
            }
            case "selectText":
            {
                var target = Selected(app, parameters, context);
                var select = await mta.Invoke(() => AccessibilityActions.ResolveSelectText(
                    Accessibility.Element(app, target, String(parameters, "snapshotId"), String(parameters, "elementId"), context),
                    String(parameters, "text"), OptionalString(parameters, "prefix"), OptionalString(parameters, "suffix"),
                    OptionalString(parameters, "selectionType") ?? "text", context), cancellation);
                return new(async () => { await mta.Invoke(() => { select(); return true; }, cancellation); return completed(target, foreground, true); });
            }
            default: throw new NativeFailure("UNSUPPORTED", "Unknown native CUA operation");
        }
    }

    internal async Task ReleaseConnection(ClientState state, int graceMs)
    {
        try { await inputs.ReleaseOnDisconnect(state.Connection, queue, graceMs, sta.Invoke); }
        finally { activity.Disconnect(state.Connection); }
        if (state.Notifications is { } notifications)
        {
            var removal = mta.Invoke(() => { notifications.Stop(); return true; }, CancellationToken.None);
            _ = NotificationCleanup.ObserveRemovalAsync(removal, error => NativeServer.Report("NATIVE_CLEANUP", error));
        }
    }

    public async ValueTask DisposeAsync()
    {
        queue.Dispose();
        await inputThread.Invoke(desktop.Dispose, CancellationToken.None);
    }
}
