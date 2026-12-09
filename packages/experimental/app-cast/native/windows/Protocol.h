// Line-delimited JSON commands, replies and events exchanged with the Host over stdin and stdout.
#pragma once
#include <charconv>
#include <cmath>
#include <cstdint>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <string>
#include <system_error>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Data.Json.h>

using namespace winrt::Windows::Data::Json;
using std::string;
using winrt::to_hstring;
using winrt::to_string;

/** Failure categories of the control protocol, sent as the code of a rejected request or the reason of an ended capture. */
enum class FailureCode { cancelled, busy, invalidRequest, permissionDenied, windowNotFound, nativeError, windowClosed, channelClosed };
/** The Host's name for a failure category. */
static constexpr char const* wireName(FailureCode code) {
    switch (code) {
    case FailureCode::cancelled: return "cancelled";
    case FailureCode::busy: return "busy";
    case FailureCode::invalidRequest: return "invalid-request";
    case FailureCode::permissionDenied: return "permission-denied";
    case FailureCode::windowNotFound: return "window-not-found";
    case FailureCode::nativeError: return "native-error";
    case FailureCode::windowClosed: return "window-closed";
    case FailureCode::channelClosed: return "channel-closed";
    }
    return "native-error";
}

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
        throw std::invalid_argument("Invalid integer field.");
    return uint64_t(value);
}
// Window identifiers travel as decimal strings: an HWND is 64-bit and does not fit a JSON number.
static uint64_t windowId(string const& value) {
    uint64_t id{};
    auto [end, error] = std::from_chars(value.data(), value.data() + value.size(), id);
    if (error != std::errc{} || end != value.data() + value.size()) throw std::invalid_argument("Invalid windowId.");
    return id;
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
static void reply(string const& id, FailureCode code, string const& message) {
    auto error = object();
    str(error, L"code", wireName(code));
    str(error, L"message", message);
    respond(id, false, error);
}
struct Failure : std::runtime_error {
    FailureCode code;
    Failure(FailureCode category, string text) : std::runtime_error(text), code(category) {}
};
