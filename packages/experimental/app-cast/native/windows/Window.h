// The captured window's identity, owning application and display text.
#pragma once
#include <algorithm>
#include <cwctype>
#include <filesystem>
#include <string>
#include <vector>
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
static bool blank(std::wstring const& text) {
    return std::all_of(text.begin(), text.end(), [](wchar_t c) { return iswspace(c); });
}
struct VersionNames {
    std::wstring description, product;
};
// Reads the version resource with the code-page fallback of .NET FileVersionInfo: the first code page that has a
// FileVersion, otherwise the last one tried.
static VersionNames versionNames(std::wstring const& path) {
    DWORD ignored{};
    DWORD size = GetFileVersionInfoSizeExW(FILE_VER_GET_LOCALISED, path.c_str(), &ignored);
    if (!size) return {};
    std::vector<BYTE> data(size);
    if (!GetFileVersionInfoExW(FILE_VER_GET_LOCALISED | FILE_VER_GET_NEUTRAL, path.c_str(), 0, size, data.data())) return {};
    auto text = [&data](uint32_t codepage, wchar_t const* name) {
        wchar_t key[64]{};
        swprintf_s(key, L"\\StringFileInfo\\%08X\\%ls", codepage, name);
        void* value{};
        UINT length{};
        if (!VerQueryValueW(data.data(), key, &value, &length) || !value || !length) return std::wstring();
        auto chars = static_cast<wchar_t const*>(value);
        return std::wstring(chars, wcsnlen(chars, length));
    };
    auto read = [&text](uint32_t codepage) { return VersionNames{text(codepage, L"FileDescription"), text(codepage, L"ProductName")}; };
    uint32_t language = 0x040904E4;
    void* translation{};
    UINT bytes{};
    if (VerQueryValueW(data.data(), L"\\VarFileInfo\\Translation", &translation, &bytes) && translation && bytes >= 4) {
        auto entry = static_cast<WORD const*>(translation);
        language = (uint32_t(entry[0]) << 16) | entry[1];
    }
    auto names = read(language);
    if (text(language, L"FileVersion").empty()) {
        for (uint32_t fallback : {0x040904B0u, 0x040904E4u, 0x04090000u}) {
            if (fallback == language) continue;
            names = read(fallback);
            if (!text(fallback, L"FileVersion").empty()) break;
        }
    }
    return names;
}
// Names the application as Task Manager does, by its file description, then by its product name (built-in
// Windows programs all share one), then by the executable name without extension.
static string applicationName(HANDLE process) {
    std::wstring path(32768, L'\0');
    DWORD length = DWORD(path.size());
    if (!QueryFullProcessImageNameW(process, 0, path.data(), &length)) return "";
    path.resize(length);
    auto names = versionNames(path);
    if (!blank(names.description)) return to_string(bounded(names.description));
    if (!blank(names.product)) return to_string(bounded(names.product));
    return to_string(bounded(std::filesystem::path(path).stem().wstring()));
}
static string windowTitle(HWND hwnd) {
    std::wstring title(maxDisplayChars + 1, L'\0');
    title.resize(size_t(std::max(GetWindowTextW(hwnd, title.data(), int(title.size())), 0)));
    return to_string(bounded(std::move(title)));
}
struct Owner {
    Target target;
    string application;
};
// Records the process that owns the window; Target::matches() later detects closure or a handle that another process reuses.
static Owner windowOwner(HWND hwnd) {
    DWORD pid{};
    if (!GetWindowThreadProcessId(hwnd, &pid) || !pid) throw Failure("window-not-found", "The selected window is unavailable.");
    HANDLE handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!handle) {
        if (GetLastError() == ERROR_ACCESS_DENIED)
            throw Failure("permission-denied", "Windows denied access to the process that owns the selected window.");
        throw Failure("window-not-found", "The selected window is unavailable.");
    }
    winrt::handle process{handle};
    return {{hwnd, pid}, applicationName(process.get())};
}
