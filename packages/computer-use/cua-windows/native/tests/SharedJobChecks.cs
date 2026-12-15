// Windows Job lifetime checks use the join and hand-over paths of the shared service and its connector.
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.RegularExpressions;
using DeepSeek.Cua.Protocol;
using DeepSeek.Cua.Windows;

internal static class SharedJobChecks
{
    internal static void Run(Action<bool, string> check)
    {
        var name = @"Local\dsh-cua-job-test-" + Guid.NewGuid().ToString("N");
        var first = SharedJob.OpenOrCreate(name);
        Process? joined = null;
        SharedJob? second = null;
        try
        {
            joined = StartChild("join", name);
            second = SharedJob.OpenOrCreate(name);
            first.Dispose();
            check(!joined.WaitForExit(500), "A remaining Job handle must keep the service alive");
            second.Dispose();
            check(joined.WaitForExit(5000), "Closing the final Job handle must terminate the service");
        }
        finally
        {
            first.Dispose();
            second?.Dispose();
            Stop(joined);
        }

        // Idle children stand in for Hosts: each keeps its copy of the handle until the kernel closes it at process exit.
        var shared = @"Local\dsh-cua-job-test-" + Guid.NewGuid().ToString("N");
        var connector = SharedJob.OpenOrCreate(shared);
        Process? service = null, firstHost = null, secondHost = null;
        try
        {
            firstHost = StartChild("idle", shared);
            secondHost = StartChild("idle", shared);
            connector.HandTo(firstHost.Id);
            connector.HandTo(secondHost.Id);
            service = StartChild("join", shared);
            connector.Dispose();
            check(!service.WaitForExit(500), "A Host holding the Job must keep the service alive after its connector exits");
            Kill(firstHost);
            check(!service.WaitForExit(500), "Another Host holding the Job must keep the service alive");
            Kill(secondHost);
            check(service.WaitForExit(5000), "The exit of the last Host holding the Job must terminate the service");
        }
        finally
        {
            connector.Dispose();
            Stop(service);
            Stop(firstHost);
            Stop(secondHost);
        }

        try
        {
            using var unowned = SharedJob.OpenOrCreate(@"Local\dsh-cua-job-test-" + Guid.NewGuid().ToString("N"));
            unowned.HandTo(0);
            check(false, "A Host that cannot be opened must not receive the Job");
        }
        catch (NativeFailure failure)
        {
            check(failure.Code == "NATIVE_STARTUP", "A Host that cannot be opened reports NATIVE_STARTUP");
        }

        // The descriptor, not its creator's elevation, decides who may open the Job: the unelevated service must
        // be able to join a Job that an elevated Host created.
        var described = @"Local\dsh-cua-job-test-" + Guid.NewGuid().ToString("N");
        using (SharedJob.OpenOrCreate(described))
        using (var identity = WindowsIdentity.GetCurrent())
        {
            var user = identity.User ?? throw new Exception("The Windows user identity is unavailable");
            var security = new RawSecurityDescriptor(Describe(described, OwnerInformation | DaclInformation), 0);
            check(Equals(user, security.Owner), "The current user owns the lifetime Job");
            check(security.DiscretionaryAcl is { Count: 1 } access && access[0] is CommonAce { AceType: AceType.AccessAllowed } allowed
                && user.Equals(allowed.SecurityIdentifier), "Only the current user is granted the lifetime Job");
            // Windows adds control flags such as AI before the single label entry.
            check(Regex.IsMatch(Label(Describe(described, LabelInformation)), @"^S:\w*\(ML;;NW;;;ME\)$"),
                "The lifetime Job carries the medium integrity label whatever the elevation of its creator");
        }

        try
        {
            using var missing = SharedJob.Open(@"Local\dsh-cua-missing-" + Guid.NewGuid().ToString("N"));
            check(false, "A missing lifetime Job must not open");
        }
        catch (NativeFailure failure)
        {
            check(failure.Code == "NATIVE_STARTUP", "A missing lifetime Job reports NATIVE_STARTUP");
        }
    }

    private static Process StartChild(string mode, string argument)
    {
        var info = new ProcessStartInfo(Environment.ProcessPath!)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        info.ArgumentList.Add("--shared-job-child");
        info.ArgumentList.Add(mode);
        info.ArgumentList.Add(argument);
        var process = Process.Start(info) ?? throw new Exception("Job child did not start");
        var line = process.StandardOutput.ReadLineAsync();
        if (!line.Wait(TimeSpan.FromSeconds(15)) || line.Result != "ready")
        {
            Stop(process);
            throw new Exception($"Job child {mode} did not become ready");
        }
        return process;
    }

    private static void Kill(Process process)
    {
        if (process.HasExited) return;
        process.Kill();
        if (!process.WaitForExit(5000)) throw new Exception("Job child did not exit");
    }

    private static void Stop(Process? process)
    {
        if (process is null) return;
        try { Kill(process); }
        finally { process.Dispose(); }
    }

    private const uint ReadControl = 0x00020000;
    private const int KernelObject = 6;
    private const uint OwnerInformation = 0x1, DaclInformation = 0x4, LabelInformation = 0x10;

    private static byte[] Describe(string name, uint information)
    {
        var job = OpenJobObject(ReadControl, false, name);
        if (job == 0) throw new Exception("The Job descriptor could not be opened");
        try
        {
            if (GetSecurityInfo(job, KernelObject, information, 0, 0, 0, 0, out var descriptor) != 0)
                throw new Exception("The Job descriptor could not be read");
            try
            {
                var bytes = new byte[GetSecurityDescriptorLength(descriptor)];
                Marshal.Copy(descriptor, bytes, 0, bytes.Length);
                return bytes;
            }
            finally { LocalFree(descriptor); }
        }
        finally { Win32.CloseHandle(job); }
    }

    private static string Label(byte[] descriptor)
    {
        if (!ConvertSecurityDescriptorToStringSecurityDescriptor(descriptor, 1, LabelInformation, out var text, 0))
            throw new Exception("The Job integrity label could not be read");
        try { return Marshal.PtrToStringUni(text)!; }
        finally { LocalFree(text); }
    }

    [DllImport("kernel32.dll", EntryPoint = "OpenJobObjectW", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern nint OpenJobObject(uint access, [MarshalAs(UnmanagedType.Bool)] bool inherit, string name);

    [DllImport("advapi32.dll")]
    private static extern uint GetSecurityInfo(nint handle, int type, uint information, nint owner, nint group, nint dacl, nint sacl, out nint descriptor);

    [DllImport("advapi32.dll")]
    private static extern int GetSecurityDescriptorLength(nint descriptor);

    [DllImport("advapi32.dll", EntryPoint = "ConvertSecurityDescriptorToStringSecurityDescriptorW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ConvertSecurityDescriptorToStringSecurityDescriptor(byte[] descriptor, uint revision, uint information, out nint text, nint length);

    [DllImport("kernel32.dll")]
    private static extern nint LocalFree(nint memory);
}
