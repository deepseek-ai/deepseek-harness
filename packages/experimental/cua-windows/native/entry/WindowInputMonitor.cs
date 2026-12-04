// Passive click and wheel attribution for observed windows. Coordinates are used only for the current hit test.
using System.Diagnostics;
using System.Runtime.InteropServices;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed class WindowInputMonitor : IDisposable
{
    private readonly WindowActivity activity;
    private readonly HookProc callback;
    private nint hook;
    private delegate nint HookProc(int code, nuint message, nint data);
    [StructLayout(LayoutKind.Sequential)]
    private struct MouseEvent { internal Win32.Point Point; internal uint MouseData, Flags, Time; internal nuint Extra; }
    [DllImport("user32.dll", SetLastError = true)] private static extern nint SetWindowsHookExW(int id, HookProc callback, nint module, uint thread);
    [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(nint hook);
    [DllImport("user32.dll")] private static extern nint CallNextHookEx(nint hook, int code, nuint message, nint data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern nint GetModuleHandleW(string? module);

    internal WindowInputMonitor(WindowActivity activity) { this.activity = activity; callback = Receive; }

    internal void Update()
    {
        if (activity.HasInterests && hook == 0)
        {
            hook = SetWindowsHookExW(14, callback, GetModuleHandleW(null), 0);
            if (hook == 0) throw new NativeFailure("INPUT_UNAVAILABLE", "Windows could not observe clicks and scrolling on the selected windows");
        }
        else if (!activity.HasInterests) Dispose();
    }

    private nint Receive(int code, nuint message, nint data)
    {
        if (code >= 0 && message is 0x0201 or 0x0204 or 0x0207 or 0x020B or 0x020A or 0x020E)
        {
            try
            {
                var input = Marshal.PtrToStructure<MouseEvent>(data);
                if ((input.Flags & 1) == 0 || input.Extra != DesktopActivity.AgentInputTag)
                {
                    var thread = new Win32.GuiThreadInfo { Size = (uint)Marshal.SizeOf<Win32.GuiThreadInfo>() };
                    if (Win32.GetGUIThreadInfo(0, ref thread))
                    {
                        var target = thread.Capture != 0 ? thread.Capture : Win32.WindowFromPoint(input.Point);
                        if (message is 0x020A or 0x020E)
                        {
                            // The legacy hybrid route has no unambiguous cross-process target; omit its notice.
                            if (!Win32.SystemParametersInfo(0x201C, 0, out var route, 0) || route == 1) target = 0;
                            else if (route == 0) target = thread.Focus;
                            else if (route != 2) target = 0;
                        }
                        var root = Win32.GetAncestor(target, 2);
                        if (root != 0 && Win32.GetWindowThreadProcessId(root, out var process) != 0)
                        {
                            var ageMs = DesktopActivity.GetTickCount64() - DesktopActivity.Expand(input.Time);
                            activity.Record(null, root, process, Stopwatch.GetTimestamp() - ageMs * Stopwatch.Frequency / 1000);
                        }
                    }
                }
            }
            catch (Exception error) { NativeServer.Report("INPUT_UNAVAILABLE", error); }
        }
        return CallNextHookEx(hook, code, message, data);
    }

    public void Dispose()
    {
        if (hook == 0) return;
        if (!UnhookWindowsHookEx(hook)) throw new NativeFailure("INPUT_UNAVAILABLE", "Windows could not release click and scroll observation");
        hook = 0;
    }
}
