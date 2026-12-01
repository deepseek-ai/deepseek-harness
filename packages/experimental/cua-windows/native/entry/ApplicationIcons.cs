// Shell icons include packaged applications and shortcut resources; missing artwork never grants access.
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using Microsoft.WindowsAPICodePack.Shell;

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

    /// <summary>Shell's stock application artwork, for an installation whose own icon cannot be read.</summary>
    private static Bitmap? GenericBitmap()
    {
        using var icon = new StockIcon(StockIconIdentifier.Application);
        using var source = icon.Bitmap;
        return source is null ? null : Scaled(source, 64);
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
