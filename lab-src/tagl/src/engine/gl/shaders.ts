/**
 * GLSL ES 3.00. Ein Programm für alle Ebenen: Quelle (vormultipliziert) → Effekte → Mischung mit dem Hintergrund.
 * Formeln identisch zu model/color.ts (gradePixel / vignetteFactor / compositePixel).
 *
 * Linear-Light ist eine zweite Übersetzung desselben Shaders mit `LINEAR` (siehe `linear`). Ohne `LINEAR` bleibt der
 * Shader der bisherige, Projekte in sRGB sehen deshalb auf jedem Gerät gleich aus wie vorher.
 */
const CURVE = `
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }`;

export const VERT = `#version 300 es
in vec2 aPos;   // Pixelkoordinaten im Projektbild (y nach unten)
in vec2 aUv;
uniform vec2 uRes;
out vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = vec4(aPos.x / uRes.x * 2.0 - 1.0, 1.0 - aPos.y / uRes.y * 2.0, 0.0, 1.0);
}`;

export const FRAG = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D uSrc;      // Ebene, vormultipliziert
uniform sampler2D uBack;     // Kopie des bisherigen Bildes (nur für Modi ≠ normal)
uniform sampler3D uLut;
uniform vec2 uRes;
uniform vec2 uSrcPx;         // Ebenengrösse in Ausgabe-Pixeln (für Unschärfe/Schärfen)
uniform float uOpacity;
uniform int uBlend;
uniform float uExposure, uContrast, uSaturation, uTemperature, uTint;
uniform float uLutMix;       // 0 = keine LUT
uniform float uLutSize;
uniform float uBlurPx, uSharpen, uVignette;
uniform int uFull;   // 1 = Vollbild-Quelle aus einem Framebuffer (Einstellungsebene, Gruppe): Y gespiegelt, keine Kantenabdeckung
uniform int uForce;  // 1 = immer Mischung mit dem Hintergrund (Einstellungsebene)

vec4 fetchSrc(vec2 uv) { return texture(uSrc, uFull == 1 ? vec2(uv.x, 1.0 - uv.y) : uv); }

vec3 unpremul(vec4 c) { return c.a > 0.0 ? c.rgb / c.a : vec3(0.0); }

#ifdef LINEAR
uniform int uGrade;  // 0 = keine Farbkorrektur, der Umweg über die Kurve entfällt
uniform int uExact;  // 1 = Quelle liegt Punkt auf Punkt
${CURVE}
#endif

vec3 grade(vec3 c) {
  c *= exp2(uExposure);
#ifdef LINEAR
  c = toSrgb(c);  // ab hier sind kodierte Werte gemeint (Weissabgleich, Kontrast, Sättigung, LUT)
#endif
  c.r *= 1.0 + 0.25 * uTemperature + 0.075 * uTint;
  c.b *= 1.0 - 0.25 * uTemperature + 0.075 * uTint;
  c.g *= 1.0 - 0.15 * uTint;
  c = (c - 0.5) * (1.0 + uContrast) + 0.5;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = l + (c - l) * (1.0 + uSaturation);
  c = clamp(c, 0.0, 1.0);
  if (uLutMix > 0.0) {
    vec3 uvw = (c * (uLutSize - 1.0) + 0.5) / uLutSize;
    c = mix(c, texture(uLut, uvw).rgb, uLutMix);
  }
#ifdef LINEAR
  c = toLinear(c);
#endif
  return c;
}

vec3 blendFn(int m, vec3 cb, vec3 cs) {
  if (m == 1) return cb * cs;
  if (m == 2) return cb + cs - cb * cs;
  if (m == 3) return mix(1.0 - 2.0 * (1.0 - cb) * (1.0 - cs), 2.0 * cb * cs, step(cb, vec3(0.5)));
  if (m == 4) return min(cb, cs);
  if (m == 5) return max(cb, cs);
  if (m == 6) return min(vec3(1.0), cb + cs);
  if (m == 7) return abs(cb - cs);
  return cs;
}

void main() {
  vec2 px = vUv * uSrcPx;
  float edge = min(min(px.x, uSrcPx.x - px.x), min(px.y, uSrcPx.y - px.y));
  float cover = uFull == 1 ? 1.0 : clamp(edge + 0.5, 0.0, 1.0);
#ifdef LINEAR
  if (uExact == 1) cover = step(0.0, edge);  // gerundet fehlte am Bildrand ein Tausendstel, und das Licht darunter schiene durch
#endif
  if (cover <= 0.0) discard;
#ifdef LINEAR
  // Punkt auf Punkt wird direkt gelesen: Beim Filtern bliebe vom hellen Nachbarn ein Hauch Licht übrig, im Schatten sieht man ihn
  vec4 s = uFull == 1 ? texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0)
    : uExact == 1 ? texelFetch(uSrc, clamp(ivec2(floor(px)), ivec2(0), textureSize(uSrc, 0) - 1), 0)
    : fetchSrc(vUv);
#else
  vec4 s = fetchSrc(vUv);
#endif
  if (uBlurPx > 0.01) {
    // Vogel-Scheibe, 24 Taps, Radius in Ausgabe-Pixeln
    vec4 acc = s;
    for (int i = 0; i < 24; i++) {
      float fi = float(i) + 0.5;
      float r = sqrt(fi / 24.0) * uBlurPx;
      float a = fi * 2.399963;
      acc += fetchSrc(vUv + vec2(cos(a), sin(a)) * r / uSrcPx);
    }
    s = acc / 25.0;
  }
  if (uSharpen > 0.001) {
    vec2 o = 1.0 / uSrcPx;
    vec4 n = (fetchSrc(vUv + vec2(o.x, 0.0)) + fetchSrc(vUv - vec2(o.x, 0.0)) + fetchSrc(vUv + vec2(0.0, o.y)) + fetchSrc(vUv - vec2(0.0, o.y))) * 0.25;
    s = max(s + (s - n) * (uSharpen * 2.0), 0.0);
    s.a = min(s.a, 1.0);
    s.rgb = min(s.rgb, vec3(s.a));
  }
  float a = s.a;
  vec3 cs = unpremul(s);
#ifdef LINEAR
  if (uGrade == 1)
#endif
  cs = grade(cs);
  if (uVignette > 0.0) {
    float d = length((vUv - 0.5) * 2.0) / 1.41421356;
    float t = clamp((d - 0.4) / 0.6, 0.0, 1.0);
    cs *= 1.0 - uVignette * (t * t * (3.0 - 2.0 * t));
  }
  a *= uOpacity * cover;
  if (uBlend == 0 && uForce == 0) {
    outColor = vec4(cs * a, a);   // Hardware-Blending (ONE, ONE_MINUS_SRC_ALPHA)
    return;
  }
#ifdef LINEAR
  vec4 b = texelFetch(uBack, ivec2(gl_FragCoord.xy), 0);
#else
  vec4 b = texture(uBack, gl_FragCoord.xy / uRes);
#endif
  float ba = b.a;
  vec3 cb = unpremul(b);
  float ao = a + ba - a * ba;
  vec3 B = blendFn(uBlend, cb, cs);
  if (uForce == 1 && min(ba, s.a) < 0.999) {
    // Einstellungsebene über Halbtransparentem (in einer Gruppe): Sie tauscht das Bild darunter aus. Als zweite Schicht darüber würde
    // sie es deckender machen
    outColor = mix(b, vec4(B, 1.0) * s.a, uOpacity);
    return;
  }
  // vormultipliziertes Ergebnis: (1-ba)·a·cs + a·ba·B + (1-a)·ba·cb
  vec3 pm = (1.0 - ba) * a * cs + a * ba * B + (1.0 - a) * ba * cb;
  outColor = vec4(pm, ao);
}`;

/** Linear-Light-Fassung von FRAG */
export const linear = (src: string) => src.replace('#version 300 es', '#version 300 es\n#define LINEAR');

/** Dreieck über das ganze Ziel, ohne Vertexdaten; das Ergebnis liest seine Stelle aus gl_FragCoord */
export const VERT_FULL = `#version 300 es
void main() {
  gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2.0 - 1.0, 0.0, 1.0);
}`;

/** Hochgeladenes Bild (sRGB-kodiert, vormultipliziert) → Lichtmenge, vormultipliziert */
export const FRAG_LINEARIZE = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform ivec2 uSize;  // Grösse des Ziels; ein SVG ohne eigene Grösse kommt in einer anderen
out vec4 outColor;
${CURVE}
void main() {
  vec4 s = textureSize(uSrc, 0) == uSize ? texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0) : texture(uSrc, gl_FragCoord.xy / vec2(uSize));
  outColor = vec4(s.a > 0.0 ? toLinear(s.rgb / s.a) * s.a : vec3(0.0), s.a);
}`;

/**
 * GPU-Übergang: abgehende und kommende Seite liegen als ganze Bilder vor (vormultipliziert, im Farbraum der Puffer). Der Verlauf steckt
 * in den Uniforms (model/transitions.ts, `transitionLook`).
 */
export const TRANSITION_TAPS = 16;
export const FRAG_TRANSITION = `#version 300 es
precision highp float;
uniform sampler2D uFrom;
uniform sampler2D uTo;
uniform vec2 uRes;
uniform float uMix;
uniform float uWipe;   // 0 = kein Wischen, sonst Seite der Kante, auf der das kommende Bild liegt (-1 links, 1 rechts)
uniform vec2 uZoom;    // Vergrösserung um die Bildmitte: abgehend, kommend
uniform vec2 uStreak;  // Bewegungsunschärfe des Zooms: Länge der Strahlen als Anteil des Abstands zur Mitte
uniform float uBlurPx; // Radius der Unschärfescheibe
out vec4 outColor;

const float N = ${TRANSITION_TAPS}.0;

/** Mipmap-Stufe, bei der Abtaststellen in diesem Abstand (Bildpunkte) lückenlos aneinanderliegen */
float lod(float gap) { return max(0.0, log2(max(gap, 1.0))); }

vec4 side(sampler2D s, float zoom, float streak) {
  if (uBlurPx < 0.01 && zoom == 1.0) return texelFetch(s, ivec2(gl_FragCoord.xy), 0);
  vec2 mid = 0.5 * uRes;
  vec2 d = (gl_FragCoord.xy - mid) / zoom;
  vec4 acc = vec4(0.0);
  if (uBlurPx > 0.01) {
    float l = lod(uBlurPx * sqrt(3.14159 / N));
    for (float i = 0.5; i < N; i++) {
      float a = i * 2.399963;
      acc += textureLod(s, (mid + d + vec2(cos(a), sin(a)) * sqrt(i / N) * uBlurPx) / uRes, l);
    }
    return acc / N;
  }
  float len = length(d) * streak;
  float n = clamp(ceil(len / 5.0), 1.0, N);  // in der Bildmitte sind die Strahlen kurz
  float l = lod(len / n);
  for (float i = 0.5; i < n; i++) acc += textureLod(s, (mid + d * (1.0 + streak * (i / n - 0.5))) / uRes, l);
  return acc / n;
}

void main() {
  float m = uMix;
  if (uWipe != 0.0) {
    float x = uWipe < 0.0 ? gl_FragCoord.x : uRes.x - gl_FragCoord.x;
    m = clamp(uMix * uRes.x - x + 0.5, 0.0, 1.0);  // Kante auf einen Bildpunkt geglättet
  }
  // Meist ist an einer Stelle nur eine der beiden Seiten zu sehen
  if (m <= 0.0) outColor = side(uFrom, uZoom.x, uStreak.x);
  else if (m >= 1.0) outColor = side(uTo, uZoom.y, uStreak.y);
  else outColor = mix(side(uFrom, uZoom.x, uStreak.x), side(uTo, uZoom.y, uStreak.y), m);
}`;

/** Bild einer verschachtelten Sequenz mit Linear-Light → sRGB-kodiert für eine äussere ohne. Beides vormultipliziert, durchsichtig bleibt durchsichtig */
export const FRAG_ENCODE_ALPHA = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
out vec4 outColor;
${CURVE}
void main() {
  vec4 s = texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0);
  outColor = vec4(s.a > 0.0 ? toSrgb(clamp(s.rgb / s.a, 0.0, 1.0)) * s.a : vec3(0.0), s.a);
}`;

/** Fertiges Bild (Lichtmenge) → Canvas (sRGB) */
export const FRAG_ENCODE = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
out vec4 outColor;
${CURVE}
void main() {
  outColor = vec4(toSrgb(clamp(texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0).rgb, 0.0, 1.0)), 1.0);
}`;
