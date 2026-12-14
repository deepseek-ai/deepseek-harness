// Vectors come from an independent evaluation of the pointer animation formulas; PointerMotionTests.swift in the
// macOS animator asserts the same numbers.
using System.Collections;
using System.Runtime.ExceptionServices;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Threading;
using DeepSeek.Cua.Animations;
using Forms = System.Windows.Forms;
using Point = System.Windows.Point;

internal static class PointerChecks
{
    private static bool Near(double value, double expected, double tolerance = 1e-6) =>
        Math.Abs(value - expected) <= tolerance;

    // WPF objects belong to the thread that creates them.
    private static void OnSta(Action body)
    {
        ExceptionDispatchInfo? failure = null;
        var thread = new Thread(() =>
        {
            try { body(); }
            catch (Exception error) { failure = ExceptionDispatchInfo.Capture(error); }
            finally { Dispatcher.CurrentDispatcher.InvokeShutdown(); }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        failure?.Throw();
    }

    // True when an animation is attached to `item`, to a value of one of its properties, or below it in the tree.
    private static bool Animated(object item)
    {
        if (item is IAnimatable { HasAnimatedProperties: true }) return true;
        if (item is IEnumerable items and not string && items.Cast<object>().Any(Animated)) return true;
        if (item is not DependencyObject owner) return false;
        var values = owner.GetLocalValueEnumerator();
        while (values.MoveNext())
            if (Animated(values.Current.Value)) return true;
        return owner is Visual visual
            && Enumerable.Range(0, VisualTreeHelper.GetChildrenCount(visual)).Any(index => Animated(VisualTreeHelper.GetChild(visual, index)));
    }

    // A window keeps the DPI awareness its thread had when its NativeWindow was constructed.
    private sealed class DpiProbe : Forms.NativeWindow, IDisposable
    {
        private DpiProbe() =>
            CreateHandle(new Forms.CreateParams { Style = unchecked((int)0x80000000), Width = 64, Height = 64 });

        internal static DpiProbe Create(nint awareness)
        {
            var previous = Win32.SetThreadDpiAwarenessContext(awareness);
            try { return new DpiProbe(); }
            finally { Win32.SetThreadDpiAwarenessContext(previous); }
        }

        public void Dispose() => DestroyHandle();
    }

    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(nint window);

    internal static void Run(Action<bool, string> check)
    {
        static bool CanShow(int width, int height, double scale) =>
            new Win32.Rect { Right = width, Bottom = height }.CanShowFeedback(scale);
        check(CanShow(80, 80, 1) && CanShow(120, 120, 1.5), "An 80 by 80 DIP window can show feedback at either scale");
        check(!CanShow(119, 180, 1.5) && !CanShow(180, 119, 1.5), "Both window dimensions must reach 80 DIP");
        check(!CanShow(120, 120, 0), "Feedback needs a known display scale");
        OnSta(() =>
        {
            Win32.SetThreadDpiAwarenessContext(-4);
            using var unaware = DpiProbe.Create(-1);
            using var overlay = DpiProbe.Create(-4);
            check(GetDpiForWindow(unaware.Handle) == 96, "A DPI-unaware window reports 96 DPI on every monitor");
            check(Win32.DisplayScale(unaware.Handle) == GetDpiForWindow(overlay.Handle) / 96.0,
                "An overlay over a DPI-unaware window takes the scale of their monitor");
        });

        (double Distance, double Seconds)[] durations = [(0.49, 0), (0.5, 0.188696), (20, 0.235), (320, 0.4), (1000, 0.568909), (5000, 0.66)];
        foreach (var (distance, seconds) in durations)
            check(Near(PointerMotion.Duration(distance), seconds), $"A move across {distance} px lasts {seconds} s");
        check(PointerMotion.Duration(100, 1) == 0.06 && PointerMotion.Duration(100, 400) == 0.4 && PointerMotion.Duration(0.2, 400) == 0,
            "A drag slide keeps its requested duration above 60 ms");

        (double U, double Position, double Velocity, double Acceleration)[] easings =
        [
            (0, 0, 0, 16.666666667), (0.1, 0.096127278, 1.935801285, 16.464708777),
            (0.25, 0.447997064, 2.159942757, -6.325268753), (0.5, 0.814074335, 0.917652624, -3.276312296),
            (0.9, 0.994481159, 0.113710393, -1.242048152), (1, 1, 0, -1.041666667),
        ];
        foreach (var (u, position, velocity, acceleration) in easings)
        {
            var eased = PointerMotion.Ease(u);
            check(Near(eased.Position, position, 1e-8) && Near(eased.Velocity, velocity, 1e-8) && Near(eased.Acceleration, acceleration, 1e-8),
                $"Easing solves the head bezier at {u}");
        }

        var travel = PointerMotion.Duration(400);
        var samples = PointerMotion.Trajectory(100, 100, 500, 100, travel);
        check(Near(travel, 0.425967) && samples.Count == 120, "A move is sampled at 240 Hz until the body rests");
        var tenth = samples[10];
        check(Near(tenth.X, 136.7760547) && Near(tenth.Angle, 0.062458381) && Near(tenth.Spin, 2.915682825) && Near(tenth.Axial, 0.768995467),
            "The dragged body tilts and compresses as the tip accelerates");
        check(Near(samples[40].Angle, 0.514286098) && Near(samples[40].Axial, 0.808743109) && Near(samples.Max(sample => sample.Angle), 0.524206),
            "The dragged body trails a move to the right clockwise");
        var arrival = PointerMotion.State(samples, travel);
        check(Math.Abs(arrival.Angle) < 0.0005 && Math.Abs(arrival.Spin) < 0.02 && Math.Abs(arrival.X - 500) < 0.01,
            "The body is upright and still when the tip arrives");
        check(samples[^1] == new PointerMotion.Sample(119.0 / 240, 500, 100, 0, 0, 1), "A move ends at rest on its target");
        var down = PointerMotion.Trajectory(100, 100, 100, 700, PointerMotion.Duration(600));
        check(Near(down.Min(sample => sample.Angle), -1.054227) && down.Count == 134, "The dragged body trails a move down counterclockwise");
        var brief = PointerMotion.Trajectory(300, 300, 320, 300, PointerMotion.Duration(20));
        check(Near(brief.Max(sample => sample.Angle), 0.014257) && brief.Count == 66, "A short move barely tilts the body");

        var state = PointerMotion.State(samples, 0.1);
        check(Near(state.X, 265.741542096) && Near(state.Angle, 0.307343169) && Near(state.Spin, 4.469752298),
            "An interrupted move reports the state it reached");
        var second = PointerMotion.Trajectory(state.X, state.Y, state.X, 400, PointerMotion.Duration(400 - state.Y), state.Angle, state.Spin, state.Axial);
        check(second.Count == 112 && Near(second[10].Angle, 0.395887843) && Near(second[10].Axial, 0.718244785)
            && second[^1].Angle == 0 && second[^1].Axial == 1, "An interrupting move continues the body from that state");

        var diagonal = PointerMotion.Duration(Math.Sqrt(2) * 800);
        var tipFirst = PointerMotion.Trajectory(900, 900, 100, 100, diagonal);
        var tailFirst = PointerMotion.Trajectory(100, 100, 900, 900, diagonal);
        check(Near(tipFirst.Max(sample => sample.Axial), 1.499903821) && tipFirst.Min(sample => sample.Axial) == 1, "Tip-first motion stretches up to 1.5");
        check(Near(tailFirst.Min(sample => sample.Axial), 0.666730786) && tailFirst.Max(sample => sample.Axial) == 1, "Tail-first motion compresses down to two thirds");
        check(tipFirst.All(sample => Math.Abs(sample.Angle) < 1e-12), "Motion along the mirror axis does not tilt the body");

        var click = PointerMotion.Press(1, 1, null);
        check(Near(click.Times[^1], 0.245) && click.Times.Count == 31 && click.Band == 0.38, "A click presses for 75 ms and releases for 170 ms");
        check(Near(click.Scale[3], 0.905572118) && Near(click.Dip[3], 0.708209114), "A press shrinks and dips together");
        check(Near(click.Times[9], 0.075) && Near(click.Scale[9], 0.84) && Near(click.Dip[9], 1.2), "A press bottoms at 0.84 with a 1.2 px dip");
        check(Near(click.Scale[19], 1.034462576) && Near(click.Dip[19], 0.172465177), "A release rebounds past rest");
        check(Near(click.Glow[19], 0.367711372) && Near(click.Center[19], 0.709179786), "A click sweeps its glow from head to tail");
        check(click.Glow[0] == 0 && Near(click.Center[0], -0.266) && Near(click.Center[^1], 1.266), "The glow sweep starts dark before the head and ends past the tail");
        check(Near(click.Scale[^1], 1) && Near(click.Dip[^1], 0) && Near(click.Glow[^1], 0), "A release settles at rest");
        check(click.Glow.Max() <= 0.42 && click.Scale.Max() < 1.036 && click.Halo.All(radius => radius == 0), "A click has no halo");
        var resumed = PointerMotion.Press(0.9, 1, null);
        check(resumed.Scale[0] == 0.9 && Near(resumed.Dip[0], 0.75) && Near(resumed.Scale[3], 0.864589544), "A press continues from the scale on screen");

        var twice = PointerMotion.Press(1, 2, null);
        check(Near(twice.Times[^1], 0.3635) && twice.Times.Count == 47, "A double-click lasts 363.5 ms");
        check(Near(twice.Times[17], 0.135) && Near(twice.Scale[17], 0.952) && Near(twice.Dip[17], 0.36) && Near(twice.Glow[17], 0, 1e-9),
            "A double-click lifts to 0.952 between its taps");
        check(Near(twice.Times[25], 0.1935) && Near(twice.Scale[25], 0.84) && Near(twice.Dip[25], 1.2), "The second tap bottoms after 58.5 ms");
        check(Near(twice.Scale[^1], 1) && Near(twice.Center[^1], 1.266), "A double-click sweeps its glow once per tap");

        var held = PointerMotion.Press(1, 1, 1);
        check(Near(held.Times[^1], 1.245) && held.Times.Count == 61 && held.Band == 0.58, "A held press lasts its hold between press and release");
        check(Near(held.Glow[9], 0.26) && held.Halo[9] == 0 && held.Center[9] == 0.18, "A held press ramps its glow near the head");
        check(Near(held.Times[16], 0.075 + 7.0 / 30) && held.Scale[16] == held.Scale[9] && Near(held.Dip[16], 1.2), "A hold keeps the press at its bottom");
        check(Near(held.Glow[16], 0.258027771) && Near(held.Halo[16], 11.483626909), "A hold pulses its glow and halo");
        check(Near(held.Times[39], 1.075) && held.Halo[39] > 0 && held.Halo[40] == 0, "The halo ends with the hold");
        check(Near(held.Glow[49], 0.131581439) && Near(held.Center[49], 0.713333333) && Near(held.Scale[^1], 1) && Near(held.Center[^1], 1.30),
            "Releasing a hold sweeps its glow to the tail");

        (double U, double Size, double Radius, double Fade, double Fill)[] ripples =
        [
            (0, 1, 3, 0, 1), (0.04, 1, 5.204242751, 0.5, 0.898031613), (0.08, 1, 7.215419543, 1, 0.800965992),
            (0.5, 1, 19.041261233, 0.388626467, 0.097903642), (1, 1, 21, 0, 0),
            (0.5, 1.25, 23.719962425, 0.388626467, 0.097903642), (1, 1.25, 26.25, 0, 0),
        ];
        foreach (var (u, size, radius, fade, fill) in ripples)
        {
            var ripple = PointerMotion.Ripple(u, size);
            check(Near(ripple.Radius, radius) && Near(ripple.Fade, fade) && Near(ripple.Fill, fill), $"A ripple of size {size} expands and fades at {u}");
        }

        check(PointerMotion.Contacts(0).Length == 0 && PointerMotion.Hold(0) == 0, "A move dispatches its input on arrival");
        check(PointerMotion.Contacts(1).Select(contact => contact.At).SequenceEqual([0.075]) && PointerMotion.Hold(1) == 0.075,
            "A click dispatches its input at the press bottom");
        var taps = PointerMotion.Contacts(2);
        check(Near(taps[1].At, 0.1935, 1e-12) && taps.Select(contact => contact.Size).SequenceEqual([1, 1.25]) && Near(PointerMotion.Hold(2), 0.1935, 1e-12),
            "A double-click dispatches its input at the second press bottom");
        check(Near(PointerMotion.Hold(1, drag: true), 0.075 + 0.2, 1e-12), "A drag dispatches its input when its grip ends and the slide begins");

        check(PointerMotion.Cooldown(0, true) == 0.2 && Near(PointerMotion.Cooldown(0.05, true), 0.15, 1e-12), "An action waits out the 200 ms after a press");
        check(PointerMotion.Cooldown(0.2, true) == 0 && PointerMotion.Cooldown(30, true) == 0, "A caller that already waited is not delayed");
        check(PointerMotion.Cooldown(0, false) == 0 && PointerMotion.Cooldown(0, false, 0.5) == 0, "A move does not delay the next action");
        check(Near(PointerMotion.Cooldown(0, true, 0.4), 0.6, 1e-12) && Near(PointerMotion.Cooldown(0.4, true, 0.4), 0.2, 1e-12),
            "A held click or drag delays the next action until 200 ms after release");
        check(Near(PointerMotion.Cooldown(0.5, true, 0.4), 0.1, 1e-12) && Near(PointerMotion.Cooldown(0.6, true, 0.4), 0, 1e-12)
            && PointerMotion.Cooldown(0.7, true, 0.4) == 0,
            "Cooldown drains after release until 200 ms have passed");

        (int Layer, byte[] Center, byte[] Diagonal, int Alpha)[] auras =
        [
            (0, [25, 17, 11, 27], [8, 5, 3, 9], 37028), (1, [55, 37, 24, 62], [15, 10, 6, 19], 66340),
            (2, [47, 36, 27, 48], [9, 7, 5, 10], 39500),
        ];
        foreach (var (layer, center, corner, alpha) in auras)
        {
            var pixels = PointerMotion.AuraPixels(layer);
            byte[] Pixel(int row, int column) => pixels.AsSpan((row * 120 + column) * 4, 4).ToArray();
            check(Pixel(60, 60).SequenceEqual(center) && Pixel(45, 75).SequenceEqual(corner) && Pixel(0, 0).All(value => value == 0)
                && pixels.Where((_, index) => index % 4 == 3).Sum(value => (int)value) == alpha, $"Aura layer {layer} is a blurred radial gradient");
        }

        OnSta(() =>
        {
            var pointer = new FeedbackPointer();
            var effects = (Canvas)pointer.Children[0];
            var cursor = (Canvas)pointer.Children[1];
            var aura = (Canvas)cursor.Children[0];
            var tilt = (TransformGroup)cursor.Children[2].RenderTransform;
            Point Rest() => new((double)cursor.RenderTransform.GetAnimationBaseValue(TranslateTransform.XProperty),
                                (double)cursor.RenderTransform.GetAnimationBaseValue(TranslateTransform.YProperty));

            ((ScaleTransform)tilt.Children[1]).ScaleX = 1.5;
            var along = tilt.Value.Transform(new Point(1, 1));
            var across = tilt.Value.Transform(new Point(1, -1));
            check(Near(along.X, 1.5) && Near(along.Y, 1.5) && Near(across.X, 1) && Near(across.Y, -1), "Stretch follows the mirror axis and keeps the width");
            ((RotateTransform)tilt.Children[4]).Angle = 90;
            var turned = tilt.Value.Transform(new Point(1, 1));
            check(Near(turned.X, -1.5) && Near(turned.Y, 1.5), "Body rotation applies after the stretch");
            ((ScaleTransform)tilt.Children[1]).ScaleX = 1;
            ((RotateTransform)tilt.Children[4]).Angle = 0;

            check(pointer.Move(new Point(100, 100)) == 0 && !Animated(pointer), "The first placement is immediate");
            check(Near(pointer.Move(new Point(500, 100)), 0.425967), "A later move travels for its duration");
            check(Rest() == new Point(500, 100) && Animated(cursor.RenderTransform) && Animated(tilt), "A traveling pointer animates toward its target");

            pointer.Still(new Point(40, 50), true, new Point(200, 90));
            check(Rest() == new Point(200, 90) && Animated(cursor.RenderTransform), "A reduced-motion drag shows its click frame at the origin and rests at the destination");
            check(effects.Children.Count == 2 && Animated(tilt.Children[3]), "A reduced-motion drag shows a static ripple and tether");
            pointer.Still(new Point(10, 20), false);
            check(Rest() == new Point(10, 20) && effects.Children.Count == 0 && !Animated(pointer), "A reduced-motion action replaces the one on screen");
            check(pointer.Move(new Point(500, 20)) > 0, "A placed pointer travels again once motion returns");
            pointer.Still(new Point(10, 20), true);
            check(!Animated(cursor.RenderTransform) && effects.Children.Count == 1, "A reduced-motion click discards a move in flight");
            pointer.Still(new Point(10, 20), false);

            pointer.Show(true, true);
            check(Animated(aura.RenderTransform) && aura.Children.Cast<UIElement>().Select(part => Animated(part.RenderTransform)).SequenceEqual([false, true, true]),
                "The aura breathes while the pointer is shown");
            pointer.Press(1, 0.5);
            pointer.Ripple(new Point(10, 20), 1);
            pointer.Tether(new Point(10, 20), new Point(10, 20), 0);
            check(effects.Children.Count == 1, "A zero-duration tether draws nothing");
            pointer.Tether(new Point(10, 20), new Point(90, 20), pointer.Move(new Point(90, 20), 300));
            check(effects.Children.Count == 2 && Animated(tilt) && Animated(cursor.Children[1]) && Animated(effects), "A drag animates its press, halo, ripple, slide and tether");
            pointer.Show(true, false);
            check(!Animated(aura.RenderTransform) && aura.Children.Cast<UIElement>().All(part => !Animated(part.RenderTransform))
                && effects.Children.Count == 2 && Animated(tilt),
                "Disabling motion stops the idle aura without cutting an active action short");
            _ = pointer.Move(new Point(120, 40));
            check(effects.Children.Count == 1, "A later move clears an active drag tether");
            pointer.Show(false, true);
            check(effects.Children.Count == 0 && !Animated(pointer), "A hidden pointer animates nothing");
            pointer.Show(true, false);
            check(!Animated(pointer), "Reduced motion keeps the aura still");
        });
    }
}
