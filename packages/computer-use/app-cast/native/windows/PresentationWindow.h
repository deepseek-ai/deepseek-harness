// Selects the window a preview presents for the window an action touched.
#pragma once
#include <set>
#include <windows.h>

// Menus and attached panels have their own top-level HWND. A captioned window or explicit taskbar
// window can be an independent workspace even with an owner.
static HWND presentationWindow(HWND accessed) {
    DWORD process{};
    if (!GetWindowThreadProcessId(accessed, &process)) return nullptr;
    std::set<HWND> visited;
    for (auto window = GetAncestor(accessed, GA_ROOT); window && visited.insert(window).second;) {
        DWORD currentProcess{};
        if (!GetWindowThreadProcessId(window, &currentProcess) || currentProcess != process) return nullptr;
        auto style = GetWindowLongPtrW(window, GWL_STYLE);
        auto extended = GetWindowLongPtrW(window, GWL_EXSTYLE);
        if ((extended & WS_EX_APPWINDOW) || (style & WS_CAPTION) == WS_CAPTION) return window;
        auto owner = GetWindow(window, GW_OWNER);
        if (!(owner && (style & WS_POPUP) && (extended & (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW)))) return window;
        window = owner;
    }
    return nullptr;
}
