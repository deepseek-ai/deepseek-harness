// A named kill-on-close Job ends the shared desktop service with the last process holding a handle to it.
using System.Runtime.InteropServices;
using System.Security.Principal;
using DeepSeek.Cua.Protocol;
using Microsoft.Win32.SafeHandles;

namespace DeepSeek.Cua.Windows;

internal sealed class SharedJob : IDisposable
{
    private const int JobObjectExtendedLimitInformation = 9;
    private const uint JobObjectAssignProcess = 0x0001;
    private const uint JobObjectQuery = 0x0004;
    private const uint JobObjectLimitKillOnJobClose = 0x2000;
    private const uint ProcessDupHandle = 0x0040;
    private readonly JobHandle handle;

    private SharedJob(JobHandle handle) { this.handle = handle; }

    // Every connector sets the limit so concurrent openers never observe a Job without kill-on-close.
    internal static SharedJob OpenOrCreate(string name)
    {
        var job = new SharedJob(Create(name));
        try
        {
            var information = new ExtendedLimitInformation
            {
                BasicLimitInformation = new BasicLimitInformation { LimitFlags = JobObjectLimitKillOnJobClose },
            };
            if (!SetInformationJobObject(job.handle, JobObjectExtendedLimitInformation, ref information,
                    (uint)Marshal.SizeOf(typeof(ExtendedLimitInformation))))
                throw Failure("The Windows helper lifetime Job could not require kill-on-close", Marshal.GetLastWin32Error());
            return job;
        }
        catch
        {
            job.Dispose();
            throw;
        }
    }

    // By default a Job takes its creator's integrity label and access list, which shut the shared
    // service and unelevated Hosts out of a Job that an elevated Host created. Access follows the user instead.
    private static JobHandle Create(string name)
    {
        using var identity = WindowsIdentity.GetCurrent();
        var user = identity.User?.Value ?? throw new NativeFailure("NATIVE_STARTUP", "The Windows user identity is unavailable");
        if (!ConvertStringSecurityDescriptorToSecurityDescriptor($"O:{user}D:P(A;;GA;;;{user})S:(ML;;NW;;;ME)", 1, out var descriptor, 0))
            throw Failure("The Windows helper lifetime Job access could not be described", Marshal.GetLastWin32Error());
        try
        {
            var attributes = new SecurityAttributes { Length = Marshal.SizeOf(typeof(SecurityAttributes)), Descriptor = descriptor };
            var handle = CreateJobObject(ref attributes, name);
            if (handle.IsInvalid)
                throw Failure("The Windows helper lifetime Job could not be created", Marshal.GetLastWin32Error());
            return handle;
        }
        finally { LocalFree(descriptor); }
    }

    internal static SharedJob Open(string name)
    {
        var handle = OpenJobObject(JobObjectAssignProcess | JobObjectQuery, false, name);
        if (handle.IsInvalid)
            throw Failure("The Windows helper lifetime Job is unavailable", Marshal.GetLastWin32Error());
        return new SharedJob(handle);
    }

    internal static void JoinCurrentProcess(string name)
    {
        using var job = Open(name);
        job.EnsureProcess(Win32.GetCurrentProcess());
    }

    // The receiving process keeps its copy until it exits, however it ends. The copy is not inheritable,
    // so child processes that outlive the receiver cannot keep the Job open.
    internal void HandTo(int processId)
    {
        using var process = new SafeProcessHandle(Win32.OpenProcess(ProcessDupHandle, false, checked((uint)processId)), true);
        if (process.IsInvalid)
            throw Failure("The Host process could not be opened to hold the Windows helper lifetime Job", Marshal.GetLastWin32Error());
        if (!DuplicateHandle(Win32.GetCurrentProcess(), handle, process, out _, JobObjectQuery, false, 0))
            throw Failure("The Windows helper lifetime Job could not be handed to the Host process", Marshal.GetLastWin32Error());
    }

    private void EnsureProcess(nint process)
    {
        if (Contains(process)) return;
        if (AssignProcessToJobObject(handle, process)) return;
        var error = Marshal.GetLastWin32Error();
        if (!Contains(process))
            throw Failure("The Windows desktop service could not join the Host lifetime Job", error);
    }

    private bool Contains(nint process)
    {
        if (!IsProcessInJob(process, handle, out var result))
            throw Failure("The Windows helper lifetime Job membership could not be checked", Marshal.GetLastWin32Error());
        return result;
    }

    public void Dispose() => handle.Dispose();

    private static NativeFailure Failure(string message, int error) =>
        new("NATIVE_STARTUP", $"{message} (Win32 error {error})");

    [DllImport("kernel32.dll", EntryPoint = "CreateJobObjectW", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern JobHandle CreateJobObject(ref SecurityAttributes attributes, string name);

    [DllImport("advapi32.dll", EntryPoint = "ConvertStringSecurityDescriptorToSecurityDescriptorW", SetLastError = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string text, uint revision, out nint descriptor, nint size);

    [DllImport("kernel32.dll")]
    private static extern nint LocalFree(nint memory);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern JobHandle OpenJobObject(uint access, [MarshalAs(UnmanagedType.Bool)] bool inherit, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SetInformationJobObject(JobHandle job, int informationClass,
        ref ExtendedLimitInformation information, uint length);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool AssignProcessToJobObject(JobHandle job, nint process);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool IsProcessInJob(nint process, JobHandle job, out bool result);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool DuplicateHandle(nint sourceProcess, JobHandle source, SafeProcessHandle targetProcess, out nint target,
        uint access, [MarshalAs(UnmanagedType.Bool)] bool inherit, uint options);

    private sealed class JobHandle : SafeHandleZeroOrMinusOneIsInvalid
    {
        public JobHandle() : base(true) { }

        protected override bool ReleaseHandle() => Win32.CloseHandle(handle);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityAttributes
    {
        public int Length;
        public nint Descriptor;
        public int Inherit;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimitInformation
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IoCounters
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimitInformation
    {
        public BasicLimitInformation BasicLimitInformation;
        public IoCounters IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }
}
