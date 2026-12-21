// Window queries and placement for overlays, in physical pixels.
using System.Runtime.InteropServices;

namespace DeepSeek.Cua.Animations;

internal static class Win32
{
    [StructLayout(LayoutKind.Sequential)] internal struct Rect
    {
        internal int Left, Top, Right, Bottom;
        internal int Width => Right - Left;
        internal int Height => Bottom - Top;
        internal bool CanShowFeedback(double scale) => scale > 0 && Width >= 80 * scale && Height >= 80 * scale;
    }

    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] internal static extern nint GetWindowLongPtr(nint window, int index);
    [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(nint window, out uint processId);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] internal static extern bool IsWindowVisible(nint window);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] internal static extern bool IsIconic(nint window);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] internal static extern bool GetWindowRect(nint window, out Rect rectangle);
    [DllImport("dwmapi.dll")] internal static extern int DwmGetWindowAttribute(nint window, int attribute, out Rect rectangle, int size);
    [DllImport("dwmapi.dll")] internal static extern int DwmGetWindowAttribute(nint window, int attribute, out int value, int size);
    [DllImport("user32.dll")] internal static extern nint MonitorFromWindow(nint window, uint flags);
    [DllImport("shcore.dll")] internal static extern int GetDpiForMonitor(nint monitor, int type, out uint x, out uint y);
    /// Device pixels per device-independent pixel on the monitor showing most of `window`, or 0 when unavailable.
    /// A per-monitor-aware overlay over `window` has this scale, whatever DPI awareness `window` declares. Call it
    /// from a per-monitor-aware thread.
    internal static double DisplayScale(nint window) =>
        GetDpiForMonitor(MonitorFromWindow(window, 2), 0, out var dpi, out _) == 0 ? dpi / 96.0 : 0;
    [DllImport("user32.dll")] internal static extern nint SetThreadDpiAwarenessContext(nint context);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] internal static extern bool ShowWindowAsync(nint window, int command);
}

/// A window that overlays follow, with the process that owned its handle when the animator resolved it.
internal sealed record TargetWindow(nint Handle, uint ProcessId)
{
    /// The window that has `handle`, or null when no window has it.
    internal static TargetWindow? Find(nint handle) =>
        Win32.GetWindowThreadProcessId(handle, out var processId) != 0 ? new(handle, processId) : null;

    /// The visible window bounds in physical pixels while the handle still belongs to this process.
    internal bool TryBounds(out Win32.Rect bounds)
    {
        bounds = default;
        return IsCurrent && IsOnScreen(Handle) &&
            (Win32.DwmGetWindowAttribute(Handle, 9, out bounds, 16) == 0 || Win32.GetWindowRect(Handle, out bounds));
    }

    /// False once the window is destroyed or another process's window has taken its handle.
    internal bool IsCurrent => Win32.GetWindowThreadProcessId(Handle, out var processId) != 0 && processId == ProcessId;

    internal static bool IsOnScreen(nint handle) => Win32.IsWindowVisible(handle) && !Win32.IsIconic(handle)
        && (Win32.DwmGetWindowAttribute(handle, 14, out int cloaked, sizeof(int)) != 0 || cloaked == 0);
}
