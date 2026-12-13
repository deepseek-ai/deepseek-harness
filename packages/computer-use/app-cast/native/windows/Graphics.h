// The capture worker serializes all calls on the producer device's immediate context.
#pragma once
#include <chrono>
#include <cstring>
#include <d3d11_4.h>
#include <d3dcompiler.h>
#include <dxgi1_2.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Metadata.h>
#include "dsh_frame_forwarding.h"
#include "../OverlayCrop.h"

namespace capture = winrt::Windows::Graphics::Capture;
namespace dx = winrt::Windows::Graphics::DirectX;
using winrt::check_hresult;
using winrt::com_ptr;
using winrt::Windows::Graphics::SizeInt32;

inline capture::GraphicsCaptureItem captureItem(HWND hwnd) {
    auto factory = winrt::get_activation_factory<capture::GraphicsCaptureItem, IGraphicsCaptureItemInterop>();
    capture::GraphicsCaptureItem item{nullptr};
    check_hresult(factory->CreateForWindow(hwnd, winrt::guid_of<capture::GraphicsCaptureItem>(),
        winrt::put_abi(item)));
    return item;
}

class Graphics {
    ID3D11Device* device;
    com_ptr<ID3D11DeviceContext> context;
    com_ptr<ID3D11VertexShader> vertex;
    com_ptr<ID3D11PixelShader> pixel;
    com_ptr<ID3D11SamplerState> sampler;
    com_ptr<ID3D11ComputeShader> bounds;
    com_ptr<ID3D11Buffer> edges, readback;
    com_ptr<ID3D11UnorderedAccessView> edgeView;
    // Fallback for a WGC texture that cannot be sampled directly: a copy of the window at its size.
    com_ptr<ID3D11Texture2D> source;
    com_ptr<ID3D11ShaderResourceView> sourceView;
    SizeInt32 sourceSize{};
    dx::Direct3D11::IDirect3DDevice captureDevice{nullptr};
    capture::Direct3D11CaptureFramePool pool{nullptr};
    capture::GraphicsCaptureSession session{nullptr};

    static com_ptr<ID3DBlob> compile(char const* shader, char const* entry, char const* target) {
        com_ptr<ID3DBlob> blob;
        check_hresult(D3DCompile(shader, strlen(shader), nullptr, nullptr, nullptr,
            entry, target, D3DCOMPILE_OPTIMIZATION_LEVEL3, 0, blob.put(), nullptr));
        return blob;
    }

    void initializeBounds() {
        constexpr auto shader = R"(
            Texture2D<float4> image: register(t0);
            RWBuffer<uint> edges: register(u0);
            [numthreads(16, 16, 1)]
            void bounds(uint3 p: SV_DispatchThreadID) {
                uint w, h;
                image.GetDimensions(w, h);
                if (p.x >= w || p.y >= h || image.Load(int3(p.xy, 0)).a == 0) return;
                InterlockedMax(edges[0], w - p.x);
                InterlockedMax(edges[1], h - p.y);
                InterlockedMax(edges[2], p.x + 1);
                InterlockedMax(edges[3], p.y + 1);
            }
        )";
        auto cs = compile(shader, "bounds", "cs_5_0");
        check_hresult(device->CreateComputeShader(cs->GetBufferPointer(), cs->GetBufferSize(), nullptr, bounds.put()));
        D3D11_BUFFER_DESC desc{};
        desc.ByteWidth = 4 * sizeof(UINT);
        desc.BindFlags = D3D11_BIND_UNORDERED_ACCESS;
        check_hresult(device->CreateBuffer(&desc, nullptr, edges.put()));
        D3D11_UNORDERED_ACCESS_VIEW_DESC view{};
        view.Format = DXGI_FORMAT_R32_UINT;
        view.ViewDimension = D3D11_UAV_DIMENSION_BUFFER;
        view.Buffer.NumElements = 4;
        check_hresult(device->CreateUnorderedAccessView(edges.get(), &view, edgeView.put()));
        desc.BindFlags = 0;
        desc.Usage = D3D11_USAGE_STAGING;
        desc.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
        check_hresult(device->CreateBuffer(&desc, nullptr, readback.put()));
    }

    void sampleSource(ID3D11Texture2D* input, SizeInt32 size) {
        if (!source || size.Width != sourceSize.Width || size.Height != sourceSize.Height) {
            D3D11_TEXTURE2D_DESC desc{};
            desc.Width = size.Width;
            desc.Height = size.Height;
            desc.MipLevels = desc.ArraySize = desc.SampleDesc.Count = 1;
            desc.Format = DXGI_FORMAT_B8G8R8A8_UNORM;
            desc.BindFlags = D3D11_BIND_SHADER_RESOURCE;
            sourceView = nullptr;
            source = nullptr;
            check_hresult(device->CreateTexture2D(&desc, nullptr, source.put()));
            check_hresult(device->CreateShaderResourceView(source.get(), nullptr, sourceView.put()));
            sourceSize = size;
        }
        D3D11_BOX box{0, 0, 0, UINT(size.Width), UINT(size.Height), 1};
        context->CopySubresourceRegion(source.get(), 0, 0, 0, 0, input, 0, &box);
    }
public:
    explicit Graphics(ID3D11Device* sdkDevice) : device(sdkDevice) {
        device->GetImmediateContext(context.put());
        auto multithread = context.as<ID3D11Multithread>();
        multithread->SetMultithreadProtected(TRUE);
        com_ptr<IDXGIDevice> dxgi;
        check_hresult(device->QueryInterface(IID_PPV_ARGS(dxgi.put())));
        com_ptr<IInspectable> inspectable;
        check_hresult(CreateDirect3D11DeviceFromDXGIDevice(dxgi.get(), inspectable.put()));
        captureDevice = inspectable.as<dx::Direct3D11::IDirect3DDevice>();
        constexpr auto shader = R"(
            struct Sample { float4 position: SV_POSITION; float2 uv: TEXCOORD0; };
            Sample vs(uint id: SV_VertexID) {
                Sample s;
                s.uv = float2((id << 1) & 2, id & 2);
                s.position = float4(s.uv * float2(2,-2) + float2(-1,1), 0, 1);
                return s;
            }
            Texture2D tex: register(t0); SamplerState linearSampler: register(s0);
            float4 ps(Sample s): SV_TARGET { return tex.Sample(linearSampler, s.uv); }
        )";
        auto vs = compile(shader, "vs", "vs_4_0");
        auto ps = compile(shader, "ps", "ps_4_0");
        check_hresult(device->CreateVertexShader(vs->GetBufferPointer(), vs->GetBufferSize(), nullptr, vertex.put()));
        check_hresult(device->CreatePixelShader(ps->GetBufferPointer(), ps->GetBufferSize(), nullptr, pixel.put()));
        D3D11_SAMPLER_DESC desc{};
        desc.Filter = D3D11_FILTER_MIN_MAG_MIP_LINEAR;
        desc.AddressU = desc.AddressV = desc.AddressW = D3D11_TEXTURE_ADDRESS_CLAMP;
        desc.MaxLOD = D3D11_FLOAT32_MAX;
        desc.ComparisonFunc = D3D11_COMPARISON_NEVER;
        check_hresult(device->CreateSamplerState(&desc, sampler.put()));
    }

    ~Graphics() {
        // Both WinRT objects must close even when GPU drawing or the connection fails.
        if (session) { try { session.Close(); } catch (winrt::hresult_error const&) {} }
        if (pool) { try { pool.Close(); } catch (winrt::hresult_error const&) {} }
    }

    void stop() {
        if (session) { session.Close(); session = nullptr; }
        if (pool) { pool.Close(); pool = nullptr; }
        sourceView = nullptr;
        source = nullptr;
    }

    // The caller keeps the newest frame checked out until the next one arrives, so the pool holds three buffers and WGC
    // always has two to write. Windows 11 24H2 lets the session itself deliver at most one frame per `interval`;
    // earlier systems deliver at the compositor's rate and the caller's loop drops the extra frames.
    void start(capture::GraphicsCaptureItem const& item, SizeInt32 size, std::chrono::nanoseconds interval, bool includeSecondary) {
        stop();
        pool = capture::Direct3D11CaptureFramePool::CreateFreeThreaded(captureDevice,
            dx::DirectXPixelFormat::B8G8R8A8UIntNormalized, 3, size);
        session = pool.CreateCaptureSession(item);
        if (auto cursor = session.try_as<capture::IGraphicsCaptureSession2>())
            cursor.IsCursorCaptureEnabled(false);
        if (auto secondary = session.try_as<capture::IGraphicsCaptureSession6>())
            secondary.IncludeSecondaryWindows(includeSecondary);
        if (winrt::Windows::Foundation::Metadata::ApiInformation::IsPropertyPresent(
                L"Windows.Graphics.Capture.GraphicsCaptureSession", L"MinUpdateInterval"))
            session.MinUpdateInterval(std::chrono::duration_cast<winrt::Windows::Foundation::TimeSpan>(interval));
        session.StartCapture();
    }

    void resizePool(SizeInt32 size) {
        pool.Recreate(captureDevice, dx::DirectXPixelFormat::B8G8R8A8UIntNormalized, 3, size);
        sourceView = nullptr;
        source = nullptr;
    }

    capture::Direct3D11CaptureFrame frame() {
        return pool ? pool.TryGetNextFrame() : nullptr;
    }

    // Use a copy if WGC did not grant shader access to its texture.
    com_ptr<ID3D11ShaderResourceView> sample(capture::Direct3D11CaptureFrame const& frame, SizeInt32 size) {
        auto access = frame.Surface().as<Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>();
        com_ptr<ID3D11Texture2D> input;
        check_hresult(access->GetInterface(IID_PPV_ARGS(input.put())));
        com_ptr<ID3D11ShaderResourceView> view;
        if (SUCCEEDED(device->CreateShaderResourceView(input.get(), nullptr, view.put()))) return view;
        sampleSource(input.get(), size);
        return sourceView;
    }

    // Only the four edge distances cross back to the CPU. The viewport clips the draw to the resulting tile.
    OverlayCrop crop(ID3D11ShaderResourceView* resource, SizeInt32 size, SizeInt32 out) {
        if (!bounds) initializeBounds();
        const UINT zero[4]{};
        auto view = edgeView.get();
        context->ClearUnorderedAccessViewUint(view, zero);
        context->CSSetShader(bounds.get(), nullptr, 0);
        context->CSSetShaderResources(0, 1, &resource);
        context->CSSetUnorderedAccessViews(0, 1, &view, nullptr);
        context->Dispatch((size.Width + 15) / 16, (size.Height + 15) / 16, 1);
        resource = nullptr;
        view = nullptr;
        context->CSSetShaderResources(0, 1, &resource);
        context->CSSetUnorderedAccessViews(0, 1, &view, nullptr);
        context->CSSetShader(nullptr, nullptr, 0);
        context->CopyResource(readback.get(), edges.get());
        D3D11_MAPPED_SUBRESOURCE mapped{};
        check_hresult(context->Map(readback.get(), 0, D3D11_MAP_READ, 0, &mapped));
        auto tile = overlay_crop(size.Width, size.Height, out.Width, out.Height, static_cast<const uint32_t*>(mapped.pData));
        context->Unmap(readback.get(), 0);
        return tile;
    }

    // A failed mutex operation leaves ownership uncertain. The caller closes the producer.
    void render(ID3D11ShaderResourceView* resource, SizeInt32 out, OverlayCrop tile,
                dsh_frame_forwarding_surface* surface, UINT timeout) {
        auto texture = static_cast<ID3D11Texture2D*>(dsh_frame_forwarding_surface_native(surface));
        auto mutex = static_cast<IDXGIKeyedMutex*>(dsh_frame_forwarding_surface_keyed_mutex(surface));
        if (!texture || !mutex) throw std::runtime_error("Shared capture texture is unavailable.");
        com_ptr<ID3D11RenderTargetView> view;
        check_hresult(device->CreateRenderTargetView(texture, nullptr, view.put()));
        if (mutex->AcquireSync(0, timeout) != S_OK) throw std::runtime_error("Shared texture acquisition failed.");
        D3D11_VIEWPORT viewport{-float(tile.x), -float(tile.y), float(out.Width), float(out.Height), 0, 1};
        context->RSSetViewports(1, &viewport);
        auto target = view.get();
        context->OMSetRenderTargets(1, &target, nullptr);
        context->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
        context->VSSetShader(vertex.get(), nullptr, 0);
        context->PSSetShader(pixel.get(), nullptr, 0);
        auto sample = sampler.get();
        context->PSSetShaderResources(0, 1, &resource);
        context->PSSetSamplers(0, 1, &sample);
        context->Draw(3, 0);
        context->OMSetRenderTargets(0, nullptr, nullptr);
        resource = nullptr;
        context->PSSetShaderResources(0, 1, &resource);
        check_hresult(mutex->ReleaseSync(0));
    }
};
