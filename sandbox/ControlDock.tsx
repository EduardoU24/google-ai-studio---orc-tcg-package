/**
 * Sandbox-only collapsible bottom control dock for live iteration across
 * Waves 1, 2, AAA Rarity/States, Wave 3 Combat & Spells, Event Bus Log,
 * energy-family re-skinning, timeline scrubbing, tuning, and JSON export.
 *
 * Ergonomics:
 *  - Unified collapsible bottom dock (compact height so 3D board & Hand Fan stay 100% unobstructed)
 *  - No backdrop-filter over WebGL canvas (crisp solid/translucent obsidian surface)
 *  - No pulsating dots, no static pill badges, single-line controls, tabular numerals
 */

import React, { useState } from 'react';
import {
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Trash2,
} from 'lucide-react';
import {
  ECardMotionKind,
  ECardStateFlags,
  EDetailTier,
  EDragValidity,
  EEasingPreset,
  ERarityTier,
  ETurnPhase,
  EVfxEnergyFamily,
  type ICameraImpulseState,
  type ICardMotionProfile,
  type ICompiledSequenceReport,
  type ITrajectoryDebugSpec,
} from '../orc-portable/contracts';
import {
  evaluateEasingPreset,
  evaluateSpring01,
} from '../orc-portable/motion/curves';
import type { IGameEvent } from '../orc-portable/events';
import {
  resolveEnergyPalette,
  resolveRaritySpec,
  WORKBENCH_ENERGY_FAMILIES,
  WORKBENCH_RARITIES,
} from '../orc-portable/vfx/presets';
import type { IWorkbenchTelemetry } from './tabletop-engine';

export interface ITuningState {
  drawDurationMs: number;
  revealHoldRatio: number;
  arcLift: number;
  apexHangRatio: number;
  slamDurationMs: number;
  springStiffness: number;
  springDamping: number;
  hitStopMs: number;
  auraIntensity: number;
  ribbonWidth: number;
}

interface IControlDockProps {
  telemetry: IWorkbenchTelemetry;
  events: readonly IGameEvent[];
  collapsed: boolean;
  onToggleCollapsed: () => void;
  tuning: ITuningState;
  presetJson: string;
  onTriggerDraw: () => void;
  onTriggerDragValid: () => void;
  onTriggerDragInvalid: () => void;
  onTriggerPlaceSlam: () => void;
  onTriggerFlipReveal: (toFaceDown?: boolean) => void;
  onTriggerTapToggle: () => void;
  onTriggerStandeeToggle: () => void;
  onToggleBillboardYaw: () => void;
  onToggleCrystalGhost: () => void;
  onToggleTrajectoryDebug: () => void;
  onTriggerAttackClash: () => void;
  onTriggerSpellChainStack: () => void;
  onTriggerSpellCast: (spellSlug: string) => void;
  onTriggerComposableRecipe: (recipeSlug: string) => void;
  onTriggerBoardWipeStressTest: () => void;
  onTriggerReturnHand: () => void;
  onTriggerBanishDissolve: () => void;
  onTriggerDestroyToGraveyard: () => void;
  onTriggerDiscardFromHand: () => void;
  onTriggerMillTopCard: () => void;
  onTriggerDealOpeningHand: () => void;
  onTriggerMulligan: () => void;
  onTriggerScryPeek: () => void;
  onResolveScryChoice: (sendToBottom: boolean) => void;
  onTriggerTutorCard: () => void;
  onTriggerTurnStartUntap: () => void;
  onSelectTurnPhase: (phase: ETurnPhase) => void;
  onSelectEnergyFamily: (family: EVfxEnergyFamily) => void;
  onSelectRarityTier: (rarity: ERarityTier) => void;
  onToggleCardStateFlag: (flag: ECardStateFlags) => void;
  onTogglePause: () => void;
  onStepFrame: () => void;
  onSeekProgress: (p: number) => void;
  onChangeTimescale: (scale: number) => void;
  onToggleReducedMotion: () => void;
  onSelectDetailTier: (tier: EDetailTier) => void;
  onResetBoard: () => void;
  onResetCamera: () => void;
  onClearEvents: () => void;
  onChangeTuning: (patch: Partial<ITuningState>) => void;
  onResetTuning: () => void;
}

const enum EDockTab {
  Lifecycle = 0,
  CombatSpells = 1,
  ExitsLibrary = 2,
  Events = 3,
  TuneJson = 4,
}

const TURN_PHASE_ITEMS: Array<{ phase: ETurnPhase; label: string; accent: string }> = [
  { phase: ETurnPhase.Main, label: 'Main', accent: '#7c5cff' },
  { phase: ETurnPhase.Combat, label: 'Combat', accent: '#ff5d47' },
  { phase: ETurnPhase.End, label: 'End', accent: '#38d8c8' },
];

const CARD_STATE_ITEMS: Array<{ flag: ECardStateFlags; label: string }> = [
  { flag: ECardStateFlags.Ready, label: 'Ready' },
  { flag: ECardStateFlags.Tapped, label: 'Tapped' },
  { flag: ECardStateFlags.SummoningSickness, label: 'Sleep' },
  { flag: ECardStateFlags.Warded, label: 'Warded' },
  { flag: ECardStateFlags.Taunt, label: 'Taunt' },
  { flag: ECardStateFlags.Lethal, label: 'Lethal' },
];

export function ControlDock({
  telemetry,
  events,
  collapsed,
  onToggleCollapsed,
  tuning,
  presetJson,
  onTriggerDraw,
  onTriggerDragValid,
  onTriggerDragInvalid,
  onTriggerPlaceSlam,
  onTriggerFlipReveal,
  onTriggerTapToggle,
  onTriggerStandeeToggle,
  onToggleBillboardYaw,
  onToggleCrystalGhost,
  onToggleTrajectoryDebug,
  onTriggerAttackClash,
  onTriggerSpellChainStack,
  onTriggerSpellCast,
  onTriggerComposableRecipe,
  onTriggerBoardWipeStressTest,
  onTriggerReturnHand,
  onTriggerBanishDissolve,
  onTriggerDestroyToGraveyard,
  onTriggerDiscardFromHand,
  onTriggerMillTopCard,
  onTriggerDealOpeningHand,
  onTriggerMulligan,
  onTriggerScryPeek,
  onResolveScryChoice,
  onTriggerTutorCard,
  onTriggerTurnStartUntap,
  onSelectTurnPhase,
  onSelectEnergyFamily,
  onSelectRarityTier,
  onToggleCardStateFlag,
  onTogglePause,
  onStepFrame,
  onSeekProgress,
  onChangeTimescale,
  onToggleReducedMotion,
  onSelectDetailTier,
  onResetBoard,
  onResetCamera,
  onClearEvents,
  onChangeTuning,
  onResetTuning,
}: IControlDockProps) {
  const [activeTab, setActiveTab] = useState<EDockTab>(EDockTab.Lifecycle);
  const [copied, setCopied] = useState(false);

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(presetJson);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = presetJson;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  const triggerBtnClass = (isActive: boolean) =>
    `px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451] ${
      isActive
        ? 'bg-[#7c5cff] text-white border-[#a78bfa]'
        : 'bg-[#171a33] text-[#d6dcf0] border-[#2c3158] hover:bg-[#22274a] hover:border-[#7c5cff]/60'
    }`;

  const toggleBtnClass = (isActive: boolean) =>
    `px-2 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451] ${
      isActive
        ? 'bg-[#f5c451] text-[#0f1120] border-[#f5c451]'
        : 'bg-[#14172e] text-[#c8d0ea] border-[#292e54] hover:border-[#a78bfa]'
    }`;

  return (
    <div
      className="fixed bottom-2.5 left-1/2 -translate-x-1/2 z-20 w-[min(1408px,98vw)] flex flex-col items-center pointer-events-none"
      aria-label="Workbench Controls"
    >
      {/* Top Collapse / Expand Handle */}
      <button
        type="button"
        onClick={onToggleCollapsed}
        aria-expanded={!collapsed}
        className="pointer-events-auto mb-1 inline-flex items-center gap-1.5 px-3 py-0.5 text-[11px] font-medium text-[#d6dcf0] bg-[#12152b]/95 border border-[#343a68] rounded-t-md hover:border-[#a78bfa] hover:text-white transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451]"
      >
        {collapsed ? (
          <>
            <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Show Controls (H)</span>
          </>
        ) : (
          <>
            <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Hide Controls (H)</span>
          </>
        )}
      </button>

      {/* Collapsible Unified Dock Body */}
      {!collapsed && (
        <section
          className="pointer-events-auto w-full bg-[#101326]/95 border border-[#2d335c] rounded-xl shadow-2xl px-3.5 py-2.5 flex flex-col gap-2"
          aria-label="TCG Motion and VFX Controls"
        >
          {/* Row 1: Dock Tabs + Timeline Scrubber + Speed/ReducedMotion/Tier/Budget/Reset */}
          <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 pb-2 border-b border-[#24294c]">
            {/* Tab Switcher */}
            <div className="flex items-center gap-0.5 p-0.5 bg-[#0b0d1b] rounded-lg border border-[#23284a] shrink-0">
              <button
                type="button"
                onClick={() => setActiveTab(EDockTab.Lifecycle)}
                className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451] ${
                  activeTab === EDockTab.Lifecycle
                    ? 'bg-[#22274c] text-white'
                    : 'text-[#9aa3c4] hover:text-white'
                }`}
              >
                Lifecycle &amp; States
              </button>
              <button
                type="button"
                onClick={() => setActiveTab(EDockTab.CombatSpells)}
                className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451] ${
                  activeTab === EDockTab.CombatSpells
                    ? 'bg-[#22274c] text-white'
                    : 'text-[#9aa3c4] hover:text-white'
                }`}
              >
                Combat &amp; Spells
              </button>
              <button
                type="button"
                onClick={() => setActiveTab(EDockTab.ExitsLibrary)}
                className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451] ${
                  activeTab === EDockTab.ExitsLibrary
                    ? 'bg-[#22274c] text-white'
                    : 'text-[#9aa3c4] hover:text-white'
                }`}
              >
                Exits &amp; Library
              </button>
              <button
                type="button"
                onClick={() => setActiveTab(EDockTab.Events)}
                className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451] ${
                  activeTab === EDockTab.Events
                    ? 'bg-[#22274c] text-white'
                    : 'text-[#9aa3c4] hover:text-white'
                }`}
              >
                Events ({telemetry.eventCount})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab(EDockTab.TuneJson)}
                className={`px-2 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451] ${
                  activeTab === EDockTab.TuneJson
                    ? 'bg-[#22274c] text-white'
                    : 'text-[#9aa3c4] hover:text-white'
                }`}
              >
                Tune &amp; JSON
              </button>
            </div>

            {/* Playback & Scrubber Controls */}
            <div className="flex items-center gap-1.5 flex-1 min-w-[175px]">
              <button
                type="button"
                onClick={onTogglePause}
                aria-label={telemetry.paused ? 'Play animation' : 'Pause animation'}
                className="p-1.5 rounded-md bg-[#181c36] border border-[#2e345e] text-[#e8ebf7] hover:border-[#a78bfa] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451]"
              >
                {telemetry.paused ? (
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                onClick={onStepFrame}
                aria-label="Step forward frame"
                className="p-1.5 rounded-md bg-[#181c36] border border-[#2e345e] text-[#e8ebf7] hover:border-[#a78bfa] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451]"
              >
                <SkipForward className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <label className="sr-only" htmlFor="orc-timeline-scrubber">
                Timeline Scrubber
              </label>
              <div className="relative flex-1 min-w-[64px] flex flex-col justify-center py-1">
                <input
                  id="orc-timeline-scrubber"
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={Number(telemetry.progress.toFixed(2))}
                  onChange={(e) => onSeekProgress(parseFloat(e.target.value))}
                  className="orc-slider w-full"
                />
                {telemetry.cueMarkers.length > 0 && (
                  <div
                    data-testid="cue-beat-markers"
                    aria-label="Timeline Cue Beat Markers"
                    className="relative h-2 w-full mt-0.5 pointer-events-auto"
                  >
                    {telemetry.cueMarkers.map((m, idx) => (
                      <button
                        key={`${m.cueId}-${m.atMs}-${idx}`}
                        type="button"
                        onClick={() => onSeekProgress(m.time01)}
                        data-cue-id={m.cueId}
                        data-cue-fired={String(m.fired)}
                        title={`${m.cueId} @ ${m.atMs}ms`}
                        style={{ left: `${(m.time01 * 100).toFixed(2)}%` }}
                        className={`absolute top-0 -translate-x-1/2 w-1.5 h-2 rounded-[1px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-white ${
                          m.fired
                            ? 'bg-[#52e3a4] shadow-[0_0_5px_rgba(82,227,164,0.85)]'
                            : 'bg-[#f5c451]/75 hover:bg-[#f5c451]'
                        }`}
                      >
                        <span className="sr-only">
                          {m.cueId} at {m.atMs}ms
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <span className="text-[11px] font-mono-tabular text-[#c8d0ea] whitespace-nowrap shrink-0 tabular-nums text-right">
                {telemetry.progress.toFixed(2)}·{Math.round(telemetry.elapsedMs)}ms
              </span>
            </div>

            {/* Timescale, Curve Debug, Reduced Motion, Tier, Live Budget HUD, Reset */}
            <div className="flex items-center gap-1.5 shrink-0">
              <div className="flex items-center gap-1 shrink-0">
                <label
                  htmlFor="orc-timescale-slider"
                  className="sr-only"
                >
                  Playback Speed
                </label>
                <input
                  id="orc-timescale-slider"
                  type="range"
                  min={0.1}
                  max={2.0}
                  step={0.1}
                  value={telemetry.timescale}
                  onChange={(e) => onChangeTimescale(parseFloat(e.target.value))}
                  title="Playback Speed"
                  className="orc-slider w-12"
                />
                <span className="text-[11px] font-mono-tabular text-[#f5c451] w-7 text-right shrink-0">
                  {telemetry.timescale.toFixed(1)}x
                </span>
              </div>

              <button
                type="button"
                onClick={onToggleTrajectoryDebug}
                aria-pressed={telemetry.showTrajectoryDebug}
                data-testid="toggle-curve-debug"
                className={toggleBtnClass(telemetry.showTrajectoryDebug)}
              >
                Curve Debug
              </button>

              <button
                type="button"
                onClick={onToggleReducedMotion}
                aria-pressed={telemetry.reducedMotion}
                aria-label="Reduced Motion"
                title="Toggle Reduced Motion"
                className={toggleBtnClass(telemetry.reducedMotion)}
              >
                Reduced Motion
              </button>

              <div
                className="flex items-center gap-0.5 p-0.5 bg-[#0b0d1b] rounded-md border border-[#23284a] shrink-0"
                role="group"
                aria-label="Detail Budget Tier"
              >
                <span className="text-[10px] text-[#8b94b8] px-1 whitespace-nowrap">T</span>
                {[EDetailTier.Low, EDetailTier.Medium, EDetailTier.High].map((tier) => (
                  <button
                    key={tier}
                    type="button"
                    onClick={() => onSelectDetailTier(tier)}
                    aria-label={`Detail Tier ${tier}`}
                    aria-pressed={telemetry.detailTier === tier}
                    className={`w-5 py-0.5 text-[11px] font-mono-tabular font-semibold rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451] ${
                      telemetry.detailTier === tier
                        ? 'bg-[#7c5cff] text-white'
                        : 'text-[#9aa3c4] hover:text-white'
                    }`}
                  >
                    {tier}
                  </button>
                ))}
              </div>

              {/* Live Budget / Active Instances Readout (tabular, zero pill chrome) */}
              <span
                data-testid="vfx-budget-hud"
                className="text-[11px] font-mono-tabular text-[#a9b4d8] whitespace-nowrap px-0.5 shrink-0"
              >
                {telemetry.vfxCost}/{telemetry.maxBudgetCost} · {telemetry.activeVfxCount} vfx
              </span>

              <button
                type="button"
                onClick={onResetCamera}
                aria-label="Reset camera view"
                title="Reset camera view"
                className="p-1.5 rounded-md bg-[#181c36] border border-[#2e345e] text-[#c8d0ea] hover:text-white hover:border-[#a78bfa] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451]"
              >
                <Camera className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={onResetBoard}
                aria-label="Reset tabletop board"
                title="Reset tabletop board"
                className="p-1.5 rounded-md bg-[#181c36] border border-[#2e345e] text-[#c8d0ea] hover:text-white hover:border-[#a78bfa] transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451]"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Live Cue Event Log & Additive Camera Impulse Strip */}
          {telemetry.cueMarkers.length > 0 && (
            <div
              data-testid="cue-event-log"
              className="flex items-center justify-between gap-2 px-2 py-1 rounded-md bg-[#0b0e1e] border border-[#22284a] text-[10.5px] font-mono-tabular overflow-hidden"
            >
              <div className="flex-1 min-w-0 flex items-center gap-2 whitespace-nowrap overflow-x-auto">
                <span className="text-[10px] uppercase tracking-wider text-[#8b94b8] shrink-0">
                  Cues ({telemetry.cueMarkers.filter((m) => m.fired).length}/{telemetry.cueMarkers.length})
                </span>
                {telemetry.cueMarkers.map((m, idx) => (
                  <button
                    key={`log-${m.cueId}-${m.atMs}-${idx}`}
                    type="button"
                    onClick={() => onSeekProgress(m.time01)}
                    className={`transition-colors whitespace-nowrap shrink-0 hover:underline ${
                      m.fired ? 'text-[#52e3a4] font-semibold' : 'text-[#7e88ad]'
                    }`}
                  >
                    {m.cueId}@{m.atMs}ms
                  </button>
                ))}
              </div>
              <span
                data-testid="camera-impulse-readout"
                className={`whitespace-nowrap shrink-0 pl-2 border-l border-[#22284a] ${
                  Math.abs(telemetry.cameraImpulse.fovOffset) > 0.01 ||
                  Math.abs(telemetry.cameraImpulse.posOffset.y) > 0.001
                    ? 'text-[#f5c451] font-semibold'
                    : 'text-[#8b94b8]'
                }`}
              >
                Cam ΔFOV {telemetry.cameraImpulse.fovOffset >= 0 ? '+' : ''}
                {telemetry.cameraImpulse.fovOffset.toFixed(2)}° · ΔY{' '}
                {telemetry.cameraImpulse.posOffset.y >= 0 ? '+' : ''}
                {telemetry.cameraImpulse.posOffset.y.toFixed(3)}
              </span>
            </div>
          )}

          {activeTab === EDockTab.Lifecycle && (
            <div className="flex flex-col gap-2">
              {/* Row 2: Wave 1 + Wave 2 Lifecycle & Pose Triggers */}
              <div className="flex flex-wrap lg:flex-nowrap items-center justify-between gap-1.5">
                <button
                  type="button"
                  onClick={onTriggerDraw}
                  className={triggerBtnClass(telemetry.activeMotionKind === ECardMotionKind.DrawReveal)}
                >
                  Draw Reveal
                </button>
                <button
                  type="button"
                  onClick={onTriggerPlaceSlam}
                  className={triggerBtnClass(telemetry.activeMotionKind === ECardMotionKind.PlaceSlam)}
                >
                  Place Slam
                </button>
                <button
                  type="button"
                  onClick={() => onTriggerFlipReveal(false)}
                  className={triggerBtnClass(
                    telemetry.activeMotionKind === ECardMotionKind.FlipReveal && !telemetry.selectedIsFaceDown,
                  )}
                >
                  Flip Reveal
                </button>
                <button
                  type="button"
                  onClick={() => onTriggerFlipReveal(true)}
                  className={triggerBtnClass(
                    telemetry.activeMotionKind === ECardMotionKind.FlipReveal && telemetry.selectedIsFaceDown,
                  )}
                >
                  Flip Hide
                </button>
                <button
                  type="button"
                  onClick={onTriggerTapToggle}
                  className={triggerBtnClass(
                    telemetry.activeMotionKind === ECardMotionKind.TapExhaust,
                  )}
                >
                  Tap / Exhaust
                </button>
                <button
                  type="button"
                  onClick={onTriggerStandeeToggle}
                  className={triggerBtnClass(
                    telemetry.selectedPoseIsStandee ||
                      telemetry.activeMotionKind === ECardMotionKind.StandeeTransition,
                  )}
                >
                  Standee ↔ Flat
                </button>
                <button
                  type="button"
                  onClick={onToggleBillboardYaw}
                  aria-pressed={telemetry.billboardYaw}
                  className={toggleBtnClass(telemetry.billboardYaw)}
                >
                  Billboard Yaw
                </button>
                <button
                  type="button"
                  onClick={onToggleCrystalGhost}
                  aria-pressed={telemetry.crystalGhost}
                  className={toggleBtnClass(telemetry.crystalGhost)}
                >
                  CrystalGhost
                </button>
                <button
                  type="button"
                  onClick={onTriggerDragValid}
                  className={triggerBtnClass(telemetry.dragValidity === EDragValidity.Valid)}
                >
                  Ghost Valid
                </button>
                <button
                  type="button"
                  onClick={onTriggerDragInvalid}
                  className={triggerBtnClass(telemetry.dragValidity === EDragValidity.Invalid)}
                >
                  Ghost Invalid
                </button>
                <button
                  type="button"
                  onClick={onTriggerReturnHand}
                  className={triggerBtnClass(
                    telemetry.activeMotionKind === ECardMotionKind.ReturnToHand,
                  )}
                >
                  Return Hand
                </button>
                <button
                  type="button"
                  onClick={onTriggerBanishDissolve}
                  className={triggerBtnClass(
                    telemetry.activeMotionKind === ECardMotionKind.BanishDissolve,
                  )}
                >
                  Banish
                </button>
              </div>

              {/* Row 3: Rarity Tier + Card State Flags + Energy Family */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[#1e2242]">
                {/* Rarity Tier */}
                <div className="flex items-center gap-1" role="group" aria-label="Card Rarity Tier">
                  <span className="text-[10px] uppercase tracking-wider text-[#8b94b8] mr-0.5">
                    Rarity
                  </span>
                  {WORKBENCH_RARITIES.map((rarity) => {
                    const spec = resolveRaritySpec(rarity);
                    const active = telemetry.rarityTier === rarity;
                    return (
                      <button
                        key={rarity}
                        type="button"
                        onClick={() => onSelectRarityTier(rarity)}
                        aria-pressed={active}
                        className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451] ${
                          active
                            ? 'bg-[#242952] text-white border-[#f5c451]'
                            : 'bg-[#14172e] text-[#b8c0de] border-[#262b50] hover:text-white'
                        }`}
                      >
                        <span
                          className="w-2 h-2 rounded-xs shrink-0"
                          style={{ backgroundColor: spec.rimHex }}
                          aria-hidden="true"
                        />
                        <span>{spec.name}</span>
                      </button>
                    );
                  })}
                </div>

                {/* Composable Card State Flag Toggles */}
                <div className="flex items-center gap-1" role="group" aria-label="Card State Flags">
                  <span className="text-[10px] uppercase tracking-wider text-[#8b94b8] mr-0.5">
                    State
                  </span>
                  {CARD_STATE_ITEMS.map((item) => {
                    const checked = (telemetry.cardStateFlags & item.flag) !== 0;
                    return (
                      <button
                        key={item.flag}
                        type="button"
                        onClick={() => onToggleCardStateFlag(item.flag)}
                        aria-pressed={checked}
                        className={`px-2 py-0.5 text-[11px] font-medium rounded border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451] ${
                          checked
                            ? 'bg-[#2e3569] text-[#f5c451] border-[#a78bfa]'
                            : 'bg-[#14172e] text-[#9aa3c4] border-[#262b50] hover:text-white'
                        }`}
                      >
                        {item.label}
                      </button>
                    );
                  })}
                </div>

                {/* Energy Family Compact Swatch Switcher (full labels live in Combat & Spells tab) */}
                <div
                  className="flex items-center gap-1"
                  role="group"
                  aria-label="Energy Family Switcher"
                >
                  <span className="text-[10px] uppercase tracking-wider text-[#8b94b8] mr-0.5">
                    Energy
                  </span>
                  {WORKBENCH_ENERGY_FAMILIES.map((family) => {
                    const pal = resolveEnergyPalette(family);
                    const active = telemetry.energyFamily === family;
                    return (
                      <button
                        key={family}
                        type="button"
                        onClick={() => onSelectEnergyFamily(family)}
                        aria-label={pal.name}
                        aria-pressed={active}
                        title={pal.name}
                        className={`inline-flex items-center justify-center w-6 h-5 rounded border transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451] ${
                          active
                            ? 'bg-[#242952] border-[#f5c451]'
                            : 'bg-[#14172e] border-[#262b50] hover:border-[#7c5cff]/70'
                        }`}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-xs shrink-0"
                          style={{ backgroundColor: pal.swatchHex }}
                          aria-hidden="true"
                        />
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {activeTab === EDockTab.CombatSpells && (
            <div className="flex flex-col gap-2">
              {/* Row 2: One-Click Wave 3 Combat & Five-Axis Spell Triggers */}
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="trigger-spell-chain"
                    onClick={onTriggerSpellChainStack}
                    className={`px-2.5 py-1 text-[11px] font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451] ${
                      telemetry.activeMotionKind === ECardMotionKind.SpellChainStack
                        ? 'bg-[#f5c451] text-[#0f1120] border-[#f5c451]'
                        : 'bg-[#21254a] text-[#f5c451] border-[#f5c451]/60 hover:bg-[#2b305e] hover:border-[#f5c451]'
                    }`}
                  >
                    Preview 3-Spell Chain Resolution
                  </button>
                  <button
                    type="button"
                    onClick={onTriggerAttackClash}
                    className={triggerBtnClass(telemetry.activeMotionKind === ECardMotionKind.AttackLunge)}
                  >
                    Attack Clash
                  </button>
                  <button
                    type="button"
                    onClick={() => onTriggerSpellCast('spell.arcane_bolt')}
                    className={triggerBtnClass(telemetry.activeMotionLabel.includes('Arcane Bolt'))}
                  >
                    Cast Arcane Bolt
                  </button>
                  <button
                    type="button"
                    onClick={() => onTriggerSpellCast('spell.fireball')}
                    className={triggerBtnClass(telemetry.activeMotionLabel.includes('Fireball'))}
                  >
                    Cast Fireball
                  </button>
                  <button
                    type="button"
                    onClick={() => onTriggerSpellCast('spell.lightning_bolt')}
                    className={triggerBtnClass(telemetry.activeMotionLabel.includes('Lightning'))}
                  >
                    Cast Lightning Bolt
                  </button>
                  <button
                    type="button"
                    onClick={() => onTriggerSpellCast('spell.multi_missile')}
                    className={triggerBtnClass(telemetry.activeMotionLabel.includes('Multi-Missile'))}
                  >
                    Cast Multi-Missile (×3)
                  </button>
                  <button
                    type="button"
                    onClick={() => onTriggerSpellCast('spell.buff_heal')}
                    className={triggerBtnClass(telemetry.activeMotionLabel.includes('Buff'))}
                  >
                    Cast Buff / Heal
                  </button>
                  <button
                    type="button"
                    onClick={() => onTriggerSpellCast('spell.counter_fizzle')}
                    className={triggerBtnClass(telemetry.activeMotionLabel.includes('Counter'))}
                  >
                    Counter / Fizzle Spell
                  </button>
                  <button
                    type="button"
                    onClick={() => onTriggerComposableRecipe('tcg.spell.poison_cloud')}
                    className={triggerBtnClass(telemetry.activeMotionLabel.includes('Poison Cloud'))}
                  >
                    Poison Cloud AoE
                  </button>
                  <button
                    type="button"
                    onClick={() => onTriggerComposableRecipe('tcg.spell.radiant_resurrection')}
                    className={triggerBtnClass(telemetry.activeMotionLabel.includes('Radiant Resurrection'))}
                  >
                    Radiant Resurrection
                  </button>
                  <button
                    type="button"
                    onClick={onTriggerBoardWipeStressTest}
                    className={triggerBtnClass(telemetry.perf.stressTestActive)}
                  >
                    12-Card Board Wipe
                  </button>
                </div>

                <span className="text-[11px] text-[#9aa3c4] whitespace-nowrap">
                  Drag any board card onto another card for live Targeting Arrow
                </span>
              </div>

              {/* Row 3: Full-Label Energy Family Switcher */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[#1e2242]">
                <div
                  className="flex flex-wrap items-center gap-1"
                  role="group"
                  aria-label="Spell Energy Family Switcher"
                >
                  {WORKBENCH_ENERGY_FAMILIES.map((family) => {
                    const pal = resolveEnergyPalette(family);
                    const active = telemetry.energyFamily === family;
                    return (
                      <button
                        key={family}
                        type="button"
                        onClick={() => onSelectEnergyFamily(family)}
                        aria-pressed={active}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451] ${
                          active
                            ? 'bg-[#242952] text-white border-[#f5c451]'
                            : 'bg-[#14172e] text-[#b8c0de] border-[#262b50] hover:border-[#7c5cff]/70 hover:text-white'
                        }`}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-xs shrink-0"
                          style={{ backgroundColor: pal.swatchHex }}
                          aria-hidden="true"
                        />
                        <span>{pal.name}</span>
                      </button>
                    );
                  })}
                </div>
                <span className="text-[11px] text-[#9aa3c4] whitespace-nowrap">
                  {telemetry.selectedCardName} · {telemetry.activeMotionLabel}
                </span>
              </div>
            </div>
          )}

          {activeTab === EDockTab.ExitsLibrary && (
            <div className="flex flex-col gap-2">
              {/* Row 2: Card Exits & Library Choreographies */}
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={onTriggerDestroyToGraveyard}
                    className={triggerBtnClass(
                      telemetry.activeMotionKind === ECardMotionKind.DestroyToGraveyard,
                    )}
                  >
                    Destroy → Graveyard
                  </button>
                  <button
                    type="button"
                    onClick={onTriggerDiscardFromHand}
                    className={triggerBtnClass(
                      telemetry.activeMotionKind === ECardMotionKind.DiscardToGraveyard,
                    )}
                  >
                    Discard from Hand
                  </button>
                  <button
                    type="button"
                    onClick={onTriggerMillTopCard}
                    className={triggerBtnClass(
                      telemetry.activeMotionKind === ECardMotionKind.MillToGraveyard,
                    )}
                  >
                    Mill Top Card
                  </button>
                  <button
                    type="button"
                    onClick={onTriggerReturnHand}
                    className={triggerBtnClass(
                      telemetry.activeMotionKind === ECardMotionKind.ReturnToHand,
                    )}
                  >
                    Bounce to Hand
                  </button>
                  <button
                    type="button"
                    onClick={onTriggerBanishDissolve}
                    className={triggerBtnClass(
                      telemetry.activeMotionKind === ECardMotionKind.BanishDissolve,
                    )}
                  >
                    Banish / Exile
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={onTriggerDealOpeningHand}
                    className={triggerBtnClass(
                      telemetry.activeMotionLabel.includes('Opening Hand'),
                    )}
                  >
                    Deal Hand (×5)
                  </button>
                  <button
                    type="button"
                    onClick={onTriggerMulligan}
                    className={triggerBtnClass(
                      telemetry.activeMotionKind === ECardMotionKind.MulliganReturn &&
                        telemetry.activeMotionLabel.includes('Mulligan'),
                    )}
                  >
                    Mulligan (×2)
                  </button>
                  <button
                    type="button"
                    onClick={onTriggerScryPeek}
                    className={triggerBtnClass(
                      telemetry.scryActive || telemetry.activeMotionKind === ECardMotionKind.ScryPeek,
                    )}
                  >
                    Scry (×2)
                  </button>
                  <button
                    type="button"
                    onClick={onTriggerTutorCard}
                    className={triggerBtnClass(
                      telemetry.activeMotionKind === ECardMotionKind.TutorReveal,
                    )}
                  >
                    Tutor Card
                  </button>
                </div>
              </div>

              {/* Row 3: Turn Untap Wave + Phase Divider Switcher + Inline Scry Choice */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[#1e2242]">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={onTriggerTurnStartUntap}
                    className={triggerBtnClass(
                      telemetry.activeMotionKind === ECardMotionKind.UntapWave,
                    )}
                  >
                    Turn Start / Untap Wave
                  </button>

                  <div
                    className="flex items-center gap-0.5 p-0.5 bg-[#0b0d1b] rounded-md border border-[#23284a]"
                    role="group"
                    aria-label="Turn Phase Divider"
                  >
                    <span className="text-[10px] uppercase tracking-wider text-[#8b94b8] px-1.5 whitespace-nowrap">
                      Phase
                    </span>
                    {TURN_PHASE_ITEMS.map((item) => {
                      const active = telemetry.turnPhase === item.phase;
                      return (
                        <button
                          key={item.phase}
                          type="button"
                          onClick={() => onSelectTurnPhase(item.phase)}
                          aria-pressed={active}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451] ${
                            active
                              ? 'bg-[#242952] text-white border border-[#f5c451]'
                              : 'text-[#9aa3c4] border border-transparent hover:text-white'
                          }`}
                        >
                          <span
                            className="w-2 h-2 rounded-xs shrink-0"
                            style={{ backgroundColor: item.accent }}
                            aria-hidden="true"
                          />
                          <span>{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Inline Scry Decision Controls (visible while inspecting top 2 cards) */}
                {telemetry.scryActive ? (
                  <div
                    className="flex items-center gap-1.5"
                    role="group"
                    aria-label="Scry Resolution Actions"
                  >
                    <span className="text-[11px] font-medium text-[#f5c451] whitespace-nowrap">
                      Scry Decision:
                    </span>
                    <button
                      type="button"
                      onClick={() => onResolveScryChoice(false)}
                      className="px-2.5 py-1 text-[11px] font-semibold rounded-md bg-[#2a3264] text-white border border-[#a78bfa] hover:bg-[#374285] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451]"
                    >
                      Keep on Top
                    </button>
                    <button
                      type="button"
                      onClick={() => onResolveScryChoice(true)}
                      className="px-2.5 py-1 text-[11px] font-semibold rounded-md bg-[#f5c451] text-[#0f1120] border border-[#f5c451] hover:bg-[#ffd670] transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                    >
                      Send to Bottom
                    </button>
                  </div>
                ) : (
                  <span className="text-[11px] font-mono-tabular text-[#9aa3c4] whitespace-nowrap">
                    Hand {telemetry.handCount} · Graveyard {telemetry.graveyardCount} ·{' '}
                    {telemetry.activeMotionLabel}
                  </span>
                )}
              </div>
            </div>
          )}

          {activeTab === EDockTab.Events && (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#c8d0ea]">
                  Portable Headless GameEventBus Stream
                </span>
                <button
                  type="button"
                  onClick={onClearEvents}
                  className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded border bg-[#171a33] text-[#c8d0ea] border-[#2d335c] hover:border-[#a78bfa] transition-colors"
                >
                  <Trash2 className="w-3 h-3" aria-hidden="true" />
                  <span>Clear</span>
                </button>
              </div>
              <div
                data-testid="event-bus-log"
                className="h-24 overflow-y-auto rounded-lg bg-[#090b16] border border-[#24294c] px-2.5 py-1.5 font-mono-tabular text-[11px] text-[#c9d3f4] flex flex-col gap-0.5"
              >
                {events.length === 0 ? (
                  <span className="text-[#7882a6]">No events recorded yet.</span>
                ) : (
                  events.map((ev) => (
                    <div key={ev.seq} className="flex items-center gap-2 whitespace-nowrap">
                      <span className="text-[#7882a6] w-14 shrink-0">
                        {(ev.timestampMs / 1000).toFixed(2)}s
                      </span>
                      <span className="text-[#f5c451] w-7 shrink-0">#{ev.seq}</span>
                      <span className="text-[#d6dcf0] truncate">{ev.detail}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {activeTab === EDockTab.TuneJson && (
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-stretch">
              {/* Sliders: Apex Lift, Hang-Time, Spring Stiffness, Spring Damping, Hit-Stop + Timing */}
              <div className="md:col-span-5 grid grid-cols-2 gap-x-3 gap-y-1.5 content-start">
                <TuningSlider
                  id="tune-arc-lift"
                  label="Apex Lift"
                  min={0.5}
                  max={2.4}
                  step={0.05}
                  value={tuning.arcLift}
                  display={tuning.arcLift.toFixed(2)}
                  onChange={(v) => onChangeTuning({ arcLift: v })}
                />
                <TuningSlider
                  id="tune-hang-time"
                  label="Hang-Time"
                  min={0.04}
                  max={0.28}
                  step={0.01}
                  value={tuning.apexHangRatio}
                  display={`${Math.round(tuning.apexHangRatio * 100)}%`}
                  onChange={(v) => onChangeTuning({ apexHangRatio: v })}
                />
                <TuningSlider
                  id="tune-stiffness"
                  label="Spring Stiffness"
                  min={160}
                  max={560}
                  step={10}
                  value={tuning.springStiffness}
                  display={String(tuning.springStiffness)}
                  onChange={(v) => onChangeTuning({ springStiffness: v })}
                />
                <TuningSlider
                  id="tune-damping"
                  label="Spring Damping"
                  min={10}
                  max={44}
                  step={1}
                  value={tuning.springDamping}
                  display={String(tuning.springDamping)}
                  onChange={(v) => onChangeTuning({ springDamping: v })}
                />
                <TuningSlider
                  id="tune-hitstop"
                  label="Hit-Stop"
                  min={20}
                  max={140}
                  step={5}
                  value={tuning.hitStopMs}
                  display={`${tuning.hitStopMs}ms`}
                  onChange={(v) => onChangeTuning({ hitStopMs: v })}
                />
                <TuningSlider
                  id="tune-slam-ms"
                  label="Slam Duration"
                  min={320}
                  max={820}
                  step={10}
                  value={tuning.slamDurationMs}
                  display={`${tuning.slamDurationMs}ms`}
                  onChange={(v) => onChangeTuning({ slamDurationMs: v })}
                />
                <TuningSlider
                  id="tune-draw-ms"
                  label="Draw Duration"
                  min={700}
                  max={2200}
                  step={20}
                  value={tuning.drawDurationMs}
                  display={`${tuning.drawDurationMs}ms`}
                  onChange={(v) => onChangeTuning({ drawDurationMs: v })}
                />
                <TuningSlider
                  id="tune-hold-ratio"
                  label="Reveal Hold"
                  min={0.1}
                  max={0.5}
                  step={0.02}
                  value={tuning.revealHoldRatio}
                  display={`${Math.round(tuning.revealHoldRatio * 100)}%`}
                  onChange={(v) => onChangeTuning({ revealHoldRatio: v })}
                />
                <TuningSlider
                  id="tune-aura-intensity"
                  label="Aura Intensity"
                  min={0.4}
                  max={1.8}
                  step={0.05}
                  value={tuning.auraIntensity}
                  display={tuning.auraIntensity.toFixed(2)}
                  onChange={(v) => onChangeTuning({ auraIntensity: v })}
                />
                <div className="flex items-end justify-between gap-2">
                  <div className="flex-1 min-w-0">
                    <TuningSlider
                      id="tune-ribbon-width"
                      label="Ribbon"
                      min={0.1}
                      max={0.45}
                      step={0.01}
                      value={tuning.ribbonWidth}
                      display={tuning.ribbonWidth.toFixed(2)}
                      onChange={(v) => onChangeTuning({ ribbonWidth: v })}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={onResetTuning}
                    className="px-2 py-1 text-[11px] font-medium rounded-md bg-[#171a33] text-[#d6dcf0] border border-[#2d335c] hover:border-[#a78bfa] transition-colors whitespace-nowrap shrink-0"
                  >
                    Reset
                  </button>
                </div>
              </div>

              {/* 2D Easing & Analytical Spring Curve Graph + compilePass / isDeterministic Inspector */}
              <div className="md:col-span-3 flex flex-col gap-1.5">
                <MotionCurveGraph
                  spec={telemetry.trajectoryDebug}
                  compiled={telemetry.compiledSequence}
                  cameraImpulse={telemetry.cameraImpulse}
                  progress={telemetry.progress}
                  stiffness={tuning.springStiffness}
                  damping={tuning.springDamping}
                />
              </div>

              {/* Portable Preset JSON Export */}
              <div className="md:col-span-4 flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-[#c8d0ea]">
                    ORC Portable Preset (JSON)
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyJson}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md bg-[#7c5cff] text-white hover:bg-[#6d4bf2] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451]"
                  >
                    {copied ? (
                      <>
                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Copied JSON</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Copy JSON</span>
                      </>
                    )}
                  </button>
                </div>
                <pre
                  data-testid="preset-json-output"
                  className="h-36 overflow-auto rounded-lg bg-[#090b16] border border-[#24294c] p-2 text-[10.5px] leading-relaxed font-mono-tabular text-[#c9d3f4] select-all"
                >
                  {presetJson}
                </pre>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

const EASING_PRESET_LABELS: Record<EEasingPreset, string> = {
  [EEasingPreset.OutCubic]: 'OutCubic',
  [EEasingPreset.InQuad]: 'InQuad',
  [EEasingPreset.OutQuint]: 'OutQuint',
  [EEasingPreset.InExpo]: 'InExpo',
  [EEasingPreset.OutBack]: 'OutBack',
  [EEasingPreset.InOutCubic]: 'InOutCubic',
};

interface IMotionCurveGraphProps {
  spec: ITrajectoryDebugSpec;
  compiled: ICompiledSequenceReport;
  cameraImpulse: ICameraImpulseState;
  progress: number;
  stiffness: number;
  damping: number;
}

function MotionCurveGraph({
  spec,
  compiled,
  cameraImpulse,
  progress,
  stiffness,
  damping,
}: IMotionCurveGraphProps) {
  const width = 220;
  const height = 112;
  const padX = 12;
  const padTop = 16;
  const padBot = 14;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBot;

  // Map y in [-0.15 .. 1.30] so OutBack / under-damped spring overshoot fits comfortably
  const yMin = -0.15;
  const yMax = 1.30;
  const mapX = (t: number) => padX + t * plotW;
  const mapY = (v: number) => padTop + ((yMax - v) / (yMax - yMin)) * plotH;

  const samples = 48;
  const easePts: string[] = [];
  const springPts: string[] = [];
  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const ex = mapX(t);
    const ey = mapY(evaluateEasingPreset(spec.easingPreset, t));
    const sy = mapY(evaluateSpring01(t, stiffness, damping));
    easePts.push(`${ex.toFixed(1)},${ey.toFixed(1)}`);
    springPts.push(`${ex.toFixed(1)},${sy.toFixed(1)}`);
  }

  const pClamped = Math.max(0, Math.min(1, progress));
  const headX = mapX(pClamped);
  const headEaseVal = evaluateEasingPreset(spec.easingPreset, pClamped);
  const headSpringVal = evaluateSpring01(pClamped, stiffness, damping);
  const yZero = mapY(0);
  const yOne = mapY(1);
  const presetLabel = EASING_PRESET_LABELS[spec.easingPreset] ?? 'OutQuint';

  return (
    <div
      data-testid="motion-curve-graph"
      className="flex flex-col gap-1 rounded-lg bg-[#090b16] border border-[#24294c] p-2 h-full justify-between"
    >
      <div className="flex items-center justify-between text-[11px]">
        <span className="font-medium text-[#c8d0ea] whitespace-nowrap">
          Curve · {presetLabel}
        </span>
        <span className="font-mono-tabular text-[#f5c451] text-[10px]">
          k={stiffness} c={damping}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-[106px] overflow-visible"
        role="img"
        aria-label={`Easing ${presetLabel} and analytical spring curve graph`}
      >
        {/* Horizontal reference lines y=0 and y=1 */}
        <line
          x1={padX}
          y1={yZero}
          x2={width - padX}
          y2={yZero}
          stroke="#252c52"
          strokeWidth={1}
        />
        <line
          x1={padX}
          y1={yOne}
          x2={width - padX}
          y2={yOne}
          stroke="#323b6e"
          strokeWidth={1}
          strokeDasharray="3 3"
        />
        {/* Active Easing Preset Curve */}
        <polyline
          fill="none"
          stroke="#a78bfa"
          strokeWidth={2}
          strokeLinejoin="round"
          points={easePts.join(' ')}
        />
        {/* Analytical Spring Settle Curve */}
        <polyline
          fill="none"
          stroke="#f5c451"
          strokeWidth={1.75}
          strokeLinejoin="round"
          points={springPts.join(' ')}
        />
        {/* Live Scrubber Playhead */}
        <line
          x1={headX}
          y1={padTop - 4}
          x2={headX}
          y2={height - padBot + 4}
          stroke="#38d8ff"
          strokeWidth={1.25}
          strokeDasharray="2 2"
        />
        <circle
          cx={headX}
          cy={mapY(headEaseVal)}
          r={3.2}
          fill="#a78bfa"
          stroke="#090b16"
          strokeWidth={1}
        />
        <circle
          cx={headX}
          cy={mapY(headSpringVal)}
          r={3.2}
          fill="#f5c451"
          stroke="#090b16"
          strokeWidth={1}
        />
      </svg>
      <div className="flex items-center justify-between text-[10px] font-mono-tabular text-[#9aa3c4]">
        <span className="text-[#a78bfa]">Ease {headEaseVal.toFixed(2)}</span>
        <span className="text-[#f5c451]">Spring {headSpringVal.toFixed(2)}</span>
        <span className="text-[#38d8ff]">t={pClamped.toFixed(2)}</span>
      </div>
      <div
        data-testid="tween-compile-badge"
        className="flex flex-wrap items-center justify-between gap-1 pt-1 mt-0.5 border-t border-[#1e2344] text-[10px] font-mono-tabular text-[#b8c0de]"
      >
        <span className="truncate max-w-[110px]" title={compiled.specId}>
          {compiled.specId}
        </span>
        <span>
          {compiled.compiledDurationMs}ms · {compiled.stepCount}s · {compiled.cueCount} cues
          {compiled.isReversing ? ' · REV' : ''}
        </span>
        <span className="text-[#f5c451]">
          ΔFOV {cameraImpulse.fovOffset.toFixed(2)}°
        </span>
        <span
          className={
            compiled.deterministic ? 'text-[#52e3a4] font-semibold' : 'text-[#ff7092] font-semibold'
          }
        >
          Det: {compiled.deterministic ? 'true' : 'false'}
        </span>
      </div>
    </div>
  );
}

interface ITuningSliderProps {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  display: string;
  onChange: (value: number) => void;
}

function TuningSlider({
  id,
  label,
  min,
  max,
  step,
  value,
  display,
  onChange,
}: ITuningSliderProps) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center justify-between text-[10.5px]">
        <label htmlFor={id} className="text-[#b8c0de] whitespace-nowrap">
          {label}
        </label>
        <span className="font-mono-tabular text-[#f5c451]">{display}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="orc-slider w-full"
      />
    </div>
  );
}

export function buildTunedProfiles(
  base: Record<number, ICardMotionProfile>,
  tuning: ITuningState,
): Record<number, ICardMotionProfile> {
  return {
    ...base,
    [ECardMotionKind.DrawReveal]: {
      ...base[ECardMotionKind.DrawReveal],
      durationMs: tuning.drawDurationMs,
      revealHoldRatio: tuning.revealHoldRatio,
      arcLift: tuning.arcLift,
      springStiffness: tuning.springStiffness,
      springDamping: tuning.springDamping,
    },
    [ECardMotionKind.PlaceSlam]: {
      ...base[ECardMotionKind.PlaceSlam],
      durationMs: tuning.slamDurationMs,
      arcLift: tuning.arcLift,
      apexHangRatio: tuning.apexHangRatio,
      springStiffness: tuning.springStiffness,
      springDamping: tuning.springDamping,
    },
    [ECardMotionKind.AttackLunge]: {
      ...base[ECardMotionKind.AttackLunge],
      hitStopMs: tuning.hitStopMs,
      springStiffness: tuning.springStiffness,
      springDamping: tuning.springDamping,
    },
    [ECardMotionKind.TapExhaust]: {
      ...base[ECardMotionKind.TapExhaust],
      springStiffness: tuning.springStiffness,
      springDamping: tuning.springDamping,
    },
  };
}
