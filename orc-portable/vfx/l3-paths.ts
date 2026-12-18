/**
 * OpenRollClient (ORC) — VFX Layer 3: Pure Path & Trajectory Math (Zero-GC In-Place)
 *
 * Strict Layer 3 boundary:
 *  - Depends ONLY on Layer 1 (`l1-envelopes.ts`), `contracts.ts`, and Three.js Curve/Vector3 math.
 *  - Pure `t -> { position, tangent, normal, binormal, arc }` ONLY.
 *  - ZERO width, ZERO camera, ZERO meshes, ZERO shaders, ZERO L2/L4/L5 imports.
 *  - Provides zero-allocation in-place flat Float32Array evaluators (`write*SamplesInPlace`,
 *    `applyBoltJitterInPlace`, `evaluateArcBezierPointInPlace`) backed by module-scope scratch
 *    vectors so hot-path 20Hz lightning strobes & targeting drags allocate ZERO heap objects.
 */

import * as THREE from 'three';
import { RngNoise } from '@openrollclient/rng';
import type { IPathSamplePoint, IPathSamples, IVector3 } from '../contracts';
import {
  clamp01,
  pinnedEnvelope,
  quantise,
} from './l1-envelopes';

/** Fixed upper bound for pre-allocated dynamic ribbon geometries (64 segments = 65 sample points). */
export const MAX_RIBBON_SAMPLES = 64;

// ---------------------------------------------------------------------------
// Module-Scope Scratch Math Instances (Zero Per-Frame Heap Allocations)
// ---------------------------------------------------------------------------

const _vTan = new THREE.Vector3();
const _vPrevTan = new THREE.Vector3();
const _vNorm = new THREE.Vector3();
const _vBin = new THREE.Vector3();
const _vAxis = new THREE.Vector3();
const _vUpY = new THREE.Vector3(0, 1, 0);
const _vUpX = new THREE.Vector3(1, 0, 0);
const _vTmpA = new THREE.Vector3();
const _vTmpB = new THREE.Vector3();
const _qRot = new THREE.Quaternion();
const _boltNoise = new RngNoise(1337);

function lerpNum(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Computes orthonormal parallel-transport Frenet frames directly into caller Float32Arrays
 * from pre-filled position samples (`sampleCount` points in `pos`).
 * Zero heap allocations.
 */
export function computeParallelTransportFramesInPlace(
  pos: Float32Array,
  sampleCount: number,
  outTan: Float32Array,
  outNorm: Float32Array,
  outBin: Float32Array,
): void {
  const n = Math.max(2, sampleCount);

  // 1. Compute normalized central-difference tangents
  for (let i = 0; i < n; i++) {
    const iPrev = i === 0 ? 0 : i - 1;
    const iNext = i === n - 1 ? n - 1 : i + 1;
    const dx = pos[iNext * 3] - pos[iPrev * 3];
    const dy = pos[iNext * 3 + 1] - pos[iPrev * 3 + 1];
    const dz = pos[iNext * 3 + 2] - pos[iPrev * 3 + 2];
    const len = Math.hypot(dx, dy, dz);
    if (len > 1e-6) {
      outTan[i * 3] = dx / len;
      outTan[i * 3 + 1] = dy / len;
      outTan[i * 3 + 2] = dz / len;
    } else {
      outTan[i * 3] = 0;
      outTan[i * 3 + 1] = 0;
      outTan[i * 3 + 2] = -1;
    }
  }

  // 2. Seed initial normal/binormal cleanly without gimbal flip
  _vTan.set(outTan[0], outTan[1], outTan[2]);
  const refUp = Math.abs(_vTan.y) > 0.92 ? _vUpX : _vUpY;
  _vBin.crossVectors(_vTan, refUp);
  if (_vBin.lengthSq() < 1e-8) {
    _vBin.set(1, 0, 0);
  } else {
    _vBin.normalize();
  }
  _vNorm.crossVectors(_vBin, _vTan).normalize();

  outNorm[0] = _vNorm.x;
  outNorm[1] = _vNorm.y;
  outNorm[2] = _vNorm.z;
  outBin[0] = _vBin.x;
  outBin[1] = _vBin.y;
  outBin[2] = _vBin.z;

  // 3. Parallel-transport normal & binormal along the curve (zero twist flips)
  for (let i = 1; i < n; i++) {
    _vPrevTan.set(outTan[(i - 1) * 3], outTan[(i - 1) * 3 + 1], outTan[(i - 1) * 3 + 2]);
    _vTan.set(outTan[i * 3], outTan[i * 3 + 1], outTan[i * 3 + 2]);

    _vAxis.crossVectors(_vPrevTan, _vTan);
    const axisLen = _vAxis.length();
    if (axisLen > 1e-5) {
      _vAxis.divideScalar(axisLen);
      const dot = Math.max(-1, Math.min(1, _vPrevTan.dot(_vTan)));
      const angle = Math.acos(dot);
      _qRot.setFromAxisAngle(_vAxis, angle);
      _vNorm.applyQuaternion(_qRot);
    }
    // Re-orthogonalize against current tangent to prevent numerical drift
    const proj = _vNorm.dot(_vTan);
    _vNorm.addScaledVector(_vTan, -proj);
    if (_vNorm.lengthSq() > 1e-8) {
      _vNorm.normalize();
    }
    _vBin.crossVectors(_vTan, _vNorm).normalize();

    outNorm[i * 3] = _vNorm.x;
    outNorm[i * 3 + 1] = _vNorm.y;
    outNorm[i * 3 + 2] = _vNorm.z;
    outBin[i * 3] = _vBin.x;
    outBin[i * 3 + 1] = _vBin.y;
    outBin[i * 3 + 2] = _vBin.z;
  }
}

/**
 * Zero-allocation cubic Bezier point evaluator (exact match to `createArcBezierCurve`).
 * Writes result directly into caller-provided `out`.
 */
export function evaluateArcBezierPointInPlace(
  start: IVector3,
  end: IVector3,
  arcLift: number,
  lateralSwing: number,
  t: number,
  out: IVector3,
): void {
  const u = clamp01(t);
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const len = Math.hypot(dx, dz) || 1;
  const perpX = -dz / len;
  const perpZ = dx / len;

  const p0x = start.x;
  const p0y = start.y;
  const p0z = start.z;

  const p1x = lerpNum(start.x, end.x, 0.28) + perpX * lateralSwing;
  const p1y = Math.max(start.y, end.y) + arcLift;
  const p1z = lerpNum(start.z, end.z, 0.28) + perpZ * lateralSwing;

  const p2x = lerpNum(start.x, end.x, 0.74) + perpX * lateralSwing * 0.55;
  const p2y = Math.max(start.y, end.y) + arcLift * 0.85;
  const p2z = lerpNum(start.z, end.z, 0.74) + perpZ * lateralSwing * 0.55;

  const p3x = end.x;
  const p3y = end.y;
  const p3z = end.z;

  const inv = 1 - u;
  const b0 = inv * inv * inv;
  const b1 = 3 * inv * inv * u;
  const b2 = 3 * inv * u * u;
  const b3 = u * u * u;

  out.x = b0 * p0x + b1 * p1x + b2 * p2x + b3 * p3x;
  out.y = b0 * p0y + b1 * p1y + b2 * p2y + b3 * p3y;
  out.z = b0 * p0z + b1 * p1z + b2 * p2z + b3 * p3z;
}

/**
 * Zero-allocation in-place Arc Bezier ribbon sampler.
 * Returns `sampleCount` (`clampedSegments + 1`, <= `MAX_RIBBON_SAMPLES + 1`).
 */
export function writeArcSamplesInPlace(
  start: IVector3,
  end: IVector3,
  arcLift: number,
  lateralSwing: number,
  segments: number,
  outPos: Float32Array,
  outTan: Float32Array,
  outNorm: Float32Array,
  outBin: Float32Array,
  outAlong: Float32Array,
): number {
  const segs = Math.max(4, Math.min(MAX_RIBBON_SAMPLES, Math.floor(segments)));
  const count = segs + 1;

  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const len = Math.hypot(dx, dz) || 1;
  const perpX = -dz / len;
  const perpZ = dx / len;

  const p0x = start.x;
  const p0y = start.y;
  const p0z = start.z;
  const p1x = lerpNum(start.x, end.x, 0.28) + perpX * lateralSwing;
  const p1y = Math.max(start.y, end.y) + arcLift;
  const p1z = lerpNum(start.z, end.z, 0.28) + perpZ * lateralSwing;
  const p2x = lerpNum(start.x, end.x, 0.74) + perpX * lateralSwing * 0.55;
  const p2y = Math.max(start.y, end.y) + arcLift * 0.85;
  const p2z = lerpNum(start.z, end.z, 0.74) + perpZ * lateralSwing * 0.55;
  const p3x = end.x;
  const p3y = end.y;
  const p3z = end.z;

  for (let i = 0; i < count; i++) {
    const u = i / segs;
    const inv = 1 - u;
    const b0 = inv * inv * inv;
    const b1 = 3 * inv * inv * u;
    const b2 = 3 * inv * u * u;
    const b3 = u * u * u;
    outPos[i * 3] = b0 * p0x + b1 * p1x + b2 * p2x + b3 * p3x;
    outPos[i * 3 + 1] = b0 * p0y + b1 * p1y + b2 * p2y + b3 * p3y;
    outPos[i * 3 + 2] = b0 * p0z + b1 * p1z + b2 * p2z + b3 * p3z;
    outAlong[i] = u;
  }

  computeParallelTransportFramesInPlace(outPos, count, outTan, outNorm, outBin);
  return count;
}

/**
 * Zero-allocation in-place straight line sampler.
 */
export function writeLineSamplesInPlace(
  start: IVector3,
  end: IVector3,
  segments: number,
  outPos: Float32Array,
  outTan: Float32Array,
  outNorm: Float32Array,
  outBin: Float32Array,
  outAlong: Float32Array,
): number {
  const segs = Math.max(4, Math.min(MAX_RIBBON_SAMPLES, Math.floor(segments)));
  const count = segs + 1;
  for (let i = 0; i < count; i++) {
    const u = i / segs;
    outPos[i * 3] = lerpNum(start.x, end.x, u);
    outPos[i * 3 + 1] = lerpNum(start.y, end.y, u);
    outPos[i * 3 + 2] = lerpNum(start.z, end.z, u);
    outAlong[i] = u;
  }
  computeParallelTransportFramesInPlace(outPos, count, outTan, outNorm, outBin);
  return count;
}

/**
 * Zero-allocation in-place catenary tether sampler.
 */
export function writeCatenarySamplesInPlace(
  a: IVector3,
  b: IVector3,
  sag: number,
  segments: number,
  outPos: Float32Array,
  outTan: Float32Array,
  outNorm: Float32Array,
  outBin: Float32Array,
  outAlong: Float32Array,
): number {
  const segs = Math.max(4, Math.min(MAX_RIBBON_SAMPLES, Math.floor(segments)));
  const count = segs + 1;
  const k = 2.0;
  const coshMax = Math.cosh(k * 0.5);
  const invDenom = 1 / Math.max(0.0001, coshMax - 1.0);

  for (let i = 0; i < count; i++) {
    const u = i / segs;
    const sagWeight = u <= 0 || u >= 1 ? 0 : (coshMax - Math.cosh(k * (u - 0.5))) * invDenom;
    outPos[i * 3] = lerpNum(a.x, b.x, u);
    outPos[i * 3 + 1] = lerpNum(a.y, b.y, u) - sag * sagWeight;
    outPos[i * 3 + 2] = lerpNum(a.z, b.z, u);
    outAlong[i] = u;
  }
  computeParallelTransportFramesInPlace(outPos, count, outTan, outNorm, outBin);
  return count;
}

/**
 * Zero-allocation in-place ascending helix sampler.
 */
export function writeHelixSamplesInPlace(
  center: IVector3,
  radius: number,
  height: number,
  turns: number,
  phaseOffset: number,
  segments: number,
  outPos: Float32Array,
  outTan: Float32Array,
  outNorm: Float32Array,
  outBin: Float32Array,
  outAlong: Float32Array,
): number {
  const segs = Math.max(8, Math.min(MAX_RIBBON_SAMPLES, Math.floor(segments)));
  const count = segs + 1;
  for (let i = 0; i < count; i++) {
    const s = i / segs;
    const ang = phaseOffset + s * Math.PI * 2 * turns;
    const r = radius * (1.0 - s * 0.22);
    outPos[i * 3] = center.x + Math.cos(ang) * r;
    outPos[i * 3 + 1] = center.y + 0.08 + s * height;
    outPos[i * 3 + 2] = center.z + Math.sin(ang) * r;
    outAlong[i] = s;
  }
  computeParallelTransportFramesInPlace(outPos, count, outTan, outNorm, outBin);
  return count;
}

/**
 * Zero-allocation in-place 20Hz quantized N/B-plane lightning displacement.
 * Strictly pinned via L1 `pinnedEnvelope(s)` so endpoints NEVER detach.
 */
export function applyBoltJitterInPlace(
  basePos: Float32Array,
  baseNorm: Float32Array,
  baseBin: Float32Array,
  along: Float32Array,
  sampleCount: number,
  jitterAmp: number,
  elapsedMs: number,
  hz = 20,
  seed = 7919,
  outPos: Float32Array,
): void {
  const count = Math.max(2, sampleCount);
  if (jitterAmp <= 0.0001) {
    for (let i = 0; i < count * 3; i++) {
      outPos[i] = basePos[i];
    }
    return;
  }

  const safeHz = Math.max(1, hz);
  const strobeTick = Math.floor(Math.max(0, elapsedMs) * 0.001 * safeHz);
  const tickSeed = (seed | 0) + Math.imul(strobeTick, 7919);
  _boltNoise.setSeed(tickSeed);

  for (let i = 0; i < count; i++) {
    const env = pinnedEnvelope(along[i]);
    const rawN = _boltNoise.value2(i * 1.37, 0.25) * 2 - 1;
    const rawB = _boltNoise.value2(i * 1.37, 2.75) * 2 - 1;
    const qN = quantise(rawN, 5) * jitterAmp * 0.72 * env;
    const qB = quantise(rawB, 5) * jitterAmp * env;
    const i3 = i * 3;

    outPos[i3] = basePos[i3] + baseNorm[i3] * qN + baseBin[i3] * qB;
    outPos[i3 + 1] = basePos[i3 + 1] + baseNorm[i3 + 1] * qN + baseBin[i3 + 1] * qB;
    outPos[i3 + 2] = basePos[i3 + 2] + baseNorm[i3 + 2] * qN + baseBin[i3 + 2] * qB;
  }
}

// ---------------------------------------------------------------------------
// High-Level Curve & Sample Helpers (Backward-Compatible API)
// ---------------------------------------------------------------------------

/**
 * Builds an elevated 3D CubicBezierCurve3 with perpendicular lateral swing.
 * Shared authority for card arcs, spell bolts, and targeting arrows.
 */
export function createArcBezierCurve(
  start: IVector3,
  end: IVector3,
  arcLift: number,
  lateralSwing: number,
): THREE.CubicBezierCurve3 {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const len = Math.hypot(dx, dz) || 1;
  const perpX = -dz / len;
  const perpZ = dx / len;

  const p0 = new THREE.Vector3(start.x, start.y, start.z);
  const p3 = new THREE.Vector3(end.x, end.y, end.z);

  const p1 = new THREE.Vector3(
    lerpNum(start.x, end.x, 0.28) + perpX * lateralSwing,
    Math.max(start.y, end.y) + arcLift,
    lerpNum(start.z, end.z, 0.28) + perpZ * lateralSwing,
  );
  const p2 = new THREE.Vector3(
    lerpNum(start.x, end.x, 0.74) + perpX * lateralSwing * 0.55,
    Math.max(start.y, end.y) + arcLift * 0.85,
    lerpNum(start.z, end.z, 0.74) + perpZ * lateralSwing * 0.55,
  );

  return new THREE.CubicBezierCurve3(p0, p1, p2, p3);
}

/**
 * Builds a straight 3D LineCurve3 between two world-space anchors.
 */
export function createLinePathCurve(start: IVector3, end: IVector3): THREE.LineCurve3 {
  return new THREE.LineCurve3(
    new THREE.Vector3(start.x, start.y, start.z),
    new THREE.Vector3(end.x, end.y, end.z),
  );
}

/**
 * Unified arc-length curve sampler built on `curve.getSpacedPoints` + `computeFrenetFrames`
 * (parallel transport with zero twist flips).
 */
export function samplePath(
  curve: THREE.Curve<THREE.Vector3>,
  segments: number,
): IPathSamples {
  const safeSegments = Math.max(4, Math.min(MAX_RIBBON_SAMPLES, Math.floor(segments)));
  const spaced = curve.getSpacedPoints(safeSegments);
  const frenet = curve.computeFrenetFrames(safeSegments, false);

  const points: IVector3[] = [];
  const tangents: IVector3[] = [];
  const normals: IVector3[] = [];
  const binormals: IVector3[] = [];
  const along: number[] = [];
  const samples: IPathSamplePoint[] = [];

  for (let i = 0; i <= safeSegments; i++) {
    const pt = spaced[i];
    const t = frenet.tangents[i];
    const n = frenet.normals[i];
    const b = frenet.binormals[i];
    const arc = i / safeSegments;

    const position: IVector3 = { x: pt.x, y: pt.y, z: pt.z };
    const tangent: IVector3 = { x: t.x, y: t.y, z: t.z };
    const normal: IVector3 = { x: n.x, y: n.y, z: n.z };
    const binormal: IVector3 = { x: b.x, y: b.y, z: b.z };

    points.push(position);
    tangents.push(tangent);
    normals.push(normal);
    binormals.push(binormal);
    along.push(arc);
    samples.push({ position, tangent, normal, binormal, arc });
  }

  return { points, tangents, normals, binormals, along, samples };
}

/**
 * Evaluates a single pure `t -> { position, tangent, normal, binormal, arc }` sample on a curve.
 * Uses module-scope scratch vectors to minimize GC churn.
 */
export function evaluatePathPoint(
  curve: THREE.Curve<THREE.Vector3>,
  t: number,
): IPathSamplePoint {
  const arc = clamp01(t);
  curve.getPointAt(arc, _vTmpA);
  curve.getTangentAt(arc, _vTmpB).normalize();
  const upRef = Math.abs(_vTmpB.y) > 0.92 ? _vUpX : _vUpY;
  _vBin.crossVectors(_vTmpB, upRef).normalize();
  _vNorm.crossVectors(_vBin, _vTmpB).normalize();

  return {
    position: { x: _vTmpA.x, y: _vTmpA.y, z: _vTmpA.z },
    tangent: { x: _vTmpB.x, y: _vTmpB.y, z: _vTmpB.z },
    normal: { x: _vNorm.x, y: _vNorm.y, z: _vNorm.z },
    binormal: { x: _vBin.x, y: _vBin.y, z: _vBin.z },
    arc,
  };
}

/**
 * Pure catenary curve evaluator for tethers, chains, and hanging arcane leashes.
 * Exact anchor match at t === 0 (a) and t === 1 (b); sag peaks at t === 0.5.
 */
export function catenaryPoint(
  a: IVector3,
  b: IVector3,
  sag: number,
  t: number,
): IVector3 {
  const u = clamp01(t);
  if (u <= 0) return { x: a.x, y: a.y, z: a.z };
  if (u >= 1) return { x: b.x, y: b.y, z: b.z };

  const k = 2.0;
  const coshMax = Math.cosh(k * 0.5);
  const sagWeight = (coshMax - Math.cosh(k * (u - 0.5))) / Math.max(0.0001, coshMax - 1.0);

  return {
    x: lerpNum(a.x, b.x, u),
    y: lerpNum(a.y, b.y, u) - sag * sagWeight,
    z: lerpNum(a.z, b.z, u),
  };
}

/**
 * Builds parallel-transport `IPathSamples` from a catenary tether between `a` and `b`.
 */
export function sampleCatenaryPath(
  a: IVector3,
  b: IVector3,
  sag: number,
  segments = 28,
): IPathSamples {
  const safeSegments = Math.max(4, Math.min(MAX_RIBBON_SAMPLES, Math.floor(segments)));
  const controlPts: THREE.Vector3[] = [];
  for (let i = 0; i <= safeSegments; i++) {
    const pt = catenaryPoint(a, b, sag, i / safeSegments);
    controlPts.push(new THREE.Vector3(pt.x, pt.y, pt.z));
  }
  const spline = new THREE.CatmullRomCurve3(controlPts, false, 'centripetal');
  return samplePath(spline, safeSegments);
}

/**
 * Builds parallel-transport `IPathSamples` for an ascending spiral helix around `center`.
 * Used by Buff Spiral and Radiant Resurrection Pillar recipes.
 */
export function sampleHelixPath(
  center: IVector3,
  radius: number,
  height: number,
  turns: number,
  phaseOffset: number,
  segments = 36,
): IPathSamples {
  const safeSegments = Math.max(8, Math.min(MAX_RIBBON_SAMPLES, Math.floor(segments)));
  const controlPts: THREE.Vector3[] = [];
  for (let i = 0; i <= safeSegments; i++) {
    const s = i / safeSegments;
    const ang = phaseOffset + s * Math.PI * 2 * turns;
    const r = radius * (1.0 - s * 0.22);
    controlPts.push(
      new THREE.Vector3(
        center.x + Math.cos(ang) * r,
        center.y + 0.08 + s * height,
        center.z + Math.sin(ang) * r,
      ),
    );
  }
  const spline = new THREE.CatmullRomCurve3(controlPts, false, 'centripetal');
  return samplePath(spline, safeSegments);
}

/**
 * Applies deterministic quantized N/B-plane perpendicular lightning kinks to any `IPathSamples`.
 * Strictly pinned via L1 `pinnedEnvelope(arc)` so endpoints (arc=0, arc=1) NEVER detach.
 */
export function applyBoltJitterToSamples(
  base: IPathSamples,
  jitterAmp: number,
  elapsedMs: number,
  hz = 20,
  seed = 7919,
): IPathSamples {
  if (jitterAmp <= 0.0001) return base;

  const safeHz = Math.max(1, hz);
  const strobeTick = Math.floor(Math.max(0, elapsedMs) * 0.001 * safeHz);
  const tickSeed = (seed | 0) + Math.imul(strobeTick, 7919);
  _boltNoise.setSeed(tickSeed);

  const points: IVector3[] = [];
  const samples: IPathSamplePoint[] = [];

  for (let i = 0; i < base.samples.length; i++) {
    const s = base.samples[i];
    const env = pinnedEnvelope(s.arc);
    const rawN = _boltNoise.value2(i * 1.37, 0.25) * 2 - 1;
    const rawB = _boltNoise.value2(i * 1.37, 2.75) * 2 - 1;
    const qN = quantise(rawN, 5) * jitterAmp * 0.72 * env;
    const qB = quantise(rawB, 5) * jitterAmp * env;

    const pos: IVector3 = {
      x: s.position.x + s.normal.x * qN + s.binormal.x * qB,
      y: s.position.y + s.normal.y * qN + s.binormal.y * qB,
      z: s.position.z + s.normal.z * qN + s.binormal.z * qB,
    };
    points.push(pos);
    samples.push({
      position: pos,
      tangent: s.tangent,
      normal: s.normal,
      binormal: s.binormal,
      arc: s.arc,
    });
  }

  return {
    points,
    tangents: base.tangents,
    normals: base.normals,
    binormals: base.binormals,
    along: base.along,
    samples,
  };
}
