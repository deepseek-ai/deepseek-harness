// Hardware-only D3D12 zero-readback DirectComposition presenter; releases the GPU device once no border is visible.
using System.Runtime.InteropServices;
using Vortice.Direct3D;
using Vortice.Direct3D12;
using Vortice.DXGI;

namespace DeepSeek.Cua.Animations;

/// The D3D12 device that every border draws with. The first border creates it and the last one to go releases it.
internal static class BorderLighting
{
    /// Serializes device creation, rendering, presentation and release across all borders.
    internal static readonly object Gate = new();
    private static BorderGPU? gpu;
    private static int attached;
    /// Set when the device failed. No border attaches or draws afterwards.
    internal static bool Unavailable;
    internal static string? AdapterName { get; private set; }
    internal static bool IsLoaded { get { lock (Gate) return gpu != null; } }
    /// Seconds the entrance lasts. Border.hlsl settles at the same time.
    internal const float Entrance = 2f;
    /// Seconds a cobalt/gray palette transition lasts when animated.
    internal const float PaletteTransition = 0.25f;

    internal static BorderBands? Attach(nint hwnd)
    {
        lock (Gate)
        {
            if (Unavailable) return null;
            try
            {
                gpu ??= new BorderGPU();
                var bands = new BorderBands(gpu, hwnd);
                attached++;
                return bands;
            }
            catch (Exception)
            {
                if (attached == 0)
                {
                    gpu?.Dispose();
                    gpu = null;
                }
                Unavailable = true;
                throw;
            }
        }
    }

    internal static void Detach(BorderBands bands)
    {
        lock (Gate)
        {
            try { bands.ReleaseResources(); }
            finally
            {
                if (attached > 0) attached--;
                if (attached == 0)
                {
                    gpu?.Dispose();
                    gpu = null;
                }
            }
        }
    }

    internal static ID3D12Device CreateHardwareDevice(IDXGIFactory2 factory)
    {
        for (int index = 0; factory.EnumAdapters1(index, out var adapter).Success; index++)
        {
            using (adapter)
            {
                if ((adapter.Description1.Flags & AdapterFlags.Software) != 0) continue;
                if (D3D12.D3D12CreateDevice(adapter, FeatureLevel.Level_11_0, out ID3D12Device? device).Success && device != null)
                {
                    AdapterName = adapter.Description1.Description;
                    try
                    {
                        using var device6 = device.QueryInterfaceOrNull<ID3D12Device6>();
                        device6?.SetBackgroundProcessingMode(
                            BackgroundProcessingMode.DisableBackgroundWork,
                            MeasurementsAction.KeepAll, IntPtr.Zero);
                    }
                    catch (Exception error)
                    {
                        _ = error; // Older Windows 10 builds or locked-down drivers reject background-mode tuning.
                    }
                    return device;
                }
            }
        }
        throw new NotSupportedException("No hardware D3D12 adapter supports the window border.");
    }
}

/// The swap chains of one border, one per `BorderGrid.Placement()` surface, and the DirectComposition visuals that
/// stretch them as nine slices.
internal sealed unsafe class BorderBands : IDisposable
{
    private sealed class BandSwapChain : IDisposable
    {
        internal readonly IDXGISwapChain3 Chain;
        internal readonly ID3D12Resource[] Buffers = new ID3D12Resource[2];
        internal int Width, Height;

        internal BandSwapChain(IDXGIFactory2 factory, ID3D12CommandQueue queue, int width, int height)
        {
            Width = (Math.Max(1, width) + 63) / 64 * 64;
            Height = (Math.Max(1, height) + 31) / 32 * 32;
            using var swap1 = factory.CreateSwapChainForComposition(queue, new SwapChainDescription1
            {
                Width = Width,
                Height = Height,
                Format = BorderGPU.TargetFormat,
                Stereo = false,
                SampleDescription = new SampleDescription(1, 0),
                BufferUsage = Usage.RenderTargetOutput,
                BufferCount = 2,
                Scaling = Scaling.Stretch,
                SwapEffect = SwapEffect.FlipSequential,
                AlphaMode = AlphaMode.Premultiplied,
                Flags = SwapChainFlags.None,
            });
            Chain = swap1.QueryInterface<IDXGISwapChain3>();
            AcquireBuffers();
        }

        internal void EnsureSize(int width, int height, bool shrink)
        {
            int alignedW = (Math.Max(1, width) + 63) / 64 * 64;
            int alignedH = (Math.Max(1, height) + 31) / 32 * 32;
            bool needsGrow = Width < width || Height < height;
            bool needsShrink = shrink && (Width > alignedW + 256 || Height > alignedH + 128);
            if (!needsGrow && !needsShrink) return;
            int nextW = needsShrink ? alignedW : Math.Max(Width, alignedW);
            int nextH = needsShrink ? alignedH : Math.Max(Height, alignedH);
            ReleaseBuffers();
            Chain.ResizeBuffers(2, nextW, nextH, BorderGPU.TargetFormat, SwapChainFlags.None).CheckError();
            Width = nextW;
            Height = nextH;
            AcquireBuffers();
        }

        private void AcquireBuffers()
        {
            for (int i = 0; i < 2; i++) Buffers[i] = Chain.GetBuffer<ID3D12Resource>(i);
        }

        private void ReleaseBuffers()
        {
            for (int i = 0; i < 2; i++)
            {
                Buffers[i]?.Dispose();
                Buffers[i] = null!;
            }
        }

        public void Dispose()
        {
            ReleaseBuffers();
            Chain.Dispose();
        }
    }

    private BorderGPU? gpu;
    private nint target, rootVisual;
    private readonly (nint Container, nint Content)[] slices = new (nint, nint)[9];
    private readonly BandSwapChain?[] bands = new BandSwapChain?[2];
    private bool closed;

    /// Back buffers that hold the latest rendered frame, one per band, until PresentAndPlace flips them.
    internal ID3D12Resource[] Rendered { get; private set; } = [];

    internal BorderBands(BorderGPU gpu, nint hwnd)
    {
        this.gpu = gpu;
        try
        {
            target = DComp.CreateTargetForHwnd(gpu.DCompDevice, hwnd);
            rootVisual = DComp.CreateVisual(gpu.DCompDevice);
            for (int i = 0; i < 9; i++)
            {
                var container = DComp.CreateVisual(gpu.DCompDevice);
                var content = DComp.CreateVisual(gpu.DCompDevice);
                DComp.SetLinearInterpolation(content);
                DComp.AddVisual(container, content);
                slices[i] = (container, content);
            }
            DComp.SetRoot(target, rootVisual);
            DComp.Commit(gpu.DCompDevice);
        }
        catch
        {
            ReleaseResources();
            throw;
        }
    }

    // Runs on a worker thread: renders directly into swapchain backbuffers with zero CPU readback.
    internal bool Render(BorderGrid grid, float seconds, float? blendRatio = null)
    {
        lock (BorderLighting.Gate)
        {
            if (closed || gpu == null || BorderLighting.Unavailable) return false;
            try
            {
                var (surfaces, tiles) = grid.Placement();
                Rendered = [];
                if (tiles.Length == 0) return true;
                bool shrink = seconds >= BorderLighting.Entrance;
                for (int b = 0; b < surfaces.Length; b++)
                {
                    if (bands[b] == null)
                        bands[b] = new BandSwapChain(gpu.Factory, gpu.Queue, surfaces[b].Width, surfaces[b].Height);
                    else
                        bands[b]!.EnsureSize(surfaces[b].Width, surfaces[b].Height, shrink);
                }
                if (surfaces.Length < 2 && shrink)
                {
                    bands[1]?.Dispose();
                    bands[1] = null;
                }
                Rendered = bands.Take(surfaces.Length)
                    .Select(band => band!.Buffers[band.Chain.CurrentBackBufferIndex]).ToArray();
                gpu.DrawBands(grid, seconds, blendRatio ?? (grid.Paused ? 1f : 0f), Rendered, tiles);
                return true;
            }
            catch (Exception)
            {
                BorderLighting.Unavailable = true;
                throw;
            }
        }
    }

    // Runs synchronously on the STA thread: flips swapchains and commits 9-slice visual transforms together.
    internal bool PresentAndPlace(BorderGrid latest, BorderGrid source)
    {
        lock (BorderLighting.Gate)
        {
            if (closed || gpu == null || BorderLighting.Unavailable) return false;
            try
            {
                for (int b = 0; b < Rendered.Length; b++)
                    bands[b]?.Chain.Present(0, PresentFlags.None).CheckError();
                PlaceLocked(latest, source);
                return true;
            }
            catch (Exception)
            {
                BorderLighting.Unavailable = true;
                throw;
            }
        }
    }

    // Runs on the STA thread during resize or hide. A frame holds the same lock while it waits for the GPU, for at
    // most five seconds.
    internal void Place(BorderGrid? latest, BorderGrid? installed)
    {
        lock (BorderLighting.Gate)
        {
            if (closed || gpu == null) return;
            PlaceLocked(latest, installed);
        }
    }

    private void PlaceLocked(BorderGrid? latest, BorderGrid? installed)
    {
        if (gpu == null || rootVisual == 0) return;
        DComp.RemoveAllVisuals(rootVisual);
        if (latest is { } current && installed is { } source)
        {
            var shown = current.Banded(source.Band);
            var dstRegions = shown.Regions();
            var srcRegions = source.Regions();
            bool fits = source.Scale == shown.Scale
                && source.Radius == shown.Radius
                && srcRegions[0].Width == dstRegions[0].Width
                && srcRegions[0].Height == dstRegions[0].Height
                && Enumerable.Range(0, 9).All(i => !shown.IsVisible(i, dstRegions[i]) || source.IsVisible(i, srcRegions[i]));
            if (fits)
            {
                var (_, tiles) = source.Placement();
                foreach (var tile in tiles)
                {
                    var dst = dstRegions[tile.Index];
                    if (!shown.IsVisible(tile.Index, dst)) continue;
                    var band = bands[tile.Surface];
                    if (band == null) continue;
                    var (container, content) = slices[tile.Index];
                    DComp.SetContent(content, band.Chain.NativePointer);
                    var clip = new RectF(
                        tile.AtlasX, tile.AtlasY,
                        tile.AtlasX + tile.Region.Width, tile.AtlasY + tile.Region.Height);
                    DComp.SetClip(content, &clip);
                    float sx = (float)dst.Width / tile.Region.Width;
                    float sy = (float)dst.Height / tile.Region.Height;
                    var matrix = new Matrix3x2F(
                        sx, 0f, 0f, sy,
                        dst.X - tile.AtlasX * sx, dst.Y - tile.AtlasY * sy);
                    DComp.SetTransform(container, &matrix);
                    DComp.AddVisual(rootVisual, container);
                }
            }
        }
        DComp.Commit(gpu.DCompDevice);
    }

    internal void ReleaseResources()
    {
        if (closed) return;
        closed = true;
        if (gpu != null && target != 0)
        {
            try
            {
                DComp.SetRoot(target, 0);
                DComp.Commit(gpu.DCompDevice);
            }
            catch (Exception error)
            {
                _ = error; // Device loss during teardown still releases all owned COM pointers below.
            }
        }
        for (int i = 0; i < 9; i++)
        {
            if (slices[i].Content != 0) { Marshal.Release(slices[i].Content); slices[i].Content = 0; }
            if (slices[i].Container != 0) { Marshal.Release(slices[i].Container); slices[i].Container = 0; }
        }
        if (rootVisual != 0) { Marshal.Release(rootVisual); rootVisual = 0; }
        if (target != 0) { Marshal.Release(target); target = 0; }
        bands[0]?.Dispose();
        bands[0] = null;
        bands[1]?.Dispose();
        bands[1] = null;
        Rendered = [];
        gpu = null;
    }

    public void Dispose() => BorderLighting.Detach(this);
}

/// The D3D12 device and pipeline. Every border renders with it into the back buffers of its own swap chains.
internal sealed unsafe class BorderGPU : IDisposable
{
    // Layout matches the ten 32-bit root constants in Border.hlsl without cbuffer padding gaps.
    [StructLayout(LayoutKind.Sequential)]
    private struct Parameters
    {
        internal uint TileX, TileY;
        internal uint AtlasX, AtlasY;
        internal float WindowWidth, WindowHeight, Radius, Scale;
        internal float Seconds;
        internal float BlendRatio;
    }

    internal const Format TargetFormat = Format.B8G8R8A8_UNorm;
    internal readonly IDXGIFactory2 Factory;
    internal readonly ID3D12Device Device;
    internal readonly ID3D12CommandQueue Queue;
    internal readonly nint DCompDevice;
    private readonly ID3D12CommandAllocator allocator;
    private readonly ID3D12GraphicsCommandList list;
    private readonly ID3D12PipelineState state;
    private readonly ID3D12RootSignature root;
    private readonly ID3D12DescriptorHeap targets;
    private readonly ID3D12Fence fence;
    private readonly AutoResetEvent completion = new(false);
    private ulong serial;

    internal BorderGPU()
    {
        try
        {
            Factory = DXGI.CreateDXGIFactory1<IDXGIFactory2>();
            Device = BorderLighting.CreateHardwareDevice(Factory);
            DCompDevice = DComp.CreateDevice();
            var bindings = new RootSignatureDescription(RootSignatureFlags.None, [
                new RootParameter(new RootConstants(0, 0, 10), ShaderVisibility.All)
            ]);
            root = Device.CreateRootSignature<ID3D12RootSignature>(bindings, RootSignatureVersion.Version1);
            var shaders = BorderShaders.Shared.Value;
            state = Device.CreateGraphicsPipelineState(new GraphicsPipelineStateDescription
            {
                RootSignature = root,
                VertexShader = shaders.Vertex,
                PixelShader = shaders.Pixel,
                PrimitiveTopologyType = PrimitiveTopologyType.Triangle,
                RenderTargetFormats = [TargetFormat],
                RasterizerState = RasterizerDescription.CullNone,
                BlendState = BlendDescription.Opaque,
                DepthStencilState = DepthStencilDescription.None,
                SampleMask = uint.MaxValue,
                SampleDescription = new SampleDescription(1, 0),
            });
            targets = Device.CreateDescriptorHeap(new DescriptorHeapDescription(DescriptorHeapType.RenderTargetView, 2));
            Queue = Device.CreateCommandQueue(CommandListType.Direct);
            allocator = Device.CreateCommandAllocator(CommandListType.Direct);
            list = Device.CreateCommandList<ID3D12GraphicsCommandList>(CommandListType.Direct, allocator, state);
            list.Close();
            fence = Device.CreateFence(0);
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    internal void DrawBands(BorderGrid grid, float seconds, float blendRatio, ID3D12Resource[] bands, BorderTilePlacement[] tiles)
    {
        allocator.Reset();
        list.Reset(allocator, state);
        list.SetGraphicsRootSignature(root);
        list.IASetPrimitiveTopology(PrimitiveTopology.TriangleList);
        int stride = Device.GetDescriptorHandleIncrementSize(DescriptorHeapType.RenderTargetView);
        var start = targets.GetCPUDescriptorHandleForHeapStart();
        for (int b = 0; b < bands.Length; b++)
        {
            var buffer = bands[b];
            var rtv = new CpuDescriptorHandle(start, b, stride);
            list.ResourceBarrierTransition(buffer, ResourceStates.Present, ResourceStates.RenderTarget);
            Device.CreateRenderTargetView(buffer, null, rtv);
            list.ClearRenderTargetView(rtv, new Vortice.Mathematics.Color4(0, 0, 0, 0));
            list.OMSetRenderTargets(rtv);
            EncodeTiles(grid, seconds, blendRatio, b, tiles);
            list.ResourceBarrierTransition(buffer, ResourceStates.RenderTarget, ResourceStates.Present);
        }
        SubmitAndWait();
    }

    private void EncodeTiles(BorderGrid grid, float seconds, float blendRatio, int bandIndex, BorderTilePlacement[] tiles)
    {
        float logicalW = (float)(grid.Width / grid.Scale);
        float logicalH = (float)(grid.Height / grid.Scale);
        foreach (var item in tiles)
        {
            if (item.Surface != bandIndex) continue;
            var r = item.Region;
            var p = new Parameters
            {
                TileX = (uint)r.X,
                TileY = (uint)r.Y,
                AtlasX = (uint)item.AtlasX,
                AtlasY = (uint)item.AtlasY,
                WindowWidth = logicalW,
                WindowHeight = logicalH,
                Radius = (float)grid.Radius,
                Scale = (float)grid.Scale,
                Seconds = seconds,
                BlendRatio = blendRatio,
            };
            list.SetGraphicsRoot32BitConstants(0, 10, &p, 0);
            list.RSSetViewport(item.AtlasX, item.AtlasY, r.Width, r.Height);
            list.RSSetScissorRect(new Vortice.RawRect(item.AtlasX, item.AtlasY, item.AtlasX + r.Width, item.AtlasY + r.Height));
            list.DrawInstanced(3, 1, 0, 0);
        }
    }

    private void SubmitAndWait()
    {
        list.Close();
        Queue.ExecuteCommandList(list);
        Queue.Signal(fence, ++serial).CheckError();
        fence.SetEventOnCompletion(serial, completion).CheckError();
        if (!completion.WaitOne(TimeSpan.FromSeconds(5)))
            throw new TimeoutException("D3D12 window border fence timed out");
        Device.DeviceRemovedReason.CheckError();
    }

    public void Dispose()
    {
        fence?.Dispose();
        list?.Dispose();
        allocator?.Dispose();
        Queue?.Dispose();
        targets?.Dispose();
        state?.Dispose();
        root?.Dispose();
        if (DCompDevice != 0) Marshal.Release(DCompDevice);
        Device?.Dispose();
        Factory?.Dispose();
        completion.Dispose();
    }
}

[StructLayout(LayoutKind.Sequential)]
file readonly struct RectF(float left, float top, float right, float bottom)
{
    internal readonly float Left = left, Top = top, Right = right, Bottom = bottom;
}

[StructLayout(LayoutKind.Sequential)]
file readonly struct Matrix3x2F(float m11, float m12, float m21, float m22, float dx, float dy)
{
    internal readonly float M11 = m11, M12 = m12, M21 = m21, M22 = m22, DX = dx, DY = dy;
}

file static unsafe class DComp
{
    private static readonly Guid DesktopDeviceIid = new("5F4633FE-1E08-4CB8-8C75-CE24333F5602");

    [DllImport("dcomp.dll", ExactSpelling = true)]
    private static extern int DCompositionCreateDevice2(nint renderingDevice, in Guid iid, out nint dcompositionDevice);

    private static nint Method(nint comObject, int slot) => (*(nint**)comObject)[slot];

    internal static nint CreateDevice()
    {
        Marshal.ThrowExceptionForHR(DCompositionCreateDevice2(0, in DesktopDeviceIid, out var device));
        return device;
    }

    // IDCompositionDevice2::Commit (slot 3)
    internal static void Commit(nint device) =>
        Marshal.ThrowExceptionForHR(((delegate* unmanaged[Stdcall]<nint, int>)Method(device, 3))(device));

    // IDCompositionDevice2::CreateVisual (slot 6)
    internal static nint CreateVisual(nint device)
    {
        nint visual;
        Marshal.ThrowExceptionForHR(((delegate* unmanaged[Stdcall]<nint, nint*, int>)Method(device, 6))(device, &visual));
        return visual;
    }

    // IDCompositionDesktopDevice::CreateTargetForHwnd (slot 24)
    internal static nint CreateTargetForHwnd(nint device, nint hwnd)
    {
        nint target;
        Marshal.ThrowExceptionForHR(((delegate* unmanaged[Stdcall]<nint, nint, int, nint*, int>)Method(device, 24))(device, hwnd, 1, &target));
        return target;
    }

    // IDCompositionTarget::SetRoot (slot 3)
    internal static void SetRoot(nint target, nint visual) =>
        Marshal.ThrowExceptionForHR(((delegate* unmanaged[Stdcall]<nint, nint, int>)Method(target, 3))(target, visual));

    // IDCompositionVisual::SetTransform(const D2D_MATRIX_3X2_F&) (slot 8: second overload in dcomp.h is slot 7, first is slot 8)
    internal static void SetTransform(nint visual, Matrix3x2F* matrix) =>
        Marshal.ThrowExceptionForHR(((delegate* unmanaged[Stdcall]<nint, Matrix3x2F*, int>)Method(visual, 8))(visual, matrix));

    // IDCompositionVisual::SetBitmapInterpolationMode (slot 11): 1 = DCOMPOSITION_BITMAP_INTERPOLATION_MODE_LINEAR
    internal static void SetLinearInterpolation(nint visual) =>
        Marshal.ThrowExceptionForHR(((delegate* unmanaged[Stdcall]<nint, int, int>)Method(visual, 11))(visual, 1));

    // IDCompositionVisual::SetClip(const D2D_RECT_F&) (slot 14: second overload in dcomp.h is slot 13, first is slot 14)
    internal static void SetClip(nint visual, RectF* rect) =>
        Marshal.ThrowExceptionForHR(((delegate* unmanaged[Stdcall]<nint, RectF*, int>)Method(visual, 14))(visual, rect));

    // IDCompositionVisual::SetContent(IUnknown*) (slot 15)
    internal static void SetContent(nint visual, nint content) =>
        Marshal.ThrowExceptionForHR(((delegate* unmanaged[Stdcall]<nint, nint, int>)Method(visual, 15))(visual, content));

    // IDCompositionVisual::AddVisual (slot 16)
    internal static void AddVisual(nint parent, nint child) =>
        Marshal.ThrowExceptionForHR(((delegate* unmanaged[Stdcall]<nint, nint, int, nint, int>)Method(parent, 16))(parent, child, 1, 0));

    // IDCompositionVisual::RemoveAllVisuals (slot 18)
    internal static void RemoveAllVisuals(nint parent) =>
        Marshal.ThrowExceptionForHR(((delegate* unmanaged[Stdcall]<nint, int>)Method(parent, 18))(parent));
}
