// Attribute button presses and wheel input from WM_INPUT to an observed top-level window.
using System.Runtime.InteropServices;

namespace DeepSeek.Cua.Windows;

[Flags]
internal enum RawMouseButtons : ushort
{
    LeftDown = 0x0001, RightDown = 0x0004, MiddleDown = 0x0010, Button4Down = 0x0040, Button5Down = 0x0100,
    Wheel = 0x0400, HorizontalWheel = 0x0800,
}

internal static class WindowInputMonitor
{
    private const RawMouseButtons Press = RawMouseButtons.LeftDown | RawMouseButtons.RightDown | RawMouseButtons.MiddleDown
        | RawMouseButtons.Button4Down | RawMouseButtons.Button5Down;
    private const RawMouseButtons Scroll = RawMouseButtons.Wheel | RawMouseButtons.HorizontalWheel;
    private const uint SpiGetMouseWheelRouting = 0x201C, RouteFocus = 0, RoutePointer = 2;
    private const uint RootAncestor = 2;
    [DllImport("user32.dll")] private static extern uint GetMessagePos();

    internal static void Mouse(WindowActivity activity, RawMouseButtons buttons, long time)
    {
        if ((buttons & (Press | Scroll)) == 0 || !activity.HasInterests) return;
        var thread = new Win32.GuiThreadInfo { Size = (uint)Marshal.SizeOf<Win32.GuiThreadInfo>() };
        if (!Win32.GetGUIThreadInfo(0, ref thread)) return;
        var position = GetMessagePos();
        var target = thread.Capture;
        if (target == 0) target = Win32.WindowFromPoint(new() { X = (short)position, Y = (short)(position >> 16) });
        if ((buttons & Scroll) != 0)
        {
            if (!Win32.SystemParametersInfo(SpiGetMouseWheelRouting, 0, out var route, 0)) return;
            if (route == RouteFocus) target = thread.Focus;
            else if (route != RoutePointer) return;
        }
        var root = Win32.GetAncestor(target, RootAncestor);
        if (root != 0 && Win32.GetWindowThreadProcessId(root, out var process) != 0)
            activity.Record(null, root, process, time);
    }
}
