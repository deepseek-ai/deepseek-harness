// Exercise the screenshot reader without an interactive desktop or a GPU.
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;
using Windows.Graphics;

internal static class CaptureFrameChecks
{
    private sealed class Frame(int width, int height) : IDisposable
    {
        internal readonly SizeInt32 Size = new() { Width = width, Height = height };
        internal bool Disposed { get; private set; }
        public void Dispose() => Disposed = true;
    }

    internal static async Task Run(Action<bool, string> check, NativeConfig config)
    {
        var initial = new SizeInt32 { Width = 800, Height = 600 };
        var waiting = new Queue<Frame?>();
        var resized = new List<(int, int)>();
        var copied = new List<Frame>();
        var elapsed = TimeSpan.Zero;
        Frame? current = null;

        Task<MemoryStream> Read() => CaptureFrames.Read(initial, () => current = waiting.Dequeue(), frame => frame.Size,
            size =>
            {
                check(current is { Disposed: true }, "A mismatched frame is released before resizing its pool");
                resized.Add((size.Width, size.Height));
            }, frame =>
            {
                check(!frame.Disposed, "The matching frame is live during readback");
                copied.Add(frame);
                return Task.FromResult(new MemoryStream());
            }, config, () => elapsed, CancellationToken.None);

        foreach (var (width, height) in new[] { (808, 600), (800, 584) })
        {
            resized.Clear();
            copied.Clear();
            var empty = new Frame(0, height);
            var complete = new Frame(width, height);
            waiting.Enqueue(null);
            waiting.Enqueue(empty);
            waiting.Enqueue(new(width, height));
            waiting.Enqueue(complete);
            using var bitmap = await Read();
            check(empty.Disposed && resized.SequenceEqual([(width, height)]), "Only a positive content size resizes the pool");
            check(copied.SequenceEqual([complete]) && complete.Disposed && bitmap.CanRead,
                "Only the frame matching the resized pool reaches the caller as a bitmap");
        }

        elapsed = TimeSpan.FromMilliseconds(config.ScreenshotTimeoutMs - config.PollIntervalMs);
        foreach (var frame in new Frame?[] { new(810, 610), null })
        {
            waiting.Enqueue(frame);
            try { using var unexpected = await Read(); throw new Exception("Expected the frame wait to expire"); }
            catch (NativeFailure error)
            {
                if (frame is null) check(error.Code == "SCREENSHOT_TIMEOUT", "No frames arrived before the deadline");
                else check(error.Code == "WINDOW_CHANGED" && error.Message.Contains("800x600") && error.Message.Contains("810x610"),
                    "A resize keeps the original deadline and reports the initial and last content sizes");
            }
        }

        using var cancellation = new CancellationTokenSource();
        var matching = new Frame(800, 600);
        var readback = new TaskCompletionSource<MemoryStream>(TaskCreationOptions.RunContinuationsAsynchronously);
        var pending = CaptureFrames.Read(initial, () => matching, frame => frame.Size,
            _ => throw new Exception("A matching frame needs no resize"), _ => readback.Task,
            config, () => TimeSpan.Zero, cancellation.Token);
        cancellation.Cancel();
        check(!pending.IsCompleted && !matching.Disposed, "Cancellation leaves the frame live during GPU readback");
        using var cancelledBitmap = new MemoryStream();
        readback.SetResult(cancelledBitmap);
        try { await pending; throw new Exception("Cancelled readback returned a bitmap"); }
        catch (OperationCanceledException error)
        {
            check(error.CancellationToken == cancellation.Token && matching.Disposed && !cancelledBitmap.CanRead,
                "Cancelled readback releases both the frame and the bitmap");
        }
    }
}
