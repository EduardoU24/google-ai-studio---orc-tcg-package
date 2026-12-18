/**
 * Sandbox-only live Performance HUD & 12-Card Board Wipe Stress Bench.
 *
 * Displays:
 *  - Rolling FPS & Frame Time (ms)
 *  - Draw Calls (renderer.info.render.calls) & Batched Motes (1 InstancedMesh call)
 *  - GPU Memory (geometries & textures vs baseline) + Leak Check status
 *  - Active realizer.cost() vs Detail Tier maxBudgetCost + stolen count
 *  - One-click "Stress Test: 12-Card Board Wipe" trigger
 */

import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Flame, ShieldCheck } from 'lucide-react';
import type { IPerfTelemetry } from './tabletop-engine';

interface IPerfHudProps {
  perf: IPerfTelemetry;
  detailTier: number;
  onTriggerBoardWipeStressTest: () => void;
}

export function PerfHud({
  perf,
  detailTier,
  onTriggerBoardWipeStressTest,
}: IPerfHudProps) {
  const [minimized, setMinimized] = useState(false);

  const geoDelta = perf.geometries - perf.baselineGeometries;
  const texDelta = perf.textures - perf.baselineTextures;
  const budgetPct = Math.min(
    100,
    Math.round((perf.vfxCost / Math.max(1, perf.maxBudgetCost)) * 100),
  );
  const motePct = Math.min(
    100,
    Math.round((perf.activeMotes / Math.max(1, perf.maxMotes)) * 100),
  );

  const leakColorClass =
    perf.leakStatus === 'CLEAN'
      ? 'text-[#4ade80]'
      : perf.leakStatus === 'ACTIVE'
        ? 'text-[#f5c451]'
        : 'text-[#fb7185]';

  const budgetBarColor =
    budgetPct >= 90
      ? 'bg-[#fb7185]'
      : budgetPct >= 65
        ? 'bg-[#f5c451]'
        : 'bg-[#7c5cff]';

  return (
    <aside
      data-testid="orc-perf-hud"
      data-leak-status={perf.leakStatus}
      data-draw-calls={String(perf.drawCalls)}
      data-geo-delta={String(geoDelta)}
      data-tex-delta={String(texDelta)}
      data-active-motes={String(perf.activeMotes)}
      data-stolen-count={String(perf.stolenCount)}
      data-runtime-allocs={String(perf.runtimeAllocations)}
      aria-label="Performance and GPU Memory Bench"
      className="fixed top-3.5 right-4 z-20 w-[292px] bg-[#101326]/95 border border-[#2d335c] rounded-xl shadow-2xl text-[#e2e7f8] pointer-events-auto"
    >
      {/* Header Row */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-[#23284a]">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[11px] font-semibold tracking-wide text-[#f2f4fc] whitespace-nowrap">
            Perf Bench
          </span>
          <span className="text-[10px] font-mono-tabular text-[#9aa3c4] whitespace-nowrap">
            T{detailTier}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span
            data-testid="perf-leak-badge"
            className={`inline-flex items-center gap-1 text-[10px] font-mono-tabular font-semibold tracking-wider ${leakColorClass}`}
          >
            <ShieldCheck className="w-3 h-3" aria-hidden="true" />
            <span>{perf.leakStatus}</span>
          </span>
          <button
            type="button"
            onClick={() => setMinimized((m) => !m)}
            aria-label={minimized ? 'Expand Performance HUD' : 'Minimize Performance HUD'}
            className="p-0.5 rounded text-[#9aa3c4] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451]"
          >
            {minimized ? (
              <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {!minimized && (
        <div className="px-3 py-2.5 flex flex-col gap-2">
          {/* Row 1: FPS / Frame Time / Draw Calls */}
          <div className="grid grid-cols-3 gap-1.5 bg-[#0b0d1b] border border-[#212647] rounded-lg px-2 py-1.5">
            <div className="flex flex-col">
              <span className="text-[9px] uppercase tracking-wider text-[#848db2]">FPS</span>
              <span
                data-testid="perf-fps"
                className="text-xs font-mono-tabular font-semibold text-[#f2f4fc]"
              >
                {perf.fps}
              </span>
            </div>
            <div className="flex flex-col">
              <span className="text-[9px] uppercase tracking-wider text-[#848db2]">Frame</span>
              <span
                data-testid="perf-frame-ms"
                className="text-xs font-mono-tabular font-semibold text-[#c8d0ea]"
              >
                {perf.frameTimeMs.toFixed(1)}ms
              </span>
            </div>
            <div className="flex flex-col">
              <span className="text-[9px] uppercase tracking-wider text-[#848db2]">Calls</span>
              <span
                data-testid="perf-draw-calls"
                className="text-xs font-mono-tabular font-semibold text-[#f5c451]"
              >
                {perf.drawCalls}
              </span>
            </div>
          </div>

          {/* Row 2: VFX Budget Cap + Stealing */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[10px] font-mono-tabular">
              <span className="text-[#9aa3c4]">VFX Budget</span>
              <span data-testid="perf-budget-readout" className="text-[#e2e7f8]">
                {perf.vfxCost}/{perf.maxBudgetCost}
                {perf.stolenCount > 0 && (
                  <span className="text-[#f5c451] ml-1.5"> ({perf.stolenCount} stolen)</span>
                )}
              </span>
            </div>
            <div className="h-1.5 w-full bg-[#0b0d1b] rounded-full overflow-hidden border border-[#212647]">
              <div
                className={`h-full transition-all duration-150 ${budgetBarColor}`}
                style={{ width: `${budgetPct}%` }}
              />
            </div>
          </div>

          {/* Row 3: Batched Mote InstancedMesh (1 draw call total) */}
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-[10px] font-mono-tabular">
              <span className="text-[#9aa3c4]">Motes (1 draw call)</span>
              <span data-testid="perf-motes-readout" className="text-[#c6b7ff]">
                {perf.activeMotes}/{perf.maxMotes}
              </span>
            </div>
            <div className="h-1 w-full bg-[#0b0d1b] rounded-full overflow-hidden border border-[#212647]">
              <div
                className="h-full bg-[#38d8c8] transition-all duration-150"
                style={{ width: `${motePct}%` }}
              />
            </div>
          </div>

          {/* Row 4: GPU Memory & Zero-GC Leak Check */}
          <div className="grid grid-cols-2 gap-1.5 text-[10px] font-mono-tabular bg-[#0b0d1b] border border-[#212647] rounded-lg px-2 py-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[#848db2]">Geo</span>
              <span data-testid="perf-geo-readout" className="text-[#d6dcf0]">
                {perf.geometries}{' '}
                <span className={geoDelta === 0 ? 'text-[#4ade80]' : 'text-[#f5c451]'}>
                  (Δ{geoDelta === 0 ? '0' : geoDelta > 0 ? `+${geoDelta}` : geoDelta})
                </span>
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#848db2]">Tex</span>
              <span data-testid="perf-tex-readout" className="text-[#d6dcf0]">
                {perf.textures}{' '}
                <span className={texDelta === 0 ? 'text-[#4ade80]' : 'text-[#f5c451]'}>
                  (Δ{texDelta === 0 ? '0' : texDelta > 0 ? `+${texDelta}` : texDelta})
                </span>
              </span>
            </div>
          </div>

          {/* Stress Test Action Button */}
          <button
            type="button"
            data-testid="stress-test-board-wipe-btn"
            onClick={onTriggerBoardWipeStressTest}
            className={`w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-[11px] font-semibold rounded-md border transition-colors whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f5c451] ${
              perf.stressTestActive
                ? 'bg-[#b91c1c] text-white border-[#f87171]'
                : 'bg-[#2a1738] text-[#fde68a] border-[#7c5cff]/70 hover:bg-[#3a1f52] hover:border-[#f5c451]'
            }`}
          >
            <Flame className="w-3.5 h-3.5 text-[#fb923c] shrink-0" aria-hidden="true" />
            <span>Stress Test: 12-Card Board Wipe</span>
          </button>
        </div>
      )}
    </aside>
  );
}
