using System.Globalization;
using System.IO;
using DeepSeek.Cua.Animations;
using Vortice.Direct3D12;
using Forms = System.Windows.Forms;

internal static class GpuBorderChecks
{
    private sealed class TestOverlayWindow : Forms.NativeWindow, IDisposable
    {
        internal TestOverlayWindow()
        {
            CreateHandle(new Forms.CreateParams
            {
                Caption = "DSH GPU border check",
                Style = unchecked((int)0x80000000),
                ExStyle = 0x08000000 | 0x80 | 0x20 | 0x80000 | 0x00200000,
                Width = 640,
                Height = 360,
            });
        }

        public void Dispose()
        {
            if (Handle != IntPtr.Zero) DestroyHandle();
        }
    }

    private static BorderBands Attach(TestOverlayWindow window) =>
        BorderLighting.Attach(window.Handle)
            ?? throw new InvalidOperationException("DirectComposition border bands are unavailable");

    // Renders one frame the way a border does and copies its back buffers, before they are presented, into tightly
    // packed RGBA rows of the window. The animator never copies border pixels to the CPU; only this check does.
    private static unsafe byte[] Draw(BorderBands bands, BorderGrid grid, float seconds)
    {
        if (!bands.Render(grid, seconds))
            throw new InvalidOperationException("D3D12 border is unavailable");
        var rgba = new byte[grid.Width * grid.Height * 4];
        var tiles = grid.Placement().Tiles;
        for (int b = 0; b < bands.Rendered.Length; b++)
        {
            var buffer = bands.Rendered[b];
            var size = buffer.Description;
            int width = (int)size.Width, height = (int)size.Height;
            using var device = buffer.GetDevice<ID3D12Device>();
            using var staging = device.CreateCommittedResource(
                HeapType.Readback,
                ResourceDescription.Buffer((ulong)(width * height * 4)),
                ResourceStates.CopyDest);
            using var queue = device.CreateCommandQueue(CommandListType.Direct);
            using var allocator = device.CreateCommandAllocator(CommandListType.Direct);
            using var list = device.CreateCommandList<ID3D12GraphicsCommandList>(CommandListType.Direct, allocator, null);
            using var fence = device.CreateFence(0);
            using var completion = new AutoResetEvent(false);
            list.ResourceBarrierTransition(buffer, ResourceStates.Present, ResourceStates.CopySource);
            var footprint = new PlacedSubresourceFootPrint
            {
                Footprint = new SubresourceFootPrint(size.Format, width, height, 1, width * 4)
            };
            list.CopyTextureRegion(
                new TextureCopyLocation(staging, footprint), 0, 0, 0,
                new TextureCopyLocation(buffer, 0),
                new Vortice.Mathematics.Box(0, 0, 0, width, height, 1));
            list.ResourceBarrierTransition(buffer, ResourceStates.CopySource, ResourceStates.Present);
            list.Close();
            queue.ExecuteCommandList(list);
            queue.Signal(fence, 1).CheckError();
            fence.SetEventOnCompletion(1, completion).CheckError();
            if (!completion.WaitOne(TimeSpan.FromSeconds(5)))
                throw new TimeoutException("Copying a border back buffer timed out");
            var mapped = staging.Map<byte>(0);
            try
            {
                foreach (var tile in tiles)
                {
                    if (tile.Surface != b) continue;
                    var r = tile.Region;
                    for (int y = 0; y < r.Height; y++)
                    for (int x = 0; x < r.Width; x++)
                    {
                        int src = ((tile.AtlasY + y) * width + tile.AtlasX + x) * 4;
                        int dst = ((r.Y + y) * grid.Width + r.X + x) * 4;
                        rgba[dst] = mapped[src + 2];
                        rgba[dst + 1] = mapped[src + 1];
                        rgba[dst + 2] = mapped[src];
                        rgba[dst + 3] = mapped[src + 3];
                    }
                }
            }
            finally { staging.Unmap(0); }
        }
        return rgba;
    }

    // The file of one exported frame. A frame of the entrance carries its time; the settled frame of a grid does not.
    private static string RgbaName(BorderGrid grid, float seconds) =>
        $"{grid.Width}x{grid.Height}{(seconds >= BorderLighting.Entrance ? "" : "@" + seconds.ToString("0.0###", CultureInfo.InvariantCulture))}.rgba";

    // This opt-in test requires a real hardware adapter. Export RGBA so Metal and D3D12 can be compared byte by byte,
    // and exercise the live zero-readback DirectComposition presentation plus parked device release.
    internal static void Run(string output)
    {
        Directory.CreateDirectory(output);
        using var stream = typeof(GpuBorderChecks).Assembly.GetManifestResourceStream("WindowBorder.TestPixels")!;
        using var reader = new StreamReader(stream);
        var cases = reader.ReadToEnd().Trim().Split('\n').Skip(1)
            .Select(line => line.Split(',').Select(value => double.Parse(value, CultureInfo.InvariantCulture)).ToArray())
            .GroupBy(row =>
            {
                var seconds = (float)row[10];
                var band = seconds >= BorderLighting.Entrance ? 48.0 : 96.0;
                return (Grid: new BorderGrid((int)row[0], (int)row[1], row[2], row[3], band), Seconds: seconds);
            })
            .ToArray();

        void Released()
        {
            if (BorderLighting.IsLoaded)
                throw new Exception("Disposing the bands of the last border must release the D3D12 device immediately");
        }

        using (var window = new TestOverlayWindow())
        using (var bands = Attach(window))
        {
            foreach (var sample in cases)
            {
                var (grid, seconds) = sample.Key;
                var rgba = Draw(bands, grid, seconds);
                foreach (var row in sample)
                    for (int channel = 0; channel < 4; channel++)
                        if (Math.Abs(rgba[((int)row[5] * grid.Width + (int)row[4]) * 4 + channel] - row[6 + channel]) > 1)
                            throw new Exception($"Pixel mismatch in {grid} at {row[4]},{row[5]}, {seconds} s, channel {channel}");
                File.WriteAllBytes(Path.Combine(output, RgbaName(grid, seconds)), rgba);
            }
        }
        Released();

        // Exercise the live zero-readback DirectComposition swapchain presenter (entrance -> resize -> settled -> parked teardown).
        using (var window = new TestOverlayWindow())
        using (var bands = Attach(window))
        {
            var baseGrid = new BorderGrid(1280, 720, 2.0, 16.0);
            var entranceGrid = baseGrid.Banded(96);
            if (!bands.Render(entranceGrid, 0.35f) || !bands.PresentAndPlace(baseGrid, entranceGrid))
                throw new Exception("DirectComposition entrance presentation failed");
            // Synchronous nine-slice stretch during interactive resize before the next bake lands.
            var stretchedGrid = new BorderGrid(1420, 780, 2.0, 16.0);
            bands.Place(stretchedGrid, entranceGrid);
            if (!bands.Render(stretchedGrid, BorderLighting.Entrance) || !bands.PresentAndPlace(stretchedGrid, stretchedGrid))
                throw new Exception("DirectComposition settled presentation failed");
        }
        Released();

        // A device created after the release draws the same bytes as the one before it.
        var (firstGrid, firstSeconds) = cases[0].Key;
        var reference = File.ReadAllBytes(Path.Combine(output, RgbaName(firstGrid, firstSeconds)));
        using (var window = new TestOverlayWindow())
        using (var bands = Attach(window))
        {
            if (!Draw(bands, firstGrid, firstSeconds).SequenceEqual(reference))
                throw new Exception("A render after releasing and recreating the D3D12 device differs from the prior device");
        }
        Released();
        Console.WriteLine($"PASS GPU border (zero-readback DirectComposition + pixel parity + parked release) on {BorderLighting.AdapterName}");
    }
}
