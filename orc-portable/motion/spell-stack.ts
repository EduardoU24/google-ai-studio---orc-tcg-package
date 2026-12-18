/**
 * OpenRollClient (ORC) — Pure Headless TCG Spell Stack / Chain Choreography
 *
 * Strictly framework-free, zero Three.js / React / DOM imports.
 * Deterministic, seekable (`0..1`), reversible, and honors `reducedMotion`.
 *
 * Models a simultaneous multi-card LIFO Spell Chain (up to 3 chained spells)
 * inspired by MTG Arena / Legends of Runeterra:
 *  - Cards float in a staggered arcing energy stack slightly above center board
 *    (`Z`-layered with glowing tether ribbons linking each spell to its target).
 *  - Resolution runs strictly LIFO (top link `N-1` -> ... -> bottom link `0`):
 *    each card pulses bright, launches its spell ribbon along its tether,
 *    dissolves/arcs smoothly to Graveyard, and hands focus to the next link.
 */

import {
  ECardCueKind,
  ECardPoseFlags,
  ESpellStackLinkState,
  EVfxEnergyFamily,
  type ICardTransform,
  type ISpellStackFrameResult,
  type ISpellStackItemPose,
  type ISpellStackLinkSpec,
  type IVector3,
} from '../contracts';
import {
  clamp01,
  easeInCubic,
  easeInOutCubic,
  easeOutBack,
  easeOutCubic,
  evaluateSpring01,
  sampleCubicBezier3D,
} from './curves';
import { CARD_CUE_DESCRIPTORS, formatStackCueId } from './cues';

// ---------------------------------------------------------------------------
// Default 3-Spell Chain Preset (Fireball -> Buff Ward -> Counterspell, LIFO)
// ---------------------------------------------------------------------------

export function createDefaultThreeSpellChain(
  enemyTarget: IVector3,
  allyTarget: IVector3,
): ISpellStackLinkSpec[] {
  return [
    {
      index: 0,
      cardId: 'storm-archon',
      spellSlug: 'spell.fireball',
      label: 'Fireball',
      energyFamily: EVfxEnergyFamily.Fire,
      isCounter: false,
      targetPosition: { ...enemyTarget },
      counterTargetStackIndex: -1,
    },
    {
      index: 1,
      cardId: 'verdant-oracle',
      spellSlug: 'spell.buff_heal',
      label: 'Buff Ward',
      energyFamily: EVfxEnergyFamily.Divine,
      isCounter: false,
      targetPosition: { ...allyTarget },
      counterTargetStackIndex: -1,
    },
    {
      index: 2,
      cardId: 'ember-wyrmling',
      spellSlug: 'spell.counter_fizzle',
      label: 'Counterspell',
      energyFamily: EVfxEnergyFamily.Arcane,
      isCounter: true,
      targetPosition: { ...enemyTarget },
      counterTargetStackIndex: 0,
    },
  ];
}

// ---------------------------------------------------------------------------
// Stack Anchor Geometry (Staggered Arcing Energy Stack above Center Board)
// ---------------------------------------------------------------------------

export interface ISpellStackLayoutConfig {
  /** Center position of the floating stack slightly above the board. */
  centerPos: IVector3;
  /** Graveyard pile destination for resolved/dissolved stack links. */
  graveyardPos: IVector3;
  /** Horizontal stagger per stack depth slot. */
  stepX: number;
  /** Vertical arc climb per stack slot. */
  stepY: number;
  /** Z-layer separation (top of stack closest to camera). */
  stepZ: number;
  /** Camera-facing pitch tilt in radians. */
  pitchTiltX: number;
  /** Normalized 0..1 entry phase duration (stack push & fan assembly). */
  assembleRatio: number;
}

export const DEFAULT_SPELL_STACK_LAYOUT: ISpellStackLayoutConfig = {
  centerPos: { x: 0.0, y: 1.85, z: -0.2 },
  graveyardPos: { x: 4.55, y: 0.14, z: 1.65 },
  stepX: 1.45,
  stepY: 0.28,
  stepZ: 0.62,
  pitchTiltX: 0.66,
  assembleRatio: 0.16,
};

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpVec3(a: IVector3, b: IVector3, t: number): IVector3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

/**
 * Computes the floating stack anchor for link `index` out of `count` links
 * (`0` = bottom of stack, `count - 1` = top of stack / resolves first).
 */
export function computeStackSlotAnchor(
  index: number,
  count: number,
  layout: ISpellStackLayoutConfig = DEFAULT_SPELL_STACK_LAYOUT,
): { position: IVector3; rotation: IVector3; scale: IVector3 } {
  const safeCount = Math.max(1, count);
  const centered = index - (safeCount - 1) * 0.5;
  // Gentle upward arc so the stack feels buoyant and Z-readable
  const archY = Math.cos(centered * 0.55) * 0.16;

  return {
    position: {
      x: layout.centerPos.x + centered * layout.stepX,
      y: layout.centerPos.y + index * layout.stepY + archY,
      z: layout.centerPos.z + centered * layout.stepZ,
    },
    rotation: {
      x: layout.pitchTiltX,
      y: -centered * 0.14,
      z: -centered * 0.06,
    },
    scale: {
      x: 1.0 + index * 0.04,
      y: 1.0 + index * 0.04,
      z: 1.0 + index * 0.04,
    },
  };
}

// ---------------------------------------------------------------------------
// Cue Schedule for LIFO Chain Sequence (`TWEEN_STEP_KIND_CUE`)
// ---------------------------------------------------------------------------

export interface ISpellStackScheduledCue {
  cueId: string;
  cueKind: ECardCueKind;
  time01: number;
  stackIndex: number;
}

/**
 * Produces the exact normalized `0..1` beat schedule for a LIFO N-spell chain,
 * guaranteeing every spell fires `chain.link.focus`, `spell.cast.circle`,
 * `spell.travel.launch`, `spell.counter.shatter` / `spell.impact.burst`, and `card.graveyard.land`.
 */
export function computeSpellStackCueSchedule(
  links: readonly ISpellStackLinkSpec[],
  layout: ISpellStackLayoutConfig = DEFAULT_SPELL_STACK_LAYOUT,
): ISpellStackScheduledCue[] {
  const count = Math.min(3, Math.max(1, links.length));
  const assembleEnd = clamp01(layout.assembleRatio);
  const perLinkSpan = (1 - assembleEnd) / count;
  const cues: ISpellStackScheduledCue[] = [];

  cues.push({
    cueId: CARD_CUE_DESCRIPTORS[ECardCueKind.ChainStackPush].cueId,
    cueKind: ECardCueKind.ChainStackPush,
    time01: 0.0,
    stackIndex: count - 1,
  });

  // Resolve strictly LIFO: top link (count - 1) down to bottom link (0)
  for (let order = 0; order < count; order++) {
    const stackIdx = count - 1 - order;
    const link = links[stackIdx];
    const winStart = assembleEnd + order * perLinkSpan;

    cues.push({
      cueId: formatStackCueId(CARD_CUE_DESCRIPTORS[ECardCueKind.ChainLinkFocus].cueId, stackIdx),
      cueKind: ECardCueKind.ChainLinkFocus,
      time01: winStart,
      stackIndex: stackIdx,
    });
    cues.push({
      cueId: formatStackCueId(CARD_CUE_DESCRIPTORS[ECardCueKind.SpellCastCircle].cueId, stackIdx),
      cueKind: ECardCueKind.SpellCastCircle,
      time01: winStart + perLinkSpan * 0.08,
      stackIndex: stackIdx,
    });
    cues.push({
      cueId: formatStackCueId(CARD_CUE_DESCRIPTORS[ECardCueKind.SpellTravelLaunch].cueId, stackIdx),
      cueKind: ECardCueKind.SpellTravelLaunch,
      time01: winStart + perLinkSpan * 0.26,
      stackIndex: stackIdx,
    });

    const impactKind = link.isCounter
      ? ECardCueKind.SpellCounterShatter
      : ECardCueKind.SpellImpactBurst;
    cues.push({
      cueId: formatStackCueId(CARD_CUE_DESCRIPTORS[impactKind].cueId, stackIdx),
      cueKind: impactKind,
      time01: winStart + perLinkSpan * 0.56,
      stackIndex: stackIdx,
    });

    cues.push({
      cueId: formatStackCueId(CARD_CUE_DESCRIPTORS[ECardCueKind.CardGraveyardLand].cueId, stackIdx),
      cueKind: ECardCueKind.CardGraveyardLand,
      time01: Math.min(0.985, winStart + perLinkSpan * 0.92),
      stackIndex: stackIdx,
    });
  }

  return cues;
}

// ---------------------------------------------------------------------------
// Deterministic Frame Evaluator (Seekable 0..1, Reversible, Reduced-Motion Safe)
// ---------------------------------------------------------------------------

/**
 * Evaluates all chained spell cards & their glowing tether ribbons at normalized `progress` (`0..1`).
 * Top-of-stack (`links.length - 1`) resolves first (LIFO), handing focus cleanly down to `0`.
 */
export function evaluateSpellStackFrame(
  progress: number,
  links: readonly ISpellStackLinkSpec[],
  reducedMotion: boolean,
  layout: ISpellStackLayoutConfig = DEFAULT_SPELL_STACK_LAYOUT,
): ISpellStackFrameResult {
  const p = clamp01(progress);
  const count = Math.min(3, Math.max(1, links.length));
  const assembleEnd = clamp01(layout.assembleRatio);
  const perLinkSpan = (1 - assembleEnd) / count;

  // Precompute all resting stack anchors so Counterspell can tether directly to Link 0's card
  const slotAnchors = Array.from({ length: count }, (_, idx) =>
    computeStackSlotAnchor(idx, count, layout),
  );

  // Determine which LIFO link currently holds focal priority
  let activeStackIndex = count - 1;
  if (p >= assembleEnd) {
    const order = Math.min(count - 1, Math.floor((p - assembleEnd) / perLinkSpan));
    activeStackIndex = count - 1 - order;
  }

  const items: ISpellStackItemPose[] = [];

  for (let i = 0; i < count; i++) {
    const link = links[i];
    const anchor = slotAnchors[i];
    const order = count - 1 - i; // 0 for top link, count - 1 for bottom link
    const winStart = assembleEnd + order * perLinkSpan;
    const winEnd = winStart + perLinkSpan;

    // Resolve tether target (Counterspell aims directly at its targeted spell on the stack)
    const tetherEnd: IVector3 =
      link.counterTargetStackIndex >= 0 && link.counterTargetStackIndex < count
        ? { ...slotAnchors[link.counterTargetStackIndex].position }
        : { ...link.targetPosition };

    const graveyardRot: IVector3 = { x: 0, y: 0, z: 0 };
    const graveyardScale: IVector3 = { x: 0.86, y: 0.86, z: 0.86 };

    // Reduced-motion fast path: crisp focus pulse + opacity dissolve, minimal translation
    if (reducedMotion) {
      let state = ESpellStackLinkState.Waiting;
      let focusMix = 0;
      let opacity = 1;
      let tetherOpacity = 0.72;
      let tetherProgress = 0;
      let pos = anchor.position;
      let rot = anchor.rotation;
      let scale = anchor.scale;

      if (p >= winEnd || p >= 1) {
        state = ESpellStackLinkState.Resolved;
        pos = layout.graveyardPos;
        rot = graveyardRot;
        scale = graveyardScale;
        tetherOpacity = 0;
        tetherProgress = 1;
      } else if (p >= winStart) {
        const local = clamp01((p - winStart) / perLinkSpan);
        state =
          local < 0.65 ? ESpellStackLinkState.Resolving : ESpellStackLinkState.Dissolving;
        focusMix = local < 0.65 ? 1 : clamp01(1 - (local - 0.65) / 0.35);
        tetherProgress = clamp01(local / 0.65);
        tetherOpacity = local < 0.7 ? 0.95 : clamp01(1 - (local - 0.7) / 0.3);
        opacity = local < 0.72 ? 1 : clamp01(1 - (local - 0.72) / 0.28);
      }

      items.push({
        index: i,
        cardId: link.cardId,
        spellSlug: link.spellSlug,
        label: link.label,
        energyFamily: link.energyFamily,
        state,
        transform: {
          position: { ...pos },
          rotation: { ...rot },
          scale: { ...scale },
          frontVisible: true,
          dissolveAmount: state === ESpellStackLinkState.Dissolving ? 1 - opacity : 0,
          emissiveBoost: focusMix * 0.8,
          sheenSweep: focusMix * 0.75,
          ghostMix: 0,
          opacity,
          hitFlash: 0,
          fractureAmount: 0,
          mulliganMark: 0,
          poseFlags:
            state === ESpellStackLinkState.Resolved
              ? ECardPoseFlags.PoseFlat
              : ECardPoseFlags.PoseBillboard,
        },
        focusMix,
        tetherOpacity,
        tetherProgress,
        tetherStart: { ...pos },
        tetherEnd,
      });
      continue;
    }

    // Full stylized choreography
    let state = ESpellStackLinkState.Waiting;
    let focusMix = 0;
    let tetherOpacity = 0;
    let tetherProgress = 0;
    let dissolveAmount = 0;
    let emissiveBoost = 0.16;
    let sheenSweep = 0;
    let hitFlash = 0;
    let fractureAmount = 0;
    let pos: IVector3 = { ...anchor.position };
    let rot: IVector3 = { ...anchor.rotation };
    let scale: IVector3 = { ...anchor.scale };
    let poseFlags: number = ECardPoseFlags.PoseBillboard;

    if (p < assembleEnd) {
      // 0.00 -> assembleEnd: Staggered fan-in onto the floating arcing energy stack
      const staggerDelay = i * 0.14;
      const local = clamp01((p / Math.max(0.01, assembleEnd) - staggerDelay) / (1 - staggerDelay));
      const u = easeOutBack(local);
      const originPos: IVector3 = {
        x: anchor.position.x * 0.4,
        y: 0.45,
        z: 3.15,
      };
      pos = lerpVec3(originPos, anchor.position, clamp01(easeOutCubic(local)));
      pos.y += Math.sin(local * Math.PI) * 0.28;
      scale = {
        x: lerp(0.75, anchor.scale.x, u),
        y: lerp(0.75, anchor.scale.y, u),
        z: lerp(0.75, anchor.scale.z, u),
      };
      tetherOpacity = easeOutCubic(local) * 0.68;
      emissiveBoost = 0.25 + Math.sin(local * Math.PI) * 0.45;
      state = ESpellStackLinkState.Waiting;
    } else if (p < winStart) {
      // Waiting on stack: gentle hover levitation + Counterspell fracture feedback on Link 0 if Link 2 just shattered it
      const waitT = (p - assembleEnd) / Math.max(0.01, winStart - assembleEnd);
      const bobY = Math.sin(p * Math.PI * 5.0 + i * 1.7) * 0.055;
      pos = {
        x: anchor.position.x,
        y: anchor.position.y + bobY,
        z: anchor.position.z,
      };
      tetherOpacity = 0.65;
      emissiveBoost = 0.22 + 0.1 * Math.sin(waitT * Math.PI * 2);

      // Subtle pre-focus swell right as the previous link finishes dissolving
      const preFocus = clamp01((p - (winStart - perLinkSpan * 0.16)) / (perLinkSpan * 0.16));
      if (preFocus > 0) {
        state = ESpellStackLinkState.Focusing;
        focusMix = easeOutCubic(preFocus) * 0.45;
        pos.y += focusMix * 0.14;
        scale = {
          x: anchor.scale.x * (1 + focusMix * 0.08),
          y: anchor.scale.y * (1 + focusMix * 0.08),
          z: anchor.scale.z * (1 + focusMix * 0.08),
        };
      }
    } else if (p < winEnd && p < 1) {
      // Active LIFO resolution window for this stack link
      const local = clamp01((p - winStart) / perLinkSpan);
      const focusEnd = 0.26;
      const castEnd = 0.64;

      const focalPos: IVector3 = {
        x: anchor.position.x * 0.55,
        y: anchor.position.y + 0.42,
        z: anchor.position.z + 0.48,
      };
      const focalRot: IVector3 = {
        x: layout.pitchTiltX + 0.12,
        y: 0,
        z: 0,
      };

      if (local < focusEnd) {
        // Beat 1: Surge forward into focal hero highlight & pulse bright
        const u = evaluateSpring01(local / focusEnd, 380, 22, 0.34);
        state = ESpellStackLinkState.Focusing;
        focusMix = clamp01(u);
        pos = lerpVec3(anchor.position, focalPos, u);
        rot = lerpVec3(anchor.rotation, focalRot, clamp01(u));
        const sc = 1 + 0.16 * clamp01(u);
        scale = {
          x: anchor.scale.x * sc,
          y: anchor.scale.y * sc,
          z: anchor.scale.z * sc,
        };
        emissiveBoost = 0.35 + 0.75 * clamp01(u);
        sheenSweep = local / focusEnd;
        tetherOpacity = 0.72 + 0.28 * clamp01(u);
        tetherProgress = 0.05;
      } else if (local < castEnd) {
        // Beat 2: Spell launches down glowing tether ribbon -> burst / counter shatter at impact
        const u = clamp01((local - focusEnd) / (castEnd - focusEnd));
        state = ESpellStackLinkState.Resolving;
        focusMix = 1.0;
        const recoilZ = Math.sin(u * Math.PI) * 0.16;
        pos = {
          x: focalPos.x,
          y: focalPos.y + Math.sin(u * Math.PI) * 0.09,
          z: focalPos.z - recoilZ,
        };
        rot = {
          x: focalRot.x - Math.sin(u * Math.PI) * 0.14,
          y: 0,
          z: Math.sin(u * Math.PI * 2) * 0.04,
        };
        const sc = 1.16 + Math.sin(u * Math.PI) * 0.06;
        scale = {
          x: anchor.scale.x * sc,
          y: anchor.scale.y * sc,
          z: anchor.scale.z * sc,
        };
        emissiveBoost = 1.0 + Math.sin(u * Math.PI) * 0.4;
        hitFlash = u > 0.72 ? Math.sin(((u - 0.72) / 0.28) * Math.PI) * 0.65 : 0;
        sheenSweep = 1.0;
        tetherOpacity = 1.0;
        tetherProgress = easeInOutCubic(u);
      } else {
        // Beat 3: Arc & dissolve cleanly to Graveyard, handing focus to next link
        const u = clamp01((local - castEnd) / (1 - castEnd));
        const eased = easeInCubic(u);
        state = ESpellStackLinkState.Dissolving;
        focusMix = 1 - u;

        const p1: IVector3 = {
          x: lerp(focalPos.x, layout.graveyardPos.x, 0.35),
          y: Math.max(focalPos.y, layout.graveyardPos.y) + 0.95,
          z: lerp(focalPos.z, layout.graveyardPos.z, 0.35),
        };
        const p2: IVector3 = {
          x: lerp(focalPos.x, layout.graveyardPos.x, 0.78),
          y: layout.graveyardPos.y + 0.72,
          z: lerp(focalPos.z, layout.graveyardPos.z, 0.78),
        };
        const bez = sampleCubicBezier3D(focalPos, p1, p2, layout.graveyardPos, eased);
        pos = bez.position;
        rot = {
          x: lerp(focalRot.x, graveyardRot.x, eased),
          y: lerp(0, 0.35 * Math.sin(u * Math.PI), u),
          z: lerp(0, 0.18 * Math.sin(u * Math.PI), u),
        };
        scale = lerpVec3(
          { x: anchor.scale.x * 1.14, y: anchor.scale.y * 1.14, z: anchor.scale.z * 1.14 },
          graveyardScale,
          eased,
        );
        dissolveAmount = u < 0.78 ? easeInOutCubic(u / 0.78) * 0.62 : (1 - u) / 0.22 * 0.62;
        emissiveBoost = (1 - u) * 0.85;
        fractureAmount = link.isCounter ? (1 - u) * 0.45 : 0;
        tetherOpacity = Math.max(0, 1 - u * 2.6);
        tetherProgress = 1.0;
        poseFlags = u > 0.7 ? ECardPoseFlags.PoseFlat : ECardPoseFlags.PoseBillboard;
      }
    } else {
      // Settled cleanly in Graveyard
      state = ESpellStackLinkState.Resolved;
      pos = {
        x: layout.graveyardPos.x,
        y: layout.graveyardPos.y + order * 0.016,
        z: layout.graveyardPos.z,
      };
      rot = graveyardRot;
      scale = graveyardScale;
      emissiveBoost = 0;
      tetherOpacity = 0;
      tetherProgress = 1;
      poseFlags = ECardPoseFlags.PoseFlat;
    }

    const transform: ICardTransform = {
      position: pos,
      rotation: rot,
      scale,
      frontVisible: true,
      dissolveAmount,
      emissiveBoost,
      sheenSweep,
      ghostMix: 0,
      opacity: 1,
      hitFlash,
      fractureAmount,
      mulliganMark: 0,
      poseFlags,
    };

    items.push({
      index: i,
      cardId: link.cardId,
      spellSlug: link.spellSlug,
      label: link.label,
      energyFamily: link.energyFamily,
      state,
      transform,
      focusMix,
      tetherOpacity,
      tetherProgress,
      tetherStart: { ...pos },
      tetherEnd,
    });
  }

  return {
    progress: p,
    activeStackIndex,
    items,
  };
}
