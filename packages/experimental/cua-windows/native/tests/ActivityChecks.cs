// No wall clock or live desktop is needed to exercise admission and peer attribution.
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal static class ActivityChecks
{
    internal static void Run(Action<bool, string> check)
    {
        foreach (var age in new long[] { 0, 299, 300, 301 })
        {
            var samples = 0;
            var admission = new InputAdmission(() => { samples++; return age; });
            try
            {
                admission.Begin();
                check(age >= 300, "Recent input must refuse before the first desktop effect");
                admission.Begin();
            }
            catch (NativeFailure e) when (e.Code == "USER_ACTIVE") { check(age < 300, "300 ms of idle time admits the action"); }
            check(samples == 1, "No second arbitration after a successful first effect");
        }
        var activity = new WindowActivity();
        var reader = Guid.NewGuid();
        var actor = Guid.NewGuid();
        var receipt = activity.Observe(reader, "editor", 7, 9);
        long? Take(long now = 5000) => activity.Take(reader, "editor", 7, 9, receipt, now, 60_000);
        activity.Record(reader, 7, 9, 2000);
        activity.Record(actor, 8, 9, 2000);
        activity.Record(actor, 7, 10, 2000);
        check(Take() is null, "Own input, sibling HWND and replaced process are excluded");
        activity.Record(actor, 7, 9, 2000);
        activity.Record(reader, 7, 9, 3000);
        check(activity.Take(reader, "editor", 7, 9, "stale", 5000, 60_000) is null, "A stale receipt cannot consume the notice");
        check(Take() == 3 && Take() is null, "Latest peer dispatch survives own input and is delivered once");
        activity.Record(actor, 7, 9, 5000);
        check(Take(65_001) is null, "Expired peer activity is omitted");
        activity.Clear(reader);
        check(activity.Observe(reader, "editor", 7, 9) != receipt, "A new turn gets a distinct receipt");
    }
}
