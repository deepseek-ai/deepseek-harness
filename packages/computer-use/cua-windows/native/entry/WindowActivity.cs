// Each connection owns expiring watches and a queue of confirmed hits that survives watch expiry.
using System.Globalization;
using DeepSeek.Cua.Protocol;

namespace DeepSeek.Cua.Windows;

internal sealed class WindowActivity(Func<long> now)
{
    private readonly record struct Target(nint Window, uint Process);
    internal sealed record Notice(string AppHandle, string WindowId, string Source);
    private sealed class Client(int durationMs, Guid? readKey, bool simulateUserInput)
    {
        internal readonly int Duration = durationMs;
        internal readonly Guid? ReadKey = readKey;
        internal readonly bool SimulateUserInput = simulateUserInput;
        internal readonly Dictionary<Target, List<Watch>> Watches = [];
        internal readonly HashSet<Notice> Pending = [];
    }
    private sealed class Watch(string handle, long start, bool confirmed, object? typing)
    {
        internal readonly string Handle = handle;
        internal long Start = start, Last = start;
        internal readonly object? Typing = typing;
        internal bool Confirmed = confirmed;
        internal string? FirstInput;
        internal System.Threading.Timer? Timer;
    }
    private readonly Dictionary<Guid, Client> clients = [];
    private readonly object gate = new();
    // Each probe excludes just one connection, so the two most recent distinct senders suffice.
    private sealed class SimulatedTimes
    {
        private (Guid Owner, long Time)? latest;
        private long? previous;

        internal void Record(Guid owner, long time)
        {
            if (latest?.Owner != owner) previous = latest?.Time;
            latest = (owner, time);
        }

        internal long? LastExcept(Guid owner) => latest?.Owner == owner ? previous : latest?.Time;
    }
    private readonly SimulatedTimes simulatedInput = new(), simulatedKeyboard = new();
    private int interests;
    internal bool HasInterests => Volatile.Read(ref interests) > 0;

    internal void Connect(Guid owner, int durationMs, Guid? readKey, bool simulateUserInput = false)
    {
        lock (gate)
        {
            if (readKey.HasValue && clients.Values.Any(client => client.ReadKey == readKey))
                throw new NativeFailure("INVALID_CONFIG", "Window activity reader already registered");
            clients.Add(owner, new Client(durationMs, readKey, simulateUserInput));
        }
    }
    internal Notice[] Take(Guid owner, Guid? readKey = null)
    {
        lock (gate)
        {
            var client = readKey.HasValue ? clients.Values.FirstOrDefault(c => c.ReadKey == readKey) : clients.GetValueOrDefault(owner);
            if (client is null) return [];
            var pending = client.Pending.ToArray();
            client.Pending.Clear();
            return pending;
        }
    }
    internal void Disconnect(Guid owner)
    {
        lock (gate)
        {
            if (!clients.TryGetValue(owner, out var client)) return;
            foreach (var pair in client.Watches.ToArray())
                foreach (var watch in pair.Value.ToArray()) Remove(client, pair.Key, watch);
            clients.Remove(owner);
        }
    }

    private void Remove(Client client, Target target, Watch watch)
    {
        if (!client.Watches.TryGetValue(target, out var list) || !list.Remove(watch)) return;
        watch.Timer!.Dispose();
        if (list.Count == 0) client.Watches.Remove(target);
        interests--;
    }
    private Watch Install(Client client, Target target, string handle, bool confirmed, object? typing, long start)
    {
        if (!client.Watches.TryGetValue(target, out var list)) client.Watches.Add(target, list = []);
        var watch = new Watch(handle, start, confirmed, typing);
        list.Add(watch);
        interests++;
        watch.Timer = new System.Threading.Timer(_ =>
        {
            lock (gate)
            {
                if (!list.Contains(watch)) return;
                var remaining = watch.Last + client.Duration - now();
                if (remaining <= 0) Remove(client, target, watch);
                else watch.Timer!.Change(remaining, Timeout.Infinite);
            }
        }, null, client.Duration, Timeout.Infinite);
        return watch;
    }
    private static Notice Row(Watch watch, Target target, string source) =>
        new(watch.Handle, target.Window.ToString(CultureInfo.InvariantCulture), source);

    internal async Task<T> Observe<T>(Guid owner, string handle, nint window, uint process, Func<Task<T>> read)
    {
        var target = new Target(window, process);
        Client? client;
        Watch? provisional = null;
        Watch[] previous = [];
        lock (gate)
        {
            if (clients.TryGetValue(owner, out client) && client.Duration > 0)
            {
                if (client.Watches.TryGetValue(target, out var list)) previous = list.ToArray();
                provisional = Install(client, target, handle, false, null, now());
            }
        }
        if (provisional is null) return await read();
        try
        {
            var result = await read();
            lock (gate)
            {
                foreach (var old in previous) Remove(client!, target, old);
                provisional.Confirmed = true;
                if (provisional.FirstInput is { } source) client!.Pending.Add(Row(provisional, target, source));
            }
            return result;
        }
        catch { lock (gate) Remove(client!, target, provisional); throw; }
    }

    private void Hit(Target target, Guid? actor, string source, long time)
    {
        foreach (var pair in clients)
        {
            var client = pair.Value;
            if (pair.Key == actor || !client.Watches.TryGetValue(target, out var list)) continue;
            var hits = list.Where(w => time >= w.Start && time - w.Last < client.Duration).ToArray();
            var confirmed = hits.FirstOrDefault(w => w.Confirmed);
            if (confirmed != null) client.Pending.Add(Row(confirmed, target, source));
            foreach (var watch in hits)
            {
                if (confirmed == null) watch.FirstInput = source;
                // A delayed raw event can precede the last character posted by an ongoing typeText.
                if (watch.Typing != null && time < watch.Last) watch.Start = watch.Last;
                else Remove(client, target, watch);
            }
        }
    }
    internal void External(nint window, uint process, long time)
    {
        lock (gate) if (time <= now()) Hit(new(window, process), null, "external-input", time);
    }
    // The quiet interval survives disconnect and does not depend on a window watch.
    private string RecordDispatch(Guid owner, long time, bool keyboard)
    {
        if (!clients.TryGetValue(owner, out var actor) || !actor.SimulateUserInput) return "agent";
        simulatedInput.Record(owner, time);
        if (keyboard) simulatedKeyboard.Record(owner, time);
        return "external-input";
    }

    // A posted event counts even when the request fails before it can renew its own window watch.
    internal void Posted(Guid owner, nint window, uint process, bool keyboard)
    {
        lock (gate)
        {
            if (!clients.TryGetValue(owner, out var actor) || !actor.SimulateUserInput) return;
            var time = now();
            var source = RecordDispatch(owner, time, keyboard);
            if (window != 0) Hit(new(window, process), owner, source, time);
        }
    }

    internal void DispatchWithoutWindow(Guid owner, bool keyboard)
    {
        lock (gate) RecordDispatch(owner, now(), keyboard);
    }

    internal long? IdleTime(Guid owner, InputEvents events, long? physical)
    {
        lock (gate)
        {
            var times = events == InputEvents.Keyboard ? simulatedKeyboard : simulatedInput;
            if (times.LastExcept(owner) is not long last) return physical;
            return Math.Min(physical ?? long.MaxValue, now() - last);
        }
    }

    internal void PointerDown(Guid actor, nint window, uint process)
    {
        lock (gate)
        {
            var time = now();
            Hit(new(window, process), actor, RecordDispatch(actor, time, false), time);
        }
    }

    internal void Dispatch(Guid owner, string? handle, nint window, uint process, object? typing = null,
        bool notifyPeers = true, bool keyboard = false)
    {
        lock (gate)
        {
            var target = new Target(window, process);
            var time = now();
            var source = RecordDispatch(owner, time, keyboard);
            if (notifyPeers) Hit(target, owner, source, time);
            if (handle == null || !clients.TryGetValue(owner, out var client) || client.Duration == 0) return;
            if (client.Watches.TryGetValue(target, out var list))
            {
                if (typing != null && list.Count == 1 && ReferenceEquals(list[0].Typing, typing) && time - list[0].Last < client.Duration)
                {
                    list[0].Last = time;
                    return;
                }
                foreach (var old in list.ToArray()) Remove(client, target, old);
            }
            Install(client, target, handle, true, typing, time);
        }
    }
}
