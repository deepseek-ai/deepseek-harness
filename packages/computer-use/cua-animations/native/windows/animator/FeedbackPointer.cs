using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using Point = System.Windows.Point;
using Path = System.Windows.Shapes.Path;

using Brush = System.Windows.Media.Brush;
using Color = System.Windows.Media.Color;
using Image = System.Windows.Controls.Image;

namespace DeepSeek.Cua.Animations;

/// One window's virtual pointer. Every animation is baked into WPF keyframes when its action starts, so this
/// thread ticks only until the last of them ends or the pointer hides.
internal sealed class FeedbackPointer : Canvas
{
    /// Ripples and the tether stay in place under `cursor`, which travels with the tip.
    private readonly Canvas effects = new(), cursor = new();
    private readonly Canvas aura = new() { Opacity = .415 };
    private readonly ScaleTransform breathe = new(1, 1);
    private readonly TranslateTransform[] drift = [new(), new(3.1, -.5), new(-6, 4.34)];
    private readonly Canvas icon = new() { Width = 24, Height = 24, CacheMode = new BitmapCache() };
    private readonly TranslateTransform position = new();
    private readonly RotateTransform turn = new();
    private readonly ScaleTransform axial = new(1, 1);
    private readonly ScaleTransform press = new(1, 1);
    private readonly TranslateTransform dip = new();
    private readonly Path rim = new() { StrokeThickness = 2.8 }, ink = new();
    private readonly (Brush Fill, Brush Stroke) bright = Paint(1.18);
    /// Press glow gradients in artwork units, where the head is (0, 0) and the tail (26, 26).
    private readonly LinearGradientBrush sheen =
        new(Stops((0, Tint(156, 203, 255, 0)), (.29, Tint(184, 220, 255, .55)), (.5, Tint(230, 243, 255)),
                  (.71, Tint(184, 220, 255, .55)), (1, Tint(156, 203, 255, 0))))
        { MappingMode = BrushMappingMode.Absolute };
    private readonly LinearGradientBrush flash =
        new(Stops((0, Tint(230, 243, 255)), (.55, Tint(184, 220, 255, .85)), (1, Tint(156, 203, 255, .55))),
            new Point(), new Point(26, 26))
        { MappingMode = BrushMappingMode.Absolute };
    private readonly TranslateTransform sweep = new();
    private readonly Path glint = new() { Opacity = 0 };
    private readonly EllipseGeometry ring = new(new Point(), 10.5, 10.5);
    private readonly Path halo = new()
    {
        StrokeThickness = 1.25,
        Opacity = 0,
        Stroke = new SolidColorBrush(Color.FromArgb(82, 78, 133, 211)),
        Fill = new SolidColorBrush(Color.FromArgb(20, 106, 163, 233))
    };
    private readonly List<(AnimationClock Clock, IAnimatable Target, DependencyProperty[] Properties)> playing = [];
    private bool placed, breathing;
    private Line? tether;
    private (double Start, List<PointerMotion.Sample> Samples)? motion;
    private static readonly Stopwatch watch = Stopwatch.StartNew();
    private static readonly BitmapSource[] auraImages = PointerMotion.Aura.Select((_, layer) =>
    {
        var image = BitmapSource.Create(PointerMotion.AuraSize, PointerMotion.AuraSize, 96, 96, PixelFormats.Pbgra32,
                                        null, PointerMotion.AuraPixels(layer), PointerMotion.AuraSize * 4);
        image.Freeze();
        return image;
    }).ToArray();

    private static Color Tint(double red, double green, double blue, double alpha = 1)
    {
        static byte Level(double value) => (byte)Math.Round(Math.Min(255, value), MidpointRounding.AwayFromZero);
        return Color.FromArgb(Level(255 * alpha), Level(red), Level(green), Level(blue));
    }
    private static GradientStopCollection Stops(params (double Offset, Color Color)[] stops) =>
        new(stops.Select(stop => new GradientStop(stop.Color, stop.Offset)));
    /// Artwork fill and stroke with every color channel multiplied by `brightness`.
    private static (Brush Fill, Brush Stroke) Paint(double brightness)
    {
        Color Tone(double red, double green, double blue) =>
            Tint(red * brightness, green * brightness, blue * brightness);
        return (new LinearGradientBrush(
                    Stops((0, Tone(40, 85, 161)), (.6, Tone(57, 114, 203)), (1, Tone(96, 150, 228))), new Point(1, 1),
                    new Point(28, 33))
                { MappingMode = BrushMappingMode.Absolute },
                new SolidColorBrush(Tone(240, 246, 255)));
    }

    internal FeedbackPointer()
    {
        var outline = Geometry.Parse("M1.833,4.652 Q0,0 4.652,1.833 L27.883,10.984 Q33,13 27.945,15.167 " +
                                     "L21.941,17.739 Q19,19 17.739,21.941 L15.167,27.945 Q13,33 10.984,27.883 Z");
        // The 40-unit artwork view box shown in 21 px, with its (-3, -3) corner 1.5 px up and left of the tip.
        var view = new MatrixTransform(.525, 0, 0, .525, .075, .075);
        foreach (var part in new[] { rim, ink, glint })
        {
            part.Data = outline;
            part.RenderTransform = view;
        }
        (ink.Fill, rim.Stroke) = Paint(1);
        sheen.Transform = sweep;
        var art = new Canvas
        {
            Effect = new DropShadowEffect
            {
                Color = Color.FromRgb(5, 14, 35),
                Direction = 270,
                ShadowDepth = .6,
                BlurRadius = 1.5,
                Opacity = .15
            }
        };
        art.Children.Add(rim);
        art.Children.Add(ink);
        icon.Children.Add(art);
        icon.Children.Add(glint);
        var transform = new TransformGroup();
        foreach (var t in new Transform[] { new RotateTransform(-45), axial, new RotateTransform(45), press, turn, dip })
            transform.Children.Add(t);
        icon.RenderTransform = transform;
        halo.Data = ring;
        SetLeft(aura, 8.5);
        SetTop(aura, 9);
        aura.RenderTransform = breathe;
        foreach (var (image, offset) in auraImages.Zip(drift, (image, offset) => (image, offset)))
        {
            var part = new Image { Source = image, Width = image.Width, Height = image.Height, RenderTransform = offset };
            SetLeft(part, -image.Width / 2);
            SetTop(part, -image.Height / 2);
            aura.Children.Add(part);
        }
        cursor.RenderTransform = position;
        foreach (var part in new UIElement[] { aura, halo, icon })
            cursor.Children.Add(part);
        Children.Add(effects);
        Children.Add(cursor);
    }

    // TimeSpan.FromSeconds rounds to whole milliseconds on .NET Framework.
    private static TimeSpan Span(double seconds) => TimeSpan.FromTicks((long)Math.Round(seconds * TimeSpan.TicksPerSecond));
    private static KeyTime At(double seconds) => KeyTime.FromTimeSpan(Span(seconds));
    private static DoubleAnimationUsingKeyFrames Frames(IEnumerable<double> times, IEnumerable<double> values)
    {
        var animation = new DoubleAnimationUsingKeyFrames();
        foreach (var (time, value) in times.Zip(values, (time, value) => (time, value)))
            animation.KeyFrames.Add(new LinearDoubleKeyFrame(value, At(time)));
        return animation;
    }
    private static DoubleAnimationUsingKeyFrames Glide(double from, double to, double seconds, KeySpline curve)
    {
        var animation = new DoubleAnimationUsingKeyFrames();
        animation.KeyFrames.Add(new DiscreteDoubleKeyFrame(from, At(0)));
        animation.KeyFrames.Add(new SplineDoubleKeyFrame(to, At(seconds), curve));
        return animation;
    }

    /// Start `animation` on `properties` of `target`. They return to their base values when it ends or stops.
    private AnimationClock Play(AnimationTimeline animation, IAnimatable target, params DependencyProperty[] properties)
    {
        animation.FillBehavior = FillBehavior.Stop;
        var clock = animation.CreateClock();
        foreach (var property in properties)
            target.ApplyAnimationClock(property, clock);
        var entry = (clock, target, properties);
        playing.Add(entry);
        clock.Completed += (_, _) => playing.Remove(entry);
        return clock;
    }

    /// End the animations on `targets` before their time.
    private void Stop(params IAnimatable[] targets)
    {
        foreach (var entry in playing.Where(entry => targets.Contains(entry.Target)).ToArray())
        {
            // A removed clock stops ticking at the next frame; detaching restores the base values now.
            entry.Clock.Controller.Remove();
            foreach (var property in entry.Properties)
                entry.Target.ApplyAnimationClock(property, null);
            playing.Remove(entry);
        }
    }

    private void Discard()
    {
        Stop(playing.Select(entry => entry.Target).ToArray());
        effects.Children.Clear();
        tether = null;
        motion = null;
        breathing = false;
    }

    /// Stop every animation, ripple and tether before the pointer's window hides. While `shown` and
    /// `animated` the aura breathes.
    internal void Show(bool shown, bool animated)
    {
        if (!shown)
            Discard();
        else if (breathing && !animated)
        {
            Stop(breathe, drift[1], drift[2]);
            breathing = false;
        }
        if (breathing || !shown || !animated)
            return;
        breathing = true;
        void Sway(double from, double to, double seconds, IAnimatable part, params DependencyProperty[] properties)
        {
            var idle = Glide(from, to, seconds, new KeySpline(.42, 0, .58, 1));
            idle.AutoReverse = true;
            idle.RepeatBehavior = RepeatBehavior.Forever;
            // The drift is under two pixels over several seconds; a low rate keeps this thread mostly asleep.
            Timeline.SetDesiredFrameRate(idle, 20);
            Play(idle, part, properties);
        }
        Sway(.965, 1.035, 2.73, breathe, ScaleTransform.ScaleXProperty, ScaleTransform.ScaleYProperty);
        Sway(2.17, 4.03, 5.71, drift[1], TranslateTransform.XProperty);
        Sway(3.41, 5.27, 5.42, drift[2], TranslateTransform.YProperty);
    }

    /// Travel in a straight line to `end` and return the seconds until the tip arrives; a drag slide lasts
    /// its requested `dragMs`. The first placement and moves under half a pixel are immediate.
    internal double Move(Point end, int? dragMs = null)
    {
        ClearTether();
        var now = watch.Elapsed.TotalSeconds;
        var from = motion is { } earlier
            ? PointerMotion.State(earlier.Samples, now - earlier.Start)
            : new PointerMotion.Sample(0, position.X, position.Y, 0, 0, 1);
        Stop(position, turn, axial);
        (position.X, position.Y) = (end.X, end.Y);
        motion = null;
        var seconds = PointerMotion.Duration((end - new Point(from.X, from.Y)).Length, dragMs);
        if (!placed || seconds == 0)
        {
            placed = true;
            return 0;
        }
        var samples = PointerMotion.Trajectory(from.X, from.Y, end.X, end.Y, seconds, from.Angle, from.Spin, from.Axial);
        motion = (now, samples);
        var frames = samples.Where((_, index) => index % 2 == 0 || index == samples.Count - 1).ToArray();
        DoubleAnimationUsingKeyFrames Track(Func<PointerMotion.Sample, double> value) =>
            Frames(frames.Select(frame => frame.Time), frames.Select(value));
        Play(Track(frame => frame.X), position, TranslateTransform.XProperty);
        Play(Track(frame => frame.Y), position, TranslateTransform.YProperty);
        Play(Track(frame => frame.Angle * 180 / Math.PI), turn, RotateTransform.AngleProperty);
        Play(Track(frame => frame.Axial), axial, ScaleTransform.ScaleXProperty);
        return seconds;
    }

    /// Press `count` taps, or one tap held for `hold` seconds, continuing from the scale on screen.
    internal void Press(int count, double? hold)
    {
        var track = PointerMotion.Press(press.ScaleX, count, hold);
        Stop(press, dip, glint, sweep, halo, ring);
        DoubleAnimationUsingKeyFrames Track(IEnumerable<double> values) => Frames(track.Times, values);
        var band = new Point(26 * track.Band, 26 * track.Band);
        (sheen.StartPoint, sheen.EndPoint) = (new Point(-band.X, -band.Y), band);
        glint.Fill = sheen;
        Play(Track(track.Scale), press, ScaleTransform.ScaleXProperty, ScaleTransform.ScaleYProperty);
        Play(Track(track.Dip.Select(depth => depth / Math.Sqrt(2))), dip, TranslateTransform.XProperty,
             TranslateTransform.YProperty);
        Play(Track(track.Glow), glint, OpacityProperty);
        Play(Track(track.Center.Select(center => 26 * center)), sweep, TranslateTransform.XProperty,
             TranslateTransform.YProperty);
        if (hold == null)
            return;
        Play(Track(track.Halo.Select(radius => radius > 0 ? 1.0 : 0)), halo, OpacityProperty);
        Play(Track(track.Halo.Select(radius => Math.Max(radius, 10.5 * .9))), ring, EllipseGeometry.RadiusXProperty,
             EllipseGeometry.RadiusYProperty);
    }

    /// Expand a ripple from `at`; `size` scales its final 42 px diameter. Without a size it keeps its
    /// reduced-motion radius for the 200 ms click frame.
    internal void Ripple(Point at, double? size)
    {
        var circle = new EllipseGeometry(at, 15.5, 15.5);
        var fill = new Path
        {
            Data = circle,
            Fill = new RadialGradientBrush(
                Stops((0, Tint(106, 163, 233, .068)), (.7, Tint(78, 133, 211, .036)), (1, Tint(78, 133, 211, 0))))
        };
        var soft = new Path { Data = circle, StrokeThickness = 3.4, Stroke = new SolidColorBrush(Tint(142, 191, 248, .112)) };
        var crisp = new Path { Data = circle, StrokeThickness = 1.2, Stroke = new SolidColorBrush(Tint(78, 133, 211, .40)) };
        var host = new Canvas();
        foreach (var part in new[] { fill, soft, crisp })
            host.Children.Add(part);
        effects.Children.Add(host);
        var seconds = size == null ? .2 : .68;
        Play(Frames([0, seconds], [1, 1]), host, OpacityProperty).Completed += (_, _) => effects.Children.Remove(host);
        if (size is not { } scale)
            return;
        var times = Enumerable.Range(0, 41).Select(step => step / 40.0 * seconds).ToArray();
        var frames = times.Select(time => PointerMotion.Ripple(time / seconds, scale)).ToArray();
        Play(Frames(times, frames.Select(frame => frame.Radius)), circle, EllipseGeometry.RadiusXProperty,
             EllipseGeometry.RadiusYProperty);
        Play(Frames(times, frames.Select(frame => frame.Fill)), fill, OpacityProperty);
        foreach (var stroke in new[] { soft, crisp })
            Play(Frames(times, frames.Select(frame => frame.Fade)), stroke, OpacityProperty);
    }

    private static Line Trace(Point from, Point to) => new()
    {
        X1 = from.X,
        Y1 = from.Y,
        X2 = to.X,
        Y2 = to.Y,
        Stroke = new SolidColorBrush(Tint(106, 163, 233, .95 * .72)),
        StrokeThickness = 1.6,
        // WPF measures dashes in stroke widths.
        StrokeDashArray = [5 / 1.6, 4 / 1.6]
    };

    /// Draw the dashed drag line from `from` in step with a slide of `seconds` to `to`, removing it when the
    /// slide finishes.
    internal void Tether(Point from, Point to, double seconds)
    {
        ClearTether();
        if (seconds <= 0)
            return;
        var line = Trace(from, to);
        tether = line;
        effects.Children.Add(line);
        var head = new KeySpline(.2, 0, .2, 1);
        var draw = Play(Glide(from.X, to.X, seconds, head), line, Line.X2Property);
        Play(Glide(from.Y, to.Y, seconds, head), line, Line.Y2Property);
        draw.Completed += (_, _) =>
        {
            effects.Children.Remove(line);
            if (ReferenceEquals(tether, line))
                tether = null;
        };
    }
    internal void ClearTether()
    {
        if (tether != null)
        {
            Stop(tether);
            effects.Children.Remove(tether);
        }
        tether = null;
    }

    /// Reduced motion: place the pointer without travel and replace whatever an earlier call still shows.
    /// `pressed` shows the static click frame at `at` for 200 ms; a drag then rests at `to` beside its static
    /// tether for 260 ms.
    internal void Still(Point at, bool pressed, Point? to = null)
    {
        Discard();
        var rest = to ?? at;
        (position.X, position.Y) = (rest.X, rest.Y);
        placed = true;
        if (!pressed)
            return;
        void Hold(double value, IAnimatable target, params DependencyProperty[] properties) =>
            Play(Frames([0, .2], [value, value]), target, properties);
        void Swap(Brush value, Path target, DependencyProperty property)
        {
            var swap = new ObjectAnimationUsingKeyFrames { Duration = Span(.2) };
            swap.KeyFrames.Add(new DiscreteObjectKeyFrame(value, At(0)));
            Play(swap, target, property);
        }
        if (to != null)
        {
            Hold(at.X, position, TranslateTransform.XProperty);
            Hold(at.Y, position, TranslateTransform.YProperty);
        }
        Hold(.89, press, ScaleTransform.ScaleXProperty, ScaleTransform.ScaleYProperty);
        Hold(.85 / Math.Sqrt(2), dip, TranslateTransform.XProperty, TranslateTransform.YProperty);
        Swap(bright.Fill, ink, Shape.FillProperty);
        Swap(bright.Stroke, rim, Shape.StrokeProperty);
        glint.Fill = flash;
        Hold(.36, glint, OpacityProperty);
        Hold(.54, aura, OpacityProperty);
        Ripple(at, null);
        if (to is not { } end)
            return;
        var trace = new Canvas { Opacity = 0 };
        trace.Children.Add(Trace(at, end));
        trace.Children.Add(new Path { Data = new EllipseGeometry(at, 4, 4), Fill = new SolidColorBrush(Tint(78, 133, 211, .95)) });
        effects.Children.Add(trace);
        var show = Frames([0, .26], [1, 1]);
        show.BeginTime = Span(.2);
        Play(show, trace, OpacityProperty).Completed += (_, _) => effects.Children.Remove(trace);
    }
}
