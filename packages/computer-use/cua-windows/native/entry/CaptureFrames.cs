// A WGC surface has the frame pool's dimensions. A mismatch means clipping or undefined padding.
using DeepSeek.Cua.Protocol;
using global::Windows.Graphics;

namespace DeepSeek.Cua.Windows;

internal static class CaptureFrames
{
    /// <summary>Returns one complete bitmap owned by the caller. All frame pool sizes share one deadline.</summary>
    internal static async Task<TBitmap> Read<TFrame, TBitmap>(SizeInt32 initial, Func<TFrame?> next,
        Func<TFrame, SizeInt32> contentSize, Action<SizeInt32> resize, Func<TFrame, Task<TBitmap>> copy,
        NativeConfig config, Func<TimeSpan> elapsed, CancellationToken cancellation)
        where TFrame : class, IDisposable where TBitmap : IDisposable
    {
        var size = initial;
        SizeInt32? last = null;
        while (elapsed().TotalMilliseconds < config.ScreenshotTimeoutMs)
        {
            cancellation.ThrowIfCancellationRequested();
            if (next() is { } frame)
            {
                SizeInt32 content;
                using (frame)
                {
                    content = contentSize(frame);
                    if (content.Width == size.Width && content.Height == size.Height)
                    {
                        // Keep the frame alive until GPU readback settles, even after cancellation.
                        var bitmap = await copy(frame);
                        if (!cancellation.IsCancellationRequested) return bitmap;
                        bitmap.Dispose();
                        cancellation.ThrowIfCancellationRequested();
                    }
                }

                last = content;
                if (content.Width > 0 && content.Height > 0)
                {
                    // Recreate discards the old buffers, so return the checked-out frame first.
                    cancellation.ThrowIfCancellationRequested();
                    resize(content);
                    size = content;
                }
            }
            if (elapsed().TotalMilliseconds + config.PollIntervalMs >= config.ScreenshotTimeoutMs) break;
            await Task.Delay(config.PollIntervalMs, cancellation).ConfigureAwait(false);
        }
        cancellation.ThrowIfCancellationRequested();
        if (last is { } final)
            throw new NativeFailure("WINDOW_CHANGED",
                $"No complete capture frame arrived after {(long)elapsed().TotalMilliseconds} ms (initial {initial.Width}x{initial.Height}, last content {final.Width}x{final.Height}). Capture the window again once its size is stable.");
        throw new NativeFailure("SCREENSHOT_TIMEOUT", "No capture frame arrived before the deadline; the window may be minimized, closed, or unavailable for capture");
    }
}
