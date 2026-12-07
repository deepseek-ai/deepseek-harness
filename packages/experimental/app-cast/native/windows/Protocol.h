// Line-delimited JSON commands, replies and events exchanged with the Host over stdin and stdout.
#pragma once
#include <cmath>
#include <cstdint>
#include <iostream>
#include <mutex>
#include <stdexcept>
#include <string>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Data.Json.h>

using namespace winrt::Windows::Data::Json;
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
