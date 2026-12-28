#include "BorderColor.h"

cbuffer BorderParameters : register(b0) {
    uint2 tile;      // tile origin in device pixels
    uint2 atlas;     // 2D placement origin inside the composition surface
    float4 window;   // logical width, height, corner radius and scale
    float seconds;     // time since the border appeared
    float blend_ratio; // 0 = cobalt (running), 1 = cool mist gray (paused)
};

struct BorderVertex {
    float4 position : SV_Position;
    nointerpolation float4 metrics0 : METRICS0;
    nointerpolation float4 metrics1 : METRICS1;
};

BorderVertex borderVertex(uint id : SV_VertexID) {
    BorderVertex result;
    result.position = float4(id == 1 ? 3.f : -1.f, id == 2 ? 3.f : -1.f, 0.f, 1.f);
    result.metrics0 = border_metrics0(window.x, window.y, seconds);
    result.metrics1 = border_metrics1(window.x, window.y, window.z);
    return result;
}

float4 borderFragment(BorderVertex input) : SV_Target {
    uint2 local = uint2(input.position.xy) - atlas;
    float2 sampleAt = (float2(tile + local) + 0.5f) / window.w;
    return round(255.f * saturate(border_pixel(sampleAt.x, sampleAt.y, window.x, window.y, window.z, window.w,
                                               seconds, input.metrics0, input.metrics1, blend_ratio))) / 255.f;
}
