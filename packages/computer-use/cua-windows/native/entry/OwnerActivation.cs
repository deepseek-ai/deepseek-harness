// The harness asks the helper to bring its own application forward before a system-input approval question.
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class OwnerActivation
{
    /// <summary>Bring the application that presents the requesting harness to the front, restoring its window when
    /// minimized. Returns false without switching when the application is gone, has no visible window, already holds
    /// the foreground, or Windows refuses the foreground request.</summary>
    internal static object Activate(int pid, RequestContext context)
    {
        context.Check();
        var windows = new List<nint>();
        var enumerated = Win32.EnumWindows((window, _) =>
        {
            if (context.Cancellation.IsCancellationRequested) return false;
            Win32.GetWindowThreadProcessId(window, out var owner);
            if (owner == (uint)pid && DesktopWindows.Eligible(window)) windows.Add(window);
            return true;
        }, 0);
        context.Check();
        if (!enumerated) throw new NativeFailure("APP_DISCOVERY_FAILED", "Windows could not enumerate top-level windows; retry when the desktop is available");
        if (windows.Count == 0 || windows.Contains(Win32.GetAncestor(Win32.GetForegroundWindow(), 2)))
            return new { activated = false };
        // EnumWindows reports top-level windows in z-order, so the first candidate is the one the user saw last.
        var target = windows[0];
        if (Win32.IsIconic(target)) Win32.ShowWindowAsync(target, 9);
        return new { activated = Win32.SetForegroundWindow(target) };
    }
}
