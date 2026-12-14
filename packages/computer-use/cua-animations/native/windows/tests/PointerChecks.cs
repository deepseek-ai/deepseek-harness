// Native playback checks. Host motion and timing vectors live in pointer-motion.spec.ts.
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

            pointer.Move(new Point(100, 100), []);
            check(!Animated(pointer), "An empty track places the pointer immediately");
            List<PointerMotion.Sample> track = [new(0, 100, 100, 0, 0, 1), new(0.3, 500, 100, 0, 0, 1)];
            pointer.Move(new Point(500, 100), track);
            check(Animated(pointer), "The renderer plays the supplied move");
            pointer.Still(new Point(40, 50), true, new Point(200, 90));
            check(Rest() == new Point(200, 90) && Animated(cursor.RenderTransform), "A reduced-motion drag shows its click frame at the origin and rests at the destination");
            check(effects.Children.Count == 2 && Animated(tilt.Children[3]), "A reduced-motion drag shows a static ripple and tether");
            pointer.Still(new Point(10, 20), false);
            check(Rest() == new Point(10, 20) && effects.Children.Count == 0 && !Animated(pointer), "A reduced-motion action replaces the one on screen");
            pointer.Move(new Point(500, 20), track);
            check(Animated(pointer), "A placed pointer travels again once motion returns");
            pointer.Still(new Point(10, 20), true);
            check(!Animated(cursor.RenderTransform) && effects.Children.Count == 1, "A reduced-motion click discards a move in flight");
            pointer.Still(new Point(10, 20), false);

            pointer.Show(true, true);
            check(Animated(aura.RenderTransform) && aura.Children.Cast<UIElement>().Select(part => Animated(part.RenderTransform)).SequenceEqual([false, true, true]),
                "The aura breathes while the pointer is shown");
            pointer.Press(new([0, .075], [1, .84], [0, 1.2], [0, .26], [.18, .18], [0, 10.5], .58));
            pointer.Ripple(new Point(10, 20), 1);
            pointer.Tether(new Point(10, 20), new Point(10, 20), 0);
            check(effects.Children.Count == 1, "A zero-duration tether draws nothing");
            pointer.Move(new Point(90, 20), track);
            pointer.Tether(new Point(10, 20), new Point(90, 20), 0.3);
            check(effects.Children.Count == 2 && Animated(tilt) && Animated(cursor.Children[1]) && Animated(effects), "A drag animates its press, halo, ripple, slide and tether");
            pointer.Show(true, false);
            check(!Animated(aura.RenderTransform) && aura.Children.Cast<UIElement>().All(part => !Animated(part.RenderTransform))
                && effects.Children.Count == 2 && Animated(tilt),
                "Disabling motion stops the idle aura without cutting an active action short");
            pointer.Move(new Point(120, 40), []);
            check(effects.Children.Count == 1, "A later move clears an active drag tether");
            pointer.Show(false, true);
            check(effects.Children.Count == 0 && !Animated(pointer), "A hidden pointer animates nothing");
            pointer.Show(true, false);
            check(!Animated(pointer), "Reduced motion keeps the aura still");
        });
    }
}
