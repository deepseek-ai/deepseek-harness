// A request that asks for it tells the client when it is about to act; pointer input then waits for the client's answer.
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

/// <summary>Pointer input that an operation posts: a move, <c>Count</c> presses of which a single one lasts
/// <c>HoldMs</c> milliseconds, or a press dragged to (<c>ToX</c>, <c>ToY</c>) over <c>DurationMs</c> milliseconds.</summary>
internal abstract record PointerGesture
{
    private PointerGesture() { }
    internal sealed record Move : PointerGesture;
    internal sealed record Click(int Count, int HoldMs) : PointerGesture;
    internal sealed record Drag(double ToX, double ToY, int DurationMs) : PointerGesture;

    /// <summary>Milliseconds that the gesture itself takes once it starts: every press of a click, or the drag.</summary>
    internal long Milliseconds => this switch
    {
        Click click => (long)click.Count * click.HoldMs,
        Drag drag => drag.DurationMs,
        _ => 0,
    };
}

/// <summary>Where and how an operation acts: a position in the physical pixels of window <c>WindowId</c>, and the
/// gesture there.</summary>
internal readonly record struct PointerTarget(nint WindowId, double X, double Y, PointerGesture Gesture);

/// <summary>One connection's <c>prepare</c> frames. A request that carries <c>prepare: true</c> sends one frame once
/// it has passed its checks and is about to act. A frame with pointer input says that the request waits, and that
/// request acts after the client answers <c>dispatch</c>; every other request acts at once.</summary>
internal sealed class OperationPrepare(Func<object, Task> send)
{
    private TaskCompletionSource<bool>? answer;

    /// <summary>The longest that a request waits for the client's answer to its <c>prepare</c> frame.</summary>
    internal static readonly TimeSpan MaxWait = TimeSpan.FromSeconds(2);

    /// <summary>How long a request that has run for <paramref name="elapsed"/> may still wait for the client's answer:
    /// <see cref="MaxWait"/>, or less when the request would otherwise pass the instant one second before its
    /// deadline, less the time that <paramref name="gesture"/> itself takes.</summary>
    internal static TimeSpan WaitLimit(int timeoutMs, TimeSpan elapsed, PointerGesture gesture)
    {
        var beforeDeadline = TimeSpan.FromMilliseconds(timeoutMs - 1000 - gesture.Milliseconds) - elapsed;
        return beforeDeadline < MaxWait ? beforeDeadline : MaxWait;
    }

    /// <summary>Whether the position of <paramref name="target"/> lies inside a window of the given size. The center of
    /// an element can lie outside its window; the <c>prepare</c> frame of such an operation carries no pointer input.</summary>
    internal static bool InWindow(PointerTarget target, double width, double height) =>
        target.X >= 0 && target.Y >= 0 && target.X < width && target.Y < height;

    /// <summary>Refuses a window whose pixel rectangle or DPI differs from what the operation resolved.</summary>
    internal static void RequireUnchanged(Win32.Rect before, uint beforeDpi, Win32.Rect current, uint currentDpi)
    {
        if (current.Left != before.Left || current.Top != before.Top || current.Right != before.Right
            || current.Bottom != before.Bottom || currentDpi != beforeDpi)
            throw new NativeFailure("WINDOW_CHANGED", "The window moved, resized or changed display scale before input; read fresh state");
    }

    /// <summary>Runs every operation. <paramref name="resolve"/> makes every check that can refuse the operation
    /// before it acts and returns the operation to perform. A request that asked for a <c>prepare</c> frame, for which
    /// <paramref name="operationPrepare"/> is present, then sends it with the pointer input that
    /// <paramref name="target"/> reads from the operation; <paramref name="target"/> returns null for an operation
    /// without a position in a window that the request names. Only a frame with pointer input waits for the client,
    /// and only while the request has time to wait. That wait runs through <paramref name="outside"/>, which gives up
    /// the request's turn among the helper's operations while it waits and takes a turn again before it returns; it
    /// throws when the request is cancelled or is refused a turn. Other requests can act during the wait, so after it
    /// <paramref name="verify"/> refuses an operation whose window changed, and <paramref name="resolve"/> runs
    /// again and makes every check again. <paramref name="perform"/> acts on the operation resolved last.</summary>
    internal static async Task<TResult> Execute<TOperation, TResult>(OperationPrepare? operationPrepare, string requestId,
        int timeoutMs, Func<TimeSpan> elapsed, CancellationToken cancellation, Func<Func<Task>, Task> outside,
        Func<Task<TOperation>> resolve, Func<TOperation, PointerTarget?> target, Action<TOperation> verify,
        Func<TOperation, Task<TResult>> perform)
    {
        var operation = await resolve();
        // The only place that sends a prepare frame. A request that did not ask for one does not reach target, so
        // it reads no window or element bounds for it.
        if (operationPrepare is not null)
        {
            var pointer = target(operation);
            if (pointer is { } waited && WaitLimit(timeoutMs, elapsed(), waited.Gesture) is var limit && limit > TimeSpan.Zero)
            {
                await outside(() => operationPrepare.Wait(Frame(requestId, pointer, wait: true), limit, cancellation));
                verify(operation);
                operation = await resolve();
            }
            else await operationPrepare.Send(Frame(requestId, pointer, wait: false));
        }
        return await perform(operation);
    }

    /// <summary>Sends a frame that the request does not wait on. The operation proceeds when the frame cannot be
    /// written: its reply reports a broken connection, and a release must still reach its key or button.</summary>
    internal async Task Send(object frame)
    {
        try { await send(frame); }
        catch (Exception error) when (error is IOException or ObjectDisposedException or OperationCanceledException)
        {
            _ = error; // Nobody waits for this frame, so its loss must not stop the operation.
        }
    }

    /// <summary>Sends <paramref name="frame"/>, then returns when the client answers <c>dispatch</c> or when
    /// <paramref name="limit"/> has elapsed. A cancelled request throws.</summary>
    internal async Task Wait(object frame, TimeSpan limit, CancellationToken cancellation)
    {
        var pending = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        Volatile.Write(ref answer, pending);
        try
        {
            using var expiry = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
            expiry.CancelAfter(limit);
            using (expiry.Token.Register(() => pending.TrySetResult(false)))
            {
                await send(frame);
                await pending.Task;
            }
            cancellation.ThrowIfCancellationRequested();
        }
        finally { Volatile.Write(ref answer, null); }
    }

    /// <summary>The client answered the <c>prepare</c> frame of the active request; a call without a pending wait does nothing.</summary>
    internal void Dispatch() => Volatile.Read(ref answer)?.TrySetResult(true);

    /// <summary>The <c>prepare</c> frame of request <paramref name="requestId"/>: whether the request waits for the
    /// client's answer, and the pointer input of <paramref name="target"/> when the operation has one.</summary>
    internal static object Frame(string requestId, PointerTarget? target, bool wait)
    {
        if (target is not { } pointer) return new { type = "prepare", requestId, wait };
        object gesture = pointer.Gesture switch
        {
            PointerGesture.Click click => new { kind = "click", count = click.Count, holdMs = click.HoldMs },
            PointerGesture.Drag drag => new { kind = "drag", toX = drag.ToX, toY = drag.ToY, durationMs = drag.DurationMs },
            _ => new { kind = "move" },
        };
        return new { type = "prepare", requestId, wait, pointer = new { x = pointer.X, y = pointer.Y, gesture } };
    }
}
