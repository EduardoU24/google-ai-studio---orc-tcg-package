/**
 * OpenRollClient (ORC) — VFX Layer 1: Pure Envelopes & Deterministic Noise
 *
 * Strict Layer 1 boundary:
 *  - Time shaping, deterministic PRNG, and procedural noise ONLY.
 *  - ZERO color math, ZERO geometry/Three.js, ZERO DOM/React imports.
 *  - All randomness is seed-derived so multiplayer peers resolve identical visuals.
 */

import { RngNoise, rngHash, rngStream, type IRngNoise, type IRngStream } from '@openrollclient/rng';

export function clamp01(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t;
}

export function smoothstep01(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  const t = clamp01(denom === 0 ? (x >= edge0 ? 1 : 0) : (x - edge0) / denom);
  return t * t * (3 - 2 * t);
}

/**
 * Smooth attack/decay temporal envelope over normalized age in 0..1.
 * Guarantees exact 0 at age01 <= 0 and age01 >= 1 (when attack/decay > 0).
 */
export function attackDecay(age01: number, attack: number, decay: number): number {
  const t = clamp01(age01);
  if (t <= 0 && attack > 0) return 0;
  if (t >= 1 && decay > 0) return 0;
  const a = attack <= 0 ? 1 : smoothstep01(0, Math.max(0.0001, attack), t);
  const d = decay <= 0 ? 1 : 1 - smoothstep01(1 - Math.max(0.0001, decay), 1, t);
  return clamp01(a * d);
}

/**
 * Pinned path/ribbon displacement envelope: sin(s * PI).
 * Strictly equals 0 at s <= 0 and s >= 1 so bolts/ribbons never detach from anchors.
 */
export function pinnedEnvelope(s: number): number {
  const x = clamp01(s);
  if (x <= 0 || x >= 1) return 0;
  return Math.sin(x * Math.PI);
}

/**
 * Quantizes a scalar value into crisp discrete steps (turns smooth noise into crisp lightning kinks).
 */
export function quantise(x: number, steps: number): number {
  const safeSteps = Math.max(1, Math.floor(steps));
  return Math.round(x * safeSteps) / safeSteps;
}

/** Creates a peer-deterministic named RNG stream backed by `@openrollclient/rng`. */
export function createVfxRngStream(label: string, seed: number): IRngStream {
  return rngStream(label, seed | 0);
}

/** Creates a peer-deterministic continuous value-noise sampler backed by `@openrollclient/rng`. */
export function createVfxNoise(seed: number): IRngNoise {
  return new RngNoise(seed | 0);
}

// Hoisted scratch stream & noise instances for zero-GC stateless hot-path lookups
const SCRATCH_VFX_STREAM = rngStream('tcg-vfx', 1);
const SCRATCH_VFX_NOISE = new RngNoise(1);

/**
 * Deterministic stateless hash returning a uniform float in [0, 1) from (seed, index),
 * backed directly by `@openrollclient/rng`'s `rngStream` + `rngHash`.
 */
export function hashSeed(seed: number, index: number): number {
  const derivedSeed = ((seed | 0) ^ rngHash(`${seed | 0}:${index | 0}`)) >>> 0;
  SCRATCH_VFX_STREAM.reseed(derivedSeed);
  return SCRATCH_VFX_STREAM.next();
}

/**
 * Deterministic stateful PRNG derived from an integer seed via `@openrollclient/rng`.
 */
export function seededRandom(seed: number): () => number {
  const stream = rngStream('tcg-vfx', seed | 0);
  return () => stream.next();
}

/**
 * Deterministic quantized temporal flicker/strobe in [0, 1) updated at `hz` ticks per second,
 * backed directly by `@openrollclient/rng`'s `RngNoise`.
 */
export function flicker(elapsedMs: number, hz: number, seed: number): number {
  const safeHz = Math.max(0.5, hz);
  const tick = Math.floor((Math.max(0, elapsedMs) * 0.001) * safeHz);
  SCRATCH_VFX_NOISE.setSeed(seed | 0);
  return SCRATCH_VFX_NOISE.value1(tick * 1.37 + 0.5);
}

/**
 * Maps a global recipe progress (0..1) into a stage's local [0..1] progress.
 * Returns -1 when outside [start01, end01].
 */
export function remapStageProgress(
  globalProgress: number,
  start01: number,
  end01: number,
): number {
  const p = clamp01(globalProgress);
  if (p < start01 || p > end01) return -1;
  const span = Math.max(0.0001, end01 - start01);
  return clamp01((p - start01) / span);
}

// ---------------------------------------------------------------------------
// Layer 1 Shared GLSL Chunks (Vertex & Fragment Safe — Zero Color / Geometry)
// ---------------------------------------------------------------------------

export const L1_ENVELOPES_GLSL_COMMON = /* glsl */ `
  const float ORC_PI = 3.14159265359;
  const float ORC_TAU = 6.28318530718;

  // Smooth attack/decay temporal envelope over t in 0..1
  float attackDecay(float t, float attack, float decay) {
    float a = smoothstep(0.0, max(0.001, attack), t);
    float d = 1.0 - smoothstep(1.0 - max(0.001, decay), 1.0, t);
    return clamp(a * d, 0.0, 1.0);
  }

  // Pinned path/ribbon envelope: exact 0 at s=0 and s=1, peak 1 at s=0.5
  float pinnedEnvelope(float s) {
    return sin(clamp(s, 0.0, 1.0) * ORC_PI);
  }

  // Quantize scalar into discrete steps
  float quantise(float x, float steps) {
    float s = max(1.0, steps);
    return floor(x * s + 0.5) / s;
  }

  // Compact deterministic 2D hash & value noise (zero external LUTs)
  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  vec2 hash22(vec2 p) {
    p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return fract(sin(p) * 43758.5453);
  }

  // Quantized temporal flicker in [0, 1)
  float flicker(float timeSec, float hz, float seed) {
    float tick = floor(max(0.0, timeSec) * max(0.5, hz));
    return hash21(vec2(tick * 0.137, seed * 0.719));
  }

  float valueNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm3(vec2 p) {
    float v = 0.0;
    float amp = 0.52;
    for (int i = 0; i < 3; i++) {
      v += amp * valueNoise(p);
      p = p * 2.03 + vec2(17.1, 31.7);
      amp *= 0.5;
    }
    return v;
  }

  // Pure deterministic clock resolver (prefers explicit uElapsedMs over fallback uTime)
  float resolveClockSec(float elapsedMs, float timeSec) {
    return elapsedMs > 0.0 ? (elapsedMs * 0.001) : timeSec;
  }

  // Pure TSL-isomorphic pinned quantized bolt jitter displacement (zero out/inout, zero globals)
  float boltJitter(float along, float elapsedMs, float hz, float seed, float amplitude) {
    float env = pinnedEnvelope(along);
    float bucket = floor(max(0.0, elapsedMs) * 0.001 * max(0.5, hz));
    float raw = hash21(vec2(along * 19.37 + bucket * 0.73, seed * 0.419)) * 2.0 - 1.0;
    return quantise(raw, 5.0) * env * amplitude;
  }

  // Cellular Worley / Voronoi noise returning vec2(F1, F2 - F1)
  vec2 worley2D(vec2 p) {
    vec2 n = floor(p);
    vec2 f = fract(p);
    float f1 = 8.0;
    float f2 = 8.0;
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec2 g = vec2(float(i), float(j));
        vec2 o = hash22(n + g);
        vec2 r = g + (0.15 + 0.7 * o) - f;
        float d = dot(r, r);
        if (d < f1) {
          f2 = f1;
          f1 = d;
        } else if (d < f2) {
          f2 = d;
        }
      }
    }
    return vec2(sqrt(f1), sqrt(f2) - sqrt(f1));
  }
`;
