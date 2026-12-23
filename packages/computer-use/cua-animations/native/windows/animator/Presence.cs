// The owners that keep one border or one pointer on screen, and the fade that follows the last of them.
// Presence.swift in the macOS animator implements the same rules.
namespace DeepSeek.Cua.Animations;

internal enum Stage { Shown, Fading, Gone }

/// What a border or pointer shows at one instant. `Opacity` is 1 while shown and falls from 1 to 0 while fading.
internal readonly record struct Phase(Stage Stage, double Opacity)
{
    internal static readonly Phase Shown = new(Stage.Shown, 1), Gone = new(Stage.Gone, 0);
    internal static Phase Fading(double opacity) => new(Stage.Fading, opacity);
}

internal sealed class Presence
{
    private readonly record struct OwnerHold(long Deadline, long? RemainingMs)
    {
        internal bool IsRunning => !RemainingMs.HasValue;
        internal static OwnerHold Running(long deadline) => new(deadline, null);
        internal static OwnerHold Paused(long remainingMs) => new(0, remainingMs);
    }

    /// Milliseconds a drawing takes to fade out after its last owner leaves.
    internal const long FadeMs = 1000;
    private readonly Dictionary<string, OwnerHold> owners = [];
    private bool shown;
    private long? fadeEnd;

    /// The last running hold determines the next state change (switching a mixed window to paused, or starting a fade).
    /// Returns `long.MaxValue` while only paused owners remain. During a fade, step opacity every 16 ms or at fade end.
    internal long NextUpdate(long now)
    {
        long? latestRunning = null;
        foreach (var hold in owners.Values)
            if (hold.IsRunning && (latestRunning is null || hold.Deadline > latestRunning.Value))
                latestRunning = hold.Deadline;
        if (latestRunning is { } deadline) return deadline;
        if (owners.Count != 0) return long.MaxValue;
        return fadeEnd is { } end ? Math.Min(now + 16, end) : long.MaxValue;
    }

    /// Owners that currently hold this drawing after the latest `At` update.
    internal IEnumerable<string> ActiveOwners => owners.Keys;

    /// Whether at least one active owner holds this drawing in the running (unpaused) state.
    internal bool HasRunningOwners => owners.Values.Any(hold => hold.IsRunning);

    /// Keeps the drawing for `owner` until `deadline`, in milliseconds on the caller's clock. The next `At` ends
    /// a fade in progress at full opacity.
    internal void Hold(string owner, long deadline) => owners[owner] = OwnerHold.Running(deadline);

    /// Freezes the remaining hold duration of `owner` at `now`, or drops it if already expired. No-op when absent or already paused.
    internal void Pause(string owner, long now)
    {
        if (!owners.TryGetValue(owner, out var hold) || !hold.IsRunning) return;
        var remaining = hold.Deadline - now;
        if (remaining <= 0) owners.Remove(owner);
        else owners[owner] = OwnerHold.Paused(remaining);
    }

    /// Restores the frozen hold duration of `owner` starting from `now`. No-op when absent or already running.
    internal void Resume(string owner, long now)
    {
        if (!owners.TryGetValue(owner, out var hold) || hold.RemainingMs is not { } remaining) return;
        owners[owner] = OwnerHold.Running(now + remaining);
    }

    /// Ends the hold of `owner`.
    internal void Release(string owner) => owners.Remove(owner);

    /// Drops the running owners whose deadline has passed and reports what to draw at `now`. A drawing whose last owner
    /// left since the previous call starts to fade when `fades`. When `fades` is false, as it is for a window that
    /// is off screen and without client-area animations, that drawing and a fade in progress are gone at once.
    internal Phase At(long now, bool fades)
    {
        foreach (var owner in owners.Where(pair => pair.Value.IsRunning && pair.Value.Deadline <= now).Select(pair => pair.Key).ToArray())
            owners.Remove(owner);
        if (owners.Count != 0)
        {
            shown = true;
            fadeEnd = null;
            return Phase.Shown;
        }
        if (shown && fades)
            fadeEnd = now + FadeMs;
        shown = false;
        if (!fades || fadeEnd is not { } end || now >= end)
        {
            fadeEnd = null;
            return Phase.Gone;
        }
        return Phase.Fading((end - now) / (double)FadeMs);
    }
}

/// Visibility and fade of one window's hint pill, driven by its border's `Presence` phase and paused state.
/// A running pill stays visible for `RunningDurationMs` on fresh border entry, border restore from fade, or resume from
/// pause, then fades out while the border remains; a paused pill stays visible until resumed or the border leaves.
/// `HintPresence` in `Presence.swift` implements the same rules.
internal sealed class HintPresence
{
    /// Milliseconds the running hint pill remains visible before fading out.
    internal const long RunningDurationMs = 10_000;

    private enum Mode { Inactive, Fading, Running, Paused }

    private const string Owner = "hint";
    private readonly Presence presence = new();
    private Mode mode = Mode.Inactive;

    /// The next scheduled hint-pill transition (running timeout or fade step), or `long.MaxValue` when idle or paused.
    internal long NextUpdate(long now) => presence.NextUpdate(now);

    /// Advances the hint pill to `now` for the border's `border` phase and `paused` state.
    /// `Enter` is true only when the border transitions out of `Stage.Gone`, so the pill replays its entrance with the border.
    internal (Phase Phase, bool Enter) At(Phase border, bool paused, long now, bool fades)
    {
        var next = border.Stage switch
        {
            Stage.Gone => Mode.Inactive,
            Stage.Fading => Mode.Fading,
            _ => paused ? Mode.Paused : Mode.Running,
        };
        var enter = mode == Mode.Inactive && next != Mode.Inactive;
        if (next != mode)
        {
            switch (next)
            {
                case Mode.Inactive:
                case Mode.Fading:
                    presence.Release(Owner);
                    break;
                case Mode.Running:
                    presence.Hold(Owner, now + RunningDurationMs);
                    break;
                case Mode.Paused:
                    presence.Hold(Owner, now + RunningDurationMs);
                    presence.Pause(Owner, now);
                    break;
            }
            mode = next;
        }
        return (presence.At(now, next != Mode.Inactive && fades), enter);
    }
}
