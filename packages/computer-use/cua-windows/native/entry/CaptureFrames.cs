using DeepSeek.Cua.Protocol;
using global::Windows.Graphics;
using global::Windows.Graphics.Imaging;

namespace DeepSeek.Cua.Windows;

internal static class CaptureFrames
{
    // On Windows 10 the surface can include invisible resize borders. WGC places the content at (0, 0).
    internal static BitmapBounds ContentBounds(SizeInt32 surface, SizeInt32 content)
    {
        if (content.Width <= 0 || content.Height <= 0 || content.Width > surface.Width || content.Height > surface.Height)
            throw new NativeFailure("WINDOW_CHANGED",
                $"Frame content ({content.Width}x{content.Height}) is empty or exceeds the capture surface ({surface.Width}x{surface.Height}). Capture the window again.");
        return new() { Width = (uint)content.Width, Height = (uint)content.Height };
    }
}
