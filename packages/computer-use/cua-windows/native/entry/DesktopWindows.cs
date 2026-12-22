// AppsFolder AUMID enumeration, exact-ordinal merge, and exact window identity resolution.
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using DeepSeek.Cua.Protocol;
using Microsoft.WindowsAPICodePack.Shell;
using Microsoft.WindowsAPICodePack.Shell.PropertySystem;
using MS.WindowsAPICodePack.Internal;

namespace DeepSeek.Cua.Windows;

internal sealed record ShellApplication(string AppId, string DisplayName, bool HasShellName);
internal sealed record ShellCatalog(ShellApplication[] Applications, int Omitted);
internal sealed record ResolvedWindow(nint Handle, string AppId, string? ExecutablePath, string ProcessName,
    uint ProcessId, uint? IntegrityLevel);
internal sealed record WindowObservation(ResolvedWindow[] Windows, int Denied, int Gone);
internal sealed record CatalogApplication(string AppId, string DisplayName, string? ExecutablePath, bool IsRunning);

internal static class DesktopWindows
{
    private const uint ProcessQueryLimitedInformation = 0x1000;
    private const int ErrorAccessDenied = 5;
    private const int ErrorInvalidParameter = 87;
    private const int ErrorInsufficientBuffer = 122;
    private const int AppModelErrorNoApplication = 15703;
    private const int EAccessDenied = unchecked((int)0x80070005);
    private const int EHandle = unchecked((int)0x80070006);
    private const int EInvalidArgument = unchecked((int)0x80070057);
    private const int EInvalidWindowHandle = unchecked((int)0x80070578);
    private const int MaximumIdentityBuffer = 1_048_576;
    private const string CoreWindowClass = "Windows.UI.Core.CoreWindow";

    internal static object[] ListApps(RequestContext context)
    {
        context.Check();
        var observation = Observe(context);
        ReportWindowOmissions(observation);
        var applications = Merge([], observation.Windows, includeWindowOnly: true);
        var result = applications.Select(application => new
        {
            id = application.AppId, identity = (string?)null, name = application.DisplayName, isRunning = application.IsRunning,
        }).ToArray();
        context.Check();
        return result;
    }

    internal static async Task<object[]> FindApps(string? query, int maxAppMatches, RequestContext context)
    {
        context.Check();
        if (!string.IsNullOrEmpty(query) && string.IsNullOrWhiteSpace(query))
            throw new NativeFailure("INVALID_ARGUMENT", "Application query must contain non-whitespace characters");
        CatalogApplication[] matches;
        if (string.IsNullOrEmpty(query)) matches = await Discover(context, includeWindowOnly: false);
        else if (Path.IsPathFullyQualified(query!))
        {
            var application = FindExecutable(query!, Observe(context).Windows);
            matches = application is null ? [] : [application];
        }
        else matches = FindMatches(await Discover(context, includeWindowOnly: false), query!, maxAppMatches, context.Cancellation);
        context.Check();
        return matches.Select(application => new
        {
            id = application.AppId, displayName = application.DisplayName, identity = (string?)null, isRunning = application.IsRunning,
        }).ToArray();
    }

    internal static CatalogApplication[] FindMatches(IEnumerable<CatalogApplication> applications, string query,
        int maxAppMatches, CancellationToken cancellation)
    {
        cancellation.ThrowIfCancellationRequested();
        var matches = new List<CatalogApplication>();
        foreach (var application in applications)
        {
            cancellation.ThrowIfCancellationRequested();
            if (!application.DisplayName.Contains(query, StringComparison.OrdinalIgnoreCase)
                && !application.AppId.Contains(query, StringComparison.OrdinalIgnoreCase)
                && application.ExecutablePath?.Contains(query, StringComparison.OrdinalIgnoreCase) != true) continue;
            matches.Add(application);
            if (matches.Count > maxAppMatches)
                throw new NativeFailure("AMBIGUOUS_APP", "Too many matching applications; use a more specific name or path");
        }
        cancellation.ThrowIfCancellationRequested();
        return matches.ToArray();
    }

    internal static CatalogApplication? FindExecutable(string query, IReadOnlyList<ResolvedWindow> windows)
    {
        string path;
        try { path = Applications.ResolveExecutable(query); }
        catch (NativeFailure error) when (error.Code is "APP_NOT_FOUND" or "INVALID_ARGUMENT") { return null; }
        var appId = path;
        return new(appId, Applications.DisplayName(path), path,
            windows.Any(window => string.Equals(window.AppId, appId, StringComparison.Ordinal)));
    }

    internal static async Task<AppState> Select(string selector, RequestContext context)
    {
        context.Check();
        if (Path.IsPathFullyQualified(selector))
        {
            var path = Applications.ResolveExecutable(selector);
            var appId = path;
            var name = Applications.DisplayName(path);
            var windows = Observe(context).Windows;
            context.Check();
            return new AppState(Guid.NewGuid().ToString("N"), appId, name,
                ApplicationAuthorization.Create(appId, name, path),
                windows.Any(window => string.Equals(window.AppId, appId, StringComparison.Ordinal)), path);
        }
        var applications = await Discover(context, includeWindowOnly: true);
        var application = SelectApplication(applications, selector);
        context.Check();
        return new AppState(Guid.NewGuid().ToString("N"), application.AppId, application.DisplayName,
            ApplicationAuthorization.Create(application.AppId, application.DisplayName, @"shell:AppsFolder\" + application.AppId),
            application.IsRunning, @"shell:AppsFolder\" + application.AppId);
    }

    private static async Task<CatalogApplication[]> Discover(RequestContext context, bool includeWindowOnly)
    {
        var catalog = await context.Sta.Invoke(_ => ReadAppsFolder(context), context.Cancellation);
        var observation = Observe(context);
        if (catalog.Omitted > 0)
            Console.Error.WriteLine($"NATIVE_DISCOVERY: omitted {catalog.Omitted} AppsFolder items without an application identity");
        ReportWindowOmissions(observation);
        var applications = Merge(catalog.Applications, observation.Windows, includeWindowOnly);
        context.Check();
        return applications;
    }

    private static void ReportWindowOmissions(WindowObservation observation)
    {
        if (observation.Denied > 0)
            Console.Error.WriteLine($"NATIVE_DISCOVERY: omitted {observation.Denied} windows whose process or window access was denied");
        if (observation.Gone > 0)
            Console.Error.WriteLine($"NATIVE_DISCOVERY: omitted {observation.Gone} disappeared or identity-less windows");
    }

    private static ShellCatalog ReadAppsFolder(RequestContext context)
    {
        try
        {
            context.Check();
            using var folder = ShellObject.FromParsingName("shell:AppsFolder");
            if (folder is not ShellContainer container) throw new ShellException("AppsFolder is unavailable");
            var applications = new List<ShellApplication>();
            var omitted = 0;
            // Code Pack's enumerator reports native Next failures as end-of-sequence.
            foreach (var item in container)
            {
                using var ownedItem = item;
                context.Check();
                using var properties = item.Properties!;
                string? aumid;
                try { aumid = properties.System!.AppUserModel!.ID!.Value; }
                catch (InvalidCastException)
                {
                    // Non-string AUMIDs are missing metadata; COM property-read failures still fail discovery.
                    aumid = null;
                }
                var name = item.GetDisplayName(DisplayNameType.Default);
                if (string.IsNullOrWhiteSpace(aumid)) { omitted++; continue; }
                var hasName = !string.IsNullOrWhiteSpace(name);
                applications.Add(new(aumid!, hasName ? name! : aumid!, hasName));
            }
            context.Check();
            return new(applications.ToArray(), omitted);
        }
        catch (Exception error) when (error is COMException or ShellException or PropertySystemException or IOException)
        {
            throw new NativeFailure("APP_DISCOVERY_FAILED", "Windows Shell could not enumerate AppsFolder; retry discovery after Explorer is available");
        }
    }

    private static CatalogApplication SelectApplication(IReadOnlyList<CatalogApplication> applications, string selector)
    {
        if (string.IsNullOrEmpty(selector))
            throw new NativeFailure("INVALID_ARGUMENT", "An exact application id from listApps or an absolute .exe file path is required");
        foreach (var application in applications)
            if (string.Equals(application.AppId, selector, StringComparison.Ordinal)) return application;
        throw new NativeFailure("APP_NOT_FOUND", "Use an exact application id from listApps or an existing absolute .exe file path");
    }

    private static CatalogApplication[] Merge(ShellApplication[] shellApplications, ResolvedWindow[] windows, bool includeWindowOnly)
    {
        var applications = new Dictionary<string, Builder>(StringComparer.Ordinal);
        foreach (var shell in shellApplications)
        {
            if (string.IsNullOrEmpty(shell.AppId)) continue;
            if (!applications.TryGetValue(shell.AppId, out var existing))
                applications.Add(shell.AppId, new(shell.AppId, shell.DisplayName, shell.HasShellName, shellNamed: true));
            else existing.PreferShellName(shell.DisplayName, shell.HasShellName);
        }
        foreach (var window in windows.OrderBy(window => window.AppId, StringComparer.Ordinal)
                     .ThenBy(window => (long)window.Handle))
        {
            if (string.IsNullOrEmpty(window.AppId) || string.IsNullOrEmpty(window.ProcessName)) continue;
            if (!applications.TryGetValue(window.AppId, out var builder))
            {
                if (!includeWindowOnly) continue;
                builder = new(window.AppId, window.ProcessName, hasShellName: false, shellNamed: false);
                applications.Add(window.AppId, builder);
            }
            builder.Add(window);
        }
        return applications.Values.Select(builder => builder.Build())
            .OrderBy(application => application.AppId, StringComparer.Ordinal).ToArray();
    }

    private sealed class Builder(string appId, string displayName, bool hasShellName, bool shellNamed)
    {
        private readonly HashSet<string> executablePaths = new(StringComparer.Ordinal);
        private readonly HashSet<string> processNames = new(StringComparer.Ordinal);
        private string shellDisplayName = displayName;
        private bool shellNameProvided = hasShellName;

        internal void PreferShellName(string candidate, bool provided)
        {
            if (provided && !shellNameProvided) { shellDisplayName = candidate; shellNameProvided = true; }
            else if (provided == shellNameProvided && string.CompareOrdinal(candidate, shellDisplayName) < 0)
                shellDisplayName = candidate;
        }

        internal void Add(ResolvedWindow window)
        {
            if (!string.IsNullOrEmpty(window.ExecutablePath)) executablePaths.Add(window.ExecutablePath!);
            processNames.Add(window.ProcessName);
        }

        internal CatalogApplication Build()
        {
            var name = shellNamed ? shellDisplayName
                : processNames.Count == 0 ? shellDisplayName : processNames.Min(StringComparer.Ordinal)!;
            var executablePath = executablePaths.Count == 1 ? executablePaths.First() : null;
            return new(appId, name, executablePath, processNames.Count != 0);
        }
    }

    // Supplied HWNDs already belong to the caller's application and need no process metadata lookup.
    internal static WindowObservation Observe(RequestContext context, ISet<nint>? knownWindows = null)
    {
        var windows = new List<ResolvedWindow>();
        var denied = 0;
        var gone = 0;
        foreach (var handle in EnumerateHandles(context, knownWindows))
        {
            context.Check();
            try
            {
                var window = ResolveWindow(handle, context);
                if (window is null) gone++;
                else windows.Add(window);
            }
            catch (NativeFailure error) when (error.Code == "PERMISSION_DENIED") { denied++; }
        }
        return new(windows.ToArray(), denied, gone);
    }

    internal static bool IsExcludedWindowClass(string className)
        => string.Equals(className, CoreWindowClass, StringComparison.OrdinalIgnoreCase);

    internal static bool Eligible(nint window)
    {
        // EnumWindows yields top-level windows; the explicit Resolve path also checks the root ancestor.
        if (Win32.GetAncestor(window, Win32.GA_ROOT) != window) return false;
        var extended = (long)Win32.GetWindowLongPtr(window, -20);
        if ((extended & 0x80) != 0) return false;
        if (!Win32.IsWindowVisible(window)) return false;
        if (!Win32.GetWindowRect(window, out var bounds) || bounds.Width <= 0 || bounds.Height <= 0) return false;
        Win32.GetWindowThreadProcessId(window, out var processId);
        if (processId == 0 || processId > int.MaxValue) return false;
        if (!Win32.ProcessIdToSessionId(processId, out var session) || session != Applications.SessionId) return false;
        // Unconditionally exclude top-level CoreWindow handles to filter out transient UWP content windows
        // before ApplicationFrameHost reparents them as well as unhosted Windows system shell windows.
        var className = new StringBuilder(257);
        var length = Win32.GetClassName(window, className, className.Capacity);
        return length > 0 && !IsExcludedWindowClass(className.ToString(0, length));
    }

    private static IReadOnlyList<nint> EnumerateHandles(RequestContext context, ISet<nint>? knownWindows)
    {
        var handles = new List<nint>();
        var enumerated = Win32.EnumWindows((window, _) =>
        {
            // Cancellation cannot throw across the unmanaged callback; stop, then rethrow outside it.
            if (context.Cancellation.IsCancellationRequested) return false;
            if (knownWindows?.Contains(window) == true) return true;
            if (Eligible(window)) handles.Add(window);
            return true;
        }, 0);
        context.Check();
        if (!enumerated) throw new NativeFailure("APP_DISCOVERY_FAILED", "Windows could not enumerate top-level windows; retry discovery after the desktop is available");
        return handles;
    }

    internal static ResolvedWindow? ResolveWindow(nint handle, RequestContext context)
    {
        context.Check();
        Win32.GetWindowThreadProcessId(handle, out var rawProcessId);
        if (rawProcessId == 0 || rawProcessId > int.MaxValue) return null;
        var processId = (int)rawProcessId;
        if (!Win32.ProcessIdToSessionId(rawProcessId, out var session) || session != Applications.SessionId) return null;
        var process = Win32.OpenProcess(ProcessQueryLimitedInformation, false, rawProcessId);
        if (process == 0) return OpenFailure();
        try
        {
            var processName = ReadProcessName(processId);
            if (string.IsNullOrEmpty(processName)) return null;
            context.Check();
            var windowAumid = ReadWindowAumid(handle, context);
            string? executablePath = null;
            string? appId = null;
            if (!string.IsNullOrEmpty(windowAumid)) appId = windowAumid;
            else
            {
                appId = ReadProcessAumid(process, context);
                if (string.IsNullOrEmpty(appId)) executablePath = ReadExecutablePath(process, context);
                appId ??= executablePath;
            }
            if (appId is null) return null;
            context.Check();
            return new(handle, appId, executablePath, processName!, rawProcessId, ProcessIntegrity.Read(process));
        }
        finally { Win32.CloseHandle(process); }
    }

    internal static ApplicationAuthorization ReadAuthorization(AppState app, RequestContext context)
    {
        var aumids = new List<string?>();
        var paths = new List<string?>();
        if (Path.IsPathFullyQualified(app.AppId))
            aumids.Add(context.Sta.InvokeSync(_ => ApplicationResolver.ForPath(app.AppId), context.Cancellation));
        ResolvedWindow[] windows;
        try { windows = Observe(context).Windows; }
        catch (NativeFailure error) when (error.Code is "APP_IDENTITY_UNAVAILABLE" or "APP_DISCOVERY_FAILED")
        {
            // Selection already succeeded; a failed second observation only omits window attributes.
            windows = [];
        }
        foreach (var window in windows.Where(window => window.AppId == app.AppId))
        {
            context.Check();
            aumids.Add(Optional(() => ReadWindowAumid(window.Handle, context)));
            aumids.Add(context.Sta.InvokeSync(_ => ApplicationResolver.ForWindow(window.Handle), context.Cancellation));
            Win32.GetWindowThreadProcessId(window.Handle, out var processId);
            var process = Win32.OpenProcess(ProcessQueryLimitedInformation, false, processId);
            if (process == 0) continue;
            try
            {
                aumids.Add(Optional(() => ReadProcessAumid(process, context)));
                paths.Add(Optional(() => ReadExecutablePath(process, context)));
            }
            finally { Win32.CloseHandle(process); }
        }
        context.Check();
        return ApplicationAuthorization.Create(app.AppId, app.Name, app.Authorization.IconPath, aumids, paths);
    }

    private static string? Optional(Func<string?> read)
    {
        try { return read(); }
        catch (NativeFailure error) when (error.Code is "APP_IDENTITY_UNAVAILABLE" or "PERMISSION_DENIED") { return null; }
    }

    private static ResolvedWindow? OpenFailure() => Marshal.GetLastWin32Error() switch
    {
        ErrorAccessDenied => throw PermissionDenied(),
        ErrorInvalidParameter => null,
        _ => throw Unavailable(),
    };

    private static string? ReadProcessName(int processId)
    {
        try
        {
            using var process = Process.GetProcessById(processId);
            return process.ProcessName;
        }
        catch (ArgumentException) { return null; }
        catch (InvalidOperationException) { return null; }
        catch (Win32Exception error) when (error.NativeErrorCode == ErrorAccessDenied) { throw PermissionDenied(); }
        catch (Win32Exception) { throw Unavailable(); }
    }

    private static string? ReadWindowAumid(nint handle, RequestContext context)
    {
        context.Check();
        var read = context.Sta.InvokeSync(_ => ReadWindowAumidCore(handle, context), context.Cancellation);
        context.Check();
        return read;
    }

    private static string? ReadWindowAumidCore(nint handle, RequestContext context)
    {
        var id = typeof(IPropertyStore).GUID;
        var status = Win32.SHGetPropertyStoreForWindow(handle, ref id, out var store);
        if (status != 0)
        {
            if (status == EAccessDenied) throw PermissionDenied();
            if (status is EHandle or EInvalidArgument or EInvalidWindowHandle) return null;
            throw Unavailable();
        }
        if (store is null) throw Unavailable();
        try
        {
            var key = SystemProperties.System.AppUserModel.ID;
            using var value = new PropVariant();
            var result = (int)store.GetValue(ref key, value);
            if (result != 0)
            {
                if (result == EAccessDenied) throw PermissionDenied();
                throw Unavailable();
            }
            context.Check();
            if (value.VarType == VarEnum.VT_EMPTY) return null;
            if (value.VarType is not (VarEnum.VT_LPWSTR or VarEnum.VT_BSTR)) throw Unavailable();
            try { return (string?)value.Value; }
            catch (ArgumentNullException) when (value.VarType == VarEnum.VT_BSTR)
            {
                // Code Pack's BSTR conversion rejects null pointers; an absent AUMID remains null.
                return null;
            }
        }
        finally { Marshal.FinalReleaseComObject(store); }
    }

    internal static string ReadProcessIdentity(nint process, RequestContext context)
        => ReadProcessAumid(process, context) ?? ReadExecutablePath(process, context) ?? throw Unavailable();

    private static string? ReadProcessAumid(nint process, RequestContext context)
    {
        context.Check();
        uint length = 0;
        var status = Win32.GetApplicationUserModelId(process, ref length, null);
        if (status == 0) throw Unavailable();
        if (status != ErrorInsufficientBuffer) return ClassifyAumidStatus(status);
        for (var attempt = 0; attempt < 4; attempt++)
        {
            context.Check();
            if (length == 0 || length > MaximumIdentityBuffer) throw Unavailable();
            var buffer = new StringBuilder(checked((int)length));
            uint size = length;
            status = Win32.GetApplicationUserModelId(process, ref size, buffer);
            if (status == 0)
            {
                var value = buffer.ToString();
                if (string.IsNullOrEmpty(value)) throw Unavailable();
                return value;
            }
            if (status != ErrorInsufficientBuffer) return ClassifyAumidStatus(status);
            length = size;
        }
        throw Unavailable();
    }

    private static string? ClassifyAumidStatus(int status)
    {
        if (status == AppModelErrorNoApplication) return null;
        if (status == ErrorAccessDenied) throw PermissionDenied();
        throw Unavailable();
    }

    private static string? ReadExecutablePath(nint process, RequestContext context)
    {
        for (var capacity = 1024; capacity <= 65536; capacity *= 2)
        {
            context.Check();
            var buffer = new StringBuilder(capacity);
            uint size = (uint)capacity;
            if (Win32.QueryFullProcessImageName(process, 0, buffer, ref size))
            {
                context.Check();
                var path = buffer.ToString(0, (int)Math.Min(size, (uint)buffer.Length));
                if (path.Length == 0) throw Unavailable();
                return path;
            }
            var error = Marshal.GetLastWin32Error();
            if (error == ErrorInsufficientBuffer) continue;
            if (error == ErrorAccessDenied) throw PermissionDenied();
            if (error == ErrorInvalidParameter) return null;
            throw Unavailable();
        }
        throw Unavailable();
    }

    private static NativeFailure PermissionDenied()
        => new("PERMISSION_DENIED", "Windows refused the window application identity; its privilege level may exceed the helper's");

    private static NativeFailure Unavailable()
        => new("APP_IDENTITY_UNAVAILABLE", "The window application identity could not be resolved; retry after its owner is available");
}
