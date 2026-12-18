/**
 * OpenRollClient (ORC) — Pure Headless Card Pose & Trajectory Math
 *
 * Zero React / DOM / UI dependencies. Deterministic, seekable (0..1),
 * interruptible, reversible, and safe to run inside Node/Bun unit tests.
 * Uses arc-length parameterized THREE.CubicBezierCurve3 + parallel-transport
 * computeFrenetFrames for 3D trajectories and spell ribbons.
 */

import * as THREE from 'three';
import { hasFlag } from '@openrollclient/flags/core';
import { rngStream } from '@openrollclient/rng';
import {
  ECardMotionKind,
  ECardPoseFlags,
  EEasingPreset,
  ERarityTier,
  type ICardDragConfig,
  type ICardDragInput,
  type ICardDragResult,
  type ICardFlightAnchors,
  type ICardFlightFrame,
  type ICardMotionProfile,
  type ICardTransform,
  type ICubicBezier3D,
  type IHandFanConfig,
  type IRetargetFlightResult,
  type ISpringParams,
  type ISpringState,
  type ITrajectoryDebugSpec,
  type IVector2,
  type IVector3,
} from '../contracts';

import {
  clamp01,
  seededRandom,
} from '../vfx/l1-envelopes';
import {
  applyBoltJitterToSamples,
  createArcBezierCurve,
  samplePath,
} from '../vfx/l3-paths';
import {
  arcLengthToT,
  BEZIER_LUT_SEGMENTS,
  buildBezierArcLengthLut,
  clamp,
  deriveAerodynamicBank,
  easeInCubic,
  easeInExpo,
  easeInOutCubic,
  easeInQuad,
  easeOutBack,
  easeOutCubic,
  easeOutQuint,
  evaluateCubicBezierPoint3D,
  evaluateCubicBezierTangent3D,
  evaluateEasingPreset,
  evaluateKeyframeCurve,
  evaluateShake,
  evaluateSpring01,
  sampleCubicBezier3D,
} from './curves';

export {
  arcLengthToT,
  BEZIER_LUT_SEGMENTS,
  buildBezierArcLengthLut,
  clamp,
  clamp01,
  createArcBezierCurve,
  deriveAerodynamicBank,
  easeInCubic,
  easeInExpo,
  easeInOutCubic,
  easeInQuad,
  easeOutBack,
  easeOutCubic,
  easeOutQuint,
  evaluateCubicBezierPoint3D,
  evaluateCubicBezierTangent3D,
  evaluateEasingPreset,
  evaluateKeyframeCurve,
  evaluateShake,
  evaluateSpring01,
  sampleCubicBezier3D,
  seededRandom,
};

// ---------------------------------------------------------------------------
// Scalar & Vector Helpers
// ---------------------------------------------------------------------------

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function lerpVec3(a: IVector3, b: IVector3, t: number): IVector3 {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t),
  };
}

export function cloneVec3(v: IVector3): IVector3 {
  return { x: v.x, y: v.y, z: v.z };
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0 || 1));
  return t * t * (3 - 2 * t);
}

/**
 * Stagger helper matching ORC motion rules: up to 24ms per step, capped at 144ms.
 */
export function computeStaggerDelayMs(index: number, stepMs = 24, capMs = 144): number {
  if (index <= 0) return 0;
  return Math.min(index * stepMs, capMs);
}

// ---------------------------------------------------------------------------
// Second-Order Damped Spring (Headless, Sub-stepped for Stability)
// ---------------------------------------------------------------------------

export function evaluateCardSpring(
  state: ISpringState,
  target: number,
  params: ISpringParams,
  dtSec: number,
): ISpringState {
  if (dtSec <= 0) {
    return { value: state.value, velocity: state.velocity };
  }

  const maxStep = 1 / 120;
  const clampedDt = Math.min(dtSec, 0.1);
  const steps = Math.max(1, Math.ceil(clampedDt / maxStep));
  const h = clampedDt / steps;
  const invMass = 1 / Math.max(0.001, params.mass);

  let value = state.value;
  let velocity = state.velocity;

  for (let i = 0; i < steps; i++) {
    const displacement = value - target;
    const force = -params.stiffness * displacement - params.damping * velocity;
    const accel = force * invMass;
    velocity += accel * h;
    value += velocity * h;
  }

  const eps = Math.max(1e-5, params.precision);
  if (Math.abs(value - target) < eps && Math.abs(velocity) < eps * 2) {
    return { value: target, velocity: 0 };
  }

  return { value, velocity };
}

// ---------------------------------------------------------------------------
// Arc-Length Parameterized 3D Bezier & Parallel-Transport Ribbon Frames
// ---------------------------------------------------------------------------

export interface IRibbonFrameSample {
  points: IVector3[];
  tangents: IVector3[];
  normals: IVector3[];
  binormals: IVector3[];
  along: number[];
}

/**
 * Computes evenly spaced arc-length points and parallel-transport (Frenet) frames
 * along a 3D CubicBezierCurve3 by delegating directly to VFX Layer 3 (`samplePath`).
 */
export function buildArcLengthRibbonFrames(
  curve: THREE.CubicBezierCurve3,
  segments: number,
): IRibbonFrameSample {
  const sampled = samplePath(curve, segments);
  return {
    points: sampled.points,
    tangents: sampled.tangents,
    normals: sampled.normals,
    binormals: sampled.binormals,
    along: sampled.along,
  };
}

// ---------------------------------------------------------------------------
// Wave 2 — 1. Face-Down <-> Face-Up Reveal Flip (Strict 90-deg Privacy Gate)
// ---------------------------------------------------------------------------

export interface IFlipPoseResult {
  liftY: number;
  /** Pitch X anticipation (-8 deg in phase 1). */
  pitchX: number;
  /** 180-deg flip angle in radians (PI = face-down, 0 = face-up). Applied cleanly so edge crosses 90 deg at midpoint. */
  flipAngleRad: number;
  /** Subtle Z-roll flair (±6 deg peaking at midpoint). */
  rollFlairZ: number;
  scale: number;
  /** Strictly false whenever flipAngleRad > PI / 2 — NEVER leaks front art before crossing 90 deg. */
  frontVisible: boolean;
  /** 0..1 diagonal sheen sweep triggered right at 90-deg crossing (~0.47 -> 0.85). */
  sheenSweep: number;
  /** 0..1 opacity crossfade (used by reducedMotion 180ms reveal). */
  opacity: number;
  poseFlags: number;
}

/**
 * Evaluates a deterministic Wave 2 3-phase Flip transition (face-down <-> face-up):
 *  - 0.00 -> 0.22: Anticipation Lift (+liftY, -8 deg pitch, scale 1.0 -> 1.08)
 *  - 0.22 -> 0.72: Cubic-in-out 180 deg flip (PI <-> 0) with ±6 deg Z-roll flair;
 *                  frontVisible flips strictly at the exact 90-deg edge crossing (PI / 2).
 *  - 0.72 -> 1.00: Settle drop with subtle damped bounce into exact target (y=0, rot=0, scale=1).
 *  - reducedMotion: skips lift/spin, performs clean opacity/sigil crossfade into exact resting pose.
 */
export function evaluateFlipPose(
  progress: number,
  startFaceDown: boolean,
  endFaceDown: boolean,
  reducedMotion: boolean,
  liftHeight = 0.72,
): IFlipPoseResult {
  const p = clamp01(progress);
  const startAngle = startFaceDown ? Math.PI : 0;
  const endAngle = endFaceDown ? Math.PI : 0;
  const endFlags = endFaceDown ? ECardPoseFlags.PoseFaceDown : ECardPoseFlags.PoseFlat;

  if (p >= 1) {
    return {
      liftY: 0,
      pitchX: 0,
      flipAngleRad: endAngle,
      rollFlairZ: 0,
      scale: 1,
      frontVisible: !endFaceDown,
      sheenSweep: 0,
      opacity: 1,
      poseFlags: endFlags,
    };
  }

  if (reducedMotion) {
    // Clean 180ms-feel crossfade directly at resting pose without lift or spin
    const crossed = p >= 0.5;
    const dip = Math.abs(p - 0.5) * 2; // 1 -> 0 -> 1
    const angle = crossed ? endAngle : startAngle;
    const frontVisible = angle <= Math.PI * 0.5;
    return {
      liftY: 0,
      pitchX: 0,
      flipAngleRad: angle,
      rollFlairZ: 0,
      scale: 1,
      frontVisible,
      sheenSweep: crossed ? smoothstep(0.5, 0.95, p) : 0,
      opacity: 0.35 + 0.65 * dip,
      poseFlags: frontVisible ? ECardPoseFlags.PoseFlat : ECardPoseFlags.PoseFaceDown,
    };
  }

  const liftEnd = 0.22;
  const flipEnd = 0.72;
  const maxAnticipationPitch = -0.1396; // -8 degrees
  const maxFlairRoll = 0.1047; // ±6 degrees

  if (p < liftEnd) {
    const u = easeOutCubic(p / liftEnd);
    const frontVisible = startAngle <= Math.PI * 0.5;
    return {
      liftY: liftHeight * u,
      pitchX: maxAnticipationPitch * u,
      flipAngleRad: startAngle,
      rollFlairZ: 0,
      scale: lerp(1.0, 1.08, u),
      frontVisible,
      sheenSweep: 0,
      opacity: 1,
      poseFlags: frontVisible ? ECardPoseFlags.PoseFlat : ECardPoseFlags.PoseFaceDown,
    };
  }

  if (p < flipEnd) {
    const u = (p - liftEnd) / (flipEnd - liftEnd);
    const eased = easeInOutCubic(u);
    const flipAngleRad = lerp(startAngle, endAngle, eased);
    // Slight hover crest at midpoint
    const midBell = Math.sin(u * Math.PI);
    const liftY = liftHeight + midBell * 0.14;
    const pitchX = maxAnticipationPitch * (1 - u);
    const flairDir = startFaceDown ? 1 : -1;
    const rollFlairZ = midBell * maxFlairRoll * flairDir;
    const scale = 1.08 + midBell * 0.03;

    // Exact 90-degree edge-on privacy threshold (front never leaks when > PI / 2)
    const frontVisible = flipAngleRad <= Math.PI * 0.5;
    const sheenSweep = !endFaceDown && u >= 0.48 ? clamp01((u - 0.48) / 0.52) : 0;

    return {
      liftY,
      pitchX,
      flipAngleRad,
      rollFlairZ,
      scale,
      frontVisible,
      sheenSweep,
      opacity: 1,
      poseFlags: frontVisible ? ECardPoseFlags.PoseFlat : ECardPoseFlags.PoseFaceDown,
    };
  }

  // 0.72 -> 1.00: Settle drop onto tabletop with crisp damped spring bounce
  const s = (p - flipEnd) / (1 - flipEnd);
  const dropPhase = 0.45;
  let liftY = 0;
  let scale = 1;
  if (s < dropPhase) {
    const d = easeInCubic(s / dropPhase);
    liftY = lerp(liftHeight, 0, d);
    scale = lerp(1.08, 1.0, d);
  } else {
    const b = (s - dropPhase) / (1 - dropPhase);
    const decay = Math.exp(-b * 6.0);
    liftY = Math.abs(Math.sin(b * Math.PI * 1.5)) * 0.08 * decay;
    scale = 1 + Math.sin(b * Math.PI) * 0.03 * decay;
  }

  const frontVisible = endAngle <= Math.PI * 0.5;
  const sheenSweep = !endFaceDown ? clamp01(1 - s * 1.4) : 0;

  return {
    liftY,
    pitchX: 0,
    flipAngleRad: endAngle,
    rollFlairZ: 0,
    scale,
    frontVisible,
    sheenSweep,
    opacity: 1,
    poseFlags: endFlags,
  };
}

// ---------------------------------------------------------------------------
// Wave 2 — 2. PoseFlat <-> PoseStandee / PoseBillboard (Bottom-Edge Pivot)
// ---------------------------------------------------------------------------

export interface IStandeePoseResult {
  /** Local X rotation: 0 = flat on tabletop, PI/2 (90 deg) = upright standee. */
  rotationX: number;
  /** Exact Y offset computed around bottom-edge pivot (-cardHeight / 2) so card NEVER clips tabletop. */
  offsetY: number;
  /** Exact Z offset keeping bottom edge anchored at the slot's rear/center line while hinging. */
  offsetZ: number;
  scale: number;
  /** 0..1 visibility intensity of slim glowing pedestal footprint ring beneath standing card. */
  pedestalAlpha: number;
  poseFlags: number;
}

/**
 * Pure bottom-edge hinged Flat (0 deg) <-> Standee (90 deg) evaluator.
 * Pivots strictly around `pivotOffset = -cardHeight / 2` so the bottom edge
 * stays flush with tabletop Y without ever clipping beneath the board.
 * Includes a subtle ±3 deg damped pitch overshoot at upright lock-in.
 */
export function evaluateStandeePose(
  progress: number,
  toStandee: boolean,
  reducedMotion: boolean,
  cardHeight = 1.66,
  billboardEnabled = false,
): IStandeePoseResult {
  const p = clamp01(progress);
  const standeeAngle = Math.PI * 0.5; // Exact 90-degree upright standee
  const halfH = cardHeight * 0.5;
  const standeeFlag = billboardEnabled
    ? ECardPoseFlags.PoseStandee | ECardPoseFlags.PoseBillboard
    : ECardPoseFlags.PoseStandee;

  if (reducedMotion || p >= 1) {
    const angle = toStandee ? standeeAngle : 0;
    return {
      rotationX: angle,
      offsetY: Math.sin(angle) * halfH,
      offsetZ: (1 - Math.cos(angle)) * halfH * 0.35,
      scale: 1,
      pedestalAlpha: toStandee ? 1 : 0,
      poseFlags: toStandee ? standeeFlag : ECardPoseFlags.PoseFlat,
    };
  }

  // Smooth rise 0..0.72 + ±3 deg damped lock-in oscillation 0.72..1.00
  const riseEnd = 0.72;
  let angle = 0;
  let hopY = 0;

  if (p < riseEnd) {
    const u = easeInOutCubic(p / riseEnd);
    const t = toStandee ? u : 1 - u;
    angle = t * standeeAngle;
    hopY = Math.sin(u * Math.PI) * 0.09;
  } else {
    const s = (p - riseEnd) / (1 - riseEnd);
    const decay = Math.exp(-s * 5.2);
    const overshootRad = 0.05236; // 3 degrees
    const osc = Math.sin(s * Math.PI * 2.2) * overshootRad * decay;
    if (toStandee) {
      angle = standeeAngle + osc;
      hopY = Math.abs(Math.sin(s * Math.PI)) * 0.025 * decay;
    } else {
      angle = Math.max(0, Math.abs(osc) * 0.6);
      hopY = 0;
    }
  }

  // Bottom-edge pivot guarantee: center Y is always >= sin(angle) * (cardHeight / 2)
  const safeSin = Math.sin(Math.max(0, Math.min(Math.PI, angle)));
  const offsetY = safeSin * halfH + hopY;
  const offsetZ = (1 - Math.cos(Math.max(0, Math.min(Math.PI * 0.5, angle)))) * halfH * 0.35;
  const pedestalAlpha = clamp01(safeSin);

  return {
    rotationX: angle,
    offsetY,
    offsetZ,
    scale: 1 + Math.sin(p * Math.PI) * 0.025,
    pedestalAlpha,
    poseFlags: toStandee ? standeeFlag : ECardPoseFlags.PoseFlat,
  };
}

/**
 * Computes exact Y-yaw angle (radians) for a standing Billboard card to face the camera.
 */
export function evaluateBillboardYaw(cardPos: IVector3, cameraPos: IVector3): number {
  return Math.atan2(cameraPos.x - cardPos.x, cameraPos.z - cardPos.z);
}

// ---------------------------------------------------------------------------
// Wave 2 — 4. Hover Lift & Micro-Parallax Inspection (Hand & Board)
// ---------------------------------------------------------------------------

export interface ICardHoverPoseResult {
  liftY: number;
  tiltX: number;
  tiltZ: number;
  scale: number;
  rimHighlight: number;
  sheenSweep: number;
}

/**
 * Pure headless micro-parallax hover inspector.
 * - `hover01`: normalized 0..1 progress (caller eases enter in 180ms cubic-out, exit in 150ms quad-in).
 * - `pointerLocalXY`: normalized cursor offset on card face in [-1..1, -1..1].
 * - Applies crisp lift, subtle 3D tilt toward cursor (clamped to ±10 deg), rim glow, and sheen pass.
 */
export function evaluateCardHoverPose(
  hover01: number,
  pointerLocalXY: IVector2,
  reducedMotion: boolean,
  isEntering = true,
): ICardHoverPoseResult {
  const h = clamp01(hover01);
  const eased = isEntering ? easeOutCubic(h) : easeInQuad(h);
  const maxTiltRad = 0.1745; // 10 degrees

  const px = Math.max(-1, Math.min(1, pointerLocalXY.x));
  const py = Math.max(-1, Math.min(1, pointerLocalXY.y));

  return {
    liftY: reducedMotion ? eased * 0.04 : eased * 0.16,
    tiltX: reducedMotion ? 0 : -py * maxTiltRad * eased,
    tiltZ: reducedMotion ? 0 : -px * maxTiltRad * eased,
    scale: 1 + eased * (reducedMotion ? 0.02 : 0.055),
    rimHighlight: eased * 0.55,
    sheenSweep: reducedMotion ? 0 : clamp01(0.5 + (px * 0.35 + py * 0.25)) * eased,
  };
}

/**
 * Advances a scalar hover progress with ORC's shared enter (180ms) and exit (150ms) budgets.
 */
export function stepHoverProgress(
  current01: number,
  isHovered: boolean,
  dtMs: number,
  reducedMotion: boolean,
): number {
  if (reducedMotion) {
    return isHovered ? 1 : 0;
  }
  const duration = isHovered ? 180 : 150;
  const delta = dtMs / duration;
  return clamp01(isHovered ? current01 + delta : current01 - delta);
}

// ---------------------------------------------------------------------------
// Hand Fan & Velocity-Driven Drag Banking (±18 deg) & Rejection Rattle
// ---------------------------------------------------------------------------

export function evaluateHandFanPose(
  index: number,
  count: number,
  hoverIndex: number,
  hoverAmount: number,
  baseAnchor: IVector3,
  config: IHandFanConfig,
): ICardTransform {
  const safeCount = Math.max(1, count);
  const center = (safeCount - 1) * 0.5;
  const rel = index - center;
  const norm = safeCount > 1 ? rel / Math.max(1, center) : 0;

  // Gracefully tighten spread angle and horizontal spacing as hand grows from 1 -> 10
  const handCrowding = clamp((safeCount - 3) / 7, 0, 1);
  const effectiveMaxSpread = config.maxSpreadAngle * lerp(1.0, 0.72, handCrowding);
  const effectiveSpacingX = config.cardSpacingX * lerp(1.0, 0.64, handCrowding);

  const isHovered = index === hoverIndex && hoverAmount > 0.001;
  const h = easeOutCubic(clamp01(hoverAmount));

  // Neighbor parting: ±0.18 * hover01 for i±1, ±0.08 * hover01 for i±2, gentle falloff beyond
  let pushX = 0;
  if (hoverIndex >= 0 && hoverIndex !== index && h > 0.001) {
    const dir = Math.sign(index - hoverIndex);
    const dist = Math.abs(index - hoverIndex);
    const pushBase = config.neighborPush > 0 ? config.neighborPush : 0.18;
    const falloff =
      dist === 1 ? pushBase : dist === 2 ? pushBase * (0.08 / 0.18) : (pushBase * 0.22) / dist;
    pushX = dir * falloff * h;
  }

  const baseFanAngle = -norm * effectiveMaxSpread;
  // Hovered card straightens cleanly toward 0 deg
  const fanAngle = isHovered ? lerp(baseFanAngle, 0, h) : baseFanAngle;

  // Shallow circular/parabolic hand arc
  const arcX = rel * effectiveSpacingX;
  const radius = Math.max(3.5, config.arcRadius);
  const arcDrop = (arcX * arcX) / (2 * radius);

  // Lift hovered card along its local up vector (rotated by fan angle)
  const localLift = isHovered ? config.hoverLiftY * h : 0;
  const x = baseAnchor.x + arcX + pushX - Math.sin(baseFanAngle) * localLift * 0.25;
  const y = baseAnchor.y - arcDrop + Math.cos(baseFanAngle) * localLift;
  const z =
    baseAnchor.z +
    index * config.depthStepZ +
    norm * norm * 0.14 +
    (isHovered ? config.hoverForwardZ * h : 0);

  const scaleVal = isHovered ? lerp(1, config.hoverScale, h) : 1;

  return {
    position: { x, y, z },
    rotation: {
      x: config.baseTiltX + (isHovered ? 0.14 * h : 0),
      y: -norm * 0.08 * (isHovered ? lerp(1, 0, h) : 1),
      z: fanAngle,
    },
    scale: { x: scaleVal, y: scaleVal, z: scaleVal },
    frontVisible: true,
    dissolveAmount: 0,
    emissiveBoost: isHovered ? 0.44 * h : 0,
    sheenSweep: isHovered ? 0.55 * h : 0,
    ghostMix: 0,
    opacity: 1,
    hitFlash: 0,
    fractureAmount: 0,
    mulliganMark: 0,
    poseFlags: ECardPoseFlags.PoseBillboard,
  };
}

/** Alias matching ORC motion specification naming (`evaluateHandFan`). */
export const evaluateHandFan = evaluateHandFanPose;

export const DEFAULT_CARD_DRAG_CONFIG: ICardDragConfig = {
  dragHeight: 0.65,
  validSlotHeight: 0.45,
  magneticPull: 0.25,
  validPitchRad: 0.1396, // +8 degrees nose-down telegraph
  maxTiltRad: 0.31416, // ±18 degrees max bank
  pitchGain: 0.06,
  rollGain: 0.072,
  springStiffness: 280,
  springDamping: 22,
};

/**
 * Pure velocity-driven drag inertia & magnetic slot preview evaluator.
 * - Hovers at `dragHeight = 0.65` with damped-spring aerodynamic banking (`±18 deg`).
 * - Over a valid board slot: blends `25%` magnetic pull toward slot center, dips height
 *   `0.65 -> 0.45`, and pitches nose-down `+8 deg` to telegraph slam readiness.
 */
export function evaluateCardDrag(
  input: ICardDragInput,
  config: ICardDragConfig = DEFAULT_CARD_DRAG_CONFIG,
): ICardDragResult {
  const targetPitchRaw = input.reducedMotion
    ? 0
    : clamp(input.velocity.z * config.pitchGain, -config.maxTiltRad, config.maxTiltRad);
  const targetRollRaw = input.reducedMotion
    ? 0
    : clamp(-input.velocity.x * config.rollGain, -config.maxTiltRad, config.maxTiltRad);

  const springParams: ISpringParams = {
    stiffness: config.springStiffness,
    damping: config.springDamping,
    mass: 1.0,
    precision: 0.0005,
  };

  let pitchState: ISpringState;
  let rollState: ISpringState;
  if (input.reducedMotion || input.dtSec <= 0) {
    pitchState = { value: targetPitchRaw, velocity: 0 };
    rollState = { value: targetRollRaw, velocity: 0 };
  } else {
    pitchState = evaluateCardSpring(
      { value: input.currentPitch, velocity: input.pitchVelocity },
      targetPitchRaw,
      springParams,
      input.dtSec,
    );
    rollState = evaluateCardSpring(
      { value: input.currentRoll, velocity: input.rollVelocity },
      targetRollRaw,
      springParams,
      input.dtSec,
    );
  }

  const magneticActive = input.hasValidSlot && input.validSlotPos !== null;
  const pull = magneticActive ? clamp01(config.magneticPull) : 0;
  const targetX = magneticActive && input.validSlotPos
    ? lerp(input.cursorPos.x, input.validSlotPos.x, pull)
    : input.cursorPos.x;
  const targetZ = magneticActive && input.validSlotPos
    ? lerp(input.cursorPos.z, input.validSlotPos.z, pull)
    : input.cursorPos.z;
  const height = magneticActive ? config.validSlotHeight : config.dragHeight;
  const slotPitchBias = magneticActive && !input.reducedMotion ? config.validPitchRad : 0;

  const finalPitch = clamp(
    0.12 + pitchState.value + slotPitchBias,
    -config.maxTiltRad,
    config.maxTiltRad + config.validPitchRad,
  );
  const finalRoll = clamp(rollState.value, -config.maxTiltRad, config.maxTiltRad);

  return {
    transform: {
      position: {
        x: targetX,
        y: input.cursorPos.y + height,
        z: targetZ,
      },
      rotation: {
        x: finalPitch,
        y: 0,
        z: finalRoll,
      },
      scale: { x: 1.08, y: 1.08, z: 1.08 },
      frontVisible: true,
      dissolveAmount: 0,
      emissiveBoost: magneticActive ? 0.62 : 0.44,
      sheenSweep: clamp01(0.5 + finalRoll * 1.4),
      ghostMix: 0,
      opacity: 1,
      hitFlash: 0,
      fractureAmount: 0,
      mulliganMark: 0,
      poseFlags: ECardPoseFlags.PoseBillboard,
    },
    pitch: pitchState.value,
    roll: rollState.value,
    pitchVelocity: pitchState.velocity,
    rollVelocity: rollState.velocity,
  };
}

/**
 * Pure stateless velocity-driven 3D drag banking helper (±18 deg max tilt = 0.314 rad).
 */
export function evaluateDragTiltPose(
  cursorPos: IVector3,
  velocity: IVector3,
  reducedMotion: boolean,
  hoverLiftY = 0.94,
  maxTiltRad = 0.31416, // 18 degrees
): ICardTransform {
  const pitchX = reducedMotion ? 0.14 : 0.16 + clamp(velocity.z * 0.06, -maxTiltRad, maxTiltRad);
  const rollZ = reducedMotion ? 0 : clamp(-velocity.x * 0.072, -maxTiltRad, maxTiltRad);

  return {
    position: {
      x: cursorPos.x,
      y: cursorPos.y + hoverLiftY,
      z: cursorPos.z,
    },
    rotation: {
      x: pitchX,
      y: 0,
      z: rollZ,
    },
    scale: { x: 1.09, y: 1.09, z: 1.09 },
    frontVisible: true,
    dissolveAmount: 0,
    emissiveBoost: 0.48,
    sheenSweep: clamp01(0.5 + rollZ * 1.4),
    ghostMix: 0,
    opacity: 1,
    hitFlash: 0,
    fractureAmount: 0,
    mulliganMark: 0,
    poseFlags: ECardPoseFlags.PoseBillboard,
  };
}

/**
 * Wave 3 / Upgraded Beat 3 — Deterministic Defender Recoil Flash + Knockback (+0.28)
 * + Tip-Back (+22 deg) + Analytical Decaying Spring Return over 0.54 -> 0.92.
 */
export function evaluateDefenderRecoilPose(
  progress: number,
  homePos: IVector3,
  homeRot: IVector3,
  attackDir: IVector3,
  reducedMotion: boolean,
  poseFlags: number = ECardPoseFlags.PoseFlat,
): ICardTransform {
  const p = clamp01(progress);
  const impactStart = 0.46;
  const hitStopEnd = 0.54;
  const settleEnd = 0.92;
  const frontVisible = !hasFlag(poseFlags, ECardPoseFlags.PoseFaceDown);
  const ghostMix = hasFlag(poseFlags, ECardPoseFlags.CrystalGhost) ? 1 : 0;

  if (p < impactStart || p >= settleEnd || p >= 1) {
    return {
      position: cloneVec3(homePos),
      rotation: cloneVec3(homeRot),
      scale: { x: 1, y: 1, z: 1 },
      frontVisible,
      dissolveAmount: 0,
      emissiveBoost: 0,
      sheenSweep: 0,
      ghostMix,
      opacity: 1,
      hitFlash: 0,
      fractureAmount: 0,
      mulliganMark: 0,
      poseFlags,
    };
  }

  const fullU = (p - impactStart) / (settleEnd - impactStart);
  const flash = Math.max(0, 1 - fullU * 3.0);
  if (reducedMotion) {
    return {
      position: cloneVec3(homePos),
      rotation: cloneVec3(homeRot),
      scale: { x: 1, y: 1, z: 1 },
      frontVisible,
      dissolveAmount: 0,
      emissiveBoost: flash * 0.6,
      sheenSweep: 0,
      ghostMix,
      opacity: 1,
      hitFlash: flash * 0.75,
      fractureAmount: 0,
      mulliganMark: 0,
      poseFlags,
    };
  }

  const len = Math.hypot(attackDir.x, attackDir.z) || 1;
  const nx = attackDir.x / len;
  const nz = attackDir.z / len;
  const knockbackMax = 0.28;
  const knockTiltRad = 0.384; // +22 degrees

  let recoilFactor: number;
  let rattle = 0;
  if (p < hitStopEnd) {
    // 0.46 -> 0.54: Explosive impulse into peak knockback & +22 deg tip-back
    const u = easeOutCubic((p - impactStart) / (hitStopEnd - impactStart));
    recoilFactor = u;
    const shake = evaluateShake((p - impactStart) * 780, 62, 42, 0.032, 313);
    rattle = shake.x;
  } else {
    // 0.54 -> 0.92: Analytical under-damped spring back to exact home slot
    const s = (p - hitStopEnd) / (settleEnd - hitStopEnd);
    const springBack = evaluateSpring01(s, 360, 22, 0.46);
    recoilFactor = 1 - springBack;
    const shake = evaluateShake((p - hitStopEnd) * 780, 240, 32, 0.04, 317);
    rattle = shake.x;
  }

  const push = knockbackMax * recoilFactor;
  return {
    position: {
      x: homePos.x + nx * push - nz * rattle,
      y: homePos.y + Math.max(0, recoilFactor) * 0.12,
      z: homePos.z + nz * push + nx * rattle,
    },
    rotation: {
      x: homeRot.x + knockTiltRad * recoilFactor,
      y: homeRot.y,
      z: homeRot.z + rattle * 1.2,
    },
    scale: {
      x: 1 + 0.05 * flash,
      y: 1,
      z: 1 - 0.04 * flash,
    },
    frontVisible,
    dissolveAmount: 0,
    emissiveBoost: flash * 0.85,
    sheenSweep: 0,
    ghostMix,
    opacity: 1,
    hitFlash: flash,
    fractureAmount: 0,
    mulliganMark: 0,
    poseFlags,
  };
}

// ---------------------------------------------------------------------------
// Tap / Exhaust (90 deg or 45 deg Cant) + Mid-Flight Interrupt Retargeting
// ---------------------------------------------------------------------------

/**
 * Pure Tap / Exhaust evaluator (`durationMs ≈ 260`):
 * Micro hop `+0.12` Y via `sin(p * PI)` combined with `OutBack(1.25)` Y-rotation
 * from `startYawRad` to `endYawRad` (`0 -> -PI/2` or `-PI/4` tactical cant).
 */
export function evaluateTapPose(
  progress: number,
  homePos: IVector3,
  homeRot: IVector3,
  toTapped: boolean,
  reducedMotion: boolean,
  tapAngleRad = -Math.PI * 0.5,
  hopHeight = 0.12,
  poseFlags: number = ECardPoseFlags.PoseFlat,
): ICardTransform {
  const p = clamp01(progress);
  const startYaw = toTapped ? 0 : tapAngleRad;
  const endYaw = toTapped ? tapAngleRad : 0;
  const frontVisible = !hasFlag(poseFlags, ECardPoseFlags.PoseFaceDown);
  const ghostMix = hasFlag(poseFlags, ECardPoseFlags.CrystalGhost) ? 1 : 0;

  if (reducedMotion || p >= 1) {
    return {
      position: cloneVec3(homePos),
      rotation: { x: homeRot.x, y: endYaw, z: homeRot.z },
      scale: { x: 1, y: 1, z: 1 },
      frontVisible,
      dissolveAmount: 0,
      emissiveBoost: 0,
      sheenSweep: 0,
      ghostMix,
      opacity: 1,
      hitFlash: 0,
      fractureAmount: 0,
      mulliganMark: 0,
      poseFlags,
    };
  }

  const easedYaw = easeOutBack(p, 1.25);
  const liftY = Math.sin(p * Math.PI) * hopHeight;
  const scalePulse = 1 + Math.sin(p * Math.PI) * 0.035;

  return {
    position: {
      x: homePos.x,
      y: homePos.y + liftY,
      z: homePos.z,
    },
    rotation: {
      x: homeRot.x,
      y: lerp(startYaw, endYaw, easedYaw),
      z: homeRot.z,
    },
    scale: { x: scalePulse, y: scalePulse, z: scalePulse },
    frontVisible,
    dissolveAmount: 0,
    emissiveBoost: Math.sin(p * Math.PI) * 0.65,
    sheenSweep: p,
    ghostMix,
    opacity: 1,
    hitFlash: 0,
    fractureAmount: 0,
    mulliganMark: 0,
    poseFlags,
  };
}

/**
 * Pure interruptible mid-flight handoff (`retargetCardFlight`).
 * Seeds `P0` from the card's exact live `(position, rotation, scale)` and aligns `P1`
 * along the current motion tangent so interrupting a card mid-air (e.g., Bouncing or
 * Countering during a Slam) transitions with C1 continuity and zero popping.
 */
export function retargetCardFlight(
  currentLivePose: ICardTransform,
  newTargetAnchors: ICardFlightAnchors,
  currentVelocity?: IVector3,
  tangentScale = 0.28,
): IRetargetFlightResult {
  const p0 = cloneVec3(currentLivePose.position);
  let tx = 0;
  let ty = 0;
  let tz = 0;

  if (currentVelocity) {
    const vLen = Math.hypot(currentVelocity.x, currentVelocity.y, currentVelocity.z);
    if (vLen > 1e-5) {
      const clampedMag = clamp(vLen * tangentScale, 0.2, 2.2);
      tx = (currentVelocity.x / vLen) * clampedMag;
      ty = (currentVelocity.y / vLen) * clampedMag;
      tz = (currentVelocity.z / vLen) * clampedMag;
    }
  }

  if (Math.hypot(tx, ty, tz) < 1e-5) {
    const dx = newTargetAnchors.endPos.x - p0.x;
    const dy = newTargetAnchors.endPos.y - p0.y;
    const dz = newTargetAnchors.endPos.z - p0.z;
    const dist = Math.hypot(dx, dy, dz) || 1;
    const mag = clamp(dist * 0.32, 0.25, 1.5);
    tx = (dx / dist) * mag;
    ty = Math.max(0.35, (dy / dist) * mag + 0.35);
    tz = (dz / dist) * mag;
  }

  const entryTangent: IVector3 = { x: tx, y: ty, z: tz };
  const p1: IVector3 = { x: p0.x + tx, y: p0.y + ty, z: p0.z + tz };

  const anchors: ICardFlightAnchors = {
    startPos: cloneVec3(currentLivePose.position),
    startRot: cloneVec3(currentLivePose.rotation),
    startScale: cloneVec3(currentLivePose.scale),
    inspectPos: cloneVec3(newTargetAnchors.inspectPos),
    inspectRot: cloneVec3(newTargetAnchors.inspectRot),
    inspectScale: cloneVec3(newTargetAnchors.inspectScale),
    endPos: cloneVec3(newTargetAnchors.endPos),
    endRot: cloneVec3(newTargetAnchors.endRot),
    endScale: cloneVec3(newTargetAnchors.endScale),
    entryTangent,
  };

  return {
    anchors,
    p0,
    p1,
    tangent: entryTangent,
  };
}

/** Alias matching ORC specification naming (`retargetFlight`). */
export const retargetFlight = retargetCardFlight;

// ---------------------------------------------------------------------------
// Beat Timing & Bezier Control-Point Builders (Shared by Evaluator & Debug Overlay)
// ---------------------------------------------------------------------------

export interface IPlaceSlamBeats {
  liftEnd: number;
  hangEnd: number;
  slamPoint: number;
  effectiveDurationMs: number;
}

/**
 * Resolves exact 4-beat normalized thresholds for `PlaceSlam`.
 * Base beats: Lift `0..0.34`, Hang `0.34..0.46`, Slam `0.46..0.64`, Settle `0.64..1.00`.
 * For `Epic` / `Mythic` rarities, extends apex hang-time by `+120ms` cleanly.
 */
export function resolvePlaceSlamBeats(
  profile: ICardMotionProfile,
  rarityTier?: ERarityTier,
): IPlaceSlamBeats {
  const baseDur = Math.max(240, profile.durationMs || 520);
  const baseHangRatio = clamp(profile.apexHangRatio > 0 ? profile.apexHangRatio : 0.12, 0.04, 0.32);
  const rarityBonusMs =
    rarityTier === ERarityTier.Epic || rarityTier === ERarityTier.Mythic ? 120 : 0;

  const liftMs = baseDur * 0.34;
  const hangMs = baseDur * baseHangRatio + rarityBonusMs;
  const slamMs = baseDur * 0.18;
  const settleMs = baseDur * Math.max(0.24, 1 - 0.34 - baseHangRatio - 0.18);
  const totalMs = liftMs + hangMs + slamMs + settleMs;

  return {
    liftEnd: liftMs / totalMs,
    hangEnd: (liftMs + hangMs) / totalMs,
    slamPoint: (liftMs + hangMs + slamMs) / totalMs,
    effectiveDurationMs: Math.round(totalMs),
  };
}

export interface IAttackLungeBeats {
  windEnd: number;
  lungeEnd: number;
  hitStopEnd: number;
}

/**
 * Resolves exact 4-beat normalized thresholds for `AttackLunge`.
 * Base beats: Windup `0..0.24`, Lunge `0.24..0.46`, Hit-Stop `0.46..0.54` (~60ms), Return `0.54..1.00`.
 */
export function resolveAttackLungeBeats(profile: ICardMotionProfile): IAttackLungeBeats {
  const dur = Math.max(240, profile.durationMs || 780);
  const hitStopMs = clamp(profile.hitStopMs > 0 ? profile.hitStopMs : 60, 16, 180);
  const windEnd = 0.24;
  const lungeEnd = 0.46;
  const hitStopRatio = clamp(hitStopMs / dur, 0.03, 0.2);
  return {
    windEnd,
    lungeEnd,
    hitStopEnd: Math.min(0.7, lungeEnd + hitStopRatio),
  };
}

function buildDrawPeelBezier(
  anchors: ICardFlightAnchors,
  profile: ICardMotionProfile,
): ICubicBezier3D {
  const liftScale = clamp((profile.arcLift || 1.45) / 1.45, 0.4, 2.0);
  const p0 = anchors.startPos;
  const p3 = anchors.inspectPos;
  const p1: IVector3 = anchors.entryTangent
    ? {
        x: p0.x + anchors.entryTangent.x,
        y: p0.y + anchors.entryTangent.y,
        z: p0.z + anchors.entryTangent.z,
      }
    : {
        x: p0.x,
        y: p0.y + 0.9 * liftScale,
        z: p0.z - 0.3,
      };
  const p2: IVector3 = {
    x: p3.x - 0.6,
    y: p3.y + 0.4 * liftScale,
    z: p3.z + 0.2,
  };
  return { p0, p1, p2, p3 };
}

function buildDrawTuckBezier(
  anchors: ICardFlightAnchors,
  profile: ICardMotionProfile,
): ICubicBezier3D {
  const liftScale = clamp((profile.arcLift || 1.45) / 1.45, 0.4, 2.0);
  const p0 = anchors.inspectPos;
  const p3 = anchors.endPos;
  const p1: IVector3 = {
    x: lerp(p0.x, p3.x, 0.34) - profile.lateralSwing * 0.22,
    y: p0.y + 0.22 * liftScale,
    z: lerp(p0.z, p3.z, 0.22),
  };
  const p2: IVector3 = {
    x: lerp(p0.x, p3.x, 0.72),
    y: p3.y - 0.1,
    z: lerp(p0.z, p3.z, 0.88),
  };
  return { p0, p1, p2, p3 };
}

function buildPlaceLiftBezier(
  anchors: ICardFlightAnchors,
  profile: ICardMotionProfile,
): ICubicBezier3D {
  const p0 = anchors.startPos;
  const apexY = Math.max(0.35, profile.arcLift || 1.15);
  const p3: IVector3 = {
    x: anchors.endPos.x,
    y: anchors.endPos.y + apexY,
    z: anchors.endPos.z - 0.15,
  };
  const p1: IVector3 = anchors.entryTangent
    ? {
        x: p0.x + anchors.entryTangent.x,
        y: p0.y + anchors.entryTangent.y,
        z: p0.z + anchors.entryTangent.z,
      }
    : {
        x: lerp(p0.x, p3.x, 0.32) + profile.lateralSwing,
        y: Math.max(p0.y, p3.y) + 0.24,
        z: lerp(p0.z, p3.z, 0.32),
      };
  const p2: IVector3 = {
    x: p3.x + profile.lateralSwing * 0.25,
    y: p3.y + 0.16,
    z: p3.z - 0.08,
  };
  return { p0, p1, p2, p3 };
}

function buildAttackBezier(
  from: IVector3,
  to: IVector3,
  apexY: number,
  lateral: number,
): ICubicBezier3D {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const len = Math.hypot(dx, dz) || 1;
  const perpX = -dz / len;
  const perpZ = dx / len;
  const peakY = Math.max(from.y, to.y) + apexY;
  return {
    p0: from,
    p1: {
      x: lerp(from.x, to.x, 0.28) + perpX * lateral,
      y: peakY,
      z: lerp(from.z, to.z, 0.28) + perpZ * lateral,
    },
    p2: {
      x: lerp(from.x, to.x, 0.72) + perpX * lateral * 0.5,
      y: peakY * 0.92,
      z: lerp(from.z, to.z, 0.72) + perpZ * lateral * 0.5,
    },
    p3: to,
  };
}

function buildGenericArcBezier(
  start: IVector3,
  end: IVector3,
  arcLift: number,
  lateralSwing: number,
  entryTangent?: IVector3,
): ICubicBezier3D {
  const dx = end.x - start.x;
  const dz = end.z - start.z;
  const len = Math.hypot(dx, dz) || 1;
  const perpX = -dz / len;
  const perpZ = dx / len;
  const peakY = Math.max(start.y, end.y) + arcLift;
  return {
    p0: start,
    p1: entryTangent
      ? {
          x: start.x + entryTangent.x,
          y: start.y + entryTangent.y,
          z: start.z + entryTangent.z,
        }
      : {
          x: lerp(start.x, end.x, 0.3) + perpX * lateralSwing,
          y: peakY,
          z: lerp(start.z, end.z, 0.3) + perpZ * lateralSwing,
        },
    p2: {
      x: lerp(start.x, end.x, 0.72) + perpX * lateralSwing * 0.5,
      y: peakY * 0.92,
      z: lerp(start.z, end.z, 0.72) + perpZ * lateralSwing * 0.5,
    },
    p3: end,
  };
}

/**
 * Pure trajectory inspector helper shared with the Sandbox 3D Curve & Trajectory Debug Overlay.
 * Returns the exact active Bezier control points `P0..P3` and easing preset for any flight.
 */
export function resolveFlightDebugTrajectory(
  anchors: ICardFlightAnchors,
  profile: ICardMotionProfile,
  progress: number,
): ITrajectoryDebugSpec {
  const p = clamp01(progress);
  let bez: ICubicBezier3D;
  let easingPreset = EEasingPreset.OutCubic;

  switch (profile.kind) {
    case ECardMotionKind.DrawReveal: {
      const holdEnd = clamp01((profile.revealEnterRatio || 0.28) + (profile.revealHoldRatio || 0.4));
      if (p < holdEnd) {
        bez = buildDrawPeelBezier(anchors, profile);
        easingPreset = EEasingPreset.OutQuint;
      } else {
        bez = buildDrawTuckBezier(anchors, profile);
        easingPreset = EEasingPreset.OutBack;
      }
      break;
    }
    case ECardMotionKind.PlaceSlam: {
      const beats = resolvePlaceSlamBeats(profile);
      if (p < beats.hangEnd) {
        bez = buildPlaceLiftBezier(anchors, profile);
        easingPreset = EEasingPreset.OutCubic;
      } else {
        const apexPos: IVector3 = {
          x: anchors.endPos.x,
          y: anchors.endPos.y + Math.max(0.35, profile.arcLift || 1.15),
          z: anchors.endPos.z - 0.15,
        };
        bez = {
          p0: apexPos,
          p1: { x: apexPos.x, y: lerp(apexPos.y, anchors.endPos.y, 0.33), z: apexPos.z - 0.05 },
          p2: { x: anchors.endPos.x, y: lerp(apexPos.y, anchors.endPos.y, 0.75), z: anchors.endPos.z },
          p3: anchors.endPos,
        };
        easingPreset = EEasingPreset.InExpo;
      }
      break;
    }
    case ECardMotionKind.AttackLunge: {
      const beats = resolveAttackLungeBeats(profile);
      const dx = anchors.inspectPos.x - anchors.startPos.x;
      const dz = anchors.inspectPos.z - anchors.startPos.z;
      const dist = Math.hypot(dx, dz) || 1;
      const dirX = dx / dist;
      const dirZ = dz / dist;
      const pullPos: IVector3 = {
        x: anchors.startPos.x - dirX * 0.3,
        y: anchors.startPos.y + 0.35,
        z: anchors.startPos.z - dirZ * 0.3,
      };
      const reach = Math.max(0.4, dist - 0.85);
      const clashPos: IVector3 = {
        x: anchors.startPos.x + dirX * reach,
        y: anchors.startPos.y + 0.28,
        z: anchors.startPos.z + dirZ * reach,
      };
      if (p < beats.hitStopEnd) {
        bez = buildAttackBezier(pullPos, clashPos, profile.arcLift || 0.55, profile.lateralSwing);
        easingPreset = EEasingPreset.InExpo;
      } else {
        bez = buildAttackBezier(clashPos, anchors.endPos, 0.7, -profile.lateralSwing * 1.5);
        easingPreset = EEasingPreset.OutQuint;
      }
      break;
    }
    case ECardMotionKind.RejectionRattle: {
      bez = buildGenericArcBezier(
        anchors.startPos,
        anchors.endPos,
        Math.max(0.35, profile.arcLift),
        0,
        anchors.entryTangent,
      );
      easingPreset = EEasingPreset.OutQuint;
      break;
    }
    case ECardMotionKind.TapExhaust:
    case ECardMotionKind.UntapWave: {
      const hop = Math.max(0.12, profile.arcLift || 0.12);
      bez = {
        p0: anchors.startPos,
        p1: { x: anchors.startPos.x, y: anchors.startPos.y + hop * 1.4, z: anchors.startPos.z },
        p2: { x: anchors.endPos.x, y: anchors.endPos.y + hop * 1.4, z: anchors.endPos.z },
        p3: anchors.endPos,
      };
      easingPreset = EEasingPreset.OutBack;
      break;
    }
    case ECardMotionKind.FlipReveal: {
      const lift = Math.max(0.5, profile.arcLift || 0.72);
      bez = {
        p0: anchors.startPos,
        p1: { x: anchors.startPos.x, y: anchors.startPos.y + lift * 1.25, z: anchors.startPos.z },
        p2: { x: anchors.endPos.x, y: anchors.endPos.y + lift * 1.25, z: anchors.endPos.z },
        p3: anchors.endPos,
      };
      easingPreset = EEasingPreset.InOutCubic;
      break;
    }
    default: {
      bez = buildGenericArcBezier(
        anchors.startPos,
        anchors.endPos,
        Math.max(0.25, profile.arcLift),
        profile.lateralSwing,
        anchors.entryTangent,
      );
      easingPreset = EEasingPreset.OutCubic;
      break;
    }
  }

  return {
    active: true,
    motionKind: profile.kind,
    p0: cloneVec3(bez.p0),
    p1: cloneVec3(bez.p1),
    p2: cloneVec3(bez.p2),
    p3: cloneVec3(bez.p3),
    progress: p,
    easingPreset,
    springStiffness: profile.springStiffness,
    springDamping: profile.springDamping,
    apexHangRatio: profile.apexHangRatio,
    hitStopMs: profile.hitStopMs,
  };
}

/**
 * Wave 3 — Buff / Heal Power Swell (1.0 -> 1.12 -> 1.0) on target card.
 */
export function evaluateBuffSwellPose(
  progress: number,
  homePos: IVector3,
  homeRot: IVector3,
  reducedMotion: boolean,
  poseFlags: number = ECardPoseFlags.PoseFlat,
): ICardTransform {
  const p = clamp01(progress);
  const frontVisible = !hasFlag(poseFlags, ECardPoseFlags.PoseFaceDown);
  const ghostMix = hasFlag(poseFlags, ECardPoseFlags.CrystalGhost) ? 1 : 0;
  if (p <= 0 || p >= 1) {
    return {
      position: cloneVec3(homePos),
      rotation: cloneVec3(homeRot),
      scale: { x: 1, y: 1, z: 1 },
      frontVisible,
      dissolveAmount: 0,
      emissiveBoost: 0,
      sheenSweep: 0,
      ghostMix,
      opacity: 1,
      hitFlash: 0,
      fractureAmount: 0,
      mulliganMark: 0,
      poseFlags,
    };
  }
  const bell = Math.sin(p * Math.PI);
  const scaleAmt = reducedMotion ? 1 : 1 + bell * 0.12;
  const liftY = reducedMotion ? 0 : bell * 0.18;
  return {
    position: { x: homePos.x, y: homePos.y + liftY, z: homePos.z },
    rotation: cloneVec3(homeRot),
    scale: { x: scaleAmt, y: scaleAmt, z: scaleAmt },
    frontVisible,
    dissolveAmount: 0,
    emissiveBoost: bell * 0.85,
    sheenSweep: p,
    ghostMix,
    opacity: 1,
    hitFlash: 0,
    fractureAmount: 0,
    mulliganMark: 0,
    poseFlags,
  };
}

// ---------------------------------------------------------------------------
// Wave 4 — Pure Reversed Placement, Scry Inspection Arc, Deck Riffle & Phase
// ---------------------------------------------------------------------------

/**
 * Evaluates Bounce / Return-to-Hand by reusing the PlaceSlam trajectory
 * strictly in reverse (`progress = 1 - p`, swapped anchors), rather than
 * maintaining a second hardcoded return curve.
 */
export function evaluateReversedPlacementPose(
  frame: ICardFlightFrame,
  placementAnchors: ICardFlightAnchors,
  placeProfile: ICardMotionProfile,
): ICardTransform {
  const p = clamp01(frame.progress);
  const endIsFaceDown = hasFlag(frame.endPoseFlags, ECardPoseFlags.PoseFaceDown);
  const endGhost =
    frame.endGhostMix !== undefined
      ? frame.endGhostMix
      : hasFlag(frame.endPoseFlags, ECardPoseFlags.CrystalGhost)
        ? 1
        : 0;

  // Target of reversed placement is placementAnchors.start* (Hand); exact landing on p >= 1 or reducedMotion
  if (p >= 1 || frame.reducedMotion) {
    return {
      position: cloneVec3(placementAnchors.startPos),
      rotation: cloneVec3(placementAnchors.startRot),
      scale: cloneVec3(placementAnchors.startScale),
      frontVisible: !endIsFaceDown,
      dissolveAmount: 0,
      emissiveBoost: 0,
      sheenSweep: 0,
      ghostMix: endGhost,
      opacity: 1,
      hitFlash: 0,
      fractureAmount: 0,
      mulliganMark: 0,
      poseFlags: frame.endPoseFlags,
    };
  }

  const reversedFrame: ICardFlightFrame = {
    ...frame,
    progress: 1 - p,
    startPoseFlags: frame.endPoseFlags,
    endPoseFlags: frame.startPoseFlags,
    startGhostMix: frame.endGhostMix,
    endGhostMix: frame.startGhostMix,
  };
  const base = evaluateCardFlightPose(reversedFrame, placementAnchors, {
    ...placeProfile,
    kind: ECardMotionKind.PlaceSlam,
  });
  return {
    ...base,
    sheenSweep: p > 0 ? Math.sin(p * Math.PI) * 0.85 : 0,
    emissiveBoost: p > 0 ? Math.sin(p * Math.PI) * 0.52 : 0,
    poseFlags: base.poseFlags,
  };
}

export interface IScryArcPose {
  position: IVector3;
  rotation: IVector3;
  scale: IVector3;
}

/**
 * Computes a curved, camera-facing mid-screen Inspection Arc pose for Scry / Peek (1..3 cards).
 */
export function evaluateScryArcPose(
  index: number,
  count: number,
  centerAnchor: IVector3,
): IScryArcPose {
  const safeCount = Math.max(1, count);
  const center = (safeCount - 1) * 0.5;
  const rel = index - center;
  const spacing = safeCount === 1 ? 0 : safeCount === 2 ? 1.72 : 1.56;
  const norm = safeCount > 1 ? rel / Math.max(1, center) : 0;

  return {
    position: {
      x: centerAnchor.x + rel * spacing,
      y: centerAnchor.y - Math.abs(norm) * 0.08,
      z: centerAnchor.z + norm * norm * 0.24,
    },
    rotation: {
      x: 0.72,
      y: -norm * 0.14,
      z: -norm * 0.04,
    },
    scale: { x: 1.22, y: 1.22, z: 1.22 },
  };
}

export interface IDeckRiffleSliceOffset {
  liftY: number;
  fanX: number;
  tiltZ: number;
}

/**
 * Pure deterministic Deck Riffle / Shuffle pulse math for stacked deck slabs.
 * Returns exact zero offsets at progress <= 0, progress >= 1, or under reducedMotion.
 */
export function evaluateDeckRiffleSlice(
  sliceIndex: number,
  totalSlices: number,
  riffleProgress: number,
  reducedMotion: boolean,
): IDeckRiffleSliceOffset {
  const p = clamp01(riffleProgress);
  if (reducedMotion || p <= 0 || p >= 1 || totalSlices <= 1) {
    return { liftY: 0, fanX: 0, tiltZ: 0 };
  }

  const norm = sliceIndex / Math.max(1, totalSlices - 1);
  // 0.00 -> 0.45: alternating left/right split & lift
  // 0.45 -> 0.78: interleaved cascade riffle drop
  // 0.78 -> 1.00: crisp snap down into aligned stack
  const halfSign = sliceIndex % 2 === 0 ? -1 : 1;
  const liftBell = Math.sin(p * Math.PI);

  if (p < 0.45) {
    const u = easeOutCubic(p / 0.45);
    return {
      liftY: u * (0.08 + norm * 0.36),
      fanX: halfSign * u * 0.28,
      tiltZ: -halfSign * u * 0.14,
    };
  }

  if (p < 0.82) {
    const u = (p - 0.45) / 0.37;
    const cascadeDelay = norm * 0.35;
    const localU = clamp01((u - cascadeDelay) / Math.max(0.15, 1 - cascadeDelay));
    const snap = easeInCubic(localU);
    return {
      liftY: lerp(0.08 + norm * 0.36, 0.03 * liftBell, snap),
      fanX: halfSign * lerp(0.28, 0, snap),
      tiltZ: -halfSign * lerp(0.14, 0, snap),
    };
  }

  const settle = (p - 0.82) / 0.18;
  const microBounce = Math.sin(settle * Math.PI) * 0.025 * norm;
  return {
    liftY: microBounce,
    fanX: 0,
    tiltZ: 0,
  };
}

/**
 * Pure 0..1 transition pulse envelope for the tabletop Phase Divider strip.
 */
export function evaluatePhaseTransitionEnvelope(progress: number): number {
  const p = clamp01(progress);
  if (p <= 0 || p >= 1) return 0;
  return Math.sin(p * Math.PI);
}

/**
 * Wave 3 — Deterministic 20Hz quantized N/B-plane perpendicular jittered lightning path.
 * Delegates to VFX Layer 3 (`createArcBezierCurve` + `samplePath` + `applyBoltJitterToSamples`).
 * Endpoints are pinned strictly by pinnedEnvelope(s) = sin(s * PI) so bolt never detaches.
 */
export function buildLightningPathPoints(
  start: IVector3,
  end: IVector3,
  segments: number,
  jitterAmp: number,
  elapsedMs: number,
  seed: number,
): THREE.Vector3[] {
  const safeSegs = Math.max(8, Math.floor(segments));
  const curve = createArcBezierCurve(start, end, 0.45, 0);
  const baseSamples = samplePath(curve, safeSegs);
  const jittered = applyBoltJitterToSamples(baseSamples, jitterAmp, elapsedMs, 20, seed);
  return jittered.points.map((pt) => new THREE.Vector3(pt.x, pt.y, pt.z));
}

// ---------------------------------------------------------------------------
// Primary Pure Flight Evaluator (All Wave 1 + Wave 2 + AAA Juice Motions)
// ---------------------------------------------------------------------------

/**
 * Evaluates a card's exact 3D transform at any progress in 0..1.
 *
 * Guarantees:
 *  - Deterministic for identical inputs (no hidden timers or mutable state).
 *  - At `frame.progress >= 1` or `frame.reducedMotion === true`, lands at the
 *    EXACT target `anchors.endPos`, `anchors.endRot`, `anchors.endScale`
 *    (except FlipReveal under reducedMotion which performs a crisp opacity crossfade
 *    in-place and still lands at exact resting pose at progress === 1).
 *  - Never leaks front art while `PoseFaceDown` is active or before 90-deg crossing.
 */
export function evaluateCardFlightPose(
  frame: ICardFlightFrame,
  anchors: ICardFlightAnchors,
  profile: ICardMotionProfile,
): ICardTransform {
  const p = clamp01(frame.progress);
  const endIsFaceDown = hasFlag(frame.endPoseFlags, ECardPoseFlags.PoseFaceDown);
  const endGhost =
    frame.endGhostMix !== undefined
      ? frame.endGhostMix
      : hasFlag(frame.endPoseFlags, ECardPoseFlags.CrystalGhost)
        ? 1
        : 0;
  const startGhost =
    frame.startGhostMix !== undefined
      ? frame.startGhostMix
      : hasFlag(frame.startPoseFlags, ECardPoseFlags.CrystalGhost)
        ? 1
        : 0;

  // Exact terminal landing invariant at progress >= 1
  if (p >= 1) {
    return {
      position: cloneVec3(anchors.endPos),
      rotation: cloneVec3(anchors.endRot),
      scale: cloneVec3(anchors.endScale),
      frontVisible: !endIsFaceDown,
      dissolveAmount: profile.kind === ECardMotionKind.BanishDissolve ? 1 : 0,
      emissiveBoost: 0,
      sheenSweep: 0,
      ghostMix: endGhost,
      opacity: profile.kind === ECardMotionKind.BanishDissolve && frame.reducedMotion ? 0 : 1,
      hitFlash: 0,
      fractureAmount: 0,
      mulliganMark: 0,
      poseFlags: frame.endPoseFlags,
    };
  }

  // Reduced motion: exact instant landing for flights/slams, or crisp crossfade for FlipReveal / BanishDissolve
  if (frame.reducedMotion) {
    if (profile.kind === ECardMotionKind.FlipReveal) {
      const startFaceDown = hasFlag(frame.startPoseFlags, ECardPoseFlags.PoseFaceDown);
      const flip = evaluateFlipPose(p, startFaceDown, endIsFaceDown, true, profile.arcLift);
      return {
        position: cloneVec3(anchors.endPos),
        rotation: { x: anchors.endRot.x, y: anchors.endRot.y, z: flip.flipAngleRad },
        scale: cloneVec3(anchors.endScale),
        frontVisible: flip.frontVisible,
        dissolveAmount: 0,
        emissiveBoost: 0.35 * (1 - Math.abs(p - 0.5) * 2),
        sheenSweep: flip.sheenSweep,
        ghostMix: endGhost,
        opacity: flip.opacity,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: flip.poseFlags,
      };
    }
    if (profile.kind === ECardMotionKind.BanishDissolve) {
      // Clean 180ms-feel opacity crossfade + subtle border flash under reducedMotion
      return {
        position: cloneVec3(anchors.startPos),
        rotation: cloneVec3(anchors.startRot),
        scale: cloneVec3(anchors.startScale),
        frontVisible: !endIsFaceDown,
        dissolveAmount: 0,
        emissiveBoost: Math.sin(p * Math.PI) * 0.65,
        sheenSweep: 0,
        ghostMix: endGhost,
        opacity: clamp01(1 - p),
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: frame.endPoseFlags,
      };
    }
    return {
      position: cloneVec3(anchors.endPos),
      rotation: cloneVec3(anchors.endRot),
      scale: cloneVec3(anchors.endScale),
      frontVisible: !endIsFaceDown,
      dissolveAmount: 0,
      emissiveBoost: 0,
      sheenSweep: 0,
      ghostMix: endGhost,
      opacity: 1,
      hitFlash: 0,
      fractureAmount: 0,
      mulliganMark: 0,
      poseFlags: frame.endPoseFlags,
    };
  }

  if (p <= 0) {
    const startIsFaceDown = hasFlag(frame.startPoseFlags, ECardPoseFlags.PoseFaceDown);
    return {
      position: cloneVec3(anchors.startPos),
      rotation: cloneVec3(anchors.startRot),
      scale: cloneVec3(anchors.startScale),
      frontVisible: !startIsFaceDown,
      dissolveAmount: 0,
      emissiveBoost: 0,
      sheenSweep: 0,
      ghostMix: startGhost,
      opacity: 1,
      hitFlash: 0,
      fractureAmount: 0,
      mulliganMark: 0,
      poseFlags: frame.startPoseFlags,
    };
  }

  const rng = rngStream('tcg-vfx', frame.seed);
  const seedTiltJitter = (rng.next() - 0.5) * 0.04;

  switch (profile.kind) {
    case ECardMotionKind.DrawReveal: {
      // Beat 1 (0.00 -> 0.28): Deck Peel & Swoop along OutQuint arc-length Bezier + flip 0.06 -> 0.26 (+14 deg flair)
      // Beat 2 (0.28 -> 0.68): Mid-Air Inspection Hang (1.45x hero scale, ±0.02 Y drift, ±2.5 deg gentle tilt)
      // Beat 3 (0.68 -> 1.00): Descending S-curve Tuck into Hand Fan (OutBack(1.15) + soft spring settle)
      const enterEnd = clamp01(profile.revealEnterRatio > 0 ? profile.revealEnterRatio : 0.28);
      const holdEnd = clamp01(enterEnd + (profile.revealHoldRatio > 0 ? profile.revealHoldRatio : 0.40));
      const startFaceDown = hasFlag(frame.startPoseFlags, ECardPoseFlags.PoseFaceDown);

      if (p < enterEnd) {
        const localP = p / Math.max(0.01, enterEnd);
        const u = easeOutQuint(localP);
        const bez = buildDrawPeelBezier(anchors, profile);
        const sample = sampleCubicBezier3D(bez.p0, bez.p1, bez.p2, bez.p3, u);
        const bank = deriveAerodynamicBank(
          sample.prevTangent,
          sample.tangent,
          { x: 0, y: 0, z: -1 },
          0.22 * profile.bankFactor,
          1.4 * profile.bankFactor,
          0.26,
          0.26,
        );

        // Flip smoothly PI -> 0 between p = 0.06 and p = 0.26 (InOutCubic) with +14 deg flair peaking at 0.16
        const flipStart = enterEnd * (0.06 / 0.28);
        const flipEnd = enterEnd * (0.26 / 0.28);
        const flipU = clamp01((p - flipStart) / Math.max(0.01, flipEnd - flipStart));
        const flipEased = easeInOutCubic(flipU);
        const flairRad = Math.sin(flipU * Math.PI) * 0.2443; // +14 degrees peaking at midpoint (~0.16)
        const rot = lerpVec3(anchors.startRot, anchors.inspectRot, u);
        const flipAngle = startFaceDown
          ? endIsFaceDown
            ? Math.PI
            : lerp(Math.PI, 0, flipEased)
          : rot.z;
        const frontVisible = startFaceDown
          ? !endIsFaceDown && Math.abs(flipAngle) <= Math.PI * 0.5
          : !endIsFaceDown;

        return {
          position: sample.position,
          rotation: {
            x: rot.x + bank.pitch * (1 - u),
            y: rot.y + (bank.roll + flairRad) * (1 - u * 0.35),
            z: flipAngle + seedTiltJitter * Math.sin(localP * Math.PI),
          },
          scale: lerpVec3(anchors.startScale, anchors.inspectScale, u),
          frontVisible,
          dissolveAmount: 0,
          emissiveBoost: Math.sin(localP * Math.PI) * 0.82,
          sheenSweep: frontVisible ? smoothstep(0.45, 1.0, flipU) : 0,
          ghostMix: lerp(startGhost, endGhost, u),
          opacity: 1,
          hitFlash: 0,
          fractureAmount: 0,
          mulliganMark: 0,
          poseFlags: frontVisible ? ECardPoseFlags.PoseBillboard : ECardPoseFlags.PoseFaceDown,
        };
      }

      if (p < holdEnd) {
        const u = (p - enterEnd) / Math.max(0.01, holdEnd - enterEnd);
        const breathe = Math.sin(u * Math.PI * 2);
        const tiltAmp = 0.0436; // ±2.5 degrees gentle showcase tilt for diagonal foil sheen
        return {
          position: {
            x: anchors.inspectPos.x,
            y: anchors.inspectPos.y + breathe * 0.02,
            z: anchors.inspectPos.z,
          },
          rotation: {
            x: anchors.inspectRot.x + Math.sin(u * Math.PI * 2) * tiltAmp,
            y: anchors.inspectRot.y + Math.cos(u * Math.PI * 2 - Math.PI * 0.5) * tiltAmp,
            z: anchors.inspectRot.z + Math.sin(u * Math.PI) * (profile.inspectTiltZ * 0.5),
          },
          scale: cloneVec3(anchors.inspectScale),
          frontVisible: !endIsFaceDown,
          dissolveAmount: 0,
          emissiveBoost: 0.48 * (1 - u * 0.35),
          sheenSweep: u,
          ghostMix: endGhost,
          opacity: 1,
          hitFlash: 0,
          fractureAmount: 0,
          mulliganMark: 0,
          poseFlags: frame.endPoseFlags,
        };
      }

      const rawU = (p - holdEnd) / Math.max(0.01, 1 - holdEnd);
      const backU = easeOutBack(rawU, 1.15);
      const springSettle = evaluateSpring01(rawU, profile.springStiffness, profile.springDamping, 0.45);
      const bez = buildDrawTuckBezier(anchors, profile);
      const sample = sampleCubicBezier3D(bez.p0, bez.p1, bez.p2, bez.p3, clamp01(backU));
      const overshoot = Math.max(0, backU - 1);
      const bank = deriveAerodynamicBank(
        sample.prevTangent,
        sample.tangent,
        { x: 0, y: 0, z: 1 },
        0.18 * profile.bankFactor,
        1.1 * profile.bankFactor,
        0.2,
        0.2,
      );
      const rot = lerpVec3(anchors.inspectRot, anchors.endRot, clamp01(springSettle));
      return {
        position: {
          x: sample.position.x + sample.tangent.x * overshoot * 0.35,
          y: sample.position.y + sample.tangent.y * overshoot * 0.35,
          z: sample.position.z + sample.tangent.z * overshoot * 0.35,
        },
        rotation: {
          x: rot.x + bank.pitch * (1 - rawU),
          y: rot.y + bank.roll * (1 - rawU),
          z: rot.z,
        },
        scale: lerpVec3(anchors.inspectScale, anchors.endScale, clamp01(springSettle)),
        frontVisible: !endIsFaceDown,
        dissolveAmount: 0,
        emissiveBoost: (1 - rawU) * 0.25,
        sheenSweep: 0,
        ghostMix: endGhost,
        opacity: 1,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: frame.endPoseFlags,
      };
    }

    case ECardMotionKind.PlaceSlam: {
      // Beat 1 (0.00 -> 0.34, OutCubic Bezier): Sweep up to apex target + (0, +1.15, -0.15), pitching -14 deg
      // Beat 2 (0.34 -> 0.46): Dramatic Apex Hang-Time (scale 1.0 -> 1.12, +120ms for Epic/Mythic)
      // Beat 3 (0.46 -> 0.64, InExpo): Accelerating slam to target.y, pitch -14 deg -> +4 deg
      // Beat 4 (0.64 -> 1.00, evaluateSpring01(420, 24)): Micro squash-stretch (1.06 / 0.94) -> exact (1, 1, 1)
      const beats = resolvePlaceSlamBeats(profile, frame.rarityTier);
      const bez = buildPlaceLiftBezier(anchors, profile);
      const apexPos = bez.p3;
      const windupPitch = -0.2443; // -14 degrees
      const slapPitch = 0.0698; // +4 degrees nose-first slap

      if (p < beats.liftEnd) {
        const localP = p / Math.max(0.01, beats.liftEnd);
        const u = easeOutCubic(localP);
        const sample = sampleCubicBezier3D(bez.p0, bez.p1, bez.p2, bez.p3, u);
        const bank = deriveAerodynamicBank(
          sample.prevTangent,
          sample.tangent,
          { x: 0, y: 0, z: -1 },
          0.16 * profile.bankFactor,
          1.2 * profile.bankFactor,
          0.22,
          0.22,
        );
        const rot = lerpVec3(anchors.startRot, anchors.endRot, u);
        return {
          position: sample.position,
          rotation: {
            x: rot.x + windupPitch * u,
            y: rot.y,
            z: rot.z + bank.roll * (1 - u * 0.4),
          },
          scale: lerpVec3(anchors.startScale, { x: 1.04, y: 1.04, z: 1.04 }, u),
          frontVisible: !endIsFaceDown,
          dissolveAmount: 0,
          emissiveBoost: u * 0.55,
          sheenSweep: u * 0.45,
          ghostMix: lerp(startGhost, endGhost, u),
          opacity: 1,
          hitFlash: 0,
          fractureAmount: 0,
          mulliganMark: 0,
          poseFlags: frame.endPoseFlags,
        };
      }

      if (p < beats.hangEnd) {
        const h = (p - beats.liftEnd) / Math.max(0.01, beats.hangEnd - beats.liftEnd);
        const easeH = easeOutCubic(h);
        const sVal = lerp(1.04, 1.12, easeH);
        return {
          position: {
            x: apexPos.x,
            y: apexPos.y + Math.sin(h * Math.PI) * 0.045,
            z: apexPos.z,
          },
          rotation: {
            x: anchors.endRot.x + windupPitch - Math.sin(h * Math.PI) * 0.04,
            y: anchors.endRot.y,
            z: anchors.endRot.z,
          },
          scale: {
            x: anchors.endScale.x * sVal,
            y: anchors.endScale.y * sVal,
            z: anchors.endScale.z * sVal,
          },
          frontVisible: !endIsFaceDown,
          dissolveAmount: 0,
          emissiveBoost: 0.6 + easeH * 0.35,
          sheenSweep: 0.45 + easeH * 0.45,
          ghostMix: endGhost,
          opacity: 1,
          hitFlash: 0,
          fractureAmount: 0,
          mulliganMark: 0,
          poseFlags: frame.endPoseFlags,
        };
      }

      if (p < beats.slamPoint) {
        const raw = (p - beats.hangEnd) / Math.max(0.01, beats.slamPoint - beats.hangEnd);
        const u = easeInExpo(raw);
        return {
          position: {
            x: lerp(apexPos.x, anchors.endPos.x, u),
            y: lerp(apexPos.y, anchors.endPos.y, u),
            z: lerp(apexPos.z, anchors.endPos.z, u),
          },
          rotation: {
            x: anchors.endRot.x + lerp(windupPitch, slapPitch, u),
            y: anchors.endRot.y,
            z: anchors.endRot.z,
          },
          scale: lerpVec3(
            {
              x: anchors.endScale.x * 1.12,
              y: anchors.endScale.y * 1.12,
              z: anchors.endScale.z * 1.12,
            },
            anchors.endScale,
            u,
          ),
          frontVisible: !endIsFaceDown,
          dissolveAmount: 0,
          emissiveBoost: 0.92 + u * 0.08,
          sheenSweep: 0.9,
          ghostMix: endGhost,
          opacity: 1,
          hitFlash: 0,
          fractureAmount: 0,
          mulliganMark: 0,
          poseFlags: frame.endPoseFlags,
        };
      }

      // Beat 4 (0.64 -> 1.00): Analytical under-damped spring settle from micro squash-stretch (1.06 / 0.94)
      const s = (p - beats.slamPoint) / Math.max(0.01, 1 - beats.slamPoint);
      const sp = evaluateSpring01(s, profile.springStiffness || 420, profile.springDamping || 24, 0.42);
      const residual = 1 - sp;
      const bounceY = Math.max(0, -residual) * profile.slamBounce * 1.4;

      return {
        position: {
          x: anchors.endPos.x,
          y: anchors.endPos.y + bounceY,
          z: anchors.endPos.z,
        },
        rotation: {
          x: anchors.endRot.x + slapPitch * residual,
          y: anchors.endRot.y,
          z: anchors.endRot.z + seedTiltJitter * residual,
        },
        scale: {
          x: anchors.endScale.x * lerp(1.06, 1.0, sp),
          y: anchors.endScale.y * lerp(0.94, 1.0, sp),
          z: anchors.endScale.z * lerp(1.06, 1.0, sp),
        },
        frontVisible: !endIsFaceDown,
        dissolveAmount: 0,
        emissiveBoost: (1 - s) * 1.0,
        sheenSweep: 1 - s,
        ghostMix: endGhost,
        opacity: 1,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: frame.endPoseFlags,
      };
    }

    case ECardMotionKind.FlipReveal: {
      const startFaceDown = hasFlag(frame.startPoseFlags, ECardPoseFlags.PoseFaceDown);
      const flip = evaluateFlipPose(p, startFaceDown, endIsFaceDown, false, profile.arcLift);
      return {
        position: {
          x: lerp(anchors.startPos.x, anchors.endPos.x, p),
          y: lerp(anchors.startPos.y, anchors.endPos.y, p) + flip.liftY,
          z: lerp(anchors.startPos.z, anchors.endPos.z, p),
        },
        rotation: {
          x: anchors.endRot.x + flip.pitchX,
          y: anchors.endRot.y + flip.rollFlairZ,
          z: flip.flipAngleRad,
        },
        scale: {
          x: anchors.endScale.x * flip.scale,
          y: anchors.endScale.y * flip.scale,
          z: anchors.endScale.z * flip.scale,
        },
        frontVisible: flip.frontVisible,
        dissolveAmount: 0,
        emissiveBoost: Math.sin(p * Math.PI) * 0.9,
        sheenSweep: flip.sheenSweep,
        ghostMix: lerp(startGhost, endGhost, p),
        opacity: flip.opacity,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: flip.poseFlags,
      };
    }

    case ECardMotionKind.StandeeTransition: {
      const toStandee = hasFlag(frame.endPoseFlags, ECardPoseFlags.PoseStandee);
      const billboard = hasFlag(frame.endPoseFlags, ECardPoseFlags.PoseBillboard);
      const standee = evaluateStandeePose(p, toStandee, false, 1.66, billboard);
      return {
        position: {
          x: anchors.endPos.x,
          y: anchors.startPos.y + standee.offsetY,
          z: anchors.startPos.z + standee.offsetZ,
        },
        rotation: {
          x: standee.rotationX,
          y: anchors.endRot.y,
          z: anchors.endRot.z,
        },
        scale: {
          x: anchors.endScale.x * standee.scale,
          y: anchors.endScale.y * standee.scale,
          z: anchors.endScale.z * standee.scale,
        },
        frontVisible: !endIsFaceDown,
        dissolveAmount: 0,
        emissiveBoost: Math.sin(p * Math.PI) * 0.35,
        sheenSweep: Math.sin(p * Math.PI) * 0.6,
        ghostMix: lerp(startGhost, endGhost, p),
        opacity: 1,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: standee.poseFlags,
      };
    }

    case ECardMotionKind.GhostTransition: {
      const u = easeInOutCubic(p);
      const lift = Math.sin(p * Math.PI) * profile.arcLift;
      return {
        position: {
          x: lerp(anchors.startPos.x, anchors.endPos.x, u),
          y: lerp(anchors.startPos.y, anchors.endPos.y, u) + lift,
          z: lerp(anchors.startPos.z, anchors.endPos.z, u),
        },
        rotation: lerpVec3(anchors.startRot, anchors.endRot, u),
        scale: lerpVec3(anchors.startScale, anchors.endScale, u),
        frontVisible: !endIsFaceDown,
        dissolveAmount: 0,
        emissiveBoost: Math.sin(p * Math.PI) * 0.65,
        sheenSweep: p,
        ghostMix: lerp(startGhost, endGhost, u),
        opacity: 1,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: frame.endPoseFlags,
      };
    }

    case ECardMotionKind.RejectionRattle: {
      // 90ms horizontal rejection rattle (±0.08 X, 28 Hz decaying shake) + 320ms OutQuint return arc
      const totalDur = Math.max(180, profile.durationMs || 410);
      const rattleMs = 90;
      const rattlePhase = clamp(rattleMs / totalDur, 0.12, 0.35);

      if (p < rattlePhase) {
        const localMs = (p / rattlePhase) * rattleMs;
        const shake = evaluateShake(localMs, rattleMs, 28, 0.08, frame.seed);
        const r = p / rattlePhase;
        return {
          position: {
            x: anchors.startPos.x + shake.x,
            y: anchors.startPos.y + Math.sin(r * Math.PI) * 0.05,
            z: anchors.startPos.z,
          },
          rotation: {
            x: anchors.startRot.x,
            y: anchors.startRot.y,
            z: anchors.startRot.z + shake.x * 1.15,
          },
          scale: cloneVec3(anchors.startScale),
          frontVisible: !endIsFaceDown,
          dissolveAmount: 0,
          emissiveBoost: 0.75 * (1 - r),
          sheenSweep: 0,
          ghostMix: 0,
          opacity: 1,
          hitFlash: 0,
          fractureAmount: 0,
          mulliganMark: 0,
          poseFlags: frame.endPoseFlags,
        };
      }

      const rawU = (p - rattlePhase) / Math.max(0.01, 1 - rattlePhase);
      const u = easeOutQuint(rawU);
      const bez = buildGenericArcBezier(
        anchors.startPos,
        anchors.endPos,
        Math.max(0.38, profile.arcLift),
        0,
        anchors.entryTangent,
      );
      const sample = sampleCubicBezier3D(bez.p0, bez.p1, bez.p2, bez.p3, u);
      const bank = deriveAerodynamicBank(
        sample.prevTangent,
        sample.tangent,
        { x: 0, y: 0, z: 1 },
        0.15,
        0.9,
        0.18,
        0.18,
      );
      const rot = lerpVec3(anchors.startRot, anchors.endRot, u);
      return {
        position: sample.position,
        rotation: {
          x: rot.x + bank.pitch * (1 - rawU),
          y: rot.y + bank.roll * (1 - rawU),
          z: rot.z,
        },
        scale: lerpVec3(anchors.startScale, anchors.endScale, u),
        frontVisible: !endIsFaceDown,
        dissolveAmount: 0,
        emissiveBoost: 0,
        sheenSweep: 0,
        ghostMix: 0,
        opacity: 1,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: frame.endPoseFlags,
      };
    }

    case ECardMotionKind.AttackLunge: {
      // Beat 1 (0.00 -> 0.24, OutCubic): Windup / Coil (+0.35 Y, -0.30 back, -18 deg pitch, 0.95 squash)
      // Beat 2 (0.24 -> 0.46, InExpo low Bezier): High-speed lunge (apexY = 0.55, +24 deg pitch, 1.08 stretch)
      // Beat 3 (0.46 -> ~0.54): ~60ms Hit-Stop Freeze (±0.015 micro-vibration, hitFlash > 0)
      // Beat 4 (~0.54 -> 1.00, OutQuint medium Bezier + Spring): Graceful arc return (apexY = 0.70) & settle
      const beats = resolveAttackLungeBeats(profile);
      const dx = anchors.inspectPos.x - anchors.startPos.x;
      const dz = anchors.inspectPos.z - anchors.startPos.z;
      const dist = Math.hypot(dx, dz) || 1;
      const dirX = dx / dist;
      const dirZ = dz / dist;

      const windupPitch = -0.3142; // -18 degrees
      const lungePitch = 0.4189; // +24 degrees

      const pullPos: IVector3 = {
        x: anchors.startPos.x - dirX * 0.30,
        y: anchors.startPos.y + 0.35,
        z: anchors.startPos.z - dirZ * 0.30,
      };
      // Stop cleanly at defender's leading edge without interpenetrating
      const reach = Math.max(0.4, dist - 0.85);
      const clashPos: IVector3 = {
        x: anchors.startPos.x + dirX * reach,
        y: anchors.startPos.y + 0.28,
        z: anchors.startPos.z + dirZ * reach,
      };

      if (p < beats.windEnd) {
        const u = easeOutCubic(p / beats.windEnd);
        const squashScale = lerp(1.0, 0.95, u);
        return {
          position: lerpVec3(anchors.startPos, pullPos, u),
          rotation: {
            x: anchors.startRot.x + windupPitch * u,
            y: anchors.startRot.y,
            z: anchors.startRot.z + seedTiltJitter * u,
          },
          scale: {
            x: anchors.startScale.x * squashScale,
            y: anchors.startScale.y * squashScale,
            z: anchors.startScale.z * squashScale,
          },
          frontVisible: !endIsFaceDown,
          dissolveAmount: 0,
          emissiveBoost: u * 0.72,
          sheenSweep: u * 0.4,
          ghostMix: endGhost,
          opacity: 1,
          hitFlash: 0,
          fractureAmount: 0,
          mulliganMark: 0,
          poseFlags: frame.endPoseFlags,
        };
      }

      if (p < beats.lungeEnd) {
        const raw = (p - beats.windEnd) / Math.max(0.01, beats.lungeEnd - beats.windEnd);
        const u = easeInExpo(raw);
        const bez = buildAttackBezier(pullPos, clashPos, profile.arcLift || 0.55, profile.lateralSwing);
        const sample = sampleCubicBezier3D(bez.p0, bez.p1, bez.p2, bez.p3, u);
        const stretch = lerp(0.95, 1.08, u);
        return {
          position: sample.position,
          rotation: {
            x: anchors.startRot.x + lerp(windupPitch, lungePitch, u),
            y: anchors.startRot.y,
            z: anchors.startRot.z,
          },
          scale: {
            x: anchors.startScale.x * lerp(1.0, 0.96, u),
            y: anchors.startScale.y * stretch,
            z: anchors.startScale.z * stretch,
          },
          frontVisible: !endIsFaceDown,
          dissolveAmount: 0,
          emissiveBoost: 0.72 + u * 0.28,
          sheenSweep: 0.4 + u * 0.6,
          ghostMix: endGhost,
          opacity: 1,
          hitFlash: 0,
          fractureAmount: 0,
          mulliganMark: 0,
          poseFlags: frame.endPoseFlags,
        };
      }

      if (p < beats.hitStopEnd) {
        // ~60ms Hit-Stop contact freeze with ±0.015 micro-vibration
        const hs = (p - beats.lungeEnd) / Math.max(0.01, beats.hitStopEnd - beats.lungeEnd);
        const hitStopMs = Math.max(16, profile.hitStopMs || 60);
        const vib = evaluateShake(hs * hitStopMs, hitStopMs, 48, 0.015, frame.seed + 7);
        return {
          position: {
            x: clashPos.x + vib.x,
            y: clashPos.y + vib.y * 0.5,
            z: clashPos.z + vib.z,
          },
          rotation: {
            x: anchors.startRot.x + lungePitch,
            y: anchors.startRot.y,
            z: anchors.startRot.z,
          },
          scale: {
            x: anchors.startScale.x * 1.04,
            y: anchors.startScale.y * 1.08,
            z: anchors.startScale.z * 1.08,
          },
          frontVisible: !endIsFaceDown,
          dissolveAmount: 0,
          emissiveBoost: 1.0,
          sheenSweep: 1.0,
          ghostMix: endGhost,
          opacity: 1,
          hitFlash: 0.55 * (1 - hs * 0.5),
          fractureAmount: 0,
          mulliganMark: 0,
          poseFlags: frame.endPoseFlags,
        };
      }

      // Beat 4 (~0.54 -> 1.00): Medium return arc (apexY = 0.70, OutQuint) + spring settle
      const raw = (p - beats.hitStopEnd) / Math.max(0.01, 1 - beats.hitStopEnd);
      const u = easeOutQuint(raw);
      const sp = evaluateSpring01(raw, profile.springStiffness || 360, profile.springDamping || 26, 0.48);
      const retBez = buildAttackBezier(clashPos, anchors.endPos, 0.70, -profile.lateralSwing * 1.5);
      const sample = sampleCubicBezier3D(retBez.p0, retBez.p1, retBez.p2, retBez.p3, u);
      const bank = deriveAerodynamicBank(
        sample.prevTangent,
        sample.tangent,
        { x: dirX, y: 0, z: dirZ },
        0.16,
        1.0,
        0.2,
        0.2,
      );
      return {
        position: sample.position,
        rotation: {
          x: lerp(anchors.startRot.x + lungePitch, anchors.endRot.x, sp),
          y: lerp(anchors.startRot.y, anchors.endRot.y, sp) + bank.roll * (1 - raw),
          z: lerp(anchors.startRot.z, anchors.endRot.z, sp),
        },
        scale: lerpVec3(
          {
            x: anchors.startScale.x * 1.04,
            y: anchors.startScale.y * 1.08,
            z: anchors.startScale.z * 1.08,
          },
          anchors.endScale,
          clamp01(sp),
        ),
        frontVisible: !endIsFaceDown,
        dissolveAmount: 0,
        emissiveBoost: (1 - raw) * 0.85,
        sheenSweep: 1 - raw,
        ghostMix: endGhost,
        opacity: 1,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: frame.endPoseFlags,
      };
    }

    case ECardMotionKind.ReturnToHand: {
      // Wave 4: Explicitly reuse the PlaceSlam placement trajectory in reverse (reverse() semantics)
      const placementAnchors: ICardFlightAnchors = {
        startPos: anchors.endPos,
        startRot: anchors.endRot,
        startScale: anchors.endScale,
        inspectPos: anchors.inspectPos,
        inspectRot: anchors.inspectRot,
        inspectScale: anchors.inspectScale,
        endPos: anchors.startPos,
        endRot: anchors.startRot,
        endScale: anchors.startScale,
      };
      return evaluateReversedPlacementPose(frame, placementAnchors, {
        ...profile,
        kind: ECardMotionKind.PlaceSlam,
        slamBounce: 0.04,
      });
    }

    case ECardMotionKind.BanishDissolve: {
      const liftU = easeOutCubic(p);
      const dissolveU = smoothstep(0.08, 0.96, p);
      return {
        position: {
          x: lerp(anchors.startPos.x, anchors.endPos.x, liftU),
          y: anchors.startPos.y + profile.arcLift * liftU,
          z: lerp(anchors.startPos.z, anchors.endPos.z, liftU),
        },
        rotation: {
          x: anchors.startRot.x + liftU * 0.1,
          y: anchors.startRot.y + liftU * 0.08,
          z: anchors.startRot.z + Math.sin(p * Math.PI * 2.5) * 0.025,
        },
        scale: {
          x: anchors.startScale.x * (1 + liftU * 0.03),
          y: anchors.startScale.y * (1 + liftU * 0.03),
          z: anchors.startScale.z * (1 + liftU * 0.03),
        },
        frontVisible: !endIsFaceDown,
        dissolveAmount: dissolveU,
        emissiveBoost: Math.sin(p * Math.PI) * 1.0,
        sheenSweep: 0,
        ghostMix: endGhost,
        opacity: 1,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: frame.endPoseFlags,
      };
    }

    case ECardMotionKind.DestroyToGraveyard: {
      // Wave 4 Board Destruction -> Graveyard:
      // 0.00 -> 0.25: Shatter / Fracture Hold (Voronoi crack glow + desaturated flash + micro jitter)
      // 0.25 -> 0.70: Tumbling arc toward Graveyard pile, shrinking cleanly to pile footprint
      // 0.70 -> 1.00: Graveyard Settle face-up on top of stack
      const shatterEnd = 0.25;
      const arcEnd = 0.7;

      if (p < shatterEnd) {
        const u = p / shatterEnd;
        const jitterX = Math.sin(u * Math.PI * 10.0 + frame.seed) * 0.048 * (1 - u * 0.2);
        const jitterZ = Math.cos(u * Math.PI * 8.0 + frame.seed) * 0.036 * (1 - u * 0.2);
        return {
          position: {
            x: anchors.startPos.x + jitterX,
            y: anchors.startPos.y + easeOutCubic(u) * 0.14,
            z: anchors.startPos.z + jitterZ,
          },
          rotation: {
            x: anchors.startRot.x - u * 0.08,
            y: anchors.startRot.y,
            z: anchors.startRot.z + jitterX * 1.2,
          },
          scale: {
            x: anchors.startScale.x * (1 + Math.sin(u * Math.PI) * 0.035),
            y: anchors.startScale.y,
            z: anchors.startScale.z * (1 + Math.sin(u * Math.PI) * 0.035),
          },
          frontVisible: !endIsFaceDown,
          dissolveAmount: 0,
          emissiveBoost: 0.7 * easeOutCubic(u),
          sheenSweep: 0,
          ghostMix: startGhost,
          opacity: 1,
          hitFlash: Math.sin(u * Math.PI) * 0.45,
          fractureAmount: easeOutCubic(u),
          mulliganMark: 0,
          poseFlags: frame.startPoseFlags,
        };
      }

      if (p < arcEnd) {
        const u = easeInOutCubic((p - shatterEnd) / (arcEnd - shatterEnd));
        const curve = createArcBezierCurve(
          {
            x: anchors.startPos.x,
            y: anchors.startPos.y + 0.14,
            z: anchors.startPos.z,
          },
          anchors.endPos,
          profile.arcLift,
          profile.lateralSwing,
        );
        const pt = curve.getPointAt(u);
        const tumbleBell = Math.sin(u * Math.PI);
        const rot = lerpVec3(anchors.startRot, anchors.endRot, u);
        return {
          position: { x: pt.x, y: pt.y, z: pt.z },
          rotation: {
            x: rot.x + tumbleBell * 0.42,
            y: rot.y + tumbleBell * 0.55,
            z: rot.z + tumbleBell * 0.34,
          },
          scale: lerpVec3(anchors.startScale, anchors.endScale, u),
          frontVisible: !endIsFaceDown,
          dissolveAmount: 0,
          emissiveBoost: (1 - u) * 0.55,
          sheenSweep: 0,
          ghostMix: lerp(startGhost, endGhost, u),
          opacity: 1,
          hitFlash: 0,
          fractureAmount: lerp(1.0, 0.3, u),
          mulliganMark: 0,
          poseFlags: frame.endPoseFlags,
        };
      }

      const s = (p - arcEnd) / (1 - arcEnd);
      const decay = Math.exp(-s * 6.0);
      const bounceY = Math.abs(Math.sin(s * Math.PI * 1.4)) * profile.slamBounce * decay;
      return {
        position: {
          x: anchors.endPos.x,
          y: anchors.endPos.y + bounceY,
          z: anchors.endPos.z,
        },
        rotation: cloneVec3(anchors.endRot),
        scale: cloneVec3(anchors.endScale),
        frontVisible: !endIsFaceDown,
        dissolveAmount: 0,
        emissiveBoost: (1 - s) * 0.35,
        sheenSweep: 0,
        ghostMix: endGhost,
        opacity: 1,
        hitFlash: 0,
        fractureAmount: lerp(0.3, 0, easeOutCubic(s)),
        mulliganMark: 0,
        poseFlags: frame.endPoseFlags,
      };
    }

    case ECardMotionKind.DiscardToGraveyard: {
      // Crisp diagonal flick from Hand -> Graveyard (~420ms)
      const u = easeInOutCubic(p);
      const curve = createArcBezierCurve(
        anchors.startPos,
        anchors.endPos,
        profile.arcLift,
        profile.lateralSwing,
      );
      const pt = curve.getPointAt(u);
      const tangent = curve.getTangentAt(u);
      const rot = lerpVec3(anchors.startRot, anchors.endRot, u);
      const flickBell = Math.sin(u * Math.PI);
      return {
        position: { x: pt.x, y: pt.y, z: pt.z },
        rotation: {
          x: rot.x + flickBell * 0.16,
          y: rot.y + tangent.x * profile.bankFactor * flickBell,
          z: rot.z + flickBell * 0.38,
        },
        scale: lerpVec3(anchors.startScale, anchors.endScale, u),
        frontVisible: !endIsFaceDown,
        dissolveAmount: 0,
        emissiveBoost: flickBell * 0.62,
        sheenSweep: u,
        ghostMix: 0,
        opacity: 1,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: frame.endPoseFlags,
      };
    }

    case ECardMotionKind.MillToGraveyard: {
      // Tight flip-over arc directly from Deck top -> Graveyard (~520ms)
      // Flips face-up strictly at the apex (rotationZ <= PI / 2)
      const u = easeInOutCubic(p);
      const curve = createArcBezierCurve(
        anchors.startPos,
        anchors.endPos,
        profile.arcLift,
        profile.lateralSwing,
      );
      const pt = curve.getPointAt(u);
      const flipZ = endIsFaceDown ? Math.PI : lerp(Math.PI, 0, u);
      const frontVisible = !endIsFaceDown && Math.abs(flipZ) <= Math.PI * 0.5;
      const bell = Math.sin(u * Math.PI);
      return {
        position: { x: pt.x, y: pt.y, z: pt.z },
        rotation: {
          x: lerp(anchors.startRot.x, anchors.endRot.x, u) + profile.inspectTiltX * bell,
          y: lerp(anchors.startRot.y, anchors.endRot.y, u) + profile.inspectTiltZ * bell,
          z: flipZ,
        },
        scale: lerpVec3(anchors.startScale, anchors.endScale, u),
        frontVisible,
        dissolveAmount: 0,
        emissiveBoost: bell * 0.72,
        sheenSweep: frontVisible ? smoothstep(0.5, 0.92, u) : 0,
        ghostMix: 0,
        opacity: 1,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: frontVisible ? ECardPoseFlags.PoseFlat : ECardPoseFlags.PoseFaceDown,
      };
    }

    case ECardMotionKind.MulliganReturn: {
      // 0.00 -> 0.28: Slight lift with amber "Return" rim tag
      // 0.28 -> 1.00: Crisp sweep back into Deck top, flipping face-down smoothly
      const markEnd = 0.28;
      const startFaceDown = hasFlag(frame.startPoseFlags, ECardPoseFlags.PoseFaceDown);
      if (p < markEnd) {
        const u = easeOutCubic(p / markEnd);
        return {
          position: {
            x: anchors.startPos.x,
            y: anchors.startPos.y + u * 0.28,
            z: anchors.startPos.z - u * 0.12,
          },
          rotation: cloneVec3(anchors.startRot),
          scale: {
            x: anchors.startScale.x * (1 + u * 0.04),
            y: anchors.startScale.y * (1 + u * 0.04),
            z: anchors.startScale.z * (1 + u * 0.04),
          },
          frontVisible: !startFaceDown,
          dissolveAmount: 0,
          emissiveBoost: u * 0.45,
          sheenSweep: u * 0.5,
          ghostMix: 0,
          opacity: 1,
          hitFlash: 0,
          fractureAmount: 0,
          mulliganMark: u,
          poseFlags: frame.startPoseFlags,
        };
      }

      const u = easeInOutCubic((p - markEnd) / (1 - markEnd));
      const curve = createArcBezierCurve(
        {
          x: anchors.startPos.x,
          y: anchors.startPos.y + 0.28,
          z: anchors.startPos.z - 0.12,
        },
        anchors.endPos,
        profile.arcLift,
        profile.lateralSwing,
      );
      const pt = curve.getPointAt(u);
      const flipZ = startFaceDown ? Math.PI : lerp(0, Math.PI, u);
      const frontVisible = !startFaceDown && Math.abs(flipZ) <= Math.PI * 0.5;
      return {
        position: { x: pt.x, y: pt.y, z: pt.z },
        rotation: {
          x: lerp(anchors.startRot.x, anchors.endRot.x, u),
          y: lerp(anchors.startRot.y, anchors.endRot.y, u),
          z: flipZ,
        },
        scale: lerpVec3(anchors.startScale, anchors.endScale, u),
        frontVisible,
        dissolveAmount: 0,
        emissiveBoost: (1 - u) * 0.45,
        sheenSweep: 0,
        ghostMix: 0,
        opacity: 1,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 1 - u,
        poseFlags: frontVisible ? ECardPoseFlags.PoseBillboard : ECardPoseFlags.PoseFaceDown,
      };
    }

    case ECardMotionKind.ScryPeek: {
      // Deck top (face-down) -> Curved camera-facing mid-screen Inspection Arc (face-up)
      const u = easeOutCubic(p);
      const curve = createArcBezierCurve(
        anchors.startPos,
        anchors.endPos,
        profile.arcLift,
        profile.lateralSwing,
      );
      const pt = curve.getPointAt(u);
      const startFaceDown = hasFlag(frame.startPoseFlags, ECardPoseFlags.PoseFaceDown);
      const flipZ = startFaceDown
        ? endIsFaceDown
          ? Math.PI
          : lerp(Math.PI, anchors.endRot.z, easeInOutCubic(p))
        : lerp(anchors.startRot.z, anchors.endRot.z, u);
      const frontVisible = startFaceDown
        ? !endIsFaceDown && Math.abs(flipZ) <= Math.PI * 0.5
        : !endIsFaceDown;
      return {
        position: { x: pt.x, y: pt.y, z: pt.z },
        rotation: {
          x: lerp(anchors.startRot.x, anchors.endRot.x, u),
          y: lerp(anchors.startRot.y, anchors.endRot.y, u),
          z: flipZ,
        },
        scale: lerpVec3(anchors.startScale, anchors.endScale, u),
        frontVisible,
        dissolveAmount: 0,
        emissiveBoost: Math.sin(p * Math.PI) * 0.65,
        sheenSweep: frontVisible ? smoothstep(0.45, 0.95, p) : 0,
        ghostMix: 0,
        opacity: 1,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: frontVisible ? ECardPoseFlags.PoseBillboard : ECardPoseFlags.PoseFaceDown,
      };
    }

    case ECardMotionKind.ScryToBottom: {
      // Arcs smoothly outward and UNDERNEATH the Deck stack with downward slip
      const slipStart = 0.62;
      const sideSlipPos: IVector3 = {
        x: anchors.endPos.x + profile.lateralSwing,
        y: anchors.endPos.y + 0.06,
        z: anchors.endPos.z + 0.35,
      };
      if (p < slipStart) {
        const u = easeInOutCubic(p / slipStart);
        const curve = createArcBezierCurve(anchors.startPos, sideSlipPos, profile.arcLift, 0.3);
        const pt = curve.getPointAt(u);
        const flipZ = lerp(anchors.startRot.z, Math.PI, u);
        const frontVisible = Math.abs(flipZ) <= Math.PI * 0.5;
        return {
          position: { x: pt.x, y: pt.y, z: pt.z },
          rotation: {
            x: lerp(anchors.startRot.x, anchors.endRot.x, u),
            y: lerp(anchors.startRot.y, anchors.endRot.y, u),
            z: flipZ,
          },
          scale: lerpVec3(anchors.startScale, anchors.endScale, u),
          frontVisible,
          dissolveAmount: 0,
          emissiveBoost: Math.sin(u * Math.PI) * 0.45,
          sheenSweep: 0,
          ghostMix: 0,
          opacity: 1,
          hitFlash: 0,
          fractureAmount: 0,
          mulliganMark: 0,
          poseFlags: frontVisible ? ECardPoseFlags.PoseBillboard : ECardPoseFlags.PoseFaceDown,
        };
      }
      // Glide cleanly underneath the bottom of the Deck stack
      const u = easeOutCubic((p - slipStart) / (1 - slipStart));
      return {
        position: lerpVec3(sideSlipPos, anchors.endPos, u),
        rotation: cloneVec3(anchors.endRot),
        scale: cloneVec3(anchors.endScale),
        frontVisible: false,
        dissolveAmount: 0,
        emissiveBoost: (1 - u) * 0.3,
        sheenSweep: 0,
        ghostMix: 0,
        opacity: 1,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: ECardPoseFlags.PoseFaceDown,
      };
    }

    case ECardMotionKind.TutorReveal: {
      // Vertical rise out of Deck -> ~500ms Hero mid-screen Reveal pause with sheen & halo -> Arc into Hand/Board
      const riseEnd = clamp01(profile.revealEnterRatio || 0.3);
      const holdEnd = clamp01(riseEnd + (profile.revealHoldRatio || 0.4));
      const startFaceDown = hasFlag(frame.startPoseFlags, ECardPoseFlags.PoseFaceDown);

      if (p < riseEnd) {
        const u = easeOutCubic(p / riseEnd);
        const curve = createArcBezierCurve(
          anchors.startPos,
          anchors.inspectPos,
          profile.arcLift,
          profile.lateralSwing,
        );
        const pt = curve.getPointAt(u);
        const flipZ = startFaceDown
          ? endIsFaceDown
            ? Math.PI
            : lerp(Math.PI, anchors.inspectRot.z, easeInOutCubic(u))
          : lerp(anchors.startRot.z, anchors.inspectRot.z, u);
        const frontVisible = startFaceDown
          ? !endIsFaceDown && Math.abs(flipZ) <= Math.PI * 0.5
          : !endIsFaceDown;
        return {
          position: { x: pt.x, y: pt.y, z: pt.z },
          rotation: {
            x: lerp(anchors.startRot.x, anchors.inspectRot.x, u),
            y: lerp(anchors.startRot.y, anchors.inspectRot.y, u),
            z: flipZ,
          },
          scale: lerpVec3(anchors.startScale, anchors.inspectScale, u),
          frontVisible,
          dissolveAmount: 0,
          emissiveBoost: u * 0.95,
          sheenSweep: frontVisible ? smoothstep(0.45, 1.0, u) : 0,
          ghostMix: 0,
          opacity: 1,
          hitFlash: 0,
          fractureAmount: 0,
          mulliganMark: 0,
          poseFlags: frontVisible ? ECardPoseFlags.PoseBillboard : ECardPoseFlags.PoseFaceDown,
        };
      }

      if (p < holdEnd) {
        const u = (p - riseEnd) / Math.max(0.01, holdEnd - riseEnd);
        const sway = Math.sin(u * Math.PI);
        return {
          position: {
            x: anchors.inspectPos.x,
            y: anchors.inspectPos.y + sway * 0.1,
            z: anchors.inspectPos.z,
          },
          rotation: {
            x: anchors.inspectRot.x + profile.inspectTiltX * sway,
            y: anchors.inspectRot.y + Math.sin(u * Math.PI * 2) * 0.08,
            z: endIsFaceDown ? Math.PI : anchors.inspectRot.z + profile.inspectTiltZ * sway,
          },
          scale: {
            x: anchors.inspectScale.x * (1 + sway * 0.045),
            y: anchors.inspectScale.y * (1 + sway * 0.045),
            z: anchors.inspectScale.z * (1 + sway * 0.045),
          },
          frontVisible: !endIsFaceDown,
          dissolveAmount: 0,
          emissiveBoost: 0.78 + sway * 0.22,
          sheenSweep: endIsFaceDown ? 0 : u,
          ghostMix: 0,
          opacity: 1,
          hitFlash: 0,
          fractureAmount: 0,
          mulliganMark: 0,
          poseFlags: endIsFaceDown ? ECardPoseFlags.PoseFaceDown : ECardPoseFlags.PoseBillboard,
        };
      }

      const u = easeInOutCubic((p - holdEnd) / Math.max(0.01, 1 - holdEnd));
      const curve = createArcBezierCurve(
        anchors.inspectPos,
        anchors.endPos,
        profile.arcLift * 0.32,
        -profile.lateralSwing * 0.35,
      );
      const pt = curve.getPointAt(u);
      return {
        position: { x: pt.x, y: pt.y, z: pt.z },
        rotation: lerpVec3(anchors.inspectRot, anchors.endRot, u),
        scale: lerpVec3(anchors.inspectScale, anchors.endScale, u),
        frontVisible: !endIsFaceDown,
        dissolveAmount: 0,
        emissiveBoost: (1 - u) * 0.55,
        sheenSweep: endIsFaceDown ? 0 : 1 - u,
        ghostMix: endGhost,
        opacity: 1,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: frame.endPoseFlags,
      };
    }

    case ECardMotionKind.UntapWave:
    case ECardMotionKind.TapExhaust: {
      // Tactile felt-turn hop (+0.12 Y via sin(p * PI)) + OutBack(1.25) Y-rotation (0 <-> -90 deg or -45 deg cant)
      const u = easeOutBack(p, 1.25);
      const hopY = Math.sin(p * Math.PI) * (profile.arcLift > 0 ? profile.arcLift : 0.12);
      const scalePulse = 1 + Math.sin(p * Math.PI) * 0.04;
      return {
        position: {
          x: lerp(anchors.startPos.x, anchors.endPos.x, clamp01(p)),
          y: lerp(anchors.startPos.y, anchors.endPos.y, clamp01(p)) + hopY,
          z: lerp(anchors.startPos.z, anchors.endPos.z, clamp01(p)),
        },
        rotation: {
          x: lerp(anchors.startRot.x, anchors.endRot.x, clamp01(u)),
          y: lerp(anchors.startRot.y, anchors.endRot.y, u),
          z: lerp(anchors.startRot.z, anchors.endRot.z, u),
        },
        scale: {
          x: anchors.endScale.x * scalePulse,
          y: anchors.endScale.y * scalePulse,
          z: anchors.endScale.z * scalePulse,
        },
        frontVisible: !endIsFaceDown,
        dissolveAmount: 0,
        emissiveBoost: Math.sin(p * Math.PI) * 0.72,
        sheenSweep: p,
        ghostMix: endGhost,
        opacity: 1,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: frame.endPoseFlags,
      };
    }

    default: {
      const u = easeOutCubic(p);
      return {
        position: lerpVec3(anchors.startPos, anchors.endPos, u),
        rotation: lerpVec3(anchors.startRot, anchors.endRot, u),
        scale: lerpVec3(anchors.startScale, anchors.endScale, u),
        frontVisible: !endIsFaceDown,
        dissolveAmount: 0,
        emissiveBoost: 0,
        sheenSweep: 0,
        ghostMix: lerp(startGhost, endGhost, u),
        opacity: 1,
        hitFlash: 0,
        fractureAmount: 0,
        mulliganMark: 0,
        poseFlags: frame.endPoseFlags,
      };
    }
  }
}
