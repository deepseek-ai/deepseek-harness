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
    /// Milliseconds a drawing takes to fade out after its last owner leaves.
    internal const long FadeMs = 1000;
    private readonly Dictionary<string, long> owners = [];
    private bool shown;
    private long? fadeEnd;

    /// The last hold determines visibility. An in-flight action has no deadline until it settles.
    /// During a fade, step opacity every 16 ms or at the end of the fade, whichever comes first.
    internal long NextUpdate(long now)
    {
        if (owners.Count != 0) return owners.Values.Max();
        return fadeEnd is { } end ? Math.Min(now + 16, end) : long.MaxValue;
    }

    /// Owners that currently hold this drawing after the latest `At` update.
    internal IEnumerable<string> ActiveOwners => owners.Keys;

    /// Keeps the drawing for `owner` until `deadline`, in milliseconds on the caller's clock. The next `At` ends
    /// a fade in progress at full opacity.
    internal void Hold(string owner, long deadline) => owners[owner] = deadline;

    /// Ends the hold of `owner`.
    internal void Release(string owner) => owners.Remove(owner);

    /// Drops the owners whose deadline has passed and reports what to draw at `now`. A drawing whose last owner
    /// left since the previous call starts to fade when `fades`. When `fades` is false, as it is for a window that
    /// is off screen and without client-area animations, that drawing and a fade in progress are gone at once.
    internal Phase At(long now, bool fades)
    {
        foreach (var owner in owners.Where(pair => pair.Value <= now).Select(pair => pair.Key).ToArray())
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
