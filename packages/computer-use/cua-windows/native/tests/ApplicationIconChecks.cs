// Saved icon targets separate missing installations from existing ones without readable artwork.
using DeepSeek.Cua.Windows;

internal static class ApplicationIconChecks
{
    internal static void Run(Action<bool, string> check)
    {
        static bool Png(string? icon) => icon is not null && icon.StartsWith("data:image/png;base64,", StringComparison.Ordinal);
        var generic = ApplicationIcons.Generic();
        check(Png(generic), "Shell supplies a generic executable icon");
        check(Png(ApplicationIcons.Read(Environment.ProcessPath!)), "An existing executable yields its artwork");
        var missing = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"), "Missing.exe");
        check(ApplicationIcons.Read(missing) is null, "A vanished executable has no icon");
        check(ApplicationIcons.Read(@"shell:AppsFolder\DSH.Missing.Fixture!App") is null, "An unresolvable AppsFolder entry has no icon");
        var iconless = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N") + ".exe");
        File.WriteAllBytes(iconless, []);
        try { check(Png(ApplicationIcons.Read(iconless)), "An existing executable without readable artwork still yields an icon"); }
        finally { File.Delete(iconless); }
    }
}
