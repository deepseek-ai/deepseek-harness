using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class SharedRuntime
{
    private const uint CreateBreakawayFromJob = 0x01000000;
    private const uint CreateNoWindow = 0x08000000;

    internal static string PipeName(string runtime)
    {
        using var identity = WindowsIdentity.GetCurrent();
        using var process = Process.GetCurrentProcess();
        var user = identity.User?.Value ?? throw new NativeFailure("NATIVE_STARTUP", "The Windows user identity is unavailable");
        var scope = Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes($"{user}:{process.SessionId}")));
        return $"dsh-cua-{scope}-{runtime}";
    }

    internal static string JobName(string runtime) => @"Local\" + PipeName(runtime) + "-job";

    internal static async Task Connect(string launcherId, string runtime, int timeoutMs, int graceMs, int hostProcessId)
    {
        // The service ends when the last Job handle closes. A Windows Host holds a copy until it exits;
        // a WSL Host cannot hold Windows handles, so this connector's handle is then the only one for that Host.
        using var job = SharedJob.OpenOrCreate(JobName(runtime));
        if (hostProcessId != 0) job.HandTo(hostProcessId);
        using var deadline = new CancellationTokenSource(timeoutMs);
        using var pipe = new NamedPipeClientStream(".", PipeName(runtime), PipeDirection.InOut, PipeOptions.Asynchronous);
        try { pipe.Connect(0); }
        catch (TimeoutException)
        {
            deadline.Token.ThrowIfCancellationRequested();
            StartSharedService(Environment.ProcessPath!, runtime, timeoutMs, graceMs);
            await pipe.ConnectAsync(deadline.Token);
        }
        var pid = VerifyServer(pipe, runtime);
        var hello = JsonSerializer.SerializeToUtf8Bytes(new { type = "lease", runtimeKey = runtime }, WireJson.Options);
        await pipe.WriteAsync(hello, deadline.Token);
        await pipe.WriteAsync("\n"u8.ToArray(), deadline.Token);
        var reader = new FrameReader(pipe);
        var line = await reader.ReadAsync(8192, deadline.Token)
            ?? throw new NativeFailure("NATIVE_EOF", "The shared service exited during connection");
        var ready = WireJson.Parse(line);
        if (ready.GetProperty("runtimeKey").GetString() != runtime || ready.GetProperty("pid").GetInt32() != pid)
            throw new NativeFailure("NATIVE_PROTOCOL", "The shared service returned a different process identity");
        Console.WriteLine(JsonSerializer.Serialize(new
        {
            type = "ready", protocol = 1, runtimeKey = runtime, pid,
            instanceId = ready.GetProperty("instanceId").GetString(), launcherId, endpoint = @"\\.\pipe\" + PipeName(runtime),
        }, WireJson.Options));
        await Console.Out.FlushAsync();
        // Console.In's synchronized reader can block before it returns an asynchronous result.
        var parent = Task.Run<string?>(() => Console.In.ReadLine());
        var stopped = reader.ReadAsync(8192, CancellationToken.None);
        if (await Task.WhenAny(parent, stopped) == stopped)
            throw new NativeFailure("NATIVE_EXITED", "The shared desktop service stopped; select applications again");
        await parent;
    }

    // The shared service outlives its connector while other Hosts lease it. Its parent Job permits
    // explicit breakaway, so the service stays outside this connector's kill-on-close Job and only
    // the named lifetime Job decides when it ends.
    private static void StartSharedService(string executable, string runtime, int timeoutMs, int graceMs)
    {
        var commandLine = new StringBuilder(
            $"\"{executable}\" --shared-server --runtime-key {runtime} --connect-timeout-ms {timeoutMs} --grace-ms {graceMs}");
        var startup = new StartupInfo { Size = Marshal.SizeOf(typeof(StartupInfo)) };
        if (!CreateProcessW(executable, commandLine, 0, 0, false, CreateBreakawayFromJob | CreateNoWindow,
                0, Path.GetDirectoryName(executable), ref startup, out var process))
            throw Marshal.GetExceptionForHR(Marshal.GetHRForLastWin32Error());
        if (process.Thread != 0) Win32.CloseHandle(process.Thread);
        if (process.Process != 0) Win32.CloseHandle(process.Process);
    }

    // Windows owns the named pipe; WSL forwards the unchanged protocol over standard streams.
    internal static async Task Bridge(string runtime, int timeoutMs)
    {
        using var deadline = new CancellationTokenSource(timeoutMs);
        using var pipe = new NamedPipeClientStream(".", PipeName(runtime), PipeDirection.InOut,
            PipeOptions.Asynchronous);
        await pipe.ConnectAsync(deadline.Token);
        VerifyServer(pipe, runtime);
        using var input = Console.OpenStandardInput();
        using var output = Console.OpenStandardOutput();
        // Inherited standard-input handles can be synchronous; never block pipe output on their reads.
        var upload = Task.Run(() => input.CopyToAsync(pipe));
        var download = pipe.CopyToAsync(output);
        try
        {
            var completed = await Task.WhenAny(upload, download);
            await completed;
            await output.FlushAsync();
        }
        finally
        {
            // Process exit ends a pending synchronous stdin read; it must not delay pipe cleanup.
            pipe.Dispose();
        }
    }

    private static uint VerifyServer(NamedPipeClientStream pipe, string runtime)
    {
        FrameworkIpc.RequireCurrentUser(pipe);
        if (!GetNamedPipeServerProcessId(pipe.SafePipeHandle, out var pid))
            throw new NativeFailure("NATIVE_PROTOCOL", "The Windows pipe server identity is unavailable");
        var path = Applications.RunningExecutable(checked((int)pid));
        if (Applications.Digest(path) != runtime)
            throw new NativeFailure("NATIVE_PROTOCOL", "The Windows pipe belongs to another executable");
        return pid;
    }

    internal static void Serve(string runtime, int timeoutMs, int graceMs)
    {
        using var mutex = FrameworkIpc.CreateMutex(PipeName(runtime));
        bool acquired;
        try { acquired = mutex.WaitOne(0); }
        catch (AbandonedMutexException) { acquired = true; }
        if (!acquired) return;
        try
        {
            SharedJob.JoinCurrentProcess(JobName(runtime));
            NativeServer.Run(Guid.NewGuid().ToString("N"), runtime, timeoutMs, graceMs).GetAwaiter().GetResult();
        }
        finally { mutex.ReleaseMutex(); }
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetNamedPipeServerProcessId(Microsoft.Win32.SafeHandles.SafePipeHandle pipe, out uint serverProcessId);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CreateProcessW(string applicationName, StringBuilder commandLine,
        nint processAttributes, nint threadAttributes, [MarshalAs(UnmanagedType.Bool)] bool inheritHandles,
        uint creationFlags, nint environment, string? currentDirectory,
        ref StartupInfo startupInfo, out ProcessInfo processInformation);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct StartupInfo
    {
        internal int Size;
        internal string? Reserved, Desktop, Title;
        internal uint X, Y, XSize, YSize, XCountChars, YCountChars, FillAttribute;
        internal uint Flags;
        internal ushort ShowWindow, Reserved2Size;
        internal nint Reserved2, StdInput, StdOutput, StdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo
    {
        internal nint Process, Thread;
        internal uint ProcessId, ThreadId;
    }
}
