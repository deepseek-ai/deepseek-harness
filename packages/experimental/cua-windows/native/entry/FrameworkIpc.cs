// .NET Framework equivalents of CurrentUserOnly pipes and session-local mutexes.
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class FrameworkIpc
{
    internal static NamedPipeServerStream CreateServer(string name)
    {
        using var identity = WindowsIdentity.GetCurrent();
        var user = RequireUser(identity);
        var security = new PipeSecurity();
        security.SetOwner(user);
        security.SetAccessRuleProtection(true, false);
        security.AddAccessRule(new PipeAccessRule(user, PipeAccessRights.FullControl, AccessControlType.Allow));
        return new NamedPipeServerStream(name, PipeDirection.InOut, NamedPipeServerStream.MaxAllowedServerInstances,
            PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 0, 0, security);
    }

    // A matching executable hash does not establish that the server belongs to this user.
    internal static void RequireCurrentUser(NamedPipeClientStream pipe)
    {
        using var identity = WindowsIdentity.GetCurrent();
        if (!RequireUser(identity).Equals(pipe.GetAccessControl().GetOwner(typeof(SecurityIdentifier))))
            throw new NativeFailure("NATIVE_PROTOCOL", "The Windows pipe belongs to another user");
    }

    internal static Mutex CreateMutex(string name)
    {
        using var identity = WindowsIdentity.GetCurrent();
        var user = RequireUser(identity);
        var security = new MutexSecurity();
        security.SetOwner(user);
        security.SetAccessRuleProtection(true, false);
        security.AddAccessRule(new MutexAccessRule(user, MutexRights.FullControl, AccessControlType.Allow));
        var mutex = new Mutex(false, @"Local\" + name, out _, security);
        var accepted = false;
        try
        {
            // Creation security is ignored when a named object already exists.
            if (!user.Equals(mutex.GetAccessControl().GetOwner(typeof(SecurityIdentifier))))
                throw new NativeFailure("NATIVE_STARTUP", "The Windows service mutex belongs to another user");
            accepted = true;
            return mutex;
        }
        finally
        {
            if (!accepted) mutex.Dispose();
        }
    }

    private static SecurityIdentifier RequireUser(WindowsIdentity identity) => identity.User
        ?? throw new NativeFailure("NATIVE_STARTUP", "The Windows user identity is unavailable");
}
