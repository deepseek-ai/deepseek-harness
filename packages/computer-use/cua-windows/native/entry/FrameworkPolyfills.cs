// Windows-only BCL members not supplied by the source-only Polyfill package.
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;

namespace DeepSeek.Cua.Windows;

internal static class FrameworkPolyfills
{
    extension(double)
    {
        internal static bool IsFinite(double value) => !double.IsNaN(value) && !double.IsInfinity(value);
    }

    extension(Path)
    {
        internal static bool IsPathFullyQualified(string path)
        {
            if (path is null) throw new ArgumentNullException(nameof(path));
            if (path.Length < 2) return false;
            if (IsDirectorySeparator(path[0])) return IsDirectorySeparator(path[1]) || path[1] == '?';
            return path.Length >= 3 && char.IsAsciiLetter(path[0]) && path[1] == ':' && IsDirectorySeparator(path[2]);
        }
    }

    extension(Environment)
    {
        internal static long TickCount64 => unchecked((long)GetTickCount64());
    }

    internal static string ToString(this nint value, IFormatProvider provider) => ((long)value).ToString(provider);

    private static bool IsDirectorySeparator(char value) => value is '\\' or '/';

    [DllImport("kernel32.dll", ExactSpelling = true)]
    private static extern ulong GetTickCount64();
}

internal sealed class ReferenceEqualityComparer : IEqualityComparer<object>
{
    internal static ReferenceEqualityComparer Instance { get; } = new();
    private ReferenceEqualityComparer() { }
    public new bool Equals(object? x, object? y) => ReferenceEquals(x, y);
    public int GetHashCode(object obj) => RuntimeHelpers.GetHashCode(obj);
}
