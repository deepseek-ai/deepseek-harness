#include <metal_stdlib>
using namespace metal;
#include "BorderColor.h"

struct BorderVertex {
    float4 position [[position]];
    float4 metrics0 [[flat]];
    float4 metrics1 [[flat]];
};

// Each tile renders directly into its 2D viewport rectangle inside the shared GPU surface.
vertex BorderVertex borderVertex(uint id [[vertex_id]],
                                 constant float4 &window [[buffer(1)]],
                                 constant float &seconds [[buffer(3)]]) {
    return {
        float4(id == 1 ? 3.f : -1.f, id == 2 ? 3.f : -1.f, 0.f, 1.f),
        border_metrics0(window.x, window.y, seconds),
        border_metrics1(window.x, window.y, window.z)
    };
}

fragment float4 borderFragment(BorderVertex in [[stage_in]],
                               constant uint2 &tile [[buffer(0)]],
                               constant float4 &window [[buffer(1)]],
                               constant uint2 &atlas [[buffer(2)]],
                               constant float &seconds [[buffer(3)]],
                               constant float &blend_ratio [[buffer(4)]]) {
    uint2 local = uint2(in.position.xy) - atlas;
    float2 point = (float2(tile + local) + 0.5f) / window.w;
    return round(255.f * saturate(border_pixel(point.x, point.y, window.x, window.y, window.z, window.w,
                                               seconds, in.metrics0, in.metrics1, blend_ratio))) / 255.f;
}
