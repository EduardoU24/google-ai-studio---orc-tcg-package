/**
 * Sandbox-only root React shell that mounts the isolated WebGL tabletop
 * container once and renders the minimal top-left title + collapsible ControlDock.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ECardMotionKind,
  ECardStateFlags,
  EDetailTier,
  EDragValidity,
  EEasingPreset,
  ERarityTier,
  ETurnPhase,
  EVfxEnergyFamily,
} from '../orc-portable/contracts';
import { EDragMode, type IGameEvent } from '../orc-portable/events';
import {
  createDefaultMotionProfiles,
  createDefaultSpellSpecs,
  createDefaultVfxRecipes,
  RARITY_ENTRANCE_SPECS,
  resolveEnergyPalette,
  resolveRaritySpec,
  serializeWorkbenchPreset,
} from '../orc-portable/vfx/presets';
import {
  buildTunedProfiles,
  ControlDock,
  type ITuningState,
} from './ControlDock';
import { PerfHud } from './PerfHud';
import {
  TabletopWorkbenchEngine,
  type IWorkbenchTelemetry,
} from './tabletop-engine';

const INITIAL_TUNING: ITuningState = {
  drawDurationMs: 1350,
  revealHoldRatio: 0.40,
  arcLift: 1.15,
  apexHangRatio: 0.12,
  slamDurationMs: 520,
  springStiffness: 420,
  springDamping: 24,
  hitStopMs: 60,
  auraIntensity: 1.0,
  ribbonWidth: 0.24,
};

const INITIAL_TELEMETRY: IWorkbenchTelemetry = {
  activeMotionKind: ECardMotionKind.None,
  activeMotionLabel: 'Idle Tabletop',
  progress: 0,
  elapsedMs: 0,
  durationMs: 0,
  paused: false,
  timescale: 1.0,
  reducedMotion: false,
  energyFamily: EVfxEnergyFamily.Arcane,
  rarityTier: ERarityTier.Epic,
  cardStateFlags: ECardStateFlags.Ready,
  billboardYaw: false,
  crystalGhost: false,
  detailTier: EDetailTier.High,
  dragValidity: EDragValidity.None,
  dragMode: EDragMode.None,
  vfxCost: 36,
  maxBudgetCost: 100,
  activeVfxCount: 5,
  selectedCardName: 'Astral Chronomancer',
  selectedPoseIsStandee: false,
  selectedIsFaceDown: false,
  turnPhase: ETurnPhase.Main,
  scryActive: false,
  graveyardCount: 0,
  handCount: 3,
  eventCount: 0,
  latestEventSummary: '',
  showTrajectoryDebug: false,
  trajectoryDebug: {
    active: false,
    motionKind: ECardMotionKind.None,
    p0: { x: 0, y: 0, z: 0 },
    p1: { x: 0, y: 0.6, z: 0 },
    p2: { x: 0, y: 0.6, z: 0 },
    p3: { x: 0, y: 0, z: 0 },
    progress: 0,
    easingPreset: EEasingPreset.OutQuint,
    springStiffness: 420,
    springDamping: 24,
    apexHangRatio: 0.12,
    hitStopMs: 60,
  },
  compiledSequence: {
    specId: 'tcg.card.idle',
    compiledDurationMs: 0,
    stepCount: 0,
    deterministic: true,
    isReversing: false,
    cueCount: 0,
    issueCount: 0,
  },
  cueMarkers: [],
  cueLog: [],
  cameraImpulse: {
    posOffset: { x: 0, y: 0, z: 0 },
    fovOffset: 0,
    rollOffset: 0,
  },
  perf: {
    fps: 60,
    frameTimeMs: 16.7,
    drawCalls: 0,
    triangles: 0,
    geometries: 0,
    textures: 0,
    baselineGeometries: 0,
    baselineTextures: 0,
    vfxCost: 36,
    maxBudgetCost: 100,
    activeVfxCount: 5,
    activeMotes: 0,
    maxMotes: 512,
    stolenCount: 0,
    runtimeAllocations: 0,
    leakStatus: 'CLEAN',
    stressTestActive: false,
  },
};

export function WorkbenchApp() {
  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<TabletopWorkbenchEngine | null>(null);

  const [telemetry, setTelemetry] = useState<IWorkbenchTelemetry>(INITIAL_TELEMETRY);
  const [events, setEvents] = useState<readonly IGameEvent[]>([]);
  const [collapsed, setCollapsed] = useState(false);
  const [tuning, setTuning] = useState<ITuningState>(INITIAL_TUNING);

  const baseProfiles = useMemo(() => createDefaultMotionProfiles(), []);
  const baseRecipes = useMemo(() => createDefaultVfxRecipes(), []);
  const baseSpells = useMemo(() => createDefaultSpellSpecs(), []);

  // Mount WebGLRenderer & Tabletop scene strictly once
  useEffect(() => {
    const mount = canvasMountRef.current;
    if (!mount) return;
    const engine = new TabletopWorkbenchEngine(mount, (next) => {
      setTelemetry(next);
    });
    engineRef.current = engine;
    setEvents([...engine.getEventHistory()]);

    const unsub = engine.eventBus.subscribe(() => {
      setEvents([...engine.getEventHistory()]);
    });

    return () => {
      unsub();
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  // Keyboard shortcuts: H to collapse/expand Cinema Mode, Space to play/pause
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'h' || e.key === 'H') {
        setCollapsed((c) => !c);
      } else if (e.key === ' ') {
        e.preventDefault();
        engineRef.current?.setPaused(!telemetry.paused);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [telemetry.paused]);

  const tunedProfiles = useMemo(
    () => buildTunedProfiles(baseProfiles, tuning),
    [baseProfiles, tuning],
  );

  useEffect(() => {
    engineRef.current?.updateMotionProfiles(
      tunedProfiles,
      tuning.auraIntensity,
      tuning.ribbonWidth,
    );
  }, [tunedProfiles, tuning.auraIntensity, tuning.ribbonWidth]);

  const presetJson = useMemo(() => {
    const tunedRecipes = baseRecipes.map((r) => ({
      ...r,
      defaultFamily: telemetry.energyFamily,
      auraIntensity: tuning.auraIntensity,
      ribbonWidth: r.ribbonWidth > 0 ? tuning.ribbonWidth : 0,
    }));
    return serializeWorkbenchPreset({
      schemaVersion: 2,
      energyFamily: telemetry.energyFamily,
      rarityTier: telemetry.rarityTier,
      cardStateFlags: telemetry.cardStateFlags,
      billboardYaw: telemetry.billboardYaw,
      crystalGhost: telemetry.crystalGhost,
      detailTier: telemetry.detailTier,
      reducedMotion: telemetry.reducedMotion,
      timescale: telemetry.timescale,
      motionProfiles: tunedProfiles,
      raritySpecs: RARITY_ENTRANCE_SPECS,
      spellSpecs: baseSpells,
      vfxRecipes: tunedRecipes,
    });
  }, [
    baseRecipes,
    baseSpells,
    telemetry.energyFamily,
    telemetry.rarityTier,
    telemetry.cardStateFlags,
    telemetry.billboardYaw,
    telemetry.crystalGhost,
    telemetry.detailTier,
    telemetry.reducedMotion,
    telemetry.timescale,
    tunedProfiles,
    tuning.auraIntensity,
    tuning.ribbonWidth,
  ]);

  const energyName = resolveEnergyPalette(telemetry.energyFamily).name;
  const rarityName = resolveRaritySpec(telemetry.rarityTier).name;

  return (
    <main
      className="relative w-screen h-screen overflow-hidden bg-[#0c0e1c] select-none"
      data-testid="orc-workbench-root"
      data-active-motion={telemetry.activeMotionLabel}
      data-energy-family={energyName}
      data-rarity-tier={rarityName}
      data-progress={telemetry.progress.toFixed(2)}
      data-reduced-motion={String(telemetry.reducedMotion)}
      data-detail-tier={String(telemetry.detailTier)}
      data-turn-phase={
        telemetry.turnPhase === ETurnPhase.Combat
          ? 'Combat'
          : telemetry.turnPhase === ETurnPhase.End
            ? 'End'
            : 'Main'
      }
      data-scry-active={String(telemetry.scryActive)}
      data-graveyard-count={String(telemetry.graveyardCount)}
      data-vfx-cost={String(telemetry.vfxCost)}
      data-dock-open={String(!collapsed)}
    >
      {/* Dedicated isolated WebGL canvas container (never re-created on HUD state changes) */}
      <div
        ref={canvasMountRef}
        data-testid="orc-webgl-viewport"
        className="absolute inset-0 w-full h-full"
      />

      {/* Minimal Top-Left Identity Lockup + Quiet Live Feedback Line */}
      <header className="fixed top-4 left-5 z-10 pointer-events-none flex flex-col gap-0.5 max-w-[min(780px,90vw)]">
        <h1 className="font-display text-lg font-bold tracking-wide text-[#f2f4fc] leading-tight">
          OpenRollClient
        </h1>
        <p className="text-xs text-[#9aa3c4] flex items-center gap-1.5 truncate">
          <span>TCG Motion &amp; VFX Workbench</span>
          <span aria-hidden="true">·</span>
          <span className="text-[#c6b7ff]">{energyName}</span>
          <span aria-hidden="true">·</span>
          <span className="text-[#f5c451]">{rarityName}</span>
          {telemetry.latestEventSummary && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-[#c8d0ea] truncate">{telemetry.latestEventSummary}</span>
            </>
          )}
        </p>
      </header>

      {/* Live Top-Right Performance HUD & 12-Card Board Wipe Stress Bench */}
      <PerfHud
        perf={telemetry.perf}
        detailTier={telemetry.detailTier}
        onTriggerBoardWipeStressTest={() => engineRef.current?.triggerBoardWipeStressTest()}
      />

      {/* Unified Collapsible Bottom Control Dock */}
      <ControlDock
        telemetry={telemetry}
        events={events}
        collapsed={collapsed}
        onToggleCollapsed={() => setCollapsed((c) => !c)}
        tuning={tuning}
        presetJson={presetJson}
        onTriggerDraw={() => engineRef.current?.triggerDraw()}
        onTriggerDragValid={() => engineRef.current?.triggerDragGhost(EDragValidity.Valid)}
        onTriggerDragInvalid={() => engineRef.current?.triggerDragGhost(EDragValidity.Invalid)}
        onTriggerPlaceSlam={() => engineRef.current?.triggerPlaceSlam()}
        onTriggerFlipReveal={(toFaceDown) => engineRef.current?.triggerFlipReveal(toFaceDown)}
        onTriggerTapToggle={() => engineRef.current?.triggerTapToggle()}
        onTriggerStandeeToggle={() => engineRef.current?.triggerStandeeToggle()}
        onToggleBillboardYaw={() => engineRef.current?.setBillboardYaw(!telemetry.billboardYaw)}
        onToggleCrystalGhost={() => engineRef.current?.toggleCrystalGhost()}
        onToggleTrajectoryDebug={() =>
          engineRef.current?.setTrajectoryDebugVisible(!telemetry.showTrajectoryDebug)
        }
        onTriggerAttackClash={() => engineRef.current?.triggerAttackClash()}
        onTriggerSpellChainStack={() => engineRef.current?.triggerSpellChainStack()}
        onTriggerSpellCast={(slug) => engineRef.current?.triggerSpellCast(slug)}
        onTriggerComposableRecipe={(slug) => engineRef.current?.triggerComposableRecipe(slug)}
        onTriggerBoardWipeStressTest={() => engineRef.current?.triggerBoardWipeStressTest()}
        onTriggerReturnHand={() => engineRef.current?.triggerReturnToHand()}
        onTriggerBanishDissolve={() => engineRef.current?.triggerBanishDissolve()}
        onTriggerDestroyToGraveyard={() => engineRef.current?.triggerDestroyToGraveyard()}
        onTriggerDiscardFromHand={() => engineRef.current?.triggerDiscardFromHand()}
        onTriggerMillTopCard={() => engineRef.current?.triggerMillTopCard()}
        onTriggerDealOpeningHand={() => engineRef.current?.triggerDealOpeningHand()}
        onTriggerMulligan={() => engineRef.current?.triggerMulligan()}
        onTriggerScryPeek={() => engineRef.current?.triggerScryPeek()}
        onResolveScryChoice={(sendToBottom) => engineRef.current?.resolveScryChoice(sendToBottom)}
        onTriggerTutorCard={() => engineRef.current?.triggerTutorCard()}
        onTriggerTurnStartUntap={() => engineRef.current?.triggerTurnStartUntap()}
        onSelectTurnPhase={(phase) => engineRef.current?.setTurnPhase(phase)}
        onSelectEnergyFamily={(family) => engineRef.current?.setEnergyFamily(family)}
        onSelectRarityTier={(rarity) => engineRef.current?.setRarityTier(rarity)}
        onToggleCardStateFlag={(flag) => engineRef.current?.toggleCardStateFlag(flag)}
        onTogglePause={() => engineRef.current?.setPaused(!telemetry.paused)}
        onStepFrame={() => engineRef.current?.stepFrame(0.06)}
        onSeekProgress={(p) => engineRef.current?.seekProgress(p)}
        onChangeTimescale={(scale) => engineRef.current?.setTimescale(scale)}
        onToggleReducedMotion={() => engineRef.current?.setReducedMotion(!telemetry.reducedMotion)}
        onSelectDetailTier={(tier) => engineRef.current?.setDetailTier(tier)}
        onResetBoard={() => engineRef.current?.resetBoardLayout()}
        onResetCamera={() => engineRef.current?.resetCamera()}
        onClearEvents={() => {
          engineRef.current?.clearEvents();
          setEvents([]);
        }}
        onChangeTuning={(patch) => setTuning((prev) => ({ ...prev, ...patch }))}
        onResetTuning={() => setTuning(INITIAL_TUNING)}
      />
    </main>
  );
}
