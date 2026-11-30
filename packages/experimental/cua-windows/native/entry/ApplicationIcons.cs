// Shell icons include packaged applications and shortcut resources; missing artwork never grants access.
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace DeepSeek.Cua.Windows;

internal static class ApplicationIcons
{
    /// <summary>Reads a bounded PNG for one saved icon target.</summary>
    /// <param name="path">Executable path or <c>shell:AppsFolder</c> identifier retained by the permission record.</param>
    /// <returns>The installation's artwork, the platform's generic executable icon when an existing target has no readable artwork,
    /// or null when the target no longer exists so the Client can mark it unavailable.</returns>
    internal static string? Read(string path)
    {
        try
        {
            if (path.StartsWith(@"shell:AppsFolder\", StringComparison.Ordinal))
            {
                using var packaged = ShellBitmap(path);
                return Encode(packaged);
            }
            if (!File.Exists(path)) return null;
            using var executable = TryExecutableBitmap(path) ?? GenericBitmap();
            return Encode(executable);
        }
        // ExternalException covers Win32 and COM failures as well as GDI+ errors thrown directly by bitmap operations.
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException or ExternalException)
        {
            return null;
        }
    }

    /// <summary>Returns Shell's generic executable icon as a bounded PNG for a live selection whose icon path is unreadable.</summary>
    internal static string? Generic()
    {
        try
        {
            using var generic = GenericBitmap();
            return Encode(generic);
        }
        catch (Exception error) when (error is ArgumentException or ExternalException)
        {
            return null;
        }
    }

    private static string? Encode(Bitmap? bitmap)
    {
        if (bitmap is null) return null;
        using var stream = new MemoryStream();
        bitmap.Save(stream, ImageFormat.Png);
        return "data:image/png;base64," + Convert.ToBase64String(stream.ToArray());
    }

    private static Bitmap? TryExecutableBitmap(string path)
    {
        try
        {
            using var icon = Icon.ExtractAssociatedIcon(path);
            return icon?.ToBitmap();
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException or ExternalException)
        {
            return null;
        }
    }

    /// <summary>Shell's default executable artwork, for an installation whose own icon cannot be read.</summary>
    private static Bitmap? GenericBitmap()
    {
        var info = new ShellFileInfo();
        var size = (uint)Marshal.SizeOf<ShellFileInfo>();
        var flags = ShellUseFileAttributes | ShellIcon | ShellLargeIcon;
        var sample = Path.Combine(Path.GetTempPath(), "generic-application.exe");
        if (SHGetFileInfo(sample, FileAttributeNormal, ref info, size, flags) == 0 || info.Icon == 0)
            return null;
        try
        {
            using var icon = Icon.FromHandle(info.Icon);
            using var source = icon.ToBitmap();
            return Scaled(source, 64);
        }
        finally { DestroyIcon(info.Icon); }
    }

    /// <summary>Renders artwork at the size the permission UI requests, matching native icons on every platform.</summary>
    private static Bitmap Scaled(Image source, int size)
    {
        var bitmap = new Bitmap(size, size, PixelFormat.Format32bppPArgb);
        try
        {
            using var graphics = Graphics.FromImage(bitmap);
            graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
            graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
            graphics.DrawImage(source, new Rectangle(0, 0, size, size));
            return bitmap;
        }
        catch
        {
            bitmap.Dispose();
            throw;
        }
    }

    private static Bitmap? ShellBitmap(string path)
    {
        var id = typeof(IShellItemImageFactory).GUID;
        if (SHCreateItemFromParsingName(path, 0, ref id, out var factory) < 0) return null;
        try
        {
            if (factory.GetImage(new Size(64, 64), 5, out var handle) < 0) return GenericBitmap();
            try { return CopyShellBitmap(handle); }
            catch (ExternalException) { return GenericBitmap(); }
            finally { DeleteObject(handle); }
        }
        finally { Marshal.FinalReleaseComObject(factory); }
    }

    private static Bitmap CopyShellBitmap(nint handle)
    {
        using var dimensions = Image.FromHbitmap(handle);
        var bitmap = new Bitmap(dimensions.Width, dimensions.Height, PixelFormat.Format32bppPArgb);
        try
        {
            var data = bitmap.LockBits(new Rectangle(0, 0, bitmap.Width, bitmap.Height),
                ImageLockMode.WriteOnly, PixelFormat.Format32bppPArgb);
            try
            {
                // GDI+ FromHbitmap discards Shell transparency. Copy the premultiplied pixels directly.
                var info = new BitmapInfo { Size = 40, Width = bitmap.Width, Height = -bitmap.Height,
                    Planes = 1, BitCount = 32 };
                var dc = CreateCompatibleDC(0);
                if (dc == 0) throw new System.ComponentModel.Win32Exception();
                try
                {
                    if (GetDIBits(dc, handle, 0, (uint)bitmap.Height, data.Scan0, ref info, 0) != bitmap.Height)
                        throw new System.ComponentModel.Win32Exception();
                }
                finally { DeleteDC(dc); }
            }
            finally { bitmap.UnlockBits(data); }
            return bitmap;
        }
        catch
        {
            bitmap.Dispose();
            throw;
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BitmapInfo
    {
        internal uint Size;
        internal int Width, Height;
        internal ushort Planes, BitCount;
        internal uint Compression, SizeImage;
        internal int XPelsPerMeter, YPelsPerMeter;
        internal uint ColorsUsed, ColorsImportant, Color;
    }

    private const uint FileAttributeNormal = 0x80;
    private const uint ShellLargeIcon = 0x0;
    private const uint ShellUseFileAttributes = 0x10;
    private const uint ShellIcon = 0x100;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ShellFileInfo
    {
        internal nint Icon;
        internal int IconIndex;
        internal uint Attributes;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] internal string DisplayName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)] internal string TypeName;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern nint SHGetFileInfo(string path, uint attributes, ref ShellFileInfo info, uint size, uint flags);
    [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool DestroyIcon(nint icon);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
    private static extern int SHCreateItemFromParsingName(string path, nint bindContext, ref Guid id,
        [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory factory);
    [DllImport("gdi32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool DeleteObject(nint handle);
    [DllImport("gdi32.dll", SetLastError = true)]
    private static extern nint CreateCompatibleDC(nint dc);
    [DllImport("gdi32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool DeleteDC(nint dc);
    [DllImport("gdi32.dll", SetLastError = true)]
    private static extern int GetDIBits(nint dc, nint bitmap, uint start, uint lines, nint bits,
        ref BitmapInfo info, uint usage);

    [ComImport, Guid("BCC18B79-BA16-442F-80C4-8A59C30C463B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItemImageFactory
    {
        [PreserveSig] int GetImage(Size size, uint flags, out nint bitmap);
    }
}
