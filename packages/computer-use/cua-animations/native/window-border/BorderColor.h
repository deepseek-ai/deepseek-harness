// GPU-only MSL/HLSL color function. Coordinates are logical pixels; output is premultiplied sRGB RGBA.
// seconds counts from the moment the border appears. The entrance lasts 2 s; any later time is the settled border.
// Border.metal and Border.hlsl both include this file.
static inline float border_length(float x, float y) {
  return sqrt(x * x + y * y);
}

static inline float4 border_over(float4 front, float4 back) {
  return front + (1.f - front.w) * back;
}

static inline float4 border_mix(float4 a, float4 b, float u) {
  return a + (b - a) * u;
}

static inline float border_clip(float value) {
  return min(1.f, max(0.f, value));
}

// Gaussian half-plane coverage at an inward distance from a straight edge.
static inline float border_shadow(float depth, float blur) {
  float x = max(0.f, depth) * 1.41421356f / blur;
  float t = 1.f / (1.f + 0.3275911f * x);
  float polynomial =
      t * (0.254829592f +
           t * (-0.284496736f +
                t * (1.421413741f + t * (-1.453152027f + t * 1.061405429f))));
  return 0.5f * polynomial * exp(-x * x);
}

// Glow coverage: the Gaussian-blurred area outside the rounded window, as a CSS inset box-shadow draws it.
// edge holds the inward distances to the two nearer window edges, depth the one to the rounded outline.
// Up to r = 1.5 blur the result is the coverage outside a square corner plus the area that rounding removes
// from the window, blurred as a Gaussian of equal area, centroid and variances: .03416 r^2 is that area over
// 2 pi, .4467 r twice its centroid distance from either edge, .0145 r^2 and .0558 r^2 its variances along and
// across the corner diagonal. From there to r = 3 blur the nearer-edge distance blends into depth and the
// removed area fades out. A farther edge 3 blur or more away adds under 4e-4, so the result there is the
// half-plane coverage at depth.
static inline float border_glow(float2 edge, float depth, float r, float blur) {
  float farther = max(edge.x, edge.y);
  if (farther >= 3.f * blur)
    return border_shadow(depth, blur);
  float fit = border_clip(2.f - r / (1.5f * blur));
  float u = .25f * blur * blur + .0145f * r * r, v = .25f * blur * blur + .0558f * r * r;
  float p = edge.x + edge.y - .4467f * r, q = edge.x - edge.y;
  float cutout = .03416f * r * r * rsqrt(u * v) * exp(-.25f * (p * p / u + q * q / v));
  float nearer = depth + fit * (min(edge.x, edge.y) - depth);
  return 1.f - (1.f - border_shadow(nearer, blur)) * (1.f - border_shadow(farther, blur)) + fit * cutout;
}

static inline float4 border_light(float distance, float strength,
                                  float4 peak, float4 middle,
                                  float4 base) {
  if (distance >= 1.f)
    return float4(0, 0, 0, 0);
  if (distance < .35f)
    return strength * border_mix(peak * .6f, middle * .27f, distance / .35f);
  if (distance < .72f)
    return strength *
           border_mix(middle * .27f, base * .072f, (distance - .35f) / .37f);
  return base * (strength * .072f * (1.f - distance) / .28f);
}

// Fraction of the outline each entrance sweep has covered, 0 to .5: cubic-bezier(.28, 0, .14, 1) over 1.3 s.
// It is the same for every pixel of a frame, so the vertex stage evaluates it alongside window reciprocals.
static inline float border_progress(float seconds) {
  if (seconds >= 1.3f)
    return .5f;
  float low = 0.f, high = 1.f;
  for (int i = 0; i < 20; i++) {
    float t = .5f * (low + high);
    if (t * (.84f + t * (1.42f * t - 1.26f)) < seconds / 1.3f)
      low = t;
    else
      high = t;
  }
  float eased = .5f * (low + high);
  return .5f * eased * eased * (3.f - 2.f * eased);
}

// Frame-invariant reciprocals: (progress, 1 / (.36 * diag), 1 / (.38 * diag), 1 / (.30 * diag)).
static inline float4 border_metrics0(float w, float h, float seconds) {
  float diagonal = border_length(w, h);
  return float4(border_progress(seconds), 1.f / (.36f * diagonal),
                1.f / (.38f * diagonal), 1.f / (.30f * diagonal));
}

// Frame-invariant outline constants: (1 / (w*w + h*h), turn, quarter, outline).
static inline float4 border_metrics1(float w, float h, float r) {
  float turn = max(0.f, r - 1.5f);
  float spanX = w - 3.f - 2.f * turn, spanY = h - 3.f - 2.f * turn;
  float quarter = 1.57079633f * turn;
  return float4(1.f / (w * w + h * h), turn, quarter,
                2.f * (spanX + spanY) + 4.f * quarter);
}

// Time at which the glow front reaches an arc position: border_progress inverted at .25 + arc.
static inline float border_arrival(float arc) {
  float t = .5f - sin(asin(1.f - 2.f * border_clip(.5f + 2.f * arc)) / 3.f);
  return 1.3f * t * (.84f + t * (1.42f * t - 1.26f));
}

static inline float4 border_rim(float x, float y, float w, float h,
                                float invDiag2, float4 base, float4 mid,
                                float4 accent) {
  float u = (x * w + y * h) * invDiag2;
  if (u < .28f)
    return border_mix(accent * .72f, mid * .54f, u / .28f);
  if (u < .5f)
    return border_mix(mid * .54f, base * .432f, (u - .28f) / .22f);
  if (u < .74f)
    return border_mix(base * .432f, mid * .552f, (u - .5f) / .24f);
  return border_mix(mid * .552f, accent * .69f, (u - .74f) / .26f);
}

static inline float4 border_settled_glow(float x, float y, float w, float h,
                                         float r, float scale, float2 edge,
                                         float depth, float4 metrics0,
                                         float4 base, float4 mid,
                                         float4 accent) {
  float4 bloom =
      border_over(mid * (.6f * border_glow(edge, depth, r, 12.f)),
                  border_over(mid * (.27f * border_glow(edge, depth, r, 14.4f)),
                              base * (.6f * border_glow(edge, depth, r, 24.f))));
  float4 sheen = border_light(border_length(x - .14f * w, y - .06f * h) * metrics0.y,
                              .72f, accent, mid, base);
  sheen = border_over(border_light(border_length(x - .86f * w, y - .94f * h) * metrics0.z,
                                   .64f, accent, mid, base),
                      sheen);
  sheen = border_over(border_light(border_length(x - .90f * w, y - .18f * h) * metrics0.w,
                                   .42f, mid, mid, base),
                      sheen);
  sheen = border_over(border_light(border_length(x - .12f * w, y - .84f * h) * metrics0.w,
                                   .36f, mid, mid, base),
                      sheen);
  float mask = max(border_clip(.5f + (2.5f - depth) * scale),
                   1.f - (1.f - border_glow(edge, depth, r, 34.8f)) *
                             (1.f - .9f * border_glow(edge, depth, r, 15.66f)));
  return border_over(sheen * mask, bloom);
}

static inline float4 border_pixel(float x, float y, float w, float h,
                                  float r, float scale, float seconds,
                                  float4 metrics0, float4 metrics1,
                                  float blend_ratio) {
  // 0 = cobalt (running); 1 = cool mist gray (paused), matching the hint pill.
  float blend = border_clip(blend_ratio);
  float4 base = border_mix(float4(42, 102, 217, 255) / 255.f,
                           float4(96, 102, 112, 255) / 255.f, blend);
  float4 mid = border_mix(float4(64, 130, 237, 255) / 255.f,
                          float4(122, 128, 138, 255) / 255.f, blend);
  float4 accent = border_mix(float4(107, 169, 250, 255) / 255.f,
                             float4(166, 172, 184, 255) / 255.f, blend);
  float dx = r - min(x, w - x), dy = r - min(y, h - y);
  float depth =
      r - border_length(max(dx, 0.f), max(dy, 0.f)) - min(max(dx, dy), 0.f);
  float coverage = border_clip(.5f + depth * scale);
  if (coverage == 0.f)
    return float4(0, 0, 0, 0);
  float2 edge = float2(r - dx, r - dy);
  float strokeAlpha = border_clip(.5f + (3.f - depth) * scale);
  float4 stroke = float4(0, 0, 0, 0);
  if (strokeAlpha > 0.f)
    stroke = border_rim(x, y, w, h, metrics1.x, base, mid, accent) * strokeAlpha;
  if (seconds >= 2.f)
    return coverage *
           border_over(stroke, border_settled_glow(x, y, w, h, r, scale, edge,
                                                   depth, metrics0, base, mid, accent));
  // Entrance: the stroke draws from the side midpoints to the top and bottom centers, then the glow spreads
  // back out with a wider pulse at its front. arc measures the outline from the nearer center, 0 to .25.
  float progress = metrics0.x;
  float turn = metrics1.y, quarter = metrics1.z, outline = metrics1.w;
  float cx = abs(x - .5f * w), cy = abs(y - .5f * h);
  float strokeMask = smoothstep(0.f, .05f, seconds);
  if (progress < .25f && strokeAlpha > 0.f) {
    float spanX = w - 3.f - 2.f * turn, spanY = h - 3.f - 2.f * turn;
    float along = cx;
    if (cx > .5f * spanX && cy > .5f * spanY)
      along = .5f * spanX + turn * atan2(cx - .5f * spanX, cy - .5f * spanY);
    else if (min(x, w - x) + 1e-4f < min(y, h - y))
      along = .5f * spanX + quarter + max(0.f, .5f * spanY - cy);
    float arc = min(.25f, along / outline);
    strokeMask *= smoothstep(-6.f, 6.f, (progress - .25f + arc) * outline + 7.f);
  }
  float spread = max(0.f, progress - .25f);
  if (spread <= 0.f)
    return coverage * (stroke * strokeMask);
  // Inside the window arc steps across each corner diagonal, where the nearer edge changes. The glow front
  // measures the outline with the top or bottom edge blended into the side around that diagonal instead.
  float front = min(.25f, (cx + (quarter + edge.x + edge.y - 3.f - 2.f * turn) *
                                    smoothstep(-.5f, .5f, (edge.y - edge.x) / (edge.x + edge.y))) / outline);
  float glowMask = smoothstep(-28.f, 28.f, (spread - front) * outline + 40.f);
  glowMask += (1.f - glowMask) * smoothstep(.242f, .25f, spread);
  // The pulse front starts at spread == front, where glowMask is already 1, so glowMask == 0 implies pulse == 0.
  if (glowMask <= 0.f)
    return coverage * (stroke * strokeMask);
  float4 glow = border_settled_glow(x, y, w, h, r, scale, edge, depth, metrics0, base, mid, accent);
  float age = (seconds - border_arrival(front)) / .7f;
  float pulse = smoothstep(0.f, .16f, age) * (1.f - smoothstep(.28f, 1.f, age));
  float4 body = glow * glowMask;
  if (pulse > 0.f) {
    float4 surge =
        border_over(accent * (.26f * border_glow(edge, depth, r, 18.f)),
                    border_over(mid * (.42f * border_glow(edge, depth, r, 34.f)),
                                base * (.56f * border_glow(edge, depth, r, 54.f))));
    body = border_over(body, surge * (.96f * pulse));
  }
  return coverage * border_over(stroke * strokeMask, body);
}
