namespace DeepSeek.Cua.Animations;

/// Virtual pointer curves and timings. Every method is pure; the macOS animator's PointerMotion.swift mirrors
/// them and both test suites share their vectors.
internal static class PointerMotion
{
    /// Pointer state at Time seconds into a head move. Angle is in radians, clockwise in window coordinates.
    internal readonly record struct Sample(double Time, double X, double Y, double Angle, double Spin, double Axial);

    /// Seconds a drag holds its press before sliding.
    internal const double Grip = 0.2;

    /// Seconds a head move across `distance` pixels takes; a drag slide lasts its requested `dragMs`.
    /// Under half a pixel the pointer is placed directly and the result is zero.
    internal static double Duration(double distance, int? dragMs = null)
    {
        if (distance < 0.5)
            return 0;
        if (dragMs is { } milliseconds)
            return Math.Max(0.06, milliseconds / 1000.0);
        return 0.4 * Math.Min(1.65, Math.Max(0.4, 0.45 + 0.55 * Math.Sqrt(distance / 320)));
    }

    /// cubic-bezier(0.2, 0, 0.2, 1) at progress `u`: eased position and its first two derivatives in `u`.
    internal static (double Position, double Velocity, double Acceleration) Ease(double u)
    {
        u = Math.Min(1, Math.Max(0, u));
        var s = u;
        for (var i = 0; i < 8; i++)
            s = Math.Min(1, Math.Max(0, s - (s * (0.6 + s * (s - 0.6)) - u) / Math.Max(0.08, 0.6 - 1.2 * s + 3 * s * s)));
        var dx = Math.Max(0.08, 0.6 - 1.2 * s + 3 * s * s);
        var dy = 6 * s * (1 - s);
        return (s * s * (3 - 2 * s), dy / dx, ((6 - 12 * s) * dx - dy * (6 * s - 1.2)) / (dx * dx * dx));
    }

    /// Integrate a straight head move lasting `duration` seconds at 240 Hz: the body trails the tip, stretches
    /// along its mirror axis, and is upright and unstretched in the last sample, which can fall after the tip
    /// arrives. `angle`, `spin` and `axial` continue a body that an earlier move left in motion.
    internal static List<Sample> Trajectory(double fromX, double fromY, double toX, double toY, double duration,
                                            double angle = 0, double spin = 0, double axial = 1)
    {
        const double h = 1.0 / 240;
        var dx = toX - fromX;
        var dy = toY - fromY;
        var samples = new List<Sample> { new(0, fromX, fromY, angle, spin, axial) };
        while (true)
        {
            var time = samples.Count * h;
            var moving = time - h < duration;
            var u = Math.Min(1, time / duration);
            var eased = Ease(u);
            var speed = moving ? eased.Velocity / duration : 0;
            var acceleration = moving ? eased.Acceleration / (duration * duration) : 0;
            var axis = angle + Math.PI / 4;
            var drive = (-dx * Math.Sin(axis) + dy * Math.Cos(axis)) * (-0.065 * speed - 0.0015 * acceleration);
            var restore = 20 + 380 * Math.Pow(u, 1.5);
            spin += h * (drive - restore * Math.Tanh(angle / 0.06) - 12 * spin);
            if (moving && angle * spin < 0)
            {
                // Returning no faster than twice the mean rate reaches upright as the move ends.
                var cap = 2 * Math.Abs(angle) / Math.Max(h, duration - time);
                spin = Math.Min(cap, Math.Max(-cap, spin));
            }
            var turned = angle + h * spin;
            var crossed = angle != 0 && angle * turned <= 0 && Math.Abs(drive) <= restore;
            var settled = !moving && Math.Abs(turned) < 0.0005 && Math.Abs(spin) < 0.005;
            (angle, spin) = crossed || settled ? (0, 0) : (turned, spin);
            var forward = -speed * (dx * Math.Cos(axis) + dy * Math.Sin(axis));
            var stretch = 1 + Math.Tanh(forward * 0.00072 / 0.5) * (forward >= 0 ? 0.5 : 0.5 * 2 / 3);
            axial += (stretch - axial) * (1 - Math.Exp(-h / 0.020));
            if (!moving && Math.Abs(axial - 1) < 0.0005)
                axial = 1;
            var rest = !moving && angle == 0 && spin == 0 && axial == 1;
            if (rest || time > duration + 0.5)
            {
                samples.Add(new(time, toX, toY, 0, 0, 1));
                return samples;
            }
            samples.Add(new(time, fromX + dx * eased.Position, fromY + dy * eased.Position, angle, spin, axial));
        }
    }

    /// The sample of `trajectory` nearest to `time`, or its last one once the move has settled.
    internal static Sample State(List<Sample> trajectory, double time) =>
        trajectory[(int)Math.Min(trajectory.Count - 1, Math.Max(0, Math.Round(time * 240, MidpointRounding.AwayFromZero)))];

    /// Keyframes of one press: equally indexed samples of every animated value.
    internal sealed class PressTrack
    {
        internal readonly List<double> Times = [], Scale = [];
        /// Inward offset in pixels along the mirror axis.
        internal readonly List<double> Dip = [];
        /// Glow opacity, and the middle of its gradient from head (0) to tail (1); it spans Center ± Band.
        internal readonly List<double> Glow = [], Center = [];
        /// Held-halo radius in pixels; zero while the halo is hidden.
        internal readonly List<double> Halo = [];
        internal double Band;
    }

    /// Sample the press of `count` taps, or of one tap held for `hold` seconds, starting from scale `start`.
    /// A tap sweeps the glow from head to tail; a hold keeps it near the head and shows the halo.
    internal static PressTrack Press(double start, int count, double? hold)
    {
        var track = new PressTrack { Band = hold == null ? 0.38 : 0.58 };
        var band = track.Band;
        var began = 0.0;
        var scale = start;
        var dip = Math.Max(0, 1.2 * (1 - start) / 0.16);
        void Add(double time, (double Opacity, double Center) glow, double halo = 0)
        {
            track.Times.Add(time);
            track.Scale.Add(scale);
            track.Dip.Add(dip);
            track.Glow.Add(glow.Opacity);
            track.Center.Add(glow.Center);
            track.Halo.Add(halo);
        }
        (double, double) Sweep(double time, double begin, double length)
        {
            var u = Math.Min(1, Math.Max(0, (time - begin) / length));
            return (0.42 * Math.Pow(Math.Max(0, Math.Sin(Math.PI * u)), 1.4), -0.7 * band + u * (1 + 1.4 * band));
        }
        // `value` maps phase progress and the scale and dip at its start to (scale, dip, glow, halo).
        void Phase(double seconds, double rate,
                   Func<double, double, double, (double Scale, double Dip, (double, double) Glow, double Halo)> value)
        {
            var steps = Math.Max(1, (int)Math.Ceiling(seconds * rate));
            var from = (scale, dip);
            for (var step = 1; step <= steps; step++)
            {
                var t = (double)step / steps;
                var next = value(t, from.scale, from.dip);
                (scale, dip) = (next.Scale, next.Dip);
                Add(began + t * seconds, next.Glow, next.Halo);
            }
            began += seconds;
        }
        void Down(double seconds, Func<double, double, (double, double)> glow)
        {
            var begin = began;
            Phase(seconds, 120, (t, from, _) =>
            {
                var next = from + (0.84 - from) * (1 - Math.Pow(1 - t, 2.2));
                return (next, Math.Max(0, 1.2 * (1 - next) / 0.16), glow(t, begin + t * seconds), 0);
            });
        }
        void Up(double seconds, double rest, double rebound, Func<double, double, (double, double)> glow)
        {
            var begin = began;
            Phase(seconds, 120, (t, from, depth) =>
            {
                var e = 1 - Math.Pow(1 - t, 3);
                return (from + (rest - from) * e + rebound * Math.Sin(Math.PI * t) * (1 - t) * 2.2,
                        depth + (1.2 * (1 - rest) / 0.16 - depth) * e, glow(t, begin + t * seconds), 0);
            });
        }
        if (hold is { } held)
        {
            Add(0, (0, 0.18));
            Down(0.075, (t, _) => (0.26 * t, 0.18));
            Phase(held, 30, (t, from, depth) =>
            {
                var pulse = Math.Sin(5.2 * t * held);
                return (from, depth, (0.26 * (0.88 + 0.12 * pulse), 0.18), 10.5 * (1 + 0.1 * pulse));
            });
            Up(0.17, 1, 0.05, (t, _) => (0.315 * Math.Pow(1 - t, 1.35), 0.18 + 1.12 * t));
        }
        else if (count == 2)
        {
            Add(0, Sweep(0, 0, 0.135));
            Down(0.075, (_, time) => Sweep(time, 0, 0.135));
            Up(0.06, 0.952, 0, (_, time) => Sweep(time, 0, 0.135));
            Down(0.0585, (_, time) => Sweep(time, 0.135, 0.2285));
            Up(0.17, 1, 0.05, (_, time) => Sweep(time, 0.135, 0.2285));
        }
        else
        {
            Add(0, Sweep(0, 0, 0.245));
            Down(0.075, (_, time) => Sweep(time, 0, 0.245));
            Up(0.17, 1, 0.05, (_, time) => Sweep(time, 0, 0.245));
        }
        return track;
    }

    /// Ripple radius in pixels, ring opacity and fill opacity at progress `u` of its 680 ms.
    internal static (double Radius, double Fade, double Fill) Ripple(double u, double size)
    {
        var fade = u < 0.08 ? u / 0.08 : Math.Pow(1 - (u - 0.08) / 0.92, 1.55);
        return (3 + (21 * size - 3) * (1 - Math.Pow(1 - u, 3.2)), fade, Math.Pow(Math.Max(0, 1 - 1.45 * u), 1.8));
    }

    /// Press bottoms of `count` taps in seconds after arrival, each with the size of the ripple it spawns.
    internal static (double At, double Size)[] Contacts(int count)
    {
        if (count < 1)
            return [];
        return count == 1 ? [(0.075, 1)] : [(0.075, 1), (0.075 + 0.06 + 0.0585, 1.25)];
    }

    /// Seconds after arrival at which the real input event may be dispatched: the last press bottom, or for a
    /// drag the end of its grip before the slide starts. A move (`count` 0) dispatches on arrival.
    internal static double Hold(int count, bool drag = false) =>
        Contacts(count).Select(contact => contact.At).LastOrDefault() + (drag ? Grip : 0);

    /// Seconds an action requested `elapsed` seconds after the previous dispatch waits before it starts moving.
    /// Only an action that `pressed` delays the next one: for its `releaseDelay` (a click's hold or a drag's
    /// slide) plus the 200 ms in which its release and ripple play in place.
    internal static double Cooldown(double elapsed, bool pressed, double releaseDelay = 0) =>
        pressed ? Math.Max(0, Math.Max(0, releaseDelay) + 0.2 - elapsed) : 0;

    /// Aura layers from bottom to top: ellipse scale of the 76 px container and gradient stops as
    /// (offset, red, green, blue, alpha), where offset 1 is the corner of the layer's box.
    internal static readonly (double Sx, double Sy, (double Offset, double R, double G, double B, double A)[] Stops)[] Aura =
    [
        (1.06, 0.95, [(0, 106, 163, 233, 0.14), (0.35, 78, 133, 211, 0.04), (0.72, 78, 133, 211, 0)]),
        (0.92, 0.78, [(0, 106, 163, 233, 0.34), (0.26, 78, 133, 211, 0.16), (0.66, 78, 133, 211, 0)]),
        (0.81, 0.73, [(0, 142, 191, 248, 0.28), (0.30, 142, 191, 248, 0.10), (0.65, 142, 191, 248, 0)]),
    ];
    /// Width and height of an aura layer image in pixels at 96 DPI; the blurred gradient fades out inside it.
    internal const int AuraSize = 120;

    /// One aura layer after its 5 px Gaussian blur: premultiplied BGRA rows, one pixel per 96 DPI pixel, centered.
    internal static byte[] AuraPixels(int layer)
    {
        const int size = AuraSize;
        var (sx, sy, stops) = Aura[layer];
        var image = new double[size * size * 4];
        for (var row = 0; row < size; row++)
            for (var column = 0; column < size; column++)
            {
                var x = (column + 0.5 - size / 2.0) / (38 * sx * Math.Sqrt(2));
                var y = (row + 0.5 - size / 2.0) / (38 * sy * Math.Sqrt(2));
                var offset = Math.Sqrt(x * x + y * y);
                var next = Array.FindIndex(stops, stop => stop.Offset > offset);
                if (next < 0)
                    continue;
                var (a, b) = (stops[next - 1], stops[next]);
                var t = (offset - a.Offset) / (b.Offset - a.Offset);
                var pixel = (row * size + column) * 4;
                image[pixel] = (a.B * a.A + (b.B * b.A - a.B * a.A) * t) / 255;
                image[pixel + 1] = (a.G * a.A + (b.G * b.A - a.G * a.A) * t) / 255;
                image[pixel + 2] = (a.R * a.A + (b.R * b.A - a.R * a.A) * t) / 255;
                image[pixel + 3] = a.A + (b.A - a.A) * t;
            }
        var kernel = Enumerable.Range(-15, 31).Select(tap => Math.Exp(-(double)(tap * tap) / 50)).ToArray();
        var weight = kernel.Sum();
        foreach (var step in new[] { 4, size * 4 })
        {
            var blurred = new double[image.Length];
            for (var index = 0; index < image.Length; index++)
            {
                var line = step == 4 ? index / 4 % size : index / (size * 4);
                var sum = 0.0;
                for (var tap = Math.Max(-15, -line); tap <= Math.Min(15, size - 1 - line); tap++)
                    sum += image[index + tap * step] * kernel[tap + 15];
                blurred[index] = sum / weight;
            }
            image = blurred;
        }
        return image.Select(value => (byte)Math.Round(Math.Min(1, value) * 255, MidpointRounding.AwayFromZero)).ToArray();
    }
}
