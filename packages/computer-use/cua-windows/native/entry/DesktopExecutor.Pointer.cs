// Pointer operations support window messages and foreground system input.
using System.Text.Json;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed partial class DesktopExecutor
{
    // A position names an element center or a coordinate in an observed window.
    private async Task<(WindowState Window, WindowGeometry Geometry, double X, double Y)> ResolvePointerTargetAsync(
        AppState app, WindowState window, JsonElement parameters, RequestContext context)
    {
        if (!parameters.TryGetProperty("elementId", out var elementId))
        {
            var target = Coordinate(app, window, parameters);
            return (target.Window, target.Window.RequireObservation(app, context), target.X, target.Y);
        }
        return await context.Mta.Invoke(() =>
        {
            var element = Accessibility.Element(app, window, String(parameters, "snapshotId"), elementId.GetString()!, context);
            var bounds = context.Ax(() => element.Element.Current.BoundingRectangle);
            if (bounds.IsEmpty) throw new NativeFailure("UNSUPPORTED", "The element has no pointer bounds");
            var geometry = element.Window.RequireObservation(app, context);
            return (element.Window, geometry, bounds.X + bounds.Width / 2 - geometry.Pixels.Left,
                bounds.Y + bounds.Height / 2 - geometry.Pixels.Top);
        }, context.Cancellation);
    }

    // Each method below makes every check that can fail before input is posted, and returns the step that posts it.

    private async Task<ResolvedOperation> ResolveMouseMove(ClientState state, JsonElement parameters, RequestContext context)
    {
        var app = state.App(String(parameters, "appHandle"));
        var window = Selected(app, parameters, context);
        var system = Flag(parameters, "useSystemInput");
        HoverResult Moved(WindowState receiver, HoverResult result)
        {
            if (result.Dispatched) activity.Dispatch(state.Connection, app.Handle, receiver.Id, receiver.ProcessId);
            return result;
        }
        if (Flag(parameters, "moveBy"))
        {
            context.HeldInputs.RequireMotionRoute(state.Connection, app.Handle, window.Id, system);
            var dx = parameters.GetProperty("x").GetInt32();
            var dy = parameters.GetProperty("y").GetInt32();
            if (system)
            {
                var move = Input.ResolveRelativeMove(app, window, dx, dy, context);
                return new(() => Task.FromResult<object>(Moved(window, move())));
            }
            var geometry = window.Geometry(app, context);
            // WM_MOUSEMOVE needs a client point. Each sample starts at the center, independent of earlier posts.
            if (!Win32.GetClientRect(window.Handle, out var client) || client.Width <= 0 || client.Height <= 0)
                throw new NativeFailure("WINDOW_CHANGED", "The window has no usable client area. Restore it and read fresh state.");
            var pointInClient = client.FromCenter(dx, dy);
            if (!Win32.ClientToScreen(window.Handle, ref pointInClient))
                throw new NativeFailure("WINDOW_CHANGED", "The window client coordinates are unavailable. Read fresh state.");
            return await ResolveWindowMove(window, geometry, pointInClient.X - geometry.Pixels.Left, pointInClient.Y - geometry.Pixels.Top);
        }
        var target = await ResolvePointerTargetAsync(app, window, parameters, context);
        if (!system) return await ResolveWindowMove(target.Window, target.Geometry, target.X, target.Y);
        var point = WindowState.Point(target.Geometry, target.X, target.Y);
        var absolute = Input.ResolveAbsoluteMove(app, target.Window, point, context);
        return new(() => Task.FromResult<object>(Moved(target.Window, absolute())), Site(target.Window, target.Geometry, target.X, target.Y));

        PointerSite Site(WindowState destination, WindowGeometry geometry, double x, double y) =>
            new(app, destination, geometry, new(destination.Id, x, y, new PointerGesture.Move()));

        async Task<ResolvedOperation> ResolveWindowMove(WindowState destination, WindowGeometry geometry, double x, double y)
        {
            var post = await context.Sta.Invoke(_ => Input.ResolveMoveWindowMouse(destination, geometry, x, y, context),
                context.Cancellation);
            return new(async () => Moved(destination, await context.Sta.Invoke(_ => post(), context.Cancellation)), Site(destination, geometry, x, y));
        }
    }

    private async Task<ResolvedOperation> ResolveClick(ClientState state, JsonElement parameters, RequestContext context)
    {
        var app = state.App(String(parameters, "appHandle"));
        var window = Selected(app, parameters, context);
        int? hold = null;
        if (parameters.TryGetProperty("holdMs", out var duration))
        {
            if (!duration.TryGetInt32(out var value) || value > context.Config.MaxClickHoldMs)
                throw new NativeFailure("INVALID_ARGUMENT", "The requested click exceeds maxClickHoldMs");
            hold = value;
        }
        var button = OptionalString(parameters, "mouseButton") ?? "left";
        var count = parameters.TryGetProperty("clickCount", out var clickCount) ? clickCount.GetInt32() : 1;
        var modifiers = Modifiers(parameters);
        var pointer = await ResolvePointerTargetAsync(app, window, parameters, context);
        var site = new PointerSite(app, pointer.Window, pointer.Geometry,
            new(pointer.Window.Id, pointer.X, pointer.Y, new PointerGesture.Click(count, hold ?? 0)));
        void OnPointerDown() => activity.PointerDown(state.Connection, window.Id, window.ProcessId);

        var useSystemInput = Flag(parameters, "useSystemInput");
        // Held clicks and window messages already notified peers on button-down.
        ActionResult Clicked(nint before)
        {
            activity.Dispatch(state.Connection, app.Handle, window.Id, window.ProcessId, notifyPeers: useSystemInput && hold is null);
            return SampleActionResult(before);
        }
        if (useSystemInput)
        {
            DesktopSession.RequireInteractive();
            if (hold is { } held)
            {
                var press = Input.ResolveHoldClick(app, pointer.Window, pointer.Geometry, pointer.X, pointer.Y, button, count, modifiers,
                    held, context, OnPointerDown);
                return new(async () =>
                {
                    var before = Win32.GetForegroundWindow();
                    await press();
                    return Clicked(before);
                }, site);
            }
            var click = Input.ResolveClick(app, pointer.Window, pointer.Geometry, pointer.X, pointer.Y, button, count, modifiers, context);
            return new(() =>
            {
                var before = Win32.GetForegroundWindow();
                click();
                return Task.FromResult<object>(Clicked(before));
            }, site);
        }
        var post = await context.Sta.Invoke(_ => Input.ResolveClickWindowMouse(pointer.Window, pointer.Geometry, pointer.X, pointer.Y,
            button, count, modifiers, hold, context, OnPointerDown), context.Cancellation);
        return new(async () => { await context.Sta.Invoke(post, context.Cancellation); return Clicked(0); }, site);
    }

    private async Task<ResolvedOperation> ResolveDrag(ClientState state, JsonElement parameters, RequestContext context)
    {
        var app = state.App(String(parameters, "appHandle"));
        var window = Selected(app, parameters, context);
        if (OptionalString(parameters, "snapshotId") is { } snapshot) Accessibility.RequireSnapshot(app, snapshot, window.Id);
        void OnPointerDown() => activity.PointerDown(state.Connection, window.Id, window.ProcessId);

        var button = OptionalString(parameters, "mouseButton") ?? "left";
        var modifiers = Modifiers(parameters);
        var fromX = parameters.GetProperty("fromX").GetDouble();
        var fromY = parameters.GetProperty("fromY").GetDouble();
        var toX = parameters.GetProperty("toX").GetDouble();
        var toY = parameters.GetProperty("toY").GetDouble();
        var durationMs = parameters.GetProperty("durationMs").GetInt32();
        var steps = parameters.GetProperty("steps").GetInt32();
        PointerSite Site(WindowGeometry geometry) =>
            new(app, window, geometry, new(window.Id, fromX, fromY, new PointerGesture.Drag(toX, toY, durationMs)));
        ActionResult Dragged(nint before)
        {
            activity.Dispatch(state.Connection, app.Handle, window.Id, window.ProcessId, notifyPeers: false);
            return SampleActionResult(before);
        }
        if (Flag(parameters, "useSystemInput"))
        {
            DesktopSession.RequireInteractive();
            var (observed, drag) = Input.ResolveDrag(app, window, fromX, fromY, toX, toY, button, modifiers, durationMs, steps, context,
                OnPointerDown);
            return new(async () =>
            {
                var before = Win32.GetForegroundWindow();
                await drag();
                return Dragged(before);
            }, Site(observed));
        }
        var geometry = window.RequireObservation(app, context);
        var post = await context.Sta.Invoke(_ => Input.ResolveDragWindowMouse(window, geometry, fromX, fromY, toX, toY,
            button, modifiers, durationMs, steps, context, OnPointerDown), context.Cancellation);
        return new(async () => { await context.Sta.Invoke(post, context.Cancellation); return Dragged(0); }, Site(geometry));
    }
}
