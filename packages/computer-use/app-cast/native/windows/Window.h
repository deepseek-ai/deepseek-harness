// The captured window's identity and display text.
#pragma once
#include <algorithm>
#include <string>
#include <windows.h>
#include "Protocol.h"

struct Target {
    HWND hwnd;
    DWORD pid;

    bool matches() const {
        DWORD owner{};
        return GetWindowThreadProcessId(hwnd, &owner) && owner == pid;
    }
};

// Display text stays far below the Host's 64 KiB control-line limit.
constexpr size_t maxDisplayChars = 1024;
static std::wstring bounded(std::wstring text) {
    if (text.size() > maxDisplayChars) text.resize(maxDisplayChars);
    // A cut inside a surrogate pair would otherwise encode as U+FFFD.
    if (!text.empty() && text.back() >= 0xD800 && text.back() <= 0xDBFF) text.pop_back();
    return text;
}
static string windowTitle(HWND hwnd) {
    std::wstring title(maxDisplayChars + 1, L'\0');
    title.resize(size_t(std::max(GetWindowTextW(hwnd, title.data(), int(title.size())), 0)));
    return to_string(bounded(std::move(title)));
}
// Records the process that owns the window; Target::matches() later detects closure or a handle that another process reuses.
static Target windowTarget(HWND hwnd) {
    DWORD pid{};
    if (!GetWindowThreadProcessId(hwnd, &pid) || !pid) throw Failure(FailureCode::windowNotFound, "The selected window is unavailable.");
    return {hwnd, pid};
}
