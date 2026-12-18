/**
 * OpenRollClient (ORC) — Motion Curves & 3D Spatial Bezier Helpers
 *
 * Strictly pure TypeScript: ZERO Three.js, ZERO React, ZERO DOM imports.
 * All easing, keyframe curve, spring, and shake math delegates directly to
 * published `@openrollclient/tweens` and `@openrollclient/rng` — zero
 * hand-rolled duplicates.
 *
 * Keeps only the thin 3D arc-length parameterized Cubic Bezier spatial helper
 * (`sampleCubicBezier3D`, `buildBezierArcLengthLut`, `arcLengthToT`,
 * `deriveAerodynamicBank`) driven by scalar 0..1 progress from `TweenEngine`.
 */

import { hasFlag } from '@openrollclient/flags/core';
import { RngNoise, rngStream } from '@openrollclient/rng';
import {
  ETweenEase,
  ETweenTimeDomain,
  ETweenValueChannelFlags,
  TWEEN_CONTEXT_DEFAULTS,
  TWEEN_CURVE_LINEAR,
  TWEEN_CURVE_SHAKE_ENVELOPE,
  TWEEN_DRIVE_SPRING_DEFAULTS,
  TWEEN_RANGE_UNIT,
  TWEEN_SEQUENCE_OPTIONS_DEFAULTS,
  TWEEN_STEP_DEFAULTS,
  TWEEN_VALUE_ZERO,
  TweenEngine,
  curveAt,
  easeAt,
  keysAt,
  type ITweenCurve,
  type ITweenCurveKey,
  type ITweenValue,
} from '@openrollclient/tweens';
import {
  EEasingPreset,
  type IAerodynamicBankResult,
  type IBezierSample3D,
  type IKeyframePoint,
  type IShakeOffset,
  type IVector3,
} from '../contracts';

export { ETweenEase, curveAt, easeAt, keysAt };

export const BEZIER_LUT_SEGMENTS = 32;

// Module-level scratch LUT to avoid per-frame GC churn on hot paths
const SCRATCH_LUT = new Float64Array(BEZIER_LUT_SEGMENTS + 1);

export function clamp(x: number, min: number, max: number): number {
  return x < min ? min : x > max ? max : x;
}

export function clamp01(x: number): number {
  return x <= 0 ? 0 : x >= 1 ? 1 : x;
}

export function lerpScalar(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

// ---------------------------------------------------------------------------
// 1. Thin 3D Arc-Length Parameterized Cubic Bezier + Aerodynamic Banking
// ---------------------------------------------------------------------------

/** Evaluates a 3D Cubic Bezier position `P(t)` at raw parameter `t` in `[0, 1]`. */
export function evaluateCubicBezierPoint3D(
  p0: IVector3,
  p1: IVector3,
  p2: IVector3,
  p3: IVector3,
  t: number,
): IVector3 {
  const u = clamp01(t);
  const inv = 1 - u;
  const b0 = inv * inv * inv;
  const b1 = 3 * inv * inv * u;
  const b2 = 3 * inv * u * u;
  const b3 = u * u * u;
  return {
    x: b0 * p0.x + b1 * p1.x + b2 * p2.x + b3 * p3.x,
    y: b0 * p0.y + b1 * p1.y + b2 * p2.y + b3 * p3.y,
    z: b0 * p0.z + b1 * p1.z + b2 * p2.z + b3 * p3.z,
  };
}

/** Evaluates the unit tangent vector `T(t)` of a 3D Cubic Bezier at raw parameter `t`. */
export function evaluateCubicBezierTangent3D(
  p0: IVector3,
  p1: IVector3,
  p2: IVector3,
  p3: IVector3,
  t: number,
): IVector3 {
  const u = clamp01(t);
  const inv = 1 - u;
  const d0 = 3 * inv * inv;
  const d1 = 6 * inv * u;
  const d2 = 3 * u * u;

  let dx = d0 * (p1.x - p0.x) + d1 * (p2.x - p1.x) + d2 * (p3.x - p2.x);
  let dy = d0 * (p1.y - p0.y) + d1 * (p2.y - p1.y) + d2 * (p3.y - p2.y);
  let dz = d0 * (p1.z - p0.z) + d1 * (p2.z - p1.z) + d2 * (p3.z - p2.z);

  let len = Math.hypot(dx, dy, dz);
  if (len < 1e-6) {
    dx = p3.x - p0.x;
    dy = p3.y - p0.y;
    dz = p3.z - p0.z;
    len = Math.hypot(dx, dy, dz);
  }
  if (len < 1e-6) {
    return { x: 0, y: 0, z: -1 };
  }
  return { x: dx / len, y: dy / len, z: dz / len };
}

/**
 * Builds a 32-segment cumulative arc-length lookup table for a 3D Cubic Bezier.
 * Pass an optional pre-allocated `Float64Array(segments + 1)` for zero allocations.
 */
export function buildBezierArcLengthLut(
  p0: IVector3,
  p1: IVector3,
  p2: IVector3,
  p3: IVector3,
  outLut?: Float64Array,
): Float64Array {
  const lut = outLut ?? new Float64Array(BEZIER_LUT_SEGMENTS + 1);
  const segs = lut.length - 1;
  lut[0] = 0;

  let prevX = p0.x;
  let prevY = p0.y;
  let prevZ = p0.z;
  let acc = 0;

  for (let i = 1; i <= segs; i++) {
    const u = i / segs;
    const inv = 1 - u;
    const b0 = inv * inv * inv;
    const b1 = 3 * inv * inv * u;
    const b2 = 3 * inv * u * u;
    const b3 = u * u * u;
    const x = b0 * p0.x + b1 * p1.x + b2 * p2.x + b3 * p3.x;
    const y = b0 * p0.y + b1 * p1.y + b2 * p2.y + b3 * p3.y;
    const z = b0 * p0.z + b1 * p1.z + b2 * p2.z + b3 * p3.z;
    acc += Math.hypot(x - prevX, y - prevY, z - prevZ);
    lut[i] = acc;
    prevX = x;
    prevY = y;
    prevZ = z;
  }

  return lut;
}

/**
 * Maps normalized arc-length distance `u` in `[0, 1]` to raw Bezier parameter `t`
 * using binary search + linear interpolation on the 32-segment arc-length LUT.
 */
export function arcLengthToT(u: number, lut: ArrayLike<number>): number {
  const clamped = clamp01(u);
  if (clamped <= 0) return 0;
  if (clamped >= 1) return 1;

  const segs = lut.length - 1;
  const totalLen = lut[segs];
  if (totalLen <= 1e-7) return clamped;

  const targetDist = clamped * totalLen;
  let lo = 0;
  let hi = segs;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (lut[mid] <= targetDist) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const d0 = lut[lo];
  const d1 = lut[hi];
  const span = d1 - d0;
  const frac = span > 1e-9 ? (targetDist - d0) / span : 0;
  return (lo + frac) / segs;
}

/**
 * Evaluates a 3D Cubic Bezier parameterized strictly by real spatial arc length `u` in `[0, 1]`.
 * Uses a 32-segment LUT so card velocity never bunches near curved handles, and returns
 * `tangent` and `prevTangent` for direct aerodynamic banking derivation.
 */
export function sampleCubicBezier3D(
  p0: IVector3,
  p1: IVector3,
  p2: IVector3,
  p3: IVector3,
  u: number,
): IBezierSample3D {
  const arcU = clamp01(u);
  const lut = buildBezierArcLengthLut(p0, p1, p2, p3, SCRATCH_LUT);
  const totalLength = lut[BEZIER_LUT_SEGMENTS];
  const t = arcLengthToT(arcU, lut);

  const position = evaluateCubicBezierPoint3D(p0, p1, p2, p3, t);
  const tangent = evaluateCubicBezierTangent3D(p0, p1, p2, p3, t);
  const prevU = clamp01(arcU - 0.04);
  const prevT = arcLengthToT(prevU, lut);
  const prevTangent =
    arcU > 0.005
      ? evaluateCubicBezierTangent3D(p0, p1, p2, p3, prevT)
      : { x: tangent.x, y: tangent.y, z: tangent.z };

  return {
    position,
    tangent,
    prevTangent,
    t,
    arcLength01: arcU,
    totalLength,
  };
}

/**
 * Derives aerodynamic pitch & roll banking directly from curve tangent and curvature:
 *  - `pitch = clamp(dot(tangent, forward) * pitchGain, -maxPitch, +maxPitch)`
 *  - `roll  = clamp(cross(prevTangent, tangent).y * rollGain, -maxRoll, +maxRoll)`
 */
export function deriveAerodynamicBank(
  prevTangent: IVector3,
  tangent: IVector3,
  forward: IVector3,
  pitchGain = 0.24,
  rollGain = 1.65,
  maxPitch = 0.31416,
  maxRoll = 0.31416,
): IAerodynamicBankResult {
  const dotForward = tangent.x * forward.x + tangent.y * forward.y + tangent.z * forward.z;
  const crossY = prevTangent.z * tangent.x - prevTangent.x * tangent.z;
  return {
    pitch: clamp(dotForward * pitchGain, -maxPitch, maxPitch),
    roll: clamp(crossY * rollGain, -maxRoll, maxRoll),
  };
}

// ---------------------------------------------------------------------------
// 2. Easing & Keyframe Curves — Direct `@openrollclient/tweens` Delegators
// ---------------------------------------------------------------------------

/** Maps workbench `EEasingPreset` to canonical `@openrollclient/tweens` `ETweenEase`. */
export function mapEasingPresetToTweenEase(preset: EEasingPreset): ETweenEase {
  switch (preset) {
    case EEasingPreset.OutCubic:
      return ETweenEase.OutCubic;
    case EEasingPreset.InQuad:
      return ETweenEase.InQuadratic;
    case EEasingPreset.OutQuint:
      return ETweenEase.OutQuintic;
    case EEasingPreset.InExpo:
      return ETweenEase.InExponential;
    case EEasingPreset.OutBack:
      return ETweenEase.OutOverhead;
    case EEasingPreset.InOutCubic:
      return ETweenEase.InOutCubic;
    default:
      return ETweenEase.OutCubic;
  }
}

export function easeOutCubic(t: number): number {
  return easeAt(ETweenEase.OutCubic, t);
}

export function easeInQuad(t: number): number {
  return easeAt(ETweenEase.InQuadratic, t);
}

export function easeOutQuint(t: number): number {
  return easeAt(ETweenEase.OutQuintic, t);
}

export function easeInExpo(t: number): number {
  return easeAt(ETweenEase.InExponential, t);
}

export function easeOutBack(t: number, _overshoot?: number): number {
  return easeAt(ETweenEase.OutOverhead, t);
}

export function easeInOutCubic(t: number): number {
  return easeAt(ETweenEase.InOutCubic, t);
}

export function easeInCubic(t: number): number {
  return easeAt(ETweenEase.InCubic, t);
}

/** Dispatches a named ORC easing preset via `@openrollclient/tweens` `easeAt`. */
export function evaluateEasingPreset(
  preset: EEasingPreset,
  t: number,
): number {
  return easeAt(mapEasingPresetToTweenEase(preset), t);
}

/**
 * Evaluates a piecewise Cubic Hermite keyframe curve via `@openrollclient/tweens`
 * `curveAt` / `keysAt` (`ITweenCurve` with `ETweenEase.Custom`).
 */
export function evaluateKeyframeCurve(
  keyframes: readonly IKeyframePoint[],
  t: number,
): number {
  const tweenKeys: ITweenCurveKey[] = keyframes.map((k) => ({
    time: k.time01,
    value: k.value,
    inTangent: k.inTangent,
    outTangent: k.outTangent,
  }));
  const curve: ITweenCurve = {
    ...TWEEN_CURVE_LINEAR,
    ease: ETweenEase.Custom,
    keys: tweenKeys,
    remap: TWEEN_RANGE_UNIT,
  };
  return curveAt(curve, t);
}

// ---------------------------------------------------------------------------
// 3. Spring Evaluator — Backed by `@openrollclient/tweens` Spring Drive
// ---------------------------------------------------------------------------

/** Converts (stiffness, damping) into `@openrollclient/tweens` (frequency Hz, damping ratio). */
export function stiffnessDampingToTweenSpring(
  stiffness: number,
  damping: number,
): { frequency: number; damping: number } {
  const safeK = Math.max(10, stiffness);
  const omega = Math.sqrt(safeK);
  const frequency = clamp(omega / (2 * Math.PI), 0.5, 16);
  const zeta = clamp(Math.max(0.5, damping) / (2 * omega), 0.05, 1.0);
  return { frequency, damping: zeta };
}

// Lightweight stateless spring preview runner backed directly by TweenEngine's built-in Spring drive
let springScalarOutput = 0;
const springEvalEngine = new TweenEngine({
  now: () => 0,
  delta: () => 0,
  root: () => rngStream('tcg-vfx-spring-eval', 1),
  noise: () => new RngNoise(1),
});
springEvalEngine.registerScope({
  id: 'spring-eval',
  read: () => ({
    ...TWEEN_VALUE_ZERO,
    channels: ETweenValueChannelFlags.Scalar,
    scalar: springScalarOutput,
  }),
  write: (_binding, value: ITweenValue) => {
    if (hasFlag(value.channels, ETweenValueChannelFlags.Scalar)) {
      springScalarOutput = value.scalar;
    }
  },
});

let cachedSpringKey = '';
let cachedSpringHandle = '';

/**
 * Evaluates `@openrollclient/tweens`'s deterministic 1/60s-substep Spring drive
 * at normalized `t` in `[0, 1]` via `playback.seek()`.
 * Guarantees exact `0` at `t <= 0` and exact `1` at `t >= 1`.
 */
export function evaluateSpring01(
  t: number,
  stiffness = 420,
  damping = 24,
  durationSec = 0.9,
): number {
  const u = clamp01(t);
  if (u <= 0) return 0;
  if (u >= 1) return 1;

  const windowMs = Math.max(120, Math.round(durationSec * 1000));
  const { frequency, damping: zeta } = stiffnessDampingToTweenSpring(stiffness, damping);
  const key = `${frequency.toFixed(4)}|${zeta.toFixed(4)}|${windowMs}`;

  if (key !== cachedSpringKey || !cachedSpringHandle) {
    if (cachedSpringHandle) {
      springEvalEngine.kill(cachedSpringHandle);
    }
    const spec = springEvalEngine
      .create({
        ...TWEEN_SEQUENCE_OPTIONS_DEFAULTS,
        id: 'tcg.spring_eval',
        domain: ETweenTimeDomain.Driven,
        seedLabel: 'spring-eval',
      })
      .append({
        ...TWEEN_STEP_DEFAULTS,
        id: 'spring',
        binding: { scopeId: 'spring-eval', selector: 'x', property: 'v' },
        drive: {
          ...TWEEN_DRIVE_SPRING_DEFAULTS,
          durationMs: windowMs,
          from: {
            ...TWEEN_VALUE_ZERO,
            channels: ETweenValueChannelFlags.Scalar,
            scalar: 0,
          },
          to: {
            ...TWEEN_VALUE_ZERO,
            channels: ETweenValueChannelFlags.Scalar,
            scalar: 1,
          },
          spring: {
            ...TWEEN_DRIVE_SPRING_DEFAULTS.spring,
            frequency,
            damping: zeta,
          },
        },
      })
      .build();

    springScalarOutput = 0;
    cachedSpringHandle = springEvalEngine.play(spec, {
      ...TWEEN_CONTEXT_DEFAULTS,
      domain: ETweenTimeDomain.Driven,
      seedLabel: 'spring-eval',
    });
    cachedSpringKey = key;
  }

  springScalarOutput = 0;
  springEvalEngine.get(cachedSpringHandle).seek(u * windowMs);
  return springScalarOutput;
}

// ---------------------------------------------------------------------------
// 4. Deterministic Seeded Impact Shake — Backed by `@openrollclient/rng` & `curveAt`
// ---------------------------------------------------------------------------

const scratchShakeNoise = new RngNoise(1);

/**
 * Evaluates a seekable, peer-deterministic 3D impact shake driven by
 * `@openrollclient/rng`'s `RngNoise` + `@openrollclient/tweens`'s `TWEEN_CURVE_SHAKE_ENVELOPE`.
 * Returns exact `{ x: 0, y: 0, z: 0 }` at `elapsedMs <= 0` and `elapsedMs >= durationMs`.
 */
export function evaluateShake(
  elapsedMs: number,
  durationMs: number,
  frequencyHz: number,
  amplitude: number,
  seed: number,
): IShakeOffset {
  if (durationMs <= 0 || amplitude === 0 || elapsedMs <= 0 || elapsedMs >= durationMs) {
    return { x: 0, y: 0, z: 0 };
  }
  const p = clamp01(elapsedMs / durationMs);
  const envelope = curveAt(TWEEN_CURVE_SHAKE_ENVELOPE, p) * (1 - p);
  const envAmp = amplitude * envelope;

  const tSec = elapsedMs * 0.001;
  const freq = Math.max(1, frequencyHz);
  scratchShakeNoise.setSeed(seed | 0);

  // RngNoise.value1 returns [0, 1] smooth continuous value noise — map to [-1, 1]
  const nx = scratchShakeNoise.value1(tSec * freq * 1.15 + 1.3) * 2 - 1;
  const ny = scratchShakeNoise.value1(tSec * freq * 1.37 + 19.7) * 2 - 1;
  const nz = scratchShakeNoise.value1(tSec * freq * 0.93 + 43.1) * 2 - 1;

  const carrier = Math.sin(tSec * freq * Math.PI * 2);
  return {
    x: envAmp * (0.65 * carrier + 0.35 * nx),
    y: envAmp * 0.45 * ny,
    z: envAmp * 0.38 * nz,
  };
}
