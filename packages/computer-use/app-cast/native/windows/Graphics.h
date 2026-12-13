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

    // Scale a checked-out WGC frame into the SDK surface, sampling the frame's texture directly when Direct3D allows a
    // shader resource view on it and through a copy of the window otherwise. A failed mutex operation leaves ownership
    // uncertain. The caller closes the producer.
    void render(capture::Direct3D11CaptureFrame const& frame, SizeInt32 size, SizeInt32 out,
                dsh_frame_forwarding_surface* surface, UINT timeout) {
        auto access = frame.Surface().as<Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>();
        com_ptr<ID3D11Texture2D> input;
        check_hresult(access->GetInterface(IID_PPV_ARGS(input.put())));
        com_ptr<ID3D11ShaderResourceView> frameView;
        ID3D11ShaderResourceView* resource = nullptr;
        if (SUCCEEDED(device->CreateShaderResourceView(input.get(), nullptr, frameView.put()))) {
            resource = frameView.get();
        } else {
            sampleSource(input.get(), size);
            resource = sourceView.get();
        }
        auto texture = static_cast<ID3D11Texture2D*>(dsh_frame_forwarding_surface_native(surface));
        auto mutex = static_cast<IDXGIKeyedMutex*>(dsh_frame_forwarding_surface_keyed_mutex(surface));
        if (!texture || !mutex) throw std::runtime_error("Shared capture texture is unavailable.");
        com_ptr<ID3D11RenderTargetView> view;
        check_hresult(device->CreateRenderTargetView(texture, nullptr, view.put()));
        if (mutex->AcquireSync(0, timeout) != S_OK) throw std::runtime_error("Shared texture acquisition failed.");
        D3D11_VIEWPORT viewport{0, 0, float(out.Width), float(out.Height), 0, 1};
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
