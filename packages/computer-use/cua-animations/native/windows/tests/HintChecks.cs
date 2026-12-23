// Geometry checks for the standalone bottom-rim automation hint pill.
using DeepSeek.Cua.Animations;

internal static class HintChecks
{
    internal static void Run(Action<bool, string> check)
    {
        var wide = WindowHint.Placement(680, 400, 16, 240);
        check(wide is { Width: 281, Height: 26 }, "Wide window uses the pill's natural width and 26 dip height");
        check(wide is { } w && w.Y + w.Height == 400 - 14, "Pill sits 14 dip above the window's bottom edge");
        check(wide is { } centered && centered.X == Math.Round((680 - 281) / 2.0, MidpointRounding.AwayFromZero), "Pill centers horizontally");
        check(WindowHint.VariantFor(360, 200, 16) == WindowHint.Variant.Full, "360 dip uses the full variant");

        check(WindowHint.VariantFor(359, 200, 16) == WindowHint.Variant.Short
            && WindowHint.VariantFor(180, 200, 16) == WindowHint.Variant.Short, "180..359 dip uses the short variant");
        var shortBox = WindowHint.Placement(300, 200, 16, 70);
        check(shortBox is { Width: 111, X: 95, Height: 26 }, "Short variant sizes to compact text");

        check(WindowHint.VariantFor(179, 140, 16) == null && WindowHint.Placement(179, 140, 16, 70) == null,
            "Below 180 dip hides the hint");
        check(WindowHint.VariantFor(220, 220, 100) == null && WindowHint.Placement(220, 220, 100, 70) == null,
            "Huge corner radius hides the hint");
        check(WindowHint.Placement(79, 120, 8, 240) == null, "Window below minimum size hides the hint");

        var target = new Win32.Rect { Left = 100, Top = 200, Right = 1460, Bottom = 1000 };
        var box = wide!.Value;
        var host = WindowHint.HostBounds(target, 2.0, box);
        check(host.Left >= target.Left && host.Right <= target.Right && host.Top >= target.Top && host.Bottom <= target.Bottom,
              "Padded hint host window stays strictly inside the target window's physical bounds");
        check(host.Height == (int)Math.Round((WindowHint.PillHeight + 2 * WindowHint.BoxPadY) * 2.0),
              "Host window height accounts for vertical shadow padding at display scale");
    }
}
