// Pointer operations support window messages and foreground system input.
using System.Text.Json;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed partial class DesktopExecutor
{
    private async Task<(WindowState Window, double X, double Y)> ResolvePointerTargetAsync(
        AppState app, WindowState window, JsonElement parameters, RequestContext context)
    {
        if (!parameters.TryGetProperty("elementId", out var elementId)) return Coordinate(app, window, parameters);
        return await context.Mta.Invoke(() =>
        {
            var element = Accessibility.Element(app, window, String(parameters, "snapshotId"), elementId.GetString()!, context);
            var bounds = context.Ax(() => element.Element.Current.BoundingRectangle);
            if (bounds.IsEmpty) throw new NativeFailure("UNSUPPORTED", "The element has no pointer bounds");
            var geometry = element.Window.RequireObservation(app, context);
            return (element.Window, bounds.X + bounds.Width / 2 - geometry.Pixels.Left,
                bounds.Y + bounds.Height / 2 - geometry.Pixels.Top);
        }, context.Cancellation);
    }

    private async Task<HoverResult> MouseMove(ClientState state, JsonElement parameters, RequestContext context)
    {
        var app = state.App(String(parameters, "appHandle"));
        var pointer = await ResolvePointerTargetAsync(app, Selected(app, parameters, context), parameters, context);
        var result = Flag(parameters, "useSystemInput")
            ? Input.MouseMove(app, pointer.Window, pointer.X, pointer.Y, context)
            : await context.Sta.Invoke(_ => Input.MoveWindowMouse(app, pointer.Window, pointer.X, pointer.Y, context), context.Cancellation);
        activity.Dispatch(state.Connection, app.Handle, pointer.Window.Id, pointer.Window.ProcessId);
        return result;
    }

    private async Task<ActionResult> Click(ClientState state, JsonElement parameters, RequestContext context)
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
        void OnPointerDown() => activity.PointerDown(state.Connection, window.Id, window.ProcessId);

        nint before = 0;
        var useSystemInput = Flag(parameters, "useSystemInput");
        if (useSystemInput)
        {
            before = Win32.GetForegroundWindow();
            DesktopSession.RequireInteractive();
            if (hold is { } held)
                await Input.HoldClick(app, pointer.Window, pointer.X, pointer.Y, button, count, modifiers, held, context, OnPointerDown);
            else
                Input.Click(app, pointer.Window, pointer.X, pointer.Y, button, count, modifiers, context);
        }
        else
        {
            await context.Sta.Invoke(() => Input.ClickWindowMouse(app, pointer.Window, pointer.X, pointer.Y,
                button, count, modifiers, hold, context, OnPointerDown), context.Cancellation);
        }
        // Held clicks and window messages already notified peers on button-down.
        activity.Dispatch(state.Connection, app.Handle, window.Id, window.ProcessId, notifyPeers: useSystemInput && hold is null);
        return SampleActionResult(before);
    }

    private async Task<ActionResult> Drag(ClientState state, JsonElement parameters, RequestContext context)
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
        nint before = 0;
        if (Flag(parameters, "useSystemInput"))
        {
            before = Win32.GetForegroundWindow();
            DesktopSession.RequireInteractive();
            await Input.Drag(app, window, fromX, fromY, toX, toY, button, modifiers, durationMs, steps, context, OnPointerDown);
        }
        else
        {
            await context.Sta.Invoke(() => Input.DragWindowMouse(app, window, fromX, fromY, toX, toY,
                button, modifiers, durationMs, steps, context, OnPointerDown), context.Cancellation);
        }
        activity.Dispatch(state.Connection, app.Handle, window.Id, window.ProcessId, notifyPeers: false);
        return SampleActionResult(before);
    }
}
