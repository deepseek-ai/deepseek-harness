// Observed windows retain one timestamp per source until a notice disarms the observation.
using System.Globalization;

namespace DeepSeek.Cua.Windows;

internal sealed class WindowActivity(Func<long> now, long ticksPerSecond)
{
    private sealed class Watch(uint process, long since, Func<bool> isCurrent)
    {
        internal readonly uint Process = process;
        internal readonly Func<bool> IsCurrent = isCurrent;
        internal long Since = since;
        internal long? LastReport, LastOwnUse;
        internal bool Armed = true;
        internal readonly Dictionary<string, long> Events = [];
    }

    internal sealed record Notice(string WindowId, long AgeSeconds, string Source);
    private readonly Dictionary<(Guid Owner, string App, nint Window), Watch> watches = [];

    internal bool HasInterests { get { lock (watches) return watches.Values.Any(watch => watch.Armed); } }

    // Failure restores a previously disarmed observation; an armed observation retains intervening activity.
    internal async Task<T> Observe<T>(Guid owner, string app, nint window, uint process, Func<bool> isCurrent,
        Func<string, Task<T>> read)
    {
        var key = (owner, app, window);
        Watch? previous;
        long started;
        lock (watches)
        {
            started = now();
            watches.TryGetValue(key, out previous);
            if (previous is null || previous.Process != process || !previous.Armed)
                watches[key] = new(process, started, isCurrent);
        }
        try { return await read(started.ToString(CultureInfo.InvariantCulture)); }
        catch
        {
            lock (watches)
                if (previous?.Armed != true)
                {
                    if (previous is null) watches.Remove(key);
                    else watches[key] = previous;
                }
            throw;
        }
    }

    internal void Record(Guid? actor, nint window, uint process, long? occurredAt = null)
    {
        var time = occurredAt ?? now();
        var source = actor is null ? "external-input" : "agent";
        lock (watches)
            foreach (var (key, watch) in watches)
            {
                if (key.Window != window || watch.Process != process) continue;
                if (key.Owner == actor)
                {
                    watch.LastOwnUse = time;
                    if (!watch.Armed) { watch.Since = time; watch.Armed = true; }
                }
                else if (watch.Armed && time > watch.Since && time >= watch.Events.GetValueOrDefault(source))
                    watch.Events[source] = time;
            }
    }

    internal Notice[] Take(Guid owner, string app, IReadOnlyDictionary<string, long> observations, int lookbackMs)
    {
        var time = now();
        var rows = new List<Notice>();
        lock (watches)
            foreach (var (key, watch) in watches.OrderBy(pair => (long)pair.Key.Window))
            {
                var id = key.Window.ToString(CultureInfo.InvariantCulture);
                if (key.Owner != owner || key.App != app || !watch.Armed || !observations.TryGetValue(id, out var observed)) continue;
                if (!watch.IsCurrent() || watch.LastReport is { } reported && Math.Max(observed, watch.LastOwnUse ?? 0) <= reported)
                {
                    watch.Armed = false;
                    watch.Events.Clear();
                    continue;
                }
                foreach (var source in new[] { "agent", "external-input" })
                {
                    if (!watch.Events.TryGetValue(source, out var input) || input <= observed || time < input
                        || (double)(time - input) / ticksPerSecond * 1000 > lookbackMs) continue;
                    rows.Add(new(id, (time - input) / ticksPerSecond, source));
                    watch.LastReport = time;
                    watch.Armed = false;
                }
                watch.Events.Clear();
            }
        return rows.ToArray();
    }

    internal void Clear(Guid owner)
    {
        lock (watches)
            foreach (var key in watches.Keys.Where(key => key.Owner == owner).ToArray()) watches.Remove(key);
    }
}
