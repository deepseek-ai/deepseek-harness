// Only another connection's completed dispatch can make an observed window dirty.
using System.Globalization;

namespace DeepSeek.Cua.Windows;

internal sealed class WindowActivity
{
    private sealed record Watch(uint Process, string Receipt)
    {
        internal long? ChangedAt { get; set; }
    }

    private readonly Dictionary<(Guid Owner, string App, nint Window), Watch> watches = [];
    private long sequence;

    internal string Observe(Guid owner, string app, nint window, uint process)
    {
        lock (watches)
        {
            var key = (owner, app, window);
            if (!watches.TryGetValue(key, out var watch) || watch.Process != process)
                watches[key] = watch = new(process, (++sequence).ToString(CultureInfo.InvariantCulture));
            return watch.Receipt;
        }
    }

    internal void Record(Guid actor, nint window, uint process, long now)
    {
        lock (watches)
            foreach (var (key, watch) in watches)
                if (key.Owner != actor && key.Window == window && watch.Process == process)
                    watch.ChangedAt = now;
    }

    internal long? Take(Guid owner, string app, nint window, uint process, string receipt, long now, int lookback)
    {
        lock (watches)
        {
            if (!watches.TryGetValue((owner, app, window), out var watch) || watch.Receipt != receipt
                || watch.Process != process || watch.ChangedAt is not { } time) return null;
            watch.ChangedAt = null;
            var age = now - time;
            return age <= lookback ? age / 1000 : null;
        }
    }

    internal void Clear(Guid owner)
    {
        lock (watches)
            foreach (var key in watches.Keys.Where(key => key.Owner == owner).ToArray()) watches.Remove(key);
    }
}
