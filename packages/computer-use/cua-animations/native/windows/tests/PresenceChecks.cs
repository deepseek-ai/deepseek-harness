// Presence phases; PresenceTests.swift in the macOS animator asserts the same sequences.
using DeepSeek.Cua.Animations;

internal static class PresenceChecks
{
    internal static void Run(Action<bool, string> check)
    {
        var presence = new Presence();
        check(presence.NextUpdate(0) == long.MaxValue, "An empty drawing needs no wake-up");
        check(presence.At(0, true) == Phase.Gone, "A drawing without an owner is gone");
        presence.Hold("a", 60_000);
        presence.Hold("b", 90_000);
        check(presence.NextUpdate(0) == 90_000, "Only the last owner leaving changes the drawing");
        presence.Hold("c", long.MaxValue);
        check(presence.NextUpdate(500) == long.MaxValue, "An in-flight pointer needs no expiry timer");
        presence.Hold("c", 30_500);
        check(presence.NextUpdate(500) == 90_000, "Settling a pointer preserves later owners");
        check(presence.At(59_900, true) == Phase.Shown && presence.At(60_000, true) == Phase.Shown,
            "A drawing stays while any owner keeps it");
        check(presence.At(90_000, true) == Phase.Fading(1), "A drawing starts to fade when its last owner leaves");
        check(presence.NextUpdate(90_000) == 90_016 && presence.NextUpdate(90_995) == 91_000,
            "Only a fade needs frame ticks, ending at its deadline");
        check(presence.At(90_250, true) == Phase.Fading(0.75) && presence.At(90_750, true) == Phase.Fading(0.25),
            "A fade falls to transparent over one second");
        check(presence.At(91_000, true) == Phase.Gone && presence.At(92_000, true) == Phase.Gone, "A drawing is gone when its fade ends");

        presence = new Presence();
        presence.Hold("a", 10_000);
        check(presence.At(1_000, true) == Phase.Shown && presence.At(10_500, true) == Phase.Fading(1)
            && presence.At(10_750, true) == Phase.Fading(0.75), "An expired owner is noticed at the next sample, where its fade starts");
        presence.Hold("b", 20_000);
        check(presence.At(11_000, true) == Phase.Shown, "A hold during a fade shows the drawing again");
        check(presence.NextUpdate(11_000) == 20_000, "A new hold replaces the fade tick with its expiry");
        check(presence.At(20_000, true) == Phase.Fading(1) && presence.At(21_000, true) == Phase.Gone, "A drawing shown again fades in full later");

        presence = new Presence();
        presence.Hold("a", 60_000);
        presence.Hold("b", 90_000);
        check(presence.At(1_000, true) == Phase.Shown, "Two owners show one drawing");
        presence.Release("b");
        check(presence.NextUpdate(1_500) == 60_000, "Releasing the last deadline brings the wake-up forward");
        check(presence.At(2_000, true) == Phase.Shown, "A released owner leaves the drawing to the other");
        presence.Release("a");
        check(presence.At(3_000, true) == Phase.Fading(1) && presence.At(3_500, true) == Phase.Fading(0.5)
            && presence.At(4_000, true) == Phase.Gone, "Releasing the last owner fades the drawing");

        presence = new Presence();
        presence.Hold("a", 10_000);
        check(presence.At(1_000, false) == Phase.Shown && presence.At(10_000, false) == Phase.Gone
            && presence.At(10_100, true) == Phase.Gone, "A drawing that cannot fade is gone at once");
        check(presence.NextUpdate(10_100) == long.MaxValue, "A static drawing expires without fade ticks");
        presence.Hold("a", 20_000);
        check(presence.At(11_000, true) == Phase.Shown && presence.At(20_000, true) == Phase.Fading(1)
            && presence.At(20_500, false) == Phase.Gone && presence.At(20_600, true) == Phase.Gone,
            "A fade ends at once when the drawing can no longer fade");

        presence = new Presence();
        presence.Hold("a", 10_000);
        presence.Release("a");
        check(presence.At(1_000, true) == Phase.Gone, "An owner that was never shown leaves no fade");

        // Multi-owner pause timeline: 0s A, 30s B, 45s A pause, 90s B expires, 120s A resume, 135s A expires.
        presence = new Presence();
        presence.Hold("a", 60_000);
        check(presence.At(0, true) == Phase.Shown && presence.HasRunningOwners && presence.NextUpdate(0) == 60_000,
            "0s: A starts a 60s running hold");
        presence.Hold("b", 90_000);
        check(presence.At(30_000, true) == Phase.Shown && presence.HasRunningOwners && presence.NextUpdate(30_000) == 90_000,
            "30s: B extends the running hold to 90s");
        presence.Pause("a", 45_000);
        check(presence.At(45_000, true) == Phase.Shown && presence.HasRunningOwners && presence.NextUpdate(45_000) == 90_000,
            "45s: pausing A freezes its 15s remainder while B keeps the window running");
        check(presence.At(90_000, true) == Phase.Shown && !presence.HasRunningOwners
            && presence.NextUpdate(90_000) == long.MaxValue,
            "90s: when B expires, paused A keeps the window shown with no wake-up");
        presence.Resume("a", 120_000);
        check(presence.At(120_000, true) == Phase.Shown && presence.HasRunningOwners && presence.NextUpdate(120_000) == 135_000,
            "120s: resuming A restores its 15s remainder to 135s");
        check(presence.At(134_900, true) == Phase.Shown && presence.At(135_000, true) == Phase.Fading(1)
            && presence.At(136_000, true) == Phase.Gone && presence.NextUpdate(136_000) == long.MaxValue,
            "135s: A expires and the drawing fades out");

        // Pause/resume edge cases.
        presence = new Presence();
        presence.Pause("missing", 10_000);
        presence.Resume("missing", 10_000);
        check(presence.At(10_000, true) == Phase.Gone, "Pausing or resuming an absent owner is a no-op");
        presence.Hold("a", 60_000);
        check(presence.At(0, true) == Phase.Shown, "Owner A holds the drawing");
        presence.Pause("a", 40_000);
        presence.Pause("a", 50_000);
        presence.Resume("a", 100_000);
        presence.Resume("a", 110_000);
        check(presence.NextUpdate(110_000) == 120_000, "Repeated pause and resume calls keep the original remainder");
        presence.Pause("a", 105_000);
        presence.Release("a");
        check(presence.At(106_000, true) == Phase.Fading(1) && presence.At(107_000, true) == Phase.Gone,
            "Releasing a paused owner fades the drawing immediately");
        presence.Hold("b", 200_000);
        check(presence.At(150_000, true) == Phase.Shown, "Owner B holds the drawing");
        presence.Pause("b", 200_000);
        check(presence.At(200_000, true) == Phase.Fading(1), "Pausing an already-expired owner drops it");
    }
}
