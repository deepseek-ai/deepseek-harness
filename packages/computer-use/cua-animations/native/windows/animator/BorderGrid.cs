using System.Windows;

namespace DeepSeek.Cua.Animations;

internal readonly record struct BorderTilePlacement(int Index, Int32Rect Region, int Surface, int AtlasX, int AtlasY);

/// Band is the logical depth of the rendered edge. The entrance pulse reaches twice as deep as the settled border.
internal readonly record struct BorderGrid(int Width, int Height, double Scale, double Radius, double Band = 48, bool Paused = false)
{
    internal const int Gutter = 2;

    /// A window narrower than two bands has no transparent center, so its center tile is drawn too.
    internal bool Narrow => Math.Min(Width, Height) < 2 * Band * Scale;

    internal BorderGrid Banded(double band) => this with { Band = band };

    private int[] Cuts(int pixels)
    {
        var cap = Math.Min(pixels / 2, (int)Math.Ceiling(Math.Max(Band, Radius + 32) * Scale));
        return [0, cap, pixels - cap, pixels];
    }

    internal Int32Rect[] Regions()
    {
        var x = Cuts(Width);
        var y = Cuts(Height);
        return Enumerable.Range(0, 9)
            .Select(i => new Int32Rect(x[i % 3], y[i / 3], x[i % 3 + 1] - x[i % 3], y[i / 3 + 1] - y[i / 3]))
            .ToArray();
    }

    internal bool IsVisible(int index, Int32Rect region) =>
        region.Width > 0 && region.Height > 0 && (index != 4 || Narrow);

    /// Lay out visible perimeter tiles into compact horizontal and vertical 2D bands without allocating the empty center.
    internal ((int Width, int Height)[] Surfaces, BorderTilePlacement[] Tiles) Placement()
    {
        var r = Regions();
        if (Narrow)
        {
            if (Width <= 0 || Height <= 0) return ([], []);
            var all = Enumerable.Range(0, 9)
                .Where(i => r[i].Width > 0 && r[i].Height > 0)
                .Select(i => new BorderTilePlacement(i, r[i], 0, r[i].X, r[i].Y))
                .ToArray();
            return ([(Width, Height)], all);
        }
        int topH = r[0].Height, botH = r[6].Height;
        int horizH = topH + botH + (topH > 0 && botH > 0 ? Gutter : 0);
        if (Width <= 0 || horizH <= 0) return ([], []);
        var surfaces = new List<(int Width, int Height)>(2) { (Width, horizH) };
        var tiles = new List<BorderTilePlacement>(8);
        foreach (int i in new[] { 0, 1, 2 })
            if (r[i].Width > 0 && r[i].Height > 0)
                tiles.Add(new BorderTilePlacement(i, r[i], 0, r[i].X, 0));
        int botY = topH > 0 ? topH + Gutter : 0;
        foreach (int i in new[] { 6, 7, 8 })
            if (r[i].Width > 0 && r[i].Height > 0)
                tiles.Add(new BorderTilePlacement(i, r[i], 0, r[i].X, botY));
        int leftW = r[3].Width, rightW = r[5].Width, midH = r[3].Height;
        int vertW = leftW + rightW + (leftW > 0 && rightW > 0 ? Gutter : 0);
        if (vertW > 0 && midH > 0)
        {
            surfaces.Add((vertW, midH));
            if (r[3].Width > 0 && r[3].Height > 0)
                tiles.Add(new BorderTilePlacement(3, r[3], 1, 0, 0));
            int rightX = leftW > 0 ? leftW + Gutter : 0;
            if (r[5].Width > 0 && r[5].Height > 0)
                tiles.Add(new BorderTilePlacement(5, r[5], 1, rightX, 0));
        }
        return (surfaces.ToArray(), tiles.ToArray());
    }
}
