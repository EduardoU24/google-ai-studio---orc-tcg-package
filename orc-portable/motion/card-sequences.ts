/**
 * OpenRollClient (ORC) — Composable `@openrollclient/tweens` Card Choreography Engine
 *
 * Strictly pure, headless, zero Three.js / React / DOM imports.
 * Composes every Wave 1–4 + Chain/Stack TCG card choreography sequence as pure data
 * (`ITweenSequenceSpec`) via `TweenEngine.create(...)`:
 *  - Registered scopes:
 *      1. `'card-pose'`      — scalar/vector card motion channels
 *      2. `'vfx'`            — impact pulse, ring burst, camera/board shake
 *      3. `'camera-impulse'` — additive-only `{ posOffset, fovOffset, rollOffset }`
 *                              micro-drama (zeroed automatically under `reducedMotion`)
 *  - Authored `TWEEN_STEP_KIND_CUE` beats at exact timeline ratios routed through
 *    `CueRouter` to `TcgVfxRealizer` (`IVfxCueSink`) + `onCue(cueId, payload)` for
 *    `orc.audio` and `orc.haptics` binding on port.
 *  - Timeline scrubber maps directly to `playback.seek(ms)`.
 *  - Return-to-Hand / Flip-Hide / Standee-to-Flat reuse forward sequences via
 *    `playback.reverse()` — zero duplicated reverse recipes.
 *  - Compile-time inspection via `compilePass` & `isDeterministic`.
 */

import { hasFlag } from '@openrollclient/flags/core';
import { RngNoise, rngStream, type IRngStream } from '@openrollclient/rng';
import {
  compilePass,
  ETweenEase,
  ETweenPlaybackFlags,
  ETweenTimeDomain,
  ETweenValueChannelFlags,
  isDeterministic,
  TWEEN_BINDING_SUBJECT,
  TWEEN_CONTEXT_DEFAULTS,
  TWEEN_CURVE_SHAKE_ENVELOPE,
  TWEEN_DRIVE_CURVE_DEFAULTS,
  TWEEN_DRIVE_SHAKE_DEFAULTS,
  TWEEN_DRIVE_SPRING_DEFAULTS,
  TWEEN_PAYLOAD_EMPTY,
  TWEEN_SEQUENCE_OPTIONS_DEFAULTS,
  TWEEN_SPRING_CLAMP_OPEN,
  TWEEN_STEP_DEFAULTS,
  TWEEN_STEP_KIND_CUE,
  TWEEN_VALUE_ZERO,
  TweenEngine,
  type ITweenBinding,
  type ITweenPlayback,
  type ITweenSequenceSpec,
  type ITweenStepSpec,
  type ITweenTimeline,
  type ITweenValue,
} from '@openrollclient/tweens';
import {
  ECardCueKind,
  ECardMotionKind,
  ERarityTier,
  EVfxEnergyFamily,
  type ICameraImpulseState,
  type ICardMotionProfile,
  type ICompiledCueMarker,
  type ICompiledSequenceReport,
  type ISpellStackLinkSpec,
  type ITimelineCueLogEntry,
  type IVector3,
  type IVfxCueSink,
} from '../contracts';
import {
  CARD_CUE_DESCRIPTORS,
  CueRouter,
  extractCompiledCueMarkers,
  type ICueDispatchContext,
  type TTimelineCueHandler,
} from './cues';
import { computeSpellStackCueSchedule } from './spell-stack';

// ---------------------------------------------------------------------------
// Scope Channel Snapshots (Owned by OrcCardTweenController, written by scopes)
// ---------------------------------------------------------------------------

export interface ICardPoseScopeState {
  /** 0..1 primary path/timeline scalar written by `'card-pose'` scope. */
  pathProgress: number;
  /** Lift / overshoot scalar driven by Curve or Spring. */
  lift: number;
  /** Spring-driven scale / settle response (1 = rest). */
  settleSpring: number;
  /** Flip / cant angle scalar (0..1 normalized). */
  flipProgress: number;
  /** Local card micro-rattle / hit recoil vector from Shake drive. */
  rattle: IVector3;
}

export interface IVfxScopeState {
  /** Camera / board trauma shake offset written by `'vfx'` Shake drive. */
  cameraShake: IVector3;
  /** 0..1 emissive pulse scalar written by `'vfx'` Curve drive. */
  emissivePulse: number;
  /** 0..1 shockwave / aura energy scalar written by `'vfx'` Curve drive. */
  impactEnergy: number;
  /** Last cue emitted on the active timeline. */
  lastCue: string;
}

export interface ICardSequenceStepSnapshot {
  /** Normalized 0..1 timeline position (always runs 0->1 along the forward spec). */
  forwardProgress01: number;
  /** Normalized 0..1 scrubber position (0->1 in the active play direction, including reverse). */
  scrubberProgress01: number;
  /** Pass-local elapsed ms reported by `ITweenPlayback.elapsedMs`. */
  elapsedMs: number;
  /** Compiled duration in ms from `compilePass`. */
  durationMs: number;
  isPlaying: boolean;
  isPaused: boolean;
  isCompleted: boolean;
  isReversing: boolean;
  cardPose: ICardPoseScopeState;
  vfx: IVfxScopeState;
  /** Additive-only camera impulse micro-drama (zeroed under reducedMotion). */
  cameraImpulse: ICameraImpulseState;
  cueMarkers: ICompiledCueMarker[];
  cueLog: ITimelineCueLogEntry[];
  report: ICompiledSequenceReport;
}

export interface IBuildCardSequenceOptions {
  /** Optional spell stack links when building `ECardMotionKind.SpellChainStack`. */
  stackLinks?: readonly ISpellStackLinkSpec[];
  /** When true on `ECardMotionKind.SpellCast`, emits `spell.counter.shatter` on mid-flight interrupt. */
  isCounterSpell?: boolean;
}

// ---------------------------------------------------------------------------
// Helpers to Author Pure ITweenValue & ITweenStepSpec Records
// ---------------------------------------------------------------------------

function scalarVal(v: number): ITweenValue {
  return {
    ...TWEEN_VALUE_ZERO,
    channels: ETweenValueChannelFlags.Scalar,
    scalar: v,
  };
}

function vectorVal(x: number, y: number, z: number): ITweenValue {
  return {
    ...TWEEN_VALUE_ZERO,
    channels: ETweenValueChannelFlags.Vector,
    vector: { x, y, z },
  };
}

function cueStep(id: string, cueId: string): ITweenStepSpec {
  return {
    ...TWEEN_STEP_DEFAULTS,
    id,
    kindId: TWEEN_STEP_KIND_CUE,
    payload: {
      ...TWEEN_PAYLOAD_EMPTY,
      ref: cueId,
    },
  };
}

function curveStep(
  id: string,
  scopeId: 'card-pose' | 'vfx' | 'camera-impulse',
  property: string,
  from: number,
  to: number,
  durationMs: number,
  ease: ETweenEase,
  delayMs = 0,
): ITweenStepSpec {
  return {
    ...TWEEN_STEP_DEFAULTS,
    id,
    binding: {
      ...TWEEN_BINDING_SUBJECT,
      scopeId,
      property,
    },
    timing: {
      ...TWEEN_STEP_DEFAULTS.timing,
      delayMs: Math.max(0, Math.round(delayMs)),
    },
    drive: {
      ...TWEEN_DRIVE_CURVE_DEFAULTS,
      durationMs: Math.max(16, Math.round(durationMs)),
      from: scalarVal(from),
      to: scalarVal(to),
      curve: {
        ...TWEEN_DRIVE_CURVE_DEFAULTS.curve,
        ease,
      },
    },
  };
}

function springStep(
  id: string,
  scopeId: 'card-pose' | 'vfx' | 'camera-impulse',
  property: string,
  from: number,
  to: number,
  durationMs: number,
  stiffness: number,
  damping: number,
  delayMs = 0,
): ITweenStepSpec {
  const omega = Math.sqrt(Math.max(1, stiffness));
  const frequency = Math.max(1, omega / (Math.PI * 2));
  const zeta = Math.min(1, Math.max(0.05, damping / (2 * omega)));

  return {
    ...TWEEN_STEP_DEFAULTS,
    id,
    binding: {
      ...TWEEN_BINDING_SUBJECT,
      scopeId,
      property,
    },
    timing: {
      ...TWEEN_STEP_DEFAULTS.timing,
      delayMs: Math.max(0, Math.round(delayMs)),
    },
    drive: {
      ...TWEEN_DRIVE_SPRING_DEFAULTS,
      durationMs: Math.max(16, Math.round(durationMs)),
      from: scalarVal(from),
      to: scalarVal(to),
      spring: {
        ...TWEEN_DRIVE_SPRING_DEFAULTS.spring,
        frequency,
        damping: zeta,
        clamp: TWEEN_SPRING_CLAMP_OPEN,
      },
    },
  };
}

function shakeStep(
  id: string,
  scopeId: 'card-pose' | 'vfx' | 'camera-impulse',
  property: string,
  amplitude: number,
  speedHz: number,
  durationMs: number,
  direction: IVector3,
  delayMs = 0,
): ITweenStepSpec {
  return {
    ...TWEEN_STEP_DEFAULTS,
    id,
    binding: {
      ...TWEEN_BINDING_SUBJECT,
      scopeId,
      property,
    },
    timing: {
      ...TWEEN_STEP_DEFAULTS.timing,
      delayMs: Math.max(0, Math.round(delayMs)),
    },
    drive: {
      ...TWEEN_DRIVE_SHAKE_DEFAULTS,
      durationMs: Math.max(16, Math.round(durationMs)),
      from: vectorVal(0, 0, 0),
      to: vectorVal(0, 0, 0),
      shake: {
        ...TWEEN_DRIVE_SHAKE_DEFAULTS.shake,
        speed: Math.max(1, speedHz),
        amplitude,
        direction: { x: direction.x, y: direction.y, z: direction.z },
        altDirection: { x: -direction.x, y: direction.y * 0.5, z: -direction.z },
        envelope: TWEEN_CURVE_SHAKE_ENVELOPE,
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Spec ID & Duration Helpers
// ---------------------------------------------------------------------------

export function getMotionSpecId(kind: ECardMotionKind): string {
  switch (kind) {
    case ECardMotionKind.DrawReveal:
      return 'tcg.card.draw_reveal';
    case ECardMotionKind.PlaceSlam:
      return 'tcg.card.place_slam';
    case ECardMotionKind.FlipReveal:
      return 'tcg.card.flip_reveal';
    case ECardMotionKind.StandeeTransition:
      return 'tcg.card.standee_transition';
    case ECardMotionKind.AttackLunge:
      return 'tcg.card.attack_lunge';
    case ECardMotionKind.ReturnToHand:
      return 'tcg.card.place_slam';
    case ECardMotionKind.BanishDissolve:
      return 'tcg.card.banish_dissolve';
    case ECardMotionKind.GhostTransition:
      return 'tcg.card.ghost_transition';
    case ECardMotionKind.RejectionRattle:
      return 'tcg.card.rejection_rattle';
    case ECardMotionKind.DestroyToGraveyard:
      return 'tcg.card.destroy_graveyard';
    case ECardMotionKind.DiscardToGraveyard:
      return 'tcg.card.discard_graveyard';
    case ECardMotionKind.MillToGraveyard:
      return 'tcg.card.mill_graveyard';
    case ECardMotionKind.MulliganReturn:
      return 'tcg.card.mulligan_return';
    case ECardMotionKind.ScryPeek:
      return 'tcg.card.scry_peek';
    case ECardMotionKind.ScryToBottom:
      return 'tcg.card.scry_to_bottom';
    case ECardMotionKind.TutorReveal:
      return 'tcg.card.tutor_reveal';
    case ECardMotionKind.UntapWave:
      return 'tcg.card.untap_wave';
    case ECardMotionKind.TapExhaust:
      return 'tcg.card.tap_exhaust';
    case ECardMotionKind.SpellCast:
      return 'tcg.spell.cast_sequence';
    case ECardMotionKind.SpellChainStack:
      return 'tcg.spell.chain_stack';
    default:
      return 'tcg.card.idle';
  }
}

/**
 * Resolves the effective sequence duration (honoring Epic/Mythic +120ms apex hang on PlaceSlam).
 */
export function resolveMotionDurationMs(
  kind: ECardMotionKind,
  profile: ICardMotionProfile,
  rarityTier: ERarityTier = ERarityTier.Common,
): number {
  const base = Math.max(60, Math.round(profile.durationMs));
  if (
    kind === ECardMotionKind.PlaceSlam &&
    (rarityTier === ERarityTier.Epic || rarityTier === ERarityTier.Mythic)
  ) {
    return base + 120;
  }
  return base;
}

// ---------------------------------------------------------------------------
// Composable Sequence Builder (`builder.append`, `join`, `insert`, `TWEEN_STEP_KIND_CUE`)
// ---------------------------------------------------------------------------

/**
 * Builds a deterministic, serializable `ITweenSequenceSpec` for any Wave 1–4 + Chain/Stack motion.
 * Emits exact authored `TWEEN_STEP_KIND_CUE` beats and `'camera-impulse'` additive micro-drama.
 */
export function buildCardMotionSequence(
  engine: TweenEngine,
  kind: ECardMotionKind,
  profile: ICardMotionProfile,
  rarityTier: ERarityTier = ERarityTier.Common,
  seedLabel = 'tcg-seq',
  extra?: IBuildCardSequenceOptions,
): ITweenSequenceSpec {
  const totalMs = resolveMotionDurationMs(kind, profile, rarityTier);
  const specId = getMotionSpecId(kind);
  const builder = engine.create({
    ...TWEEN_SEQUENCE_OPTIONS_DEFAULTS,
    id: specId,
    domain: ETweenTimeDomain.Scaled,
    seedLabel,
  });

  const at = (ratio01: number): number => Math.round(totalMs * Math.min(1, Math.max(0, ratio01)));

  switch (kind) {
    case ECardMotionKind.DrawReveal: {
      const enterMs = Math.max(80, Math.round(totalMs * Math.max(0.18, profile.revealEnterRatio)));
      const holdMs = Math.max(80, Math.round(totalMs * Math.max(0.15, profile.revealHoldRatio)));
      const tuckMs = Math.max(80, totalMs - enterMs - holdMs);

      builder
        .append(
          curveStep('draw.peel', 'card-pose', 'pathProgress', 0, 0.28, enterMs, ETweenEase.OutQuintic),
        )
        .join(
          curveStep('draw.flip', 'card-pose', 'flipProgress', 0, 1, enterMs * 0.85, ETweenEase.InOutCubic, enterMs * 0.12),
        )
        .join(
          curveStep('draw.spark', 'vfx', 'emissivePulse', 0, 0.85, enterMs, ETweenEase.OutCubic),
        )
        .append(
          curveStep('draw.inspect_hold', 'card-pose', 'pathProgress', 0.28, 0.68, holdMs, ETweenEase.Linear),
        )
        .join(
          curveStep('draw.inspect_drift', 'card-pose', 'lift', 1.0, 1.04, holdMs, ETweenEase.InOutSinusoidal),
        )
        .append(
          curveStep('draw.tuck', 'card-pose', 'pathProgress', 0.68, 1.0, tuckMs, ETweenEase.OutOverhead),
        )
        .join(
          springStep(
            'draw.settle_spring',
            'card-pose',
            'settleSpring',
            1.08,
            1.0,
            tuckMs,
            profile.springStiffness,
            profile.springDamping,
          ),
        )
        // Exact authored Draw beats: 0.00, 0.16, 0.28, 0.96
        .insert(at(0.0), cueStep('cue.draw.peel', CARD_CUE_DESCRIPTORS[ECardCueKind.CardPeel].cueId))
        .insert(
          at(0.16),
          cueStep('cue.draw.flip_mid', CARD_CUE_DESCRIPTORS[ECardCueKind.CardFlipMidpoint].cueId),
        )
        .insert(
          at(0.28),
          cueStep('cue.draw.sheen', CARD_CUE_DESCRIPTORS[ECardCueKind.CardRevealSheen].cueId),
        )
        .insert(
          at(0.96),
          cueStep('cue.draw.tuck', CARD_CUE_DESCRIPTORS[ECardCueKind.CardHandTuck].cueId),
        );
      break;
    }

    case ECardMotionKind.PlaceSlam:
    case ECardMotionKind.ReturnToHand: {
      const isMythic = rarityTier === ERarityTier.Mythic;
      const isHighRarity = rarityTier === ERarityTier.Epic || isMythic;
      const climbMs = Math.round(totalMs * 0.34);
      const hangMs = Math.round(totalMs * (isHighRarity ? 0.18 : 0.12));
      const dropEndMs = at(0.64);
      const dropMs = Math.max(60, dropEndMs - climbMs - hangMs);
      const settleMs = Math.max(60, totalMs - climbMs - hangMs - dropMs);

      builder
        .append(
          curveStep('slam.lift', 'card-pose', 'pathProgress', 0, 0.34, climbMs, ETweenEase.OutCubic),
        )
        .join(
          curveStep('slam.arc_height', 'card-pose', 'lift', 0, profile.arcLift, climbMs, ETweenEase.OutCubic),
        )
        .append(
          curveStep('slam.hang', 'card-pose', 'pathProgress', 0.34, 0.46, hangMs, ETweenEase.Linear),
        )
        .join(
          curveStep('slam.apex_glow', 'vfx', 'emissivePulse', 0.25, isHighRarity ? 1.0 : 0.65, hangMs, ETweenEase.OutSinusoidal),
        )
        .append(
          curveStep('slam.drop', 'card-pose', 'pathProgress', 0.46, 0.64, dropMs, ETweenEase.InExponential),
        )
        .join(
          curveStep('slam.drop_height', 'card-pose', 'lift', profile.arcLift, 0, dropMs, ETweenEase.InExponential),
        )
        .append(
          springStep(
            'slam.settle_spring',
            'card-pose',
            'settleSpring',
            0.84,
            1.0,
            settleMs,
            profile.springStiffness,
            profile.springDamping,
          ),
        )
        .join(
          curveStep('slam.settle_path', 'card-pose', 'pathProgress', 0.64, 1.0, settleMs, ETweenEase.OutCubic),
        )
        .join(
          curveStep('slam.shockwave', 'vfx', 'impactEnergy', 1.0, 0.0, settleMs, ETweenEase.OutQuintic),
        )
        .join(
          shakeStep(
            'slam.camera_shake',
            'vfx',
            'cameraShake',
            isHighRarity ? 0.14 : 0.07,
            34,
            Math.min(180, settleMs),
            { x: 0.7, y: 1.0, z: 0.5 },
          ),
        )
        // Exact authored Placement / Slam beats: 0.00, 0.34, 0.64
        .insert(at(0.0), cueStep('cue.slam.lift', CARD_CUE_DESCRIPTORS[ECardCueKind.CardLift].cueId))
        .insert(
          at(0.34),
          cueStep('cue.slam.apex', CARD_CUE_DESCRIPTORS[ECardCueKind.CardApexCharge].cueId),
        )
        .insert(
          at(0.64),
          cueStep('cue.slam.impact', CARD_CUE_DESCRIPTORS[ECardCueKind.CardSlamImpact].cueId),
        );

      // Additive-only `camera-impulse` micro-drama for Mythic / Epic Summon
      if (kind === ECardMotionKind.PlaceSlam && isHighRarity) {
        const fovPunchDeg = isMythic ? -1.2 : -0.65;
        const punchInStart = at(0.18);
        const punchInDur = Math.max(40, at(0.34) - punchInStart);
        const punchOutStart = at(0.56);
        const punchOutDur = Math.max(60, at(0.84) - punchOutStart);

        builder
          .insert(
            punchInStart,
            curveStep(
              'cam.slam.fov_in',
              'camera-impulse',
              'fovOffset',
              0,
              fovPunchDeg,
              punchInDur,
              ETweenEase.OutCubic,
            ),
          )
          .insert(
            punchOutStart,
            curveStep(
              'cam.slam.fov_out',
              'camera-impulse',
              'fovOffset',
              fovPunchDeg,
              0,
              punchOutDur,
              ETweenEase.OutCubic,
            ),
          )
          // Crisp 40ms damped vertical thump (Shake drive) right at 0.64 impact beat
          .insert(
            at(0.64),
            shakeStep(
              'cam.slam.thump',
              'camera-impulse',
              'posOffset',
              isMythic ? 0.16 : 0.09,
              48,
              40,
              { x: 0.12, y: -1.0, z: 0.08 },
            ),
          );

        if (isMythic) {
          builder
            .insert(
              at(0.64),
              curveStep('cam.slam.roll_in', 'camera-impulse', 'rollOffset', 0, 0.008, 40, ETweenEase.OutCubic),
            )
            .insert(
              at(0.64) + 40,
              curveStep('cam.slam.roll_out', 'camera-impulse', 'rollOffset', 0.008, 0, 120, ETweenEase.OutCubic),
            );
        }
      }
      break;
    }

    case ECardMotionKind.FlipReveal: {
      const liftMs = Math.round(totalMs * 0.22);
      const turnMs = Math.round(totalMs * 0.50);
      const landMs = Math.max(60, totalMs - liftMs - turnMs);

      builder
        .append(
          curveStep('flip.lift', 'card-pose', 'pathProgress', 0, 0.22, liftMs, ETweenEase.OutCubic),
        )
        .join(
          curveStep('flip.elevation', 'card-pose', 'lift', 0, profile.arcLift, liftMs, ETweenEase.OutCubic),
        )
        .append(
          curveStep('flip.rotate', 'card-pose', 'flipProgress', 0, 1, turnMs, ETweenEase.InOutCubic),
        )
        .join(
          curveStep('flip.turn_path', 'card-pose', 'pathProgress', 0.22, 0.72, turnMs, ETweenEase.InOutCubic),
        )
        .join(
          curveStep('flip.sheen', 'vfx', 'emissivePulse', 0, 0.9, turnMs, ETweenEase.InOutSinusoidal),
        )
        .append(
          springStep(
            'flip.land_spring',
            'card-pose',
            'settleSpring',
            1.08,
            1.0,
            landMs,
            profile.springStiffness,
            profile.springDamping,
          ),
        )
        .join(
          curveStep('flip.land_path', 'card-pose', 'pathProgress', 0.72, 1.0, landMs, ETweenEase.OutCubic),
        )
        .insert(at(0.0), cueStep('cue.flip.lift', CARD_CUE_DESCRIPTORS[ECardCueKind.CardLift].cueId))
        .insert(
          at(0.47),
          cueStep('cue.flip.mid', CARD_CUE_DESCRIPTORS[ECardCueKind.CardFlipMidpoint].cueId),
        )
        .insert(
          at(0.54),
          cueStep('cue.flip.sheen', CARD_CUE_DESCRIPTORS[ECardCueKind.CardRevealSheen].cueId),
        );
      break;
    }

    case ECardMotionKind.AttackLunge: {
      const windupMs = at(0.24);
      const strikeMs = Math.max(60, at(0.46) - windupMs);
      const hitStopMs = Math.max(40, at(0.54) - at(0.46));
      const returnMs = Math.max(100, totalMs - windupMs - strikeMs - hitStopMs);
      const hitStopAt = windupMs + strikeMs;

      builder
        .append(
          curveStep('atk.windup', 'card-pose', 'pathProgress', 0, 0.24, windupMs, ETweenEase.InQuadratic),
        )
        .join(
          curveStep('atk.windup_lift', 'card-pose', 'lift', 0, profile.arcLift * 0.6, windupMs, ETweenEase.OutCubic),
        )
        .append(
          curveStep('atk.strike', 'card-pose', 'pathProgress', 0.24, 0.46, strikeMs, ETweenEase.InExponential),
        )
        .appendInterval(hitStopMs)
        .append(
          springStep(
            'atk.return_spring',
            'card-pose',
            'settleSpring',
            1.14,
            1.0,
            returnMs,
            profile.springStiffness,
            profile.springDamping,
          ),
        )
        .join(
          curveStep('atk.return_path', 'card-pose', 'pathProgress', 0.54, 1.0, returnMs, ETweenEase.OutCubic),
        )
        .insert(
          hitStopAt,
          shakeStep(
            'atk.clash_shake',
            'vfx',
            'cameraShake',
            0.16,
            42,
            Math.min(returnMs + hitStopMs, Math.max(140, hitStopMs + 90)),
            { x: 1.0, y: 0.75, z: 0.65 },
          ),
        )
        .insert(
          hitStopAt,
          curveStep(
            'atk.clash_flash',
            'vfx',
            'impactEnergy',
            1.0,
            0.0,
            Math.min(returnMs + hitStopMs, returnMs * 0.65),
            ETweenEase.OutQuintic,
          ),
        )
        // Exact authored Attack Clash beats: 0.00, 0.24, 0.46, 0.54
        .insert(
          at(0.0),
          cueStep('cue.atk.windup', CARD_CUE_DESCRIPTORS[ECardCueKind.CardAttackWindup].cueId),
        )
        .insert(
          at(0.24),
          cueStep('cue.atk.lunge', CARD_CUE_DESCRIPTORS[ECardCueKind.CardAttackLunge].cueId),
        )
        .insert(
          at(0.46),
          cueStep('cue.atk.hitstop', CARD_CUE_DESCRIPTORS[ECardCueKind.CardAttackHitstop].cueId),
        )
        .insert(
          at(0.54),
          cueStep('cue.atk.return', CARD_CUE_DESCRIPTORS[ECardCueKind.CardAttackReturn].cueId),
        )
        // Additive-only `camera-impulse` micro-drama: -1.2 deg FOV punch-in + 40ms vertical thump at clash
        .insert(
          at(0.24),
          curveStep(
            'cam.atk.fov_in',
            'camera-impulse',
            'fovOffset',
            0,
            -1.2,
            Math.max(40, at(0.46) - at(0.24)),
            ETweenEase.InCubic,
          ),
        )
        .insert(
          at(0.52),
          curveStep(
            'cam.atk.fov_out',
            'camera-impulse',
            'fovOffset',
            -1.2,
            0,
            Math.max(80, at(0.84) - at(0.52)),
            ETweenEase.OutCubic,
          ),
        )
        .insert(
          at(0.46),
          shakeStep(
            'cam.atk.thump',
            'camera-impulse',
            'posOffset',
            0.15,
            48,
            40,
            { x: 0.35, y: -1.0, z: 0.15 },
          ),
        )
        .insert(
          at(0.46),
          curveStep('cam.atk.roll_in', 'camera-impulse', 'rollOffset', 0, -0.009, 40, ETweenEase.OutCubic),
        )
        .insert(
          at(0.46) + 40,
          curveStep('cam.atk.roll_out', 'camera-impulse', 'rollOffset', -0.009, 0, 140, ETweenEase.OutCubic),
        );
      break;
    }

    case ECardMotionKind.SpellCast: {
      const isCounter = Boolean(extra?.isCounterSpell);
      const circleMs = at(0.15);
      const travelMs = Math.max(60, at(0.60) - circleMs);
      const burstMs = Math.max(60, totalMs - circleMs - travelMs);

      builder
        .append(
          curveStep('spell.circle', 'card-pose', 'pathProgress', 0, 0.15, circleMs, ETweenEase.OutCubic),
        )
        .join(
          curveStep('spell.circle_glow', 'vfx', 'emissivePulse', 0, 0.9, circleMs, ETweenEase.OutSinusoidal),
        )
        .append(
          curveStep('spell.travel', 'card-pose', 'pathProgress', 0.15, 0.60, travelMs, ETweenEase.InOutCubic),
        )
        .append(
          curveStep('spell.burst', 'card-pose', 'pathProgress', 0.60, 1.0, burstMs, ETweenEase.OutQuintic),
        )
        .join(
          curveStep('spell.impact_energy', 'vfx', 'impactEnergy', 1.0, 0.0, burstMs, ETweenEase.OutQuintic),
        )
        // Exact authored Spell Cast / Counter beats: 0.00, 0.15, 0.60 (or counter shatter)
        .insert(
          at(0.0),
          cueStep('cue.spell.circle', CARD_CUE_DESCRIPTORS[ECardCueKind.SpellCastCircle].cueId),
        )
        .insert(
          at(0.15),
          cueStep('cue.spell.launch', CARD_CUE_DESCRIPTORS[ECardCueKind.SpellTravelLaunch].cueId),
        )
        .insert(
          isCounter ? at(0.52) : at(0.60),
          cueStep(
            isCounter ? 'cue.spell.counter' : 'cue.spell.impact',
            CARD_CUE_DESCRIPTORS[
              isCounter ? ECardCueKind.SpellCounterShatter : ECardCueKind.SpellImpactBurst
            ].cueId,
          ),
        );
      break;
    }

    case ECardMotionKind.SpellChainStack: {
      const links = extra?.stackLinks ?? [];
      const cueSchedule = computeSpellStackCueSchedule(links);

      builder
        .append(
          curveStep('chain.master', 'card-pose', 'pathProgress', 0, 1, totalMs, ETweenEase.Linear),
        )
        .join(
          curveStep('chain.aura', 'vfx', 'emissivePulse', 0.35, 1.0, totalMs * 0.2, ETweenEase.OutCubic),
        );

      // Insert every LIFO chain cue & subtle additive camera punch on each link's resolution impact
      for (let i = 0; i < cueSchedule.length; i++) {
        const c = cueSchedule[i];
        const ms = at(c.time01);
        builder.insert(ms, cueStep(`cue.chain.${i}.${c.stackIndex}`, c.cueId));

        if (
          c.cueKind === ECardCueKind.SpellImpactBurst ||
          c.cueKind === ECardCueKind.SpellCounterShatter
        ) {
          const punchStart = Math.max(0, ms - 140);
          builder
            .insert(
              punchStart,
              curveStep(
                `cam.chain.fov_in.${i}`,
                'camera-impulse',
                'fovOffset',
                0,
                -0.85,
                140,
                ETweenEase.OutCubic,
              ),
            )
            .insert(
              ms + 30,
              curveStep(
                `cam.chain.fov_out.${i}`,
                'camera-impulse',
                'fovOffset',
                -0.85,
                0,
                180,
                ETweenEase.OutCubic,
              ),
            )
            .insert(
              ms,
              shakeStep(
                `cam.chain.thump.${i}`,
                'camera-impulse',
                'posOffset',
                0.11,
                46,
                40,
                { x: 0.2, y: -1.0, z: 0.1 },
              ),
            );
        }
      }
      break;
    }

    case ECardMotionKind.DestroyToGraveyard: {
      const holdMs = Math.round(totalMs * 0.25);
      const flightMs = Math.round(totalMs * 0.45);
      const settleMs = Math.max(80, totalMs - holdMs - flightMs);

      builder
        .append(
          curveStep('destroy.fracture_hold', 'card-pose', 'pathProgress', 0, 0.25, holdMs, ETweenEase.Linear),
        )
        .join(
          shakeStep('destroy.jitter', 'card-pose', 'rattle', 0.09, 44, holdMs, { x: 1.0, y: 0.5, z: 0.8 }),
        )
        .join(
          curveStep('destroy.crack_glow', 'vfx', 'emissivePulse', 0, 1, holdMs, ETweenEase.OutCubic),
        )
        .append(
          curveStep('destroy.tumble', 'card-pose', 'pathProgress', 0.25, 0.70, flightMs, ETweenEase.InOutCubic),
        )
        .append(
          curveStep('destroy.settle', 'card-pose', 'pathProgress', 0.70, 1.0, settleMs, ETweenEase.OutCubic),
        )
        .join(
          curveStep('destroy.wisp_burst', 'vfx', 'impactEnergy', 1, 0, settleMs, ETweenEase.OutQuintic),
        )
        // Exact authored Exit beats
        .insert(
          at(0.08),
          cueStep('cue.exit.shatter', CARD_CUE_DESCRIPTORS[ECardCueKind.CardShatter].cueId),
        )
        .insert(
          at(0.72),
          cueStep('cue.exit.gy_land', CARD_CUE_DESCRIPTORS[ECardCueKind.CardGraveyardLand].cueId),
        );
      break;
    }

    case ECardMotionKind.BanishDissolve: {
      builder
        .append(
          curveStep('banish.dissolve', 'card-pose', 'pathProgress', 0, 1, totalMs, ETweenEase.InOutCubic),
        )
        .join(
          curveStep('banish.ember', 'vfx', 'emissivePulse', 0.2, 1.0, totalMs * 0.6, ETweenEase.OutCubic),
        )
        .insert(
          at(0.06),
          cueStep('cue.exit.banish', CARD_CUE_DESCRIPTORS[ECardCueKind.CardBanishIgnite].cueId),
        );
      break;
    }

    case ECardMotionKind.DiscardToGraveyard:
    case ECardMotionKind.MillToGraveyard: {
      const flightMs = Math.round(totalMs * 0.76);
      const settleMs = Math.max(50, totalMs - flightMs);
      builder
        .append(
          curveStep('gy.flight', 'card-pose', 'pathProgress', 0, 0.76, flightMs, ETweenEase.InOutCubic),
        )
        .append(
          curveStep('gy.settle', 'card-pose', 'pathProgress', 0.76, 1.0, settleMs, ETweenEase.OutCubic),
        )
        .insert(
          at(0.78),
          cueStep('cue.exit.gy_land', CARD_CUE_DESCRIPTORS[ECardCueKind.CardGraveyardLand].cueId),
        );
      break;
    }

    case ECardMotionKind.RejectionRattle: {
      builder
        .append(
          curveStep('reject.path', 'card-pose', 'pathProgress', 0, 1, totalMs, ETweenEase.Linear),
        )
        .join(
          shakeStep(
            'reject.rattle',
            'card-pose',
            'rattle',
            0.18,
            40,
            totalMs,
            { x: 1.0, y: 0.15, z: 0.0 },
          ),
        )
        .join(
          curveStep('reject.pulse', 'vfx', 'emissivePulse', 0.9, 0.0, totalMs, ETweenEase.OutCubic),
        );
      break;
    }

    case ECardMotionKind.TapExhaust:
    case ECardMotionKind.UntapWave: {
      builder
        .append(
          curveStep('tap.rotate', 'card-pose', 'pathProgress', 0, 1, totalMs, ETweenEase.OutOverhead),
        )
        .join(
          curveStep('tap.hop', 'card-pose', 'lift', 0, 0.12, totalMs, ETweenEase.InOutSinusoidal),
        )
        .join(
          springStep(
            'tap.spring',
            'card-pose',
            'settleSpring',
            1.06,
            1.0,
            totalMs,
            profile.springStiffness,
            profile.springDamping,
          ),
        )
        .insert(at(0.0), cueStep('cue.tap.lift', CARD_CUE_DESCRIPTORS[ECardCueKind.CardLift].cueId));
      break;
    }

    case ECardMotionKind.StandeeTransition: {
      const hingeMs = Math.round(totalMs * 0.72);
      const settleMs = Math.max(60, totalMs - hingeMs);
      builder
        .append(
          curveStep('standee.hinge', 'card-pose', 'pathProgress', 0, 0.72, hingeMs, ETweenEase.OutCubic),
        )
        .join(
          curveStep('standee.pedestal_glow', 'vfx', 'emissivePulse', 0, 0.75, hingeMs, ETweenEase.OutCubic),
        )
        .append(
          springStep(
            'standee.settle',
            'card-pose',
            'settleSpring',
            1.05,
            1.0,
            settleMs,
            profile.springStiffness,
            profile.springDamping,
          ),
        )
        .join(
          curveStep('standee.finish', 'card-pose', 'pathProgress', 0.72, 1.0, settleMs, ETweenEase.OutCubic),
        )
        .insert(at(0.0), cueStep('cue.standee.lift', CARD_CUE_DESCRIPTORS[ECardCueKind.CardLift].cueId))
        .insert(
          at(0.72),
          cueStep('cue.standee.sheen', CARD_CUE_DESCRIPTORS[ECardCueKind.CardRevealSheen].cueId),
        );
      break;
    }

    default: {
      const mainMs = Math.round(totalMs * 0.78);
      const settleMs = Math.max(50, totalMs - mainMs);
      builder
        .append(
          curveStep('motion.travel', 'card-pose', 'pathProgress', 0, 0.78, mainMs, ETweenEase.InOutCubic),
        )
        .join(
          curveStep('motion.vfx_pulse', 'vfx', 'emissivePulse', 0, 0.8, mainMs, ETweenEase.OutSinusoidal),
        )
        .append(
          curveStep('motion.settle', 'card-pose', 'pathProgress', 0.78, 1.0, settleMs, ETweenEase.OutCubic),
        )
        .join(
          springStep(
            'motion.spring',
            'card-pose',
            'settleSpring',
            1.04,
            1.0,
            settleMs,
            profile.springStiffness,
            profile.springDamping,
          ),
        )
        .insert(at(0.0), cueStep('cue.motion.lift', CARD_CUE_DESCRIPTORS[ECardCueKind.CardLift].cueId))
        .insert(
          at(0.45),
          cueStep('cue.motion.sheen', CARD_CUE_DESCRIPTORS[ECardCueKind.CardRevealSheen].cueId),
        );
      break;
    }
  }

  return builder.build();
}

// ---------------------------------------------------------------------------
// Compile-Time Inspection (`compilePass` & `isDeterministic`)
// ---------------------------------------------------------------------------

/**
 * Runs `@openrollclient/tweens` `compilePass` + `isDeterministic` on any spec
 * and returns the compiled timeline, report, and exact-ms cue beat markers.
 */
export function inspectCardSequence(
  spec: ITweenSequenceSpec,
  seed = 1337,
  isReversing = false,
): {
  timeline: ITweenTimeline;
  report: ICompiledSequenceReport;
  markers: ICompiledCueMarker[];
} {
  const stream = rngStream('tcg-tweens-compile', seed);
  const timeline = compilePass({
    spec,
    context: {
      ...TWEEN_CONTEXT_DEFAULTS,
      domain: spec.domain,
      seedLabel: spec.seedLabel || spec.id,
    },
    passIndex: 0,
    stream,
  });

  const detFlag = isDeterministic(spec) === 1 && timeline.deterministic === 1;
  const markers = extractCompiledCueMarkers(timeline);

  return {
    timeline,
    markers,
    report: {
      specId: timeline.specId,
      compiledDurationMs: Math.round(timeline.durationMs),
      stepCount: timeline.steps.length,
      deterministic: detFlag,
      isReversing,
      cueCount: markers.length,
      issueCount: timeline.issues.length,
    },
  };
}

// ---------------------------------------------------------------------------
// Stateful Headless Controller (`OrcCardTweenController`)
// ---------------------------------------------------------------------------

export interface IStartCardSequenceOptions {
  subject: string;
  motionKind: ECardMotionKind;
  profile: ICardMotionProfile;
  rarityTier?: ERarityTier;
  energyFamily?: EVfxEnergyFamily;
  /** Reuse forward spec in reverse via `playback.reverse()` (e.g. Return-to-Hand / Flip-Hide). */
  reverse?: boolean;
  seed?: number;
  startPaused?: boolean;
  position?: IVector3;
  targetPosition?: IVector3;
  stackLinks?: readonly ISpellStackLinkSpec[];
  stackLookup?: ICueDispatchContext['stackLookup'];
  isCounterSpell?: boolean;
}

export class OrcCardTweenController {
  private clockMs = 0;
  private lastDeltaMs = 0;
  private seed = 1337;
  private reducedMotion = false;
  private readonly rootRng: IRngStream;
  private readonly noiseGen: RngNoise;
  readonly engine: TweenEngine;
  readonly cueRouter: CueRouter;

  private readonly cardPoseState: ICardPoseScopeState = {
    pathProgress: 0,
    lift: 0,
    settleSpring: 1,
    flipProgress: 0,
    rattle: { x: 0, y: 0, z: 0 },
  };

  private readonly vfxState: IVfxScopeState = {
    cameraShake: { x: 0, y: 0, z: 0 },
    emissivePulse: 0,
    impactEnergy: 0,
    lastCue: '',
  };

  private readonly cameraImpulseState: ICameraImpulseState = {
    posOffset: { x: 0, y: 0, z: 0 },
    fovOffset: 0,
    rollOffset: 0,
  };

  private activeHandle = '';
  private activeSpec: ITweenSequenceSpec | null = null;
  private activeSubject = 'hero-card';
  private activeReverse = false;
  private activeReport: ICompiledSequenceReport = {
    specId: 'tcg.card.idle',
    compiledDurationMs: 0,
    stepCount: 0,
    deterministic: true,
    isReversing: false,
    cueCount: 0,
    issueCount: 0,
  };
  private lastForwardProgress01 = 0;
  private lastScrubberProgress01 = 0;
  private lastElapsedMs = 0;
  private activeCompleted = false;
  private readonly unregisters: Array<() => void> = [];

  constructor(seed = 1337) {
    this.seed = seed | 0;
    this.rootRng = rngStream('tcg-vfx', this.seed);
    this.noiseGen = new RngNoise(this.seed);

    this.engine = new TweenEngine({
      now: () => this.clockMs,
      delta: () => this.lastDeltaMs,
      root: () => this.rootRng,
      noise: () => this.noiseGen,
    });

    this.unregisters.push(
      this.engine.registerScope({
        id: 'card-pose',
        read: (binding: ITweenBinding): ITweenValue => this.readCardPose(binding),
        write: (binding: ITweenBinding, value: ITweenValue): void => this.writeCardPose(binding, value),
      }),
    );

    this.unregisters.push(
      this.engine.registerScope({
        id: 'vfx',
        read: (binding: ITweenBinding): ITweenValue => this.readVfx(binding),
        write: (binding: ITweenBinding, value: ITweenValue): void => this.writeVfx(binding, value),
      }),
    );

    this.unregisters.push(
      this.engine.registerScope({
        id: 'camera-impulse',
        read: (binding: ITweenBinding): ITweenValue => this.readCameraImpulse(binding),
        write: (binding: ITweenBinding, value: ITweenValue): void =>
          this.writeCameraImpulse(binding, value),
      }),
    );

    this.cueRouter = new CueRouter(28);
    this.cueRouter.attachEngine(this.engine);
    this.unregisters.push(
      this.cueRouter.onCue((cueId) => {
        this.vfxState.lastCue = cueId;
      }),
    );
  }

  /** Binds `TcgVfxRealizer` (or any `IVfxCueSink`) directly to the CueRouter. */
  bindVfxSink(sink: IVfxCueSink | null, getClockMs?: () => number): void {
    this.cueRouter.bindVfxSink(sink, getClockMs ?? (() => this.clockMs));
  }

  /** Subscribes external consumers (`orc.audio`, `orc.haptics`, telemetry) to every cue. */
  onCue(handler: TTimelineCueHandler): () => void {
    return this.cueRouter.onCue(handler);
  }

  /** Automatically zeroes all additive `camera-impulse` offsets when `reducedMotion = true`. */
  setReducedMotion(enabled: boolean): void {
    this.reducedMotion = enabled;
    if (enabled) {
      this.resetCameraImpulse();
    }
  }

  private resetCameraImpulse(): void {
    this.cameraImpulseState.posOffset.x = 0;
    this.cameraImpulseState.posOffset.y = 0;
    this.cameraImpulseState.posOffset.z = 0;
    this.cameraImpulseState.fovOffset = 0;
    this.cameraImpulseState.rollOffset = 0;
  }

  private resetScopeChannels(): void {
    this.cardPoseState.pathProgress = 0;
    this.cardPoseState.lift = 0;
    this.cardPoseState.settleSpring = 1;
    this.cardPoseState.flipProgress = 0;
    this.cardPoseState.rattle.x = 0;
    this.cardPoseState.rattle.y = 0;
    this.cardPoseState.rattle.z = 0;

    this.vfxState.cameraShake.x = 0;
    this.vfxState.cameraShake.y = 0;
    this.vfxState.cameraShake.z = 0;
    this.vfxState.emissivePulse = 0;
    this.vfxState.impactEnergy = 0;
    this.vfxState.lastCue = '';

    this.resetCameraImpulse();
  }

  private readCardPose(binding: ITweenBinding): ITweenValue {
    switch (binding.property) {
      case 'pathProgress':
        return scalarVal(this.cardPoseState.pathProgress);
      case 'lift':
        return scalarVal(this.cardPoseState.lift);
      case 'settleSpring':
        return scalarVal(this.cardPoseState.settleSpring);
      case 'flipProgress':
        return scalarVal(this.cardPoseState.flipProgress);
      case 'rattle':
        return vectorVal(
          this.cardPoseState.rattle.x,
          this.cardPoseState.rattle.y,
          this.cardPoseState.rattle.z,
        );
      default:
        return TWEEN_VALUE_ZERO;
    }
  }

  private writeCardPose(binding: ITweenBinding, value: ITweenValue): void {
    switch (binding.property) {
      case 'pathProgress':
        if (hasFlag(value.channels, ETweenValueChannelFlags.Scalar)) {
          this.cardPoseState.pathProgress = value.scalar;
        }
        break;
      case 'lift':
        if (hasFlag(value.channels, ETweenValueChannelFlags.Scalar)) {
          this.cardPoseState.lift = value.scalar;
        }
        break;
      case 'settleSpring':
        if (hasFlag(value.channels, ETweenValueChannelFlags.Scalar)) {
          this.cardPoseState.settleSpring = value.scalar;
        }
        break;
      case 'flipProgress':
        if (hasFlag(value.channels, ETweenValueChannelFlags.Scalar)) {
          this.cardPoseState.flipProgress = value.scalar;
        }
        break;
      case 'rattle':
        if (hasFlag(value.channels, ETweenValueChannelFlags.Vector)) {
          this.cardPoseState.rattle.x = value.vector.x;
          this.cardPoseState.rattle.y = value.vector.y;
          this.cardPoseState.rattle.z = value.vector.z;
        }
        break;
      default:
        break;
    }
  }

  private readVfx(binding: ITweenBinding): ITweenValue {
    switch (binding.property) {
      case 'cameraShake':
        return vectorVal(
          this.vfxState.cameraShake.x,
          this.vfxState.cameraShake.y,
          this.vfxState.cameraShake.z,
        );
      case 'emissivePulse':
        return scalarVal(this.vfxState.emissivePulse);
      case 'impactEnergy':
        return scalarVal(this.vfxState.impactEnergy);
      default:
        return TWEEN_VALUE_ZERO;
    }
  }

  private writeVfx(binding: ITweenBinding, value: ITweenValue): void {
    switch (binding.property) {
      case 'cameraShake':
        if (hasFlag(value.channels, ETweenValueChannelFlags.Vector)) {
          this.vfxState.cameraShake.x = value.vector.x;
          this.vfxState.cameraShake.y = value.vector.y;
          this.vfxState.cameraShake.z = value.vector.z;
        }
        break;
      case 'emissivePulse':
        if (hasFlag(value.channels, ETweenValueChannelFlags.Scalar)) {
          this.vfxState.emissivePulse = value.scalar;
        }
        break;
      case 'impactEnergy':
        if (hasFlag(value.channels, ETweenValueChannelFlags.Scalar)) {
          this.vfxState.impactEnergy = value.scalar;
        }
        break;
      default:
        break;
    }
  }

  private readCameraImpulse(binding: ITweenBinding): ITweenValue {
    if (this.reducedMotion) return TWEEN_VALUE_ZERO;
    switch (binding.property) {
      case 'posOffset':
        return vectorVal(
          this.cameraImpulseState.posOffset.x,
          this.cameraImpulseState.posOffset.y,
          this.cameraImpulseState.posOffset.z,
        );
      case 'fovOffset':
        return scalarVal(this.cameraImpulseState.fovOffset);
      case 'rollOffset':
        return scalarVal(this.cameraImpulseState.rollOffset);
      default:
        return TWEEN_VALUE_ZERO;
    }
  }

  private writeCameraImpulse(binding: ITweenBinding, value: ITweenValue): void {
    if (this.reducedMotion) {
      this.resetCameraImpulse();
      return;
    }
    switch (binding.property) {
      case 'posOffset':
        if (hasFlag(value.channels, ETweenValueChannelFlags.Vector)) {
          this.cameraImpulseState.posOffset.x = value.vector.x;
          this.cameraImpulseState.posOffset.y = value.vector.y;
          this.cameraImpulseState.posOffset.z = value.vector.z;
        }
        break;
      case 'fovOffset':
        if (hasFlag(value.channels, ETweenValueChannelFlags.Scalar)) {
          this.cameraImpulseState.fovOffset = value.scalar;
        }
        break;
      case 'rollOffset':
        if (hasFlag(value.channels, ETweenValueChannelFlags.Scalar)) {
          this.cameraImpulseState.rollOffset = value.scalar;
        }
        break;
      default:
        break;
    }
  }

  /**
   * Builds, compiles (`compilePass` + `isDeterministic`), registers compiled beat markers
   * on `CueRouter`, and starts the sequence on `TweenEngine`.
   */
  startSequence(options: IStartCardSequenceOptions): ICardSequenceStepSnapshot {
    this.engine.killAll();
    this.resetScopeChannels();

    const seed = options.seed ?? this.seed;
    this.seed = seed | 0;
    this.rootRng.reseed(this.seed);
    this.noiseGen.setSeed(this.seed);

    const rarityTier = options.rarityTier ?? ERarityTier.Common;
    const energyFamily = options.energyFamily ?? EVfxEnergyFamily.Arcane;

    const spec = buildCardMotionSequence(
      this.engine,
      options.motionKind,
      options.profile,
      rarityTier,
      `${options.subject}:${seed}`,
      {
        stackLinks: options.stackLinks,
        isCounterSpell: options.isCounterSpell,
      },
    );

    const isReverse = Boolean(options.reverse);
    const { report, markers } = inspectCardSequence(spec, this.seed, isReverse);

    this.activeSpec = spec;
    this.activeSubject = options.subject;
    this.activeReverse = isReverse;
    this.activeReport = report;
    this.activeCompleted = false;

    this.cueRouter.setActiveSequenceContext(
      {
        subject: options.subject,
        rarityTier,
        energyFamily,
        durationMs: Math.max(1, report.compiledDurationMs),
        position: options.position ?? { x: 0, y: 0, z: 0 },
        targetPosition: options.targetPosition ?? options.position ?? { x: 0, y: 0, z: 0 },
        stackLookup: options.stackLookup,
      },
      markers,
      true,
    );

    const handle = this.engine.play(spec, {
      ...TWEEN_CONTEXT_DEFAULTS,
      subject: options.subject,
      domain: ETweenTimeDomain.Scaled,
      seedLabel: `${options.subject}:${seed}`,
    });
    this.activeHandle = handle;

    const pb = this.engine.get(handle);
    if (isReverse && report.compiledDurationMs > 0) {
      pb.seek(report.compiledDurationMs);
      pb.reverse();
      this.lastElapsedMs = report.compiledDurationMs;
      this.lastForwardProgress01 = 1;
      this.lastScrubberProgress01 = 0;
    } else {
      this.lastElapsedMs = 0;
      this.lastForwardProgress01 = 0;
      this.lastScrubberProgress01 = 0;
    }

    if (options.startPaused) {
      pb.pause();
    }

    return this.getSnapshot();
  }

  private ensureLivePlayback(): ITweenPlayback | null {
    if (!this.activeSpec) return null;
    let pb = this.activeHandle ? this.engine.get(this.activeHandle) : null;
    if (!pb || hasFlag(pb.flags, ETweenPlaybackFlags.Killed)) {
      this.rootRng.reseed(this.seed);
      this.noiseGen.setSeed(this.seed);
      const handle = this.engine.play(this.activeSpec, {
        ...TWEEN_CONTEXT_DEFAULTS,
        subject: this.activeSubject,
        domain: ETweenTimeDomain.Scaled,
        seedLabel: `${this.activeSubject}:${this.seed}`,
      });
      this.activeHandle = handle;
      pb = this.engine.get(handle);
      if (this.activeReverse && !hasFlag(pb.flags, ETweenPlaybackFlags.Reversing)) {
        pb.reverse();
      }
    }
    return pb;
  }

  tick(deltaMs: number): ICardSequenceStepSnapshot {
    const dt = Math.max(0, deltaMs);
    this.lastDeltaMs = dt;
    this.clockMs += dt;

    if (this.activeHandle) {
      const pbBefore = this.engine.get(this.activeHandle);
      const wasLive = !hasFlag(pbBefore.flags, ETweenPlaybackFlags.Killed);
      if (wasLive) {
        this.engine.tick();
        const pbAfter = this.engine.get(this.activeHandle);
        const dur = Math.max(1, this.activeReport.compiledDurationMs);
        if (
          hasFlag(pbAfter.flags, ETweenPlaybackFlags.Killed) ||
          hasFlag(pbAfter.flags, ETweenPlaybackFlags.Completed)
        ) {
          this.activeCompleted = true;
          this.lastElapsedMs = this.activeReverse ? 0 : dur;
          this.lastForwardProgress01 = this.activeReverse ? 0 : 1;
          this.lastScrubberProgress01 = 1;
          this.resetCameraImpulse();
        } else {
          this.lastElapsedMs = pbAfter.elapsedMs;
          this.lastForwardProgress01 = Math.min(1, Math.max(0, pbAfter.elapsedMs / dur));
          this.lastScrubberProgress01 = this.activeReverse
            ? 1 - this.lastForwardProgress01
            : this.lastForwardProgress01;
        }
        this.cueRouter.syncProgress(this.lastForwardProgress01);
      }
    }

    return this.getSnapshot();
  }

  seekProgress(scrubber01: number, keepPaused = true): ICardSequenceStepSnapshot {
    const clamped = Math.min(1, Math.max(0, scrubber01));
    const dur = Math.max(1, this.activeReport.compiledDurationMs);
    const forward01 = this.activeReverse ? 1 - clamped : clamped;
    const targetMs = forward01 * dur;

    const pb = this.ensureLivePlayback();
    if (pb) {
      this.resetCameraImpulse();
      pb.seek(targetMs);
      if (keepPaused) {
        pb.pause();
      }
      this.activeCompleted = clamped >= 1;
      this.lastElapsedMs = pb.elapsedMs;
      this.lastForwardProgress01 = Math.min(1, Math.max(0, pb.elapsedMs / dur));
      this.lastScrubberProgress01 = clamped;
      this.cueRouter.syncProgress(this.lastForwardProgress01);
      if (this.activeCompleted || clamped <= 0) {
        this.resetCameraImpulse();
      }
    }

    return this.getSnapshot();
  }

  seekMs(ms: number, keepPaused = true): ICardSequenceStepSnapshot {
    const dur = Math.max(1, this.activeReport.compiledDurationMs);
    const clampedMs = Math.min(dur, Math.max(0, ms));
    const pb = this.ensureLivePlayback();
    if (pb) {
      this.resetCameraImpulse();
      pb.seek(clampedMs);
      if (keepPaused) {
        pb.pause();
      }
      const forward01 = clampedMs / dur;
      this.activeCompleted = this.activeReverse ? forward01 <= 0 : forward01 >= 1;
      this.lastElapsedMs = pb.elapsedMs;
      this.lastForwardProgress01 = forward01;
      this.lastScrubberProgress01 = this.activeReverse ? 1 - forward01 : forward01;
      this.cueRouter.syncProgress(this.lastForwardProgress01);
    }
    return this.getSnapshot();
  }

  reverseActive(): ICardSequenceStepSnapshot {
    const pb = this.ensureLivePlayback();
    if (pb) {
      pb.reverse();
      this.activeReverse = hasFlag(pb.flags, ETweenPlaybackFlags.Reversing);
      this.activeReport = {
        ...this.activeReport,
        isReversing: this.activeReverse,
      };
      this.activeCompleted = false;
      this.lastScrubberProgress01 = this.activeReverse
        ? 1 - this.lastForwardProgress01
        : this.lastForwardProgress01;
    }
    return this.getSnapshot();
  }

  pause(): void {
    if (!this.activeHandle) return;
    const pb = this.engine.get(this.activeHandle);
    if (!hasFlag(pb.flags, ETweenPlaybackFlags.Killed)) {
      pb.pause();
    }
  }

  resume(): void {
    const pb = this.ensureLivePlayback();
    if (pb) {
      this.activeCompleted = false;
      pb.resume();
    }
  }

  getReport(): ICompiledSequenceReport {
    return this.activeReport;
  }

  getCameraImpulse(): ICameraImpulseState {
    if (this.reducedMotion) {
      return {
        posOffset: { x: 0, y: 0, z: 0 },
        fovOffset: 0,
        rollOffset: 0,
      };
    }
    return {
      posOffset: {
        x: this.cameraImpulseState.posOffset.x,
        y: this.cameraImpulseState.posOffset.y,
        z: this.cameraImpulseState.posOffset.z,
      },
      fovOffset: this.cameraImpulseState.fovOffset,
      rollOffset: this.cameraImpulseState.rollOffset,
    };
  }

  getSnapshot(): ICardSequenceStepSnapshot {
    const pb = this.activeHandle ? this.engine.get(this.activeHandle) : null;
    const live = pb !== null && !hasFlag(pb.flags, ETweenPlaybackFlags.Killed);
    const isPlaying = live && hasFlag(pb.flags, ETweenPlaybackFlags.Playing);
    const isPaused = live && hasFlag(pb.flags, ETweenPlaybackFlags.Paused);
    const isReversing = live
      ? hasFlag(pb.flags, ETweenPlaybackFlags.Reversing)
      : this.activeReverse;

    return {
      forwardProgress01: this.lastForwardProgress01,
      scrubberProgress01: this.lastScrubberProgress01,
      elapsedMs: this.lastElapsedMs,
      durationMs: this.activeReport.compiledDurationMs,
      isPlaying,
      isPaused,
      isCompleted: this.activeCompleted,
      isReversing,
      cardPose: {
        pathProgress: this.cardPoseState.pathProgress,
        lift: this.cardPoseState.lift,
        settleSpring: this.cardPoseState.settleSpring,
        flipProgress: this.cardPoseState.flipProgress,
        rattle: {
          x: this.cardPoseState.rattle.x,
          y: this.cardPoseState.rattle.y,
          z: this.cardPoseState.rattle.z,
        },
      },
      vfx: {
        cameraShake: {
          x: this.vfxState.cameraShake.x,
          y: this.vfxState.cameraShake.y,
          z: this.vfxState.cameraShake.z,
        },
        emissivePulse: this.vfxState.emissivePulse,
        impactEnergy: this.vfxState.impactEnergy,
        lastCue: this.vfxState.lastCue,
      },
      cameraImpulse: this.getCameraImpulse(),
      cueMarkers: this.cueRouter.getMarkers(),
      cueLog: this.cueRouter.getLog(),
      report: this.activeReport,
    };
  }

  killAll(): void {
    this.engine.killAll();
    this.activeHandle = '';
    this.activeCompleted = false;
    this.resetScopeChannels();
  }

  dispose(): void {
    this.killAll();
    this.cueRouter.dispose();
    for (let i = 0; i < this.unregisters.length; i++) {
      this.unregisters[i]();
    }
    this.unregisters.length = 0;
  }
}
