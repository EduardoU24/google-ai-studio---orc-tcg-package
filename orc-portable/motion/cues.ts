/**
 * OpenRollClient (ORC) — Typed Timeline Cue Registry & Cue Router
 *
 * Pure, headless, zero Three.js / React / DOM imports.
 * Provides:
 *  - Canonical typed cue identifiers (`ECardCueKind` <-> registered cue strings)
 *    authored directly as `TWEEN_STEP_KIND_CUE` steps inside `@openrollclient/tweens` sequences.
 *  - `CueRouter`: subscribes to `TweenEngine`, enriches every fired cue with
 *    rarity/energy/anchor metadata, routes VFX cues directly to `IVfxCueSink`
 *    (`TcgVfxRealizer`), and exposes `onCue(cueId, payload)` so ORC can bind
 *    `orc.audio` and `orc.haptics` trivially on port.
 *  - Beat marker extraction from `compilePass` (`ITweenTimeline`) for exact-ms
 *    scrubber visualization in the workbench.
 */

import {
  ETweenCuePhase,
  ETweenCuePhaseFlags,
  TWEEN_STEP_KIND_CUE,
  type ITweenCueEvent,
  type ITweenEngine,
  type ITweenTimeline,
} from '@openrollclient/tweens';
import {
  ECardCueKind,
  ERarityTier,
  EVfxEnergyFamily,
  type ICompiledCueMarker,
  type ITimelineCueLogEntry,
  type ITimelineCuePayload,
  type IVector3,
  type IVfxCueSink,
} from '../contracts';

// ---------------------------------------------------------------------------
// Canonical Cue Vocabulary & Metadata
// ---------------------------------------------------------------------------

export interface ICueDescriptor {
  kind: ECardCueKind;
  cueId: string;
  defaultVfxSlug: string;
  audioSlot: string;
  hapticSlot: string;
  baseIntensity: number;
}

export const CARD_CUE_DESCRIPTORS: Record<ECardCueKind, ICueDescriptor> = {
  [ECardCueKind.Unknown]: {
    kind: ECardCueKind.Unknown,
    cueId: 'card.unknown',
    defaultVfxSlug: '',
    audioSlot: '',
    hapticSlot: '',
    baseIntensity: 0,
  },
  // Draw beats
  [ECardCueKind.CardPeel]: {
    kind: ECardCueKind.CardPeel,
    cueId: 'card.peel',
    defaultVfxSlug: 'tcg.draw.spark',
    audioSlot: 'sfx.card.peel',
    hapticSlot: 'haptic.tick.light',
    baseIntensity: 0.6,
  },
  [ECardCueKind.CardFlipMidpoint]: {
    kind: ECardCueKind.CardFlipMidpoint,
    cueId: 'card.flip.midpoint',
    defaultVfxSlug: 'tcg.reveal.sigil',
    audioSlot: 'sfx.card.flip_snap',
    hapticSlot: 'haptic.tick.crisp',
    baseIntensity: 0.78,
  },
  [ECardCueKind.CardRevealSheen]: {
    kind: ECardCueKind.CardRevealSheen,
    cueId: 'card.reveal.sheen',
    defaultVfxSlug: 'tcg.reveal.sigil',
    audioSlot: 'sfx.card.reveal_shimmer',
    hapticSlot: 'haptic.pulse.soft',
    baseIntensity: 0.85,
  },
  [ECardCueKind.CardHandTuck]: {
    kind: ECardCueKind.CardHandTuck,
    cueId: 'card.hand.tuck',
    defaultVfxSlug: '',
    audioSlot: 'sfx.card.hand_tuck',
    hapticSlot: 'haptic.tick.soft',
    baseIntensity: 0.4,
  },
  // Placement / Slam beats
  [ECardCueKind.CardLift]: {
    kind: ECardCueKind.CardLift,
    cueId: 'card.lift',
    defaultVfxSlug: '',
    audioSlot: 'sfx.card.lift_whoosh',
    hapticSlot: 'haptic.tick.light',
    baseIntensity: 0.5,
  },
  [ECardCueKind.CardApexCharge]: {
    kind: ECardCueKind.CardApexCharge,
    cueId: 'card.apex.charge',
    defaultVfxSlug: 'tcg.mythic.pillar',
    audioSlot: 'sfx.card.apex_charge',
    hapticSlot: 'haptic.charge.swell',
    baseIntensity: 0.9,
  },
  [ECardCueKind.CardSlamImpact]: {
    kind: ECardCueKind.CardSlamImpact,
    cueId: 'card.slam.impact',
    defaultVfxSlug: 'tcg.landing.shockwave',
    audioSlot: 'sfx.card.slam_thud',
    hapticSlot: 'haptic.impact.heavy',
    baseIntensity: 1.0,
  },
  // Attack Clash beats
  [ECardCueKind.CardAttackWindup]: {
    kind: ECardCueKind.CardAttackWindup,
    cueId: 'card.attack.windup',
    defaultVfxSlug: '',
    audioSlot: 'sfx.combat.windup',
    hapticSlot: 'haptic.charge.short',
    baseIntensity: 0.55,
  },
  [ECardCueKind.CardAttackLunge]: {
    kind: ECardCueKind.CardAttackLunge,
    cueId: 'card.attack.lunge',
    defaultVfxSlug: 'tcg.spell.ribbon',
    audioSlot: 'sfx.combat.lunge_swoosh',
    hapticSlot: 'haptic.tick.crisp',
    baseIntensity: 0.85,
  },
  [ECardCueKind.CardAttackHitstop]: {
    kind: ECardCueKind.CardAttackHitstop,
    cueId: 'card.attack.hitstop',
    defaultVfxSlug: 'tcg.combat.clash',
    audioSlot: 'sfx.combat.crunch_impact',
    hapticSlot: 'haptic.impact.crunch',
    baseIntensity: 1.15,
  },
  [ECardCueKind.CardAttackReturn]: {
    kind: ECardCueKind.CardAttackReturn,
    cueId: 'card.attack.return',
    defaultVfxSlug: '',
    audioSlot: 'sfx.combat.retreat',
    hapticSlot: '',
    baseIntensity: 0.35,
  },
  // Spell Cast / Counter beats
  [ECardCueKind.SpellCastCircle]: {
    kind: ECardCueKind.SpellCastCircle,
    cueId: 'spell.cast.circle',
    defaultVfxSlug: 'tcg.reveal.sigil',
    audioSlot: 'sfx.spell.cast_circle',
    hapticSlot: 'haptic.pulse.arcane',
    baseIntensity: 0.8,
  },
  [ECardCueKind.SpellTravelLaunch]: {
    kind: ECardCueKind.SpellTravelLaunch,
    cueId: 'spell.travel.launch',
    defaultVfxSlug: 'tcg.spell.cast',
    audioSlot: 'sfx.spell.launch',
    hapticSlot: 'haptic.tick.crisp',
    baseIntensity: 0.9,
  },
  [ECardCueKind.SpellImpactBurst]: {
    kind: ECardCueKind.SpellImpactBurst,
    cueId: 'spell.impact.burst',
    defaultVfxSlug: 'tcg.landing.shockwave',
    audioSlot: 'sfx.spell.impact_burst',
    hapticSlot: 'haptic.impact.heavy',
    baseIntensity: 1.05,
  },
  [ECardCueKind.SpellCounterShatter]: {
    kind: ECardCueKind.SpellCounterShatter,
    cueId: 'spell.counter.shatter',
    defaultVfxSlug: 'tcg.spell.counter',
    audioSlot: 'sfx.spell.counter_shatter',
    hapticSlot: 'haptic.shatter.sharp',
    baseIntensity: 1.1,
  },
  // Exit beats
  [ECardCueKind.CardShatter]: {
    kind: ECardCueKind.CardShatter,
    cueId: 'card.shatter',
    defaultVfxSlug: 'tcg.discard.trail',
    audioSlot: 'sfx.card.shatter_crack',
    hapticSlot: 'haptic.shatter.sharp',
    baseIntensity: 0.95,
  },
  [ECardCueKind.CardBanishIgnite]: {
    kind: ECardCueKind.CardBanishIgnite,
    cueId: 'card.banish.ignite',
    defaultVfxSlug: 'tcg.card.banish',
    audioSlot: 'sfx.card.banish_ignite',
    hapticSlot: 'haptic.burn.dissolve',
    baseIntensity: 1.0,
  },
  [ECardCueKind.CardGraveyardLand]: {
    kind: ECardCueKind.CardGraveyardLand,
    cueId: 'card.graveyard.land',
    defaultVfxSlug: 'tcg.graveyard.settle',
    audioSlot: 'sfx.card.graveyard_thump',
    hapticSlot: 'haptic.tick.soft',
    baseIntensity: 0.75,
  },
  // Chain / Spell Stack beats
  [ECardCueKind.ChainStackPush]: {
    kind: ECardCueKind.ChainStackPush,
    cueId: 'chain.stack.push',
    defaultVfxSlug: 'tcg.reveal.sigil',
    audioSlot: 'sfx.chain.stack_push',
    hapticSlot: 'haptic.pulse.arcane',
    baseIntensity: 0.85,
  },
  [ECardCueKind.ChainLinkFocus]: {
    kind: ECardCueKind.ChainLinkFocus,
    cueId: 'chain.link.focus',
    defaultVfxSlug: '',
    audioSlot: 'sfx.chain.link_focus',
    hapticSlot: 'haptic.tick.light',
    baseIntensity: 0.7,
  },
  [ECardCueKind.ChainLinkResolve]: {
    kind: ECardCueKind.ChainLinkResolve,
    cueId: 'chain.link.resolve',
    defaultVfxSlug: 'tcg.spell.cast',
    audioSlot: 'sfx.chain.link_resolve',
    hapticSlot: 'haptic.impact.crisp',
    baseIntensity: 1.0,
  },
  [ECardCueKind.ChainLinkDissolve]: {
    kind: ECardCueKind.ChainLinkDissolve,
    cueId: 'chain.link.dissolve',
    defaultVfxSlug: 'tcg.graveyard.settle',
    audioSlot: 'sfx.chain.link_dissolve',
    hapticSlot: 'haptic.tick.soft',
    baseIntensity: 0.7,
  },
};

const CUE_ID_TO_KIND = new Map<string, ECardCueKind>();
for (const desc of Object.values(CARD_CUE_DESCRIPTORS)) {
  CUE_ID_TO_KIND.set(desc.cueId, desc.kind);
}

/**
 * Resolves a registered cue string (including indexed stack cues like `spell.impact.burst#2`)
 * back to its canonical numeric `ECardCueKind`.
 */
export function resolveCueKind(cueId: string): ECardCueKind {
  const baseId = stripCueIndexSuffix(cueId);
  return CUE_ID_TO_KIND.get(baseId) ?? ECardCueKind.Unknown;
}

export function stripCueIndexSuffix(cueId: string): string {
  const hashIdx = cueId.indexOf('#');
  return hashIdx >= 0 ? cueId.slice(0, hashIdx) : cueId;
}

export function extractCueStackIndex(cueId: string): number {
  const hashIdx = cueId.indexOf('#');
  if (hashIdx < 0) return -1;
  const parsed = Number.parseInt(cueId.slice(hashIdx + 1), 10);
  return Number.isFinite(parsed) ? parsed : -1;
}

export function formatStackCueId(baseCueId: string, stackIndex: number): string {
  return stackIndex >= 0 ? `${baseCueId}#${stackIndex}` : baseCueId;
}

export function resolveCueDescriptor(cueId: string): ICueDescriptor {
  return CARD_CUE_DESCRIPTORS[resolveCueKind(cueId)];
}

/**
 * Scales cue intensity monotonically by `ERarityTier` (used for `card.apex.charge`
 * and Mythic/Epic impact escalation).
 */
export function scaleIntensityByRarity(baseIntensity: number, rarityTier: ERarityTier): number {
  switch (rarityTier) {
    case ERarityTier.Common:
      return baseIntensity * 0.72;
    case ERarityTier.Rare:
      return baseIntensity * 0.92;
    case ERarityTier.Epic:
      return baseIntensity * 1.12;
    case ERarityTier.Mythic:
      return baseIntensity * 1.38;
    default:
      return baseIntensity;
  }
}

/**
 * Extracts exact compiled beat markers from an `@openrollclient/tweens` `ITweenTimeline`
 * produced by `compilePass(...)`.
 */
export function extractCompiledCueMarkers(timeline: ITweenTimeline): ICompiledCueMarker[] {
  const dur = Math.max(1, timeline.durationMs);
  const markers: ICompiledCueMarker[] = [];

  for (let i = 0; i < timeline.steps.length; i++) {
    const step = timeline.steps[i];
    if (step.kindId !== TWEEN_STEP_KIND_CUE) continue;
    const cueId = step.payload.ref;
    if (!cueId) continue;
    const desc = resolveCueDescriptor(cueId);
    const atMs = Math.round(step.startMs);
    const time01 = Math.min(1, Math.max(0, step.startMs / dur));
    markers.push({
      cueId,
      cueKind: desc.kind,
      atMs,
      time01,
      fired: false,
      audioSlot: desc.audioSlot,
      vfxEffectSlug: desc.defaultVfxSlug,
    });
  }

  markers.sort((a, b) => a.atMs - b.atMs);
  return markers;
}

// ---------------------------------------------------------------------------
// Cue Context & Router (`CueRouter`)
// ---------------------------------------------------------------------------

export interface ICueDispatchContext {
  subject: string;
  rarityTier: ERarityTier;
  energyFamily: EVfxEnergyFamily;
  durationMs: number;
  position: IVector3;
  targetPosition: IVector3;
  /** Optional per-stack-link anchor/family lookup for Spell Chain sequences. */
  stackLookup?: (stackIndex: number) => {
    position: IVector3;
    targetPosition: IVector3;
    energyFamily: EVfxEnergyFamily;
    vfxEffectSlug?: string;
  } | null;
}

export type TTimelineCueHandler = (cueId: string, payload: ITimelineCuePayload) => void;

export class CueRouter {
  private readonly handlers = new Set<TTimelineCueHandler>();
  private vfxSink: IVfxCueSink | null = null;
  private getClockMs: () => number = () => 0;
  private context: ICueDispatchContext = {
    subject: 'hero-card',
    rarityTier: ERarityTier.Epic,
    energyFamily: EVfxEnergyFamily.Arcane,
    durationMs: 1,
    position: { x: 0, y: 0, z: 0 },
    targetPosition: { x: 0, y: 0, z: 0 },
  };

  private compiledMarkers: ICompiledCueMarker[] = [];
  private readonly cueLog: ITimelineCueLogEntry[] = [];
  private readonly maxLogEntries: number;
  private seqCounter = 0;
  private unsubEngine: (() => void) | null = null;

  constructor(maxLogEntries = 24) {
    this.maxLogEntries = Math.max(4, maxLogEntries);
  }

  /**
   * Attaches directly to a `TweenEngine` instance via `subscribeCue`.
   * Listens to LiveForward, Scrubbing, CatchUp, and Reversing so UI beat logs stay in sync,
   * while gating side-effecting VFX/audio/haptic dispatch strictly to `LiveForward` (unless forced).
   */
  attachEngine(engine: ITweenEngine): void {
    this.detachEngine();
    this.unsubEngine = engine.subscribeCue(
      {
        name: '',
        ownerId: 'orc-cue-router',
        phases:
          ETweenCuePhaseFlags.LiveForward |
          ETweenCuePhaseFlags.Scrubbing |
          ETweenCuePhaseFlags.CatchUp |
          ETweenCuePhaseFlags.Reversing,
      },
      (event: ITweenCueEvent) => {
        this.handleEngineCue(event);
      },
    );
  }

  detachEngine(): void {
    if (this.unsubEngine) {
      this.unsubEngine();
      this.unsubEngine = null;
    }
  }

  /**
   * Binds `TcgVfxRealizer` (or any `IVfxCueSink`) to receive live VFX cues automatically.
   */
  bindVfxSink(sink: IVfxCueSink | null, getClockMs?: () => number): void {
    this.vfxSink = sink;
    if (getClockMs) {
      this.getClockMs = getClockMs;
    }
  }

  /**
   * Subscribes an external consumer (e.g., `orc.audio` or `orc.haptics` on port).
   * Returns an unsubscribe function.
   */
  onCue(handler: TTimelineCueHandler): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  /**
   * Updates active playback context (origin/target anchors, rarity, energy family)
   * and compiled cue markers for the current sequence.
   */
  setActiveSequenceContext(
    ctx: ICueDispatchContext,
    markers: ICompiledCueMarker[],
    clearLog = false,
  ): void {
    this.context = {
      ...ctx,
      position: { ...ctx.position },
      targetPosition: { ...ctx.targetPosition },
    };
    this.compiledMarkers = markers.map((m) => ({ ...m, fired: false }));
    if (clearLog) {
      this.cueLog.length = 0;
    }
  }

  /**
   * Synchronizes compiled marker `fired` states with a normalized `0..1` timeline progress
   * (used during both live playback and scrubber seeking).
   */
  syncProgress(progress01: number): void {
    const p = Math.min(1, Math.max(0, progress01));
    for (let i = 0; i < this.compiledMarkers.length; i++) {
      const m = this.compiledMarkers[i];
      m.fired = p >= m.time01 - 0.0005;
    }
  }

  getMarkers(): ICompiledCueMarker[] {
    return this.compiledMarkers.map((m) => ({ ...m }));
  }

  getLog(): ITimelineCueLogEntry[] {
    return this.cueLog.map((e) => ({ ...e }));
  }

  clearLog(): void {
    this.cueLog.length = 0;
  }

  private handleEngineCue(event: ITweenCueEvent): void {
    const cueId = event.name;
    const desc = resolveCueDescriptor(cueId);
    const stackIndex = extractCueStackIndex(cueId);
    const dur = Math.max(1, this.context.durationMs);

    // Match the compiled marker timestamp so pass-local ms is always exact
    let matchedAtMs = Math.max(0, Math.round(event.atMs));
    let matchedTime01 = Math.min(1, Math.max(0, matchedAtMs / dur));
    for (let i = 0; i < this.compiledMarkers.length; i++) {
      const m = this.compiledMarkers[i];
      if (m.cueId === cueId) {
        matchedAtMs = m.atMs;
        matchedTime01 = m.time01;
        m.fired = true;
        break;
      }
    }

    let pos = this.context.position;
    let targetPos = this.context.targetPosition;
    let energyFamily = this.context.energyFamily;
    let vfxSlug = desc.defaultVfxSlug;

    if (stackIndex >= 0 && this.context.stackLookup) {
      const resolved = this.context.stackLookup(stackIndex);
      if (resolved) {
        pos = resolved.position;
        targetPos = resolved.targetPosition;
        energyFamily = resolved.energyFamily;
        if (resolved.vfxEffectSlug) {
          vfxSlug = resolved.vfxEffectSlug;
        }
      }
    }

    // Scale `card.apex.charge` and slam/hitstop cues by ERarityTier
    const shouldScaleByRarity =
      desc.kind === ECardCueKind.CardApexCharge ||
      desc.kind === ECardCueKind.CardSlamImpact ||
      desc.kind === ECardCueKind.CardAttackHitstop;
    const intensity = shouldScaleByRarity
      ? scaleIntensityByRarity(desc.baseIntensity, this.context.rarityTier)
      : desc.baseIntensity;

    // Only spawn Mythic Pillar on card.apex.charge when Epic or Mythic
    if (
      desc.kind === ECardCueKind.CardApexCharge &&
      this.context.rarityTier < ERarityTier.Epic
    ) {
      vfxSlug = 'tcg.reveal.sigil';
    }

    const payload: ITimelineCuePayload = {
      cueId,
      cueKind: desc.kind,
      atMs: matchedAtMs,
      time01: matchedTime01,
      phase: event.phase,
      subject: this.context.subject,
      rarityTier: this.context.rarityTier,
      energyFamily,
      intensity,
      vfxEffectSlug: vfxSlug,
      audioSlot: desc.audioSlot,
      hapticSlot: desc.hapticSlot,
      position: { ...pos },
      targetPosition: { ...targetPos },
      stackIndex,
    };

    // Record into ring buffer for debug HUD & testing
    this.cueLog.unshift({
      seq: ++this.seqCounter,
      cueId: payload.cueId,
      cueKind: payload.cueKind,
      atMs: payload.atMs,
      time01: payload.time01,
      phase: payload.phase,
      audioSlot: payload.audioSlot,
      vfxEffectSlug: payload.vfxEffectSlug,
      intensity: Number(payload.intensity.toFixed(2)),
    });
    if (this.cueLog.length > this.maxLogEntries) {
      this.cueLog.length = this.maxLogEntries;
    }

    // Route live-forward VFX cues directly to TcgVfxRealizer sink (scrubbing/reversing skips side effects)
    if (event.phase === ETweenCuePhase.LiveForward && this.vfxSink && payload.vfxEffectSlug) {
      this.vfxSink.handleTimelineCue(payload, this.getClockMs());
    }

    // Notify all external subscribers (e.g. orc.audio, orc.haptics, sandbox telemetry)
    for (const handler of this.handlers) {
      handler(cueId, payload);
    }
  }

  dispose(): void {
    this.detachEngine();
    this.handlers.clear();
    this.vfxSink = null;
    this.compiledMarkers = [];
    this.cueLog.length = 0;
  }
}
