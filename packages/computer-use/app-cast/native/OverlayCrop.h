#pragma once
#include <stdint.h>

// Each shader reports the farthest nontransparent pixel from each edge, inclusive.
// Keep the tile size stable across small changes in the glow so the texture pool can reuse it.
typedef struct { int32_t x, y, width, height; } OverlayCrop;

static inline void overlay_span(int32_t source, int32_t output, uint32_t fromEnd, uint32_t fromStart,
                                int32_t *offset, int32_t *length) {
    int32_t low = (int32_t)((source - (int64_t)fromEnd) * output / source);
    int32_t high = (int32_t)(((int64_t)fromStart * output + source - 1) / source);
    int32_t size = (high - low + 63) / 64 * 64;
    if (size > output) size = output;
    int32_t start = (low + high - size) / 2;
    *offset = start < 0 ? 0 : start + size > output ? output - size : start;
    *length = size;
}

static inline OverlayCrop overlay_crop(int32_t sourceWidth, int32_t sourceHeight, int32_t width, int32_t height,
                                       const uint32_t *edges) {
    // One transparent pixel replaces the last visible tile.
    OverlayCrop result = {0, 0, 1, 1};
    if (edges[0] && edges[1]) {
        overlay_span(sourceWidth, width, edges[0], edges[2], &result.x, &result.width);
        overlay_span(sourceHeight, height, edges[1], edges[3], &result.y, &result.height);
    }
    return result;
}
