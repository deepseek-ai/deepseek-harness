// A static test window whose process survives closing its HWND.
#define NOMINMAX
#include <windows.h>
#include <dxgi1_2.h>
#include <wrl/client.h>
#include <cstdint>
#include <iostream>
#include <thread>

int main() {
    Microsoft::WRL::ComPtr<IDXGIFactory1> factory;
    Microsoft::WRL::ComPtr<IDXGIAdapter1> adapter;
    DXGI_ADAPTER_DESC1 desc{};
    if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory))) || FAILED(factory->EnumAdapters1(0, &adapter))
        || FAILED(adapter->GetDesc1(&desc))) return 1;
    // Physical pixels keep the captured size equal to the requested window size at any display scale.
    if (!SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)) return 1;
    HWND hwnd = CreateWindowExW(WS_EX_NOACTIVATE, L"STATIC", L"DSH capture test", WS_POPUP | WS_VISIBLE | SS_CENTER,
        20, 20, 320, 240, nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
    WNDCLASSW popupClass{};
    popupClass.lpfnWndProc = DefWindowProcW;
    popupClass.hInstance = GetModuleHandleW(nullptr);
    popupClass.lpszClassName = L"Microsoft.UI.Content.PopupWindowSiteBridge";
    if (!hwnd || !RegisterClassW(&popupClass)) return 1;
    auto popup = [&](HWND owner) {
        return CreateWindowExW(WS_EX_NOACTIVATE, popupClass.lpszClassName, L"", WS_POPUP | WS_VISIBLE,
            40, 40, 80, 60, owner, nullptr, popupClass.hInstance, nullptr);
    };
    HWND menu = popup(hwnd), nested = popup(menu), detached = popup(nullptr);
    HWND document = CreateWindowExW(WS_EX_NOACTIVATE, L"STATIC", L"DSH capture test", WS_OVERLAPPEDWINDOW,
        350, 20, 320, 240, hwnd, nullptr, popupClass.hInstance, nullptr);
    HWND empty = CreateWindowExW(WS_EX_NOACTIVATE, L"STATIC", L"DSH empty capture test", WS_POPUP | WS_VISIBLE,
        20, 20, 0, 0, nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
    if (!empty || !menu || !nested || !detached || !document) return 1;
    std::cout << "{\"windowId\":\"" << reinterpret_cast<uintptr_t>(hwnd)
              << "\",\"empty\":\"" << reinterpret_cast<uintptr_t>(empty)
              << "\",\"menu\":\"" << reinterpret_cast<uintptr_t>(menu)
              << "\",\"nested\":\"" << reinterpret_cast<uintptr_t>(nested)
              << "\",\"detached\":\"" << reinterpret_cast<uintptr_t>(detached)
              << "\",\"document\":\"" << reinterpret_cast<uintptr_t>(document) << "\",\"adapter\":\""
              << std::hex << uint32_t(desc.AdapterLuid.HighPart) << ':' << desc.AdapterLuid.LowPart << "\"}" << std::endl;
    std::thread commands([thread = GetCurrentThreadId()] {
        char command;
        while (std::cin.get(command)) {
            if (command == 'c') PostThreadMessageW(thread, WM_APP, 0, 0);
            if (command == 'h') PostThreadMessageW(thread, WM_APP + 1, 0, 0);
        }
        PostThreadMessageW(thread, WM_QUIT, 0, 0);
    });
    MSG message{};
    while (GetMessageW(&message, nullptr, 0, 0) > 0) {
        if (message.message == WM_APP) {
            DestroyWindow(hwnd);
            std::cout << "{\"closed\":true}" << std::endl;
        } else if (message.message == WM_APP + 1) {
            ShowWindow(nested, SW_HIDE);
            ShowWindow(menu, SW_HIDE);
            std::cout << "{\"hidden\":true}" << std::endl;
        } else {
            TranslateMessage(&message);
            DispatchMessageW(&message);
        }
    }
    commands.join();
}
