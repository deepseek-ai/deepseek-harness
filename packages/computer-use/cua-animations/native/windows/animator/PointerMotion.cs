namespace DeepSeek.Cua.Animations;

/// Native playback data. Track times are seconds, action offsets are milliseconds from the first frame.
internal static class PointerMotion
{
    internal readonly record struct Sample(double Time, double X, double Y, double Angle, double Spin, double Axial);
    internal sealed record PressTrack(double[] Times, double[] Scale, double[] Dip, double[] Glow,
                                      double[] Center, double[] Halo, double Band)
    {
        internal bool Valid => Times is { Length: > 1 } && Scale?.Length == Times.Length && Dip?.Length == Times.Length
            && Glow?.Length == Times.Length && Center?.Length == Times.Length && Halo?.Length == Times.Length;
    }
    internal sealed record Plan(double TravelMs, double ContactMs, double DispatchMs, double ReleaseMs,
                                double RestMs, List<Sample> Approach, List<Sample> Slide, PressTrack? Press)
    {
        internal bool Valid => Approach != null && Slide != null && TravelMs >= 0 && ContactMs >= TravelMs
            && DispatchMs >= ContactMs && ReleaseMs >= DispatchMs && RestMs >= 0 && (Press == null || Press.Valid);
    }

    /// Ripple radius in pixels, ring opacity and fill opacity at progress `u` of its 680 ms.
    internal static (double Radius, double Fade, double Fill) Ripple(double u, double size)
    {
        var fade = u < 0.08 ? u / 0.08 : Math.Pow(1 - (u - 0.08) / 0.92, 1.55);
        return (3 + (21 * size - 3) * (1 - Math.Pow(1 - u, 3.2)), fade, Math.Pow(Math.Max(0, 1 - 1.45 * u), 1.8));
    }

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
