// One capture: connects the frame-forwarding producer and draws the window until it is stopped or its source ends.
#pragma once
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <thread>
#include "Graphics.h"
#include "Protocol.h"
#include "Window.h"

using Clock = std::chrono::steady_clock;
using Ms = std::chrono::milliseconds;

struct Request {
    string id, cast, tx;
    // The command supplies only hwnd; the capture thread resolves the owning process before capturing.
    Target target;
    double fps;
    uint32_t settle, timeout;
    DWORD overlayPid{};
};
struct Viewport {
    string request;
    uint64_t version;
    uint32_t width, height;
    bool visible;
};

static void control(dsh_frame_forwarding_client* client, Viewport const& viewport, bool applied) {
    auto msg = object();
    str(msg, L"type", applied ? "viewport-applied" : "viewport-rejected");
    str(msg, L"requestId", viewport.request);
    num(msg, L"version", double(viewport.version));
    if (!applied) str(msg, L"error", "Superseded viewport.");
    if (!dsh_frame_forwarding_send(client, to_string(msg.Stringify()).c_str()))
        throw Failure(FailureCode::channelClosed, "Frame-forwarding channel closed.");
}

struct Job {
    std::atomic_bool cancel{}, done{};
    std::thread thread;
    ~Job() { cancel = true; if (thread.joinable()) thread.join(); }
};

static void captureLoop(Request const& req, Job& job, bool& started) {
    if (!req.target.matches()) throw Failure(FailureCode::windowNotFound, "The selected window is unavailable.");
    if (!capture::GraphicsCaptureSession::IsSupported())
        throw Failure(FailureCode::nativeError, "Windows Graphics Capture is unavailable.");
    auto item = captureItem(req.target.hwnd);
    auto closed = std::make_shared<std::atomic_bool>(false);
    auto revoked = item.Closed(winrt::auto_revoke, [closed](auto&&, auto&&) { *closed = true; });
    if (!req.target.matches()) throw Failure(FailureCode::windowNotFound, "The selected window is unavailable.");
    auto source = item.Size();
    if (source.Width <= 0 || source.Height <= 0) throw Failure(FailureCode::windowNotFound, "The selected window has no capture area.");
    dsh_frame_forwarding_connect_options options{};
    options.timeout_ms = req.timeout;
    options.cancellation_context = &job;
    options.cancelled = [](void* ptr) { return static_cast<Job*>(ptr)->cancel.load() ? 1 : 0; };
    char detail[DSH_FRAME_FORWARDING_TEXT_CAPACITY]{};
    std::unique_ptr<dsh_frame_forwarding_client, decltype(&dsh_frame_forwarding_close)> connection(
        dsh_frame_forwarding_connect_with_options(req.tx.c_str(), &options, detail, sizeof(detail)), dsh_frame_forwarding_close);
    auto client = connection.get();
    if (!client) throw Failure(job.cancel ? FailureCode::cancelled : (string(detail).rfind("channel-busy", 0) == 0 ? FailureCode::busy : FailureCode::nativeError),
        "Could not connect the frame-forwarding producer.");
    Graphics graphics(static_cast<ID3D11Device*>(dsh_frame_forwarding_device(client)));
    source = item.Size();
    if (source.Width <= 0 || source.Height <= 0 || *closed || !req.target.matches()) throw Failure(FailureCode::windowNotFound, "The selected window closed.");
    auto window = object();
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
            if (!req.target.matches()) throw Failure(FailureCode::windowClosed, "The selected window closed.");
            nextTargetCheck = now + Ms(250);
        }
        auto wake = nextTargetCheck;
        if (current && current->visible) wake = std::min(wake, nextFrame);
        auto delay = std::max<int64_t>(0, std::chrono::ceil<Ms>(wake - now).count());
        int kind = dsh_frame_forwarding_poll(client, uint32_t(delay), &event);
        if (kind < 0) throw Failure(FailureCode::channelClosed, "Frame-forwarding channel closed.");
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
                if (!dsh_frame_forwarding_trim(client)) throw Failure(FailureCode::channelClosed, "Frame-forwarding channel closed.");
            } else if (!current || !current->visible) {
                source = item.Size();
                if (source.Width <= 0 || source.Height <= 0) throw Failure(FailureCode::windowClosed, "The selected window closed.");
                graphics.start(item, source, interval, !req.overlayPid);
                outputWidth = pending->width;
                outputHeight = pending->height;
            }
            current = std::move(pending);
            pending.reset();
            control(client, *current, true);
            dirty = true;
        }
        if (!current || !current->visible || now < nextFrame) continue;
        // Frame ticks fall on multiples of the interval on the system-wide steady clock, so every capture of one rate
        // submits at the same instants and the receiver composites their frames together.
        nextFrame = Clock::time_point(interval * (now.time_since_epoch() / interval + 1));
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
        // The newest frame stays checked out of the pool until the next one replaces it, so a viewport change redraws it.
        if (dirty && last) {
            double scale = std::min({1., double(outputWidth) / source.Width, double(outputHeight) / source.Height});
            SizeInt32 out{std::max(1, int(source.Width * scale)), std::max(1, int(source.Height * scale))};
            auto resource = graphics.sample(last, source);
            auto tile = req.overlayPid ? graphics.crop(resource.get(), source, out) : OverlayCrop{0, 0, out.Width, out.Height};
            if (auto surface = dsh_frame_forwarding_acquire(client, tile.width, tile.height)) {
                graphics.render(resource.get(), out, tile, surface, req.timeout);
                dirty = false;
                if (++revision > 9007199254740991ULL) throw std::runtime_error("Frame identifier limit exceeded.");
                auto metadata = object();
                str(metadata, L"requestId", "stream");
                num(metadata, L"generation", double(current->version));
                num(metadata, L"revision", double(revision));
                if (req.overlayPid) {
                    JsonArray crop;
                    for (auto value : {tile.x, tile.y, out.Width, out.Height})
                        crop.Append(JsonValue::CreateNumberValue(value));
                    metadata.Insert(L"crop", crop);
                }
                if (!dsh_frame_forwarding_submit_latest(client, surface, revision, to_string(metadata.Stringify()).c_str()))
                    throw Failure(FailureCode::channelClosed, "Frame-forwarding channel closed.");
            }
        }
    }
    last = nullptr;
    if (*closed) throw Failure(FailureCode::windowClosed, "The selected window closed.");
    graphics.stop();
}

static void run(Request req, Job& job) {
    winrt::init_apartment(winrt::apartment_type::multi_threaded);
    bool started = false;
    string reason = "stopped", message;
    auto fail = [&](FailureCode code, string text) {
        message = std::move(text);
        if (started) reason = code == FailureCode::channelClosed || code == FailureCode::windowClosed ? wireName(code) : "error";
        else reply(req.id, code, message);
    };
    try {
        req.target = windowTarget(req.target.hwnd);
        if (req.overlayPid && req.target.pid != req.overlayPid)
            throw Failure(FailureCode::windowNotFound, "The provider no longer owns the overlay window.");
        captureLoop(req, job, started);
    }
    catch (Failure const& e) { fail(e.code, e.what()); }
    catch (winrt::hresult_error const& e) {
        if (!req.target.matches()) fail(started ? FailureCode::windowClosed : FailureCode::windowNotFound, "The selected window closed.");
        else fail(e.code() == E_ACCESSDENIED ? FailureCode::permissionDenied : FailureCode::nativeError, to_string(e.message()));
    }
    catch (std::exception const& e) { fail(FailureCode::nativeError, e.what()); }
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
