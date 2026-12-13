#define NOMINMAX
#include <cmath>
#include <cstdint>
#include <iostream>
#include <map>
#include <memory>
#include <stdexcept>
#include <string>
#include <thread>
#include "CaptureSession.h"
#include "PresentationWindow.h"
#include <dwmapi.h>
#include "Protocol.h"

// Match the visible frame bounds used by CUA input, including on scaled monitors.
static bool inputBounds(HWND window, RECT& rect) {
    if (SUCCEEDED(DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, &rect, sizeof(rect)))) return true;
    auto previous = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    if (!previous) return false;
    bool found = GetWindowRect(window, &rect) != FALSE;
    SetThreadDpiAwarenessContext(previous);
    return found;
}

int main() {
    winrt::init_apartment(winrt::apartment_type::multi_threaded);
    auto ready = object();
    str(ready, L"event", "ready");
    num(ready, L"protocol", 1);
    emit(ready);
    std::map<string, std::unique_ptr<Job>> jobs;
    string line;
    while (std::getline(std::cin, line)) {
        string id;
        try {
            for (auto it = jobs.begin(); it != jobs.end();) {
                if (it->second->done) it = jobs.erase(it); else ++it;
            }
            auto command = JsonObject::Parse(to_hstring(line));
            id = field(command, L"id");
            auto op = field(command, L"op");
            if (id.empty()) throw std::invalid_argument("Missing request identity.");
            if (op == "resolveWindow") {
                auto accessed = reinterpret_cast<HWND>(UINT_PTR(windowId(field(command, L"windowId"))));
                auto minimum = command.GetNamedNumber(L"minWindowSize");
                if (!std::isfinite(minimum) || minimum <= 0) throw std::invalid_argument("Invalid minimum window size.");
                if (!IsWindow(accessed)) { reply(id, FailureCode::windowNotFound, "The selected window is unavailable."); continue; }
                auto window = presentationWindow(accessed);
                RECT bounds{};
                if (window && (!GetWindowRect(window, &bounds)
                    || bounds.right - bounds.left < minimum || bounds.bottom - bounds.top < minimum)) window = nullptr;
                auto result = object();
                if (window) str(result, L"windowId", std::to_string(reinterpret_cast<uintptr_t>(window)));
                else result.Insert(L"windowId", JsonValue::CreateNullValue());
                RECT target{}, document{};
                if (window && window != accessed && inputBounds(accessed, target) && inputBounds(window, document)) {
                    auto offset = object();
                    num(offset, L"x", double(target.left) - document.left);
                    num(offset, L"y", double(target.top) - document.top);
                    result.Insert(L"offset", offset);
                }
                reply(id, result);
                continue;
            }
            auto cast = field(command, L"cast");
            if (cast.empty()) throw std::invalid_argument("Missing cast identity.");
            if (op == "stop") { jobs.erase(cast); reply(id); continue; }
            if (op != "start") throw std::invalid_argument("Unknown helper operation.");
            Request req{id, cast, field(command, L"tx"), {reinterpret_cast<HWND>(UINT_PTR(windowId(field(command, L"windowId")))), 0},
                command.GetNamedNumber(L"frameRate"), uint32_t(integer(command, L"resizeSettleMs", 0, UINT32_MAX)),
                uint32_t(integer(command, L"connectTimeoutMs", 1, UINT32_MAX))};
            if (command.HasKey(L"cursorPid")) req.cursorPid = DWORD(integer(command, L"cursorPid", 1, UINT32_MAX));
            if (req.tx.empty() || !std::isfinite(req.fps) || req.fps <= 0) throw std::invalid_argument("Invalid capture configuration.");
            if (jobs.count(cast)) { reply(id, FailureCode::busy, "This cast is already active."); continue; }
            auto job = std::make_unique<Job>();
            auto* owner = job.get();
            jobs.emplace(cast, std::move(job));
            owner->thread = std::thread(run, std::move(req), std::ref(*owner));
        } catch (std::exception const& e) { reply(id, FailureCode::invalidRequest, e.what()); }
        catch (...) { reply(id, FailureCode::invalidRequest, "Expected a valid app cast command."); }
    }
    for (auto& entry : jobs) entry.second->cancel = true;
}
