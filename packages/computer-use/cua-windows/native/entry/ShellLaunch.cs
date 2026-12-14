using System.Runtime.InteropServices;
using DeepSeek.Cua.Protocol;
using Microsoft.Win32.SafeHandles;

namespace DeepSeek.Cua.Windows;

internal static class ShellLaunch
{
    private const uint SeeMaskNoCloseProcess = 0x00000040;
    private const uint SeeMaskNoAsync = 0x00000100;
    private const uint SeeMaskFlagNoUi = 0x00000400;

    internal static SafeProcessHandle? Launch(string target)
    {
        var info = new ExecuteInfo
        {
            Size = Marshal.SizeOf<ExecuteInfo>(),
            Mask = SeeMaskNoCloseProcess | SeeMaskNoAsync | SeeMaskFlagNoUi,
            Verb = "open",
            File = target,
            Directory = Path.IsPathFullyQualified(target) ? Path.GetDirectoryName(target) : null,
            Show = 4,
        };
        var succeeded = ShellExecuteExW(ref info);
        var error = Marshal.GetLastWin32Error();
        var process = info.Process == 0 ? null : new SafeProcessHandle(info.Process, ownsHandle: true);
        if (succeeded) return process;
        process?.Dispose();
        throw new NativeFailure("LAUNCH_FAILED", $"Windows could not confirm application launch (Win32 {error}); inspect listApps before retrying");
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ExecuteInfo
    {
        internal int Size;
        internal uint Mask;
        internal nint Window;
        internal string? Verb, File, Parameters, Directory;
        internal int Show;
        internal nint Instance, IdList;
        internal string? Class;
        internal nint ClassKey;
        internal uint HotKey;
        internal nint IconOrMonitor, Process;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ShellExecuteExW(ref ExecuteInfo info);
}

internal sealed class LaunchedProcess(SafeProcessHandle process, string appId) : IDisposable
{
    private readonly uint processId = GetProcessId(process);

    internal bool IsRunning => WaitForSingleObject(process, 0) switch
    {
        0 => false,
        0x00000102 => true,
        _ => throw new NativeFailure("APP_IDENTITY_UNAVAILABLE", "The launched process lifetime could not be verified; select the application again"),
    };

    internal bool Matches(string windowAppId, uint windowProcessId)
        => processId != 0 && windowProcessId == processId
            && string.Equals(windowAppId, appId, StringComparison.Ordinal) && IsRunning;

    public void Dispose() => process.Dispose();

    [DllImport("kernel32.dll")]
    private static extern uint GetProcessId(SafeProcessHandle process);
    [DllImport("kernel32.dll")]
    private static extern uint WaitForSingleObject(SafeProcessHandle handle, uint milliseconds);
}
