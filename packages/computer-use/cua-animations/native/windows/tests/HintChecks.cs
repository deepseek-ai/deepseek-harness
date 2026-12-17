// Geometry checks for the standalone bottom-rim automation hint pill.
using DeepSeek.Cua.Animations;

internal static class HintChecks
{
    internal static void Run(Action<bool, string> check)
    {
        var wide = WindowHint.Placement(680, 400, 16, 240);
        check(wide is { Width: 281, Height: 26 }, "Wide window uses the pill's natural width and 26 dip height");
        check(wide is { } w && w.Y + w.Height == 400 - 14, "Pill sits 14 dip above the window's bottom edge");
        check(wide is { } centered && centered.X == Math.Round((680 - 281) / 2.0), "Pill centers horizontally");

        var narrow = WindowHint.Placement(200, 140, 16, 240);
        check(narrow is { Width: 144, X: 28, Height: 26 }, "Narrow window clamps pill width inside window corners");

        check(WindowHint.Placement(79, 120, 8, 240) == null, "Window below minimum size hides the hint");
        check(WindowHint.Placement(110, 120, 16, 240) == null, "Window too narrow for minimum pill width hides the hint");

        var target = new Win32.Rect { Left = 100, Top = 200, Right = 1460, Bottom = 1000 };
        var box = wide!.Value;
        var host = WindowHint.HostBounds(target, 2.0, box);
        check(host.Left >= target.Left && host.Right <= target.Right && host.Top >= target.Top && host.Bottom <= target.Bottom,
              "Padded hint host window stays strictly inside the target window's physical bounds");
        check(host.Height == (int)Math.Round((WindowHint.PillHeight + 2 * WindowHint.BoxPadY) * 2.0),
              "Host window height accounts for vertical shadow padding at display scale");
    }
}
