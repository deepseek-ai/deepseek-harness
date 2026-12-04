#define NOMINMAX
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cwctype>
#include <filesystem>
#include <iostream>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <set>
#include <stdexcept>
#include <string>
#include <string_view>
#include <thread>
#include <vector>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Data.Json.h>
#include "Graphics.h"

using namespace winrt::Windows::Data::Json;
using Clock = std::chrono::steady_clock;
using Ms = std::chrono::milliseconds;
using std::string;
using winrt::to_hstring;
using winrt::to_string;

static JsonObject object() { return JsonObject{}; }
static void str(JsonObject const& o, wchar_t const* key, string const& value) {
    o.Insert(key, JsonValue::CreateStringValue(to_hstring(value)));
}
static void num(JsonObject const& o, wchar_t const* key, double value) {
    o.Insert(key, JsonValue::CreateNumberValue(value));
}
static string field(JsonObject const& o, wchar_t const* key) { return to_string(o.GetNamedString(key)); }
static uint64_t integer(JsonObject const& o, wchar_t const* key, uint64_t min, uint64_t max) {
    double value = o.GetNamedNumber(key);
    if (!std::isfinite(value) || value < min || value > max || std::floor(value) != value)
        throw std::runtime_error("Invalid integer field.");
    return uint64_t(value);
}
static uint64_t decimal(string const& value) {
    if (value.empty() || value.find_first_not_of("0123456789") != string::npos)
        throw std::runtime_error("Invalid window identity.");
    return std::stoull(value);
}
static void emit(JsonObject const& event) {
    static std::mutex output;
    std::lock_guard lock(output);
    std::cout << to_string(event.Stringify()) << std::endl;
}
static void respond(string const& id, bool ok, JsonObject const& payload) {
    auto event = object();
    str(event, L"id", id);
    event.Insert(L"ok", JsonValue::CreateBooleanValue(ok));
    event.Insert(ok ? L"result" : L"error", payload);
    emit(event);
}
static void reply(string const& id, JsonObject const& result = object()) { respond(id, true, result); }
static void reply(string const& id, string const& code, string const& message) {
    auto error = object();
    str(error, L"code", code);
    str(error, L"message", message);
    respond(id, false, error);
}
struct Failure : std::runtime_error {
    string code;
    Failure(string category, string text) : std::runtime_error(text), code(std::move(category)) {}
};

struct Target {
    HWND hwnd;
    DWORD pid;
    uint64_t creation;

    bool matches() const {
        DWORD owner{};
        if (!GetWindowThreadProcessId(hwnd, &owner) || owner != pid) return false;
        winrt::handle process{OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid)};
        FILETIME start{}, exit{}, kernel{}, user{};
        if (!process || !GetProcessTimes(process.get(), &start, &exit, &kernel, &user)) return false;
        return ((uint64_t(start.dwHighDateTime) << 32) | start.dwLowDateTime) == creation;
    }
};

// Menus can have their own top-level HWND and remain alive while hidden. A captioned
// window or explicit taskbar window can be an independent workspace even with an owner.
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
        wchar_t name[256]{};
        if (!GetClassNameW(window, name, 256)) return nullptr;
        std::wstring_view type(name);
        bool menu = type == L"#32768" || type == L"ComboLBox" || type == L"tooltips_class32"
            || type == L"Microsoft.UI.Content.PopupWindowSiteBridge";
        auto owner = GetWindow(window, GW_OWNER);
        if (!menu && !(owner && (style & WS_POPUP) && (extended & (WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW)))) return window;
        window = owner;
    }
    return nullptr;
}
struct Request {
    string id, cast, tx;
    // The command supplies only hwnd; the capture thread resolves the owning process before capturing.
    Target target;
    double fps;
    uint32_t settle, timeout;
};
struct Viewport {
    string request;
    uint64_t version;
    uint32_t width, height;
    bool visible;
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
// Records the window's owning process instance; Target::matches() later detects closure or a reused handle.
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
    FILETIME start{}, exit{}, kernel{}, user{};
    if (!GetProcessTimes(process.get(), &start, &exit, &kernel, &user))
        throw Failure("native-error", "Could not read the start time of the selected window's process.");
    return {{hwnd, pid, (uint64_t(start.dwHighDateTime) << 32) | start.dwLowDateTime}, applicationName(process.get())};
}

static void control(dsh_frame_forwarding_client* client, Viewport const& viewport, bool applied) {
    auto msg = object();
    str(msg, L"type", applied ? "viewport-applied" : "viewport-rejected");
    str(msg, L"requestId", viewport.request);
    num(msg, L"version", double(viewport.version));
    if (!applied) str(msg, L"error", "Superseded viewport.");
    if (!dsh_frame_forwarding_send(client, to_string(msg.Stringify()).c_str()))
        throw Failure("channel-closed", "Frame-forwarding channel closed.");
}

struct Job {
    std::atomic_bool cancel{}, done{};
    std::thread thread;
    ~Job() { cancel = true; if (thread.joinable()) thread.join(); }
};

static void captureLoop(Request const& req, string const& application, Job& job, bool& started) {
    if (!req.target.matches()) throw Failure("window-not-found", "The selected window is unavailable.");
    if (!capture::GraphicsCaptureSession::IsSupported())
        throw Failure("native-error", "Windows Graphics Capture is unavailable.");
    auto item = captureItem(req.target.hwnd);
    auto closed = std::make_shared<std::atomic_bool>(false);
    auto revoked = item.Closed(winrt::auto_revoke, [closed](auto&&, auto&&) { *closed = true; });
    if (!req.target.matches()) throw Failure("window-not-found", "The selected window is unavailable.");
    auto source = item.Size();
    if (source.Width <= 0 || source.Height <= 0) throw Failure("window-not-found", "The selected window has no capture area.");
    dsh_frame_forwarding_connect_options options{};
    options.timeout_ms = req.timeout;
    options.cancellation_context = &job;
    options.cancelled = [](void* ptr) { return static_cast<Job*>(ptr)->cancel.load() ? 1 : 0; };
    char detail[DSH_FRAME_FORWARDING_TEXT_CAPACITY]{};
    std::unique_ptr<dsh_frame_forwarding_client, decltype(&dsh_frame_forwarding_close)> connection(
        dsh_frame_forwarding_connect_with_options(req.tx.c_str(), &options, detail, sizeof(detail)), dsh_frame_forwarding_close);
    auto client = connection.get();
    if (!client) throw Failure(job.cancel ? "cancelled" : (string(detail).rfind("channel-busy", 0) == 0 ? "busy" : "native-error"),
        "Could not connect the frame-forwarding producer.");
    Graphics graphics(static_cast<ID3D11Device*>(dsh_frame_forwarding_device(client)));
    source = item.Size();
    if (source.Width <= 0 || source.Height <= 0 || *closed || !req.target.matches()) throw Failure("window-not-found", "The selected window closed.");
    auto window = object();
    str(window, L"appName", application);
    str(window, L"title", windowTitle(req.target.hwnd));
    num(window, L"width", source.Width);
    num(window, L"height", source.Height);
    reply(req.id, window);
    started = true;
    std::optional<Viewport> pending, current;
    Clock::time_point resizeDeadline{}, nextFrame{}, nextTargetCheck{};
    auto reported = source;
    uint32_t outputWidth = 0, outputHeight = 0;
    uint64_t revision = 0;
    capture::Direct3D11CaptureFrame last{nullptr};
    bool dirty = false;
    auto interval = std::chrono::duration_cast<Clock::duration>(std::chrono::duration<double>(1 / req.fps));
    while (!job.cancel && !*closed) {
        dsh_frame_forwarding_event event{};
        auto now = Clock::now();
        // WGC can stop delivering frames without raising Closed when an HWND is destroyed.
        if (now >= nextTargetCheck) {
            if (!req.target.matches()) throw Failure("window-closed", "The selected window closed.");
            nextTargetCheck = now + Ms(250);
        }
        auto wake = nextTargetCheck;
        if (current && current->visible) wake = std::min(wake, nextFrame);
        auto delay = std::max<int64_t>(0, std::chrono::ceil<Ms>(wake - now).count());
        int kind = dsh_frame_forwarding_poll(client, uint32_t(delay), &event);
        if (kind < 0) throw Failure("channel-closed", "Frame-forwarding channel closed.");
        now = Clock::now();
        if (kind == 1) {
            auto msg = JsonObject::Parse(to_hstring(event.text));
            if (field(msg, L"type") != "viewport") throw std::runtime_error("Invalid frame-forwarding viewport.");
            auto v = msg.GetNamedObject(L"viewport");
            auto visible = v.GetNamedBoolean(L"visible");
            Viewport updated{field(msg, L"requestId"), integer(v, L"version", 1, 9007199254740991ULL),
                uint32_t(integer(v, L"width", visible, UINT32_MAX)), uint32_t(integer(v, L"height", visible, UINT32_MAX)), visible};
            if (pending) control(client, *pending, false);
            pending = updated;
            resizeDeadline = now + Ms(req.settle);
        }
        // A visible resize is acknowledged at a frame tick so the new generation can be drawn immediately.
        if (pending && (!pending->visible || !current || !current->visible || now >= nextFrame)) {
            if (!pending->visible) {
                last = nullptr;
                graphics.stop();
                if (!dsh_frame_forwarding_trim(client)) throw Failure("channel-closed", "Frame-forwarding channel closed.");
            } else if (!current || !current->visible) {
                source = item.Size();
                if (source.Width <= 0 || source.Height <= 0) throw Failure("window-closed", "The selected window closed.");
                graphics.start(item, source);
                outputWidth = pending->width;
                outputHeight = pending->height;
            }
            current = std::move(pending);
            pending.reset();
            control(client, *current, true);
            dirty = true;
        }
        if (!current || !current->visible || now < nextFrame) continue;
        nextFrame = now + interval;
        if (now >= resizeDeadline && (outputWidth != current->width || outputHeight != current->height)) {
            outputWidth = current->width;
            outputHeight = current->height;
            dirty = true;
        }
        if (auto frame = graphics.frame()) {
            auto size = frame.ContentSize();
            if (size.Width < 1 || size.Height < 1) continue;
            if (size.Width != source.Width || size.Height != source.Height) {
                last = nullptr;
                frame = nullptr;
                graphics.resizePool(size);
                source = size;
            } else {
                last = std::move(frame);
                dirty = true;
            }
        }
        if (reported.Width != source.Width || reported.Height != source.Height) {
            auto resized = object();
            str(resized, L"event", "resized");
            str(resized, L"cast", req.cast);
            num(resized, L"width", source.Width);
            num(resized, L"height", source.Height);
            emit(resized);
            reported = source;
        }
        if (dirty && (last || graphics.hasFrame())) {
            double scale = std::min({1., double(outputWidth) / source.Width, double(outputHeight) / source.Height});
            SizeInt32 out{std::max(1, int(source.Width * scale)), std::max(1, int(source.Height * scale))};
            if (auto surface = dsh_frame_forwarding_acquire(client, out.Width, out.Height)) {
                graphics.render(last, source, out, surface, req.timeout);
                last = nullptr;
                dirty = false;
                if (++revision > 9007199254740991ULL) throw std::runtime_error("Frame identifier limit exceeded.");
                auto metadata = object();
                str(metadata, L"requestId", "stream");
                num(metadata, L"generation", double(current->version));
                num(metadata, L"revision", double(revision));
                if (!dsh_frame_forwarding_submit_latest(client, surface, revision, to_string(metadata.Stringify()).c_str()))
                    throw Failure("channel-closed", "Frame-forwarding channel closed.");
            }
        }
    }
    last = nullptr;
    if (*closed) throw Failure("window-closed", "The selected window closed.");
    graphics.stop();
}

static void run(Request req, Job& job) {
    winrt::init_apartment(winrt::apartment_type::multi_threaded);
    bool started = false;
    string reason = "stopped", message;
    auto fail = [&](string code, string text) {
        message = std::move(text);
        if (started) reason = code == "channel-closed" || code == "window-closed" ? code : "error";
        else reply(req.id, code, message);
    };
    try {
        auto owner = windowOwner(req.target.hwnd);
        req.target = owner.target;
        captureLoop(req, owner.application, job, started);
    }
    catch (Failure const& e) { fail(e.code, e.what()); }
    catch (winrt::hresult_error const& e) {
        if (!req.target.matches()) fail(started ? "window-closed" : "window-not-found", "The selected window closed.");
        else fail(e.code() == E_ACCESSDENIED ? "permission-denied" : "native-error", to_string(e.message()));
    }
    catch (std::exception const& e) { fail("native-error", e.what()); }
    if (started) {
        auto event = object();
        str(event, L"event", "ended");
        str(event, L"cast", req.cast);
        str(event, L"reason", reason);
        if (!message.empty()) str(event, L"message", message);
        emit(event);
    }
    job.done = true;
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
            if (id.empty()) throw std::runtime_error("Missing request identity.");
            if (op == "resolveWindow") {
                auto accessed = reinterpret_cast<HWND>(UINT_PTR(decimal(field(command, L"windowId"))));
                if (!IsWindow(accessed)) { reply(id, "window-not-found", "The selected window is unavailable."); continue; }
                auto window = presentationWindow(accessed);
                auto result = object();
                if (window) str(result, L"windowId", std::to_string(reinterpret_cast<uintptr_t>(window)));
                else result.Insert(L"windowId", JsonValue::CreateNullValue());
                reply(id, result);
                continue;
            }
            auto cast = field(command, L"cast");
            if (cast.empty()) throw std::runtime_error("Missing cast identity.");
            if (op == "stop") { jobs.erase(cast); reply(id); continue; }
            if (op != "start") throw std::runtime_error("Unknown helper operation.");
            Request req{id, cast, field(command, L"tx"), {reinterpret_cast<HWND>(UINT_PTR(decimal(field(command, L"windowId")))), 0, 0},
                command.GetNamedNumber(L"frameRate"), uint32_t(integer(command, L"resizeSettleMs", 0, UINT32_MAX)),
                uint32_t(integer(command, L"connectTimeoutMs", 1, UINT32_MAX))};
            if (req.tx.empty() || !std::isfinite(req.fps) || req.fps <= 0) throw std::runtime_error("Invalid capture configuration.");
            if (jobs.count(cast)) { reply(id, "busy", "This cast is already active."); continue; }
            auto job = std::make_unique<Job>();
            auto* owner = job.get();
            jobs.emplace(cast, std::move(job));
            owner->thread = std::thread(run, std::move(req), std::ref(*owner));
        } catch (...) { reply(id, "invalid-request", "Expected a valid app cast command."); }
    }
    for (auto& entry : jobs) entry.second->cancel = true;
}
