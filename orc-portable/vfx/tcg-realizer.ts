/**
 * OpenRollClient (ORC) — TcgVfxRealizer (implements IVfxRealizer)
 *
 * Production-hardened, Zero-GC, Draw-Call Batched Three.js VFX Realizer:
 * - Zero React/DOM dependencies; pure portable TypeScript + Three.js.
 * - Pre-warmed pools for all transient rigs & dynamic ribbons so `spawn()` and `update()`
 *   never allocate `BufferGeometry`, `Mesh`, or `ShaderMaterial`.
 * - Single-draw-call `GlobalMoteBatcher` (`THREE.InstancedMesh`, `MAX_MOTES = 512`) rendering
 *   ALL active sparks, embers, poison spores, sleep motes, and shards across ALL concurrent
 *   effects in 1 draw call total.
 * - Pre-allocated `DynamicRibbonBuffer`s (`MAX_RIBBON_SAMPLES = 64`, `THREE.DynamicDrawUsage`)
 *   updated strictly in-place for 20 Hz strobing lightning and spell trails with exact
 *   `boundingSphere` maintenance.
 * - Shared immutable singleton geometries (`UnitQuad`, `UnitSphere`, `UnitDome`, `UnitPillar`).
 * - Configurable `maxBudgetCost` (`100` High / `60` Medium / `25` Low) with automatic
 *   oldest-lowest-priority stealing policy so `cost()` never exceeds budget.
 */

import * as THREE from 'three';
import {
  ECardCueKind,
  EDecalStyle,
  EDetailTier,
  EKernelKind,
  EMotePatternKind,
  ERarityTier,
  ERibbonLateralMode,
  ERibbonPathMode,
  EShellShapeKind,
  ESpellAreaShape,
  ESpellDeliveryKind,
  EStageAnchorKind,
  EVfxEffectKind,
  EVfxEnergyFamily,
  type IEffectRecipeSpec,
  type IEffectStageSpec,
  type ISpellCastSpec,
  type ITimelineCuePayload,
  type IVector3,
  type IVfxColor,
  type IVfxCueSink,
  type IVfxInstance,
  type IVfxRealizer,
  type IVfxRecipeSpec,
} from '../contracts';
import { clamp01, remapStageProgress } from './l1-envelopes';
import { applyPaletteToMaterial, resolveEnergyPalette } from './l2-surfaces';
import {
  applyBoltJitterInPlace,
  evaluateArcBezierPointInPlace,
  MAX_RIBBON_SAMPLES,
  writeArcSamplesInPlace,
  writeCatenarySamplesInPlace,
  writeHelixSamplesInPlace,
  writeLineSamplesInPlace,
} from './l3-paths';
import {
  createRibbonKernelMaterial,
  createSharedVfxGeometries,
  DecalRingKernel,
  DynamicRibbonBuffer,
  GlobalMoteBatcher,
  type ISharedVfxGeometries,
  MAX_MOTES,
  RibbonKernel,
  ShellKernel,
} from './l4-kernels';
import {
  createComposableEffectRecipes,
  TCG_VFX_PACK,
} from './l5-recipes';
import {
  createAreaDecalMaterial,
  createBounceSwirlMaterial,
  createCardAuraMaterial,
  createConditionShellMaterial,
  createCounterSigilMaterial,
  createImpactSlashMaterial,
  createMythicPillarMaterial,
  createSelectionRingMaterial,
  createShockwaveRingMaterial,
  createStandeePedestalMaterial,
  createTurnWaveMaterial,
  createWardHexDomeMaterial,
} from './primitives';
import {
  createDefaultVfxRecipes,
  resolveDetailMaxBudget,
  resolveDetailMoteBudget,
  resolveRaritySpec,
} from './presets';

// ---------------------------------------------------------------------------
// Module-Scope Scratch Buffers (Zero Per-Frame Heap Allocations)
// ---------------------------------------------------------------------------

const _scratchPos = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
const _scratchTan = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
const _scratchNorm = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
const _scratchBin = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
const _scratchAlong = new Float32Array(MAX_RIBBON_SAMPLES + 1);
const _scratchJitterPos = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
const _scratchReleaseHandles: string[] = [];
const _scratchAnchor: IVector3 = { x: 0, y: 0, z: 0 };
const _scratchOrbPos: IVector3 = { x: 0, y: 0, z: 0 };
const _scratchZeroVec: IVector3 = { x: 0, y: 0, z: 0 };
const _defaultOrigin: IVector3 = { x: 0, y: 0.2, z: 1.5 };
const _defaultTarget: IVector3 = { x: 0, y: 0.2, z: -1.5 };

export interface IRecipeAnchors {
  origin: IVector3;
  target: IVector3;
  seed: number;
}

export interface IRibbonAnchors {
  start: IVector3;
  end: IVector3;
  arcLift: number;
  lateralSwing: number;
}

export interface ISpellCastConfig {
  spec: ISpellCastSpec;
  origin: IVector3;
  target: IVector3;
  seed: number;
}

export interface IVfxBudgetStats {
  cost: number;
  maxBudgetCost: number;
  activeCount: number;
  activeMotes: number;
  maxMotes: number;
  stolenCount: number;
  runtimeAllocations: number;
}

interface IMoteEmitterState {
  enabled: boolean;
  visible: boolean;
  origin: IVector3;
  pattern: EMotePatternKind;
  baseCount: number;
  spread: number;
  quadSize: number;
  seed: number;
  progress: number;
  timeSec: number;
  opacity: number;
  intensity: number;
  familyOverride: number; // 0 = use active energyFamily
  tint: IVfxColor;
}

interface IFlatPathCache {
  pos: Float32Array;
  tan: Float32Array;
  norm: Float32Array;
  bin: Float32Array;
  along: Float32Array;
  sampleCount: number;
}

interface IComposableStageRuntime {
  spec: IEffectStageSpec;
  ribbon: RibbonKernel | null;
  decal: DecalRingKernel | null;
  shell: ShellKernel | null;
  moteEmitter: IMoteEmitterState | null;
  pathCache: IFlatPathCache | null;
  lastStrobeTick: number;
}

interface IComposableRecipeRig {
  recipeSlug: string;
  recipe: IEffectRecipeSpec;
  group: THREE.Group;
  stages: IComposableStageRuntime[];
  inUse: boolean;
  handle: string | null;
  cost: number;
  priority: number;
  spawnOrder: number;
  fadeOutMs: number;
  fadeElapsedMs: number;
  fadingOut: boolean;
}

interface IPooledRig {
  kind: EVfxEffectKind;
  group: THREE.Group;
  primaryMesh: THREE.Mesh | null;
  secondaryMesh: THREE.Mesh | null;
  tertiaryMesh: THREE.Mesh | null;
  quaternaryMesh: THREE.Mesh | null;
  extraMeshes: THREE.Mesh[];
  ribbonBuffers: DynamicRibbonBuffer[];
  pathCaches: IFlatPathCache[];
  moteEmitter: IMoteEmitterState | null;
  materials: THREE.ShaderMaterial[];
  inUse: boolean;
  handle: string | null;
  cost: number;
  priority: number;
  spawnOrder: number;
  fadeOutMs: number;
  fadeElapsedMs: number;
  fadingOut: boolean;
  lastProgress: number;
  lastStrobeTick: number;
}

function createFlatPathCache(): IFlatPathCache {
  return {
    pos: new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3),
    tan: new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3),
    norm: new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3),
    bin: new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3),
    along: new Float32Array(MAX_RIBBON_SAMPLES + 1),
    sampleCount: 0,
  };
}

function createMoteEmitterState(
  pattern: EMotePatternKind,
  baseCount: number,
  spread: number,
  quadSize: number,
  seed: number,
  familyOverride = 0,
): IMoteEmitterState {
  return {
    enabled: true,
    visible: false,
    origin: { x: 0, y: 0, z: 0 },
    pattern,
    baseCount,
    spread,
    quadSize,
    seed,
    progress: 0,
    timeSec: 0,
    opacity: 1,
    intensity: 1,
    familyOverride,
    tint: { r: 1, g: 1, b: 1, a: 1 },
  };
}

const PREWARM_COUNTS: ReadonlyArray<readonly [EVfxEffectKind, number]> = [
  [EVfxEffectKind.LandingShockwave, 8],
  [EVfxEffectKind.SpellCast, 6],
  [EVfxEffectKind.GraveyardSettle, 8],
  [EVfxEffectKind.DiscardTrail, 6],
  [EVfxEffectKind.DrawSpark, 5],
  [EVfxEffectKind.CardAura, 4],
  [EVfxEffectKind.CombatClash, 2],
  [EVfxEffectKind.SpellRibbon, 4],
  [EVfxEffectKind.CounterFizzle, 2],
  [EVfxEffectKind.BuffSpiral, 2],
  [EVfxEffectKind.BuffPulse, 2],
  [EVfxEffectKind.BanishDissolve, 2],
  [EVfxEffectKind.BounceSwirl, 2],
  [EVfxEffectKind.RevealSigil, 2],
  [EVfxEffectKind.MythicPillar, 2],
  [EVfxEffectKind.TutorPillar, 2],
  [EVfxEffectKind.TurnUntapWave, 2],
  [EVfxEffectKind.DeckShuffle, 2],
  [EVfxEffectKind.SelectionRing, 2],
  [EVfxEffectKind.StandeePedestal, 2],
  [EVfxEffectKind.WardDome, 2],
  [EVfxEffectKind.SleepMotes, 2],
];

export class TcgVfxRealizer implements IVfxRealizer, IVfxCueSink {
  public readonly pack: string = TCG_VFX_PACK;

  private readonly root: THREE.Group;
  private readonly sharedGeos: ISharedVfxGeometries;
  private readonly moteBatcher: GlobalMoteBatcher;

  private readonly pool: IPooledRig[] = [];
  private readonly activeByHandle = new Map<string, IPooledRig>();
  private readonly recipesBySlug = new Map<string, IVfxRecipeSpec>();
  private readonly composablePool: IComposableRecipeRig[] = [];
  private readonly activeComposableByHandle = new Map<string, IComposableRecipeRig>();
  private readonly composableRecipesBySlug = new Map<string, IEffectRecipeSpec>();
  private readonly recipeAnchorsByHandle = new Map<string, IRecipeAnchors>();
  private readonly ribbonAnchorsByHandle = new Map<string, IRibbonAnchors>();
  private readonly spellConfigByHandle = new Map<string, ISpellCastConfig>();
  private readonly cueOneShots = new Map<string, IVfxInstance>();

  private energyFamily: EVfxEnergyFamily = EVfxEnergyFamily.Arcane;
  private rarityTier: ERarityTier = ERarityTier.Rare;
  private detailTier: EDetailTier = EDetailTier.High;
  private maxBudgetOverride: number | null = null;
  private auraIntensity = 1.0;
  private ribbonWidth = 0.24;
  private spawnCounter = 0;
  private stolenCount = 0;
  private runtimeAllocations = 0;
  private motesDirty = false;
  private disposed = false;

  constructor(
    parent: THREE.Object3D,
    recipes: IVfxRecipeSpec[] = createDefaultVfxRecipes(),
    composableRecipes: IEffectRecipeSpec[] = createComposableEffectRecipes(),
  ) {
    this.root = new THREE.Group();
    this.root.name = 'orc_tcg_vfx_root';
    parent.add(this.root);

    for (const r of recipes) {
      this.recipesBySlug.set(r.slug, r);
    }
    for (const cr of composableRecipes) {
      this.composableRecipesBySlug.set(cr.slug, cr);
    }

    // Shared immutable singleton geometries (disposed once in dispose())
    this.sharedGeos = createSharedVfxGeometries();

    // Single InstancedMesh draw call for ALL particles across ALL active effects (MAX_MOTES = 512)
    this.moteBatcher = new GlobalMoteBatcher(MAX_MOTES);
    this.root.add(this.moteBatcher.mesh);

    // Pre-warm pooled rigs so transient spawn()/update() allocate ZERO geometries/materials
    this.prewarmPools();
  }

  private prewarmPools(): void {
    for (let i = 0; i < PREWARM_COUNTS.length; i++) {
      const [kind, count] = PREWARM_COUNTS[i];
      for (let k = 0; k < count; k++) {
        const rig = this.buildRig(kind);
        this.pool.push(rig);
        this.root.add(rig.group);
      }
    }
    for (const recipe of this.composableRecipesBySlug.values()) {
      // Pre-warm 2 rigs per L5 recipe (covers simultaneous Poison Cloud + Radiant Resurrection)
      const prewarmCount =
        recipe.slug === 'tcg.spell.poison_cloud' || recipe.slug === 'tcg.spell.radiant_resurrection'
          ? 2
          : 1;
      for (let k = 0; k < prewarmCount; k++) {
        const crig = this.buildComposableRig(recipe);
        this.composablePool.push(crig);
        this.root.add(crig.group);
      }
    }
  }

  public setEnergyFamily(family: EVfxEnergyFamily): void {
    this.energyFamily = family;
    const palette = resolveEnergyPalette(family);
    for (let i = 0; i < this.pool.length; i++) {
      const mats = this.pool[i].materials;
      for (let m = 0; m < mats.length; m++) {
        applyPaletteToMaterial(mats[m], palette);
      }
    }
    for (let i = 0; i < this.composablePool.length; i++) {
      const crig = this.composablePool[i];
      if (crig.recipe.lockDefaultFamily) continue;
      for (let s = 0; s < crig.stages.length; s++) {
        const st = crig.stages[s];
        if (st.spec.familyOverride > 0) continue;
        st.ribbon?.setPalette(palette);
        st.decal?.setPalette(palette);
        st.shell?.setPalette(palette);
      }
    }
    this.motesDirty = true;
  }

  public getEnergyFamily(): EVfxEnergyFamily {
    return this.energyFamily;
  }

  public setRarityTier(rarity: ERarityTier): void {
    this.rarityTier = rarity;
  }

  public setDetailTier(tier: EDetailTier): void {
    this.detailTier = tier;
    for (let i = 0; i < this.pool.length; i++) {
      this.applyDetailBudgetToRig(this.pool[i]);
    }
    for (let i = 0; i < this.composablePool.length; i++) {
      this.applyDetailBudgetToComposableRig(this.composablePool[i]);
    }
    // Enforce newly lowered budget cap immediately via stealing policy
    this.enforceBudgetBeforeSpawn(0);
    this.motesDirty = true;
  }

  public getDetailTier(): EDetailTier {
    return this.detailTier;
  }

  /**
   * Configures an explicit budget cost cap, or passes `null` to bind automatically
   * to the current `EDetailTier` (`100` High / `60` Medium / `25` Low).
   */
  public setMaxBudgetCost(limit: number | null): void {
    this.maxBudgetOverride = limit !== null ? Math.max(1, Math.floor(limit)) : null;
    this.enforceBudgetBeforeSpawn(0);
  }

  public getMaxBudgetCost(): number {
    return this.maxBudgetOverride ?? resolveDetailMaxBudget(this.detailTier);
  }

  public getBudgetStats(): IVfxBudgetStats {
    if (this.motesDirty && !this.disposed) {
      this.flushMotes();
    }
    return {
      cost: this.cost(),
      maxBudgetCost: this.getMaxBudgetCost(),
      activeCount: this.activeCount(),
      activeMotes: this.moteBatcher.getActiveCount(),
      maxMotes: this.moteBatcher.capacity,
      stolenCount: this.stolenCount,
      runtimeAllocations: this.runtimeAllocations,
    };
  }

  public getMoteBatchMesh(): THREE.InstancedMesh {
    return this.moteBatcher.mesh;
  }

  public setTuningParams(auraIntensity: number, ribbonWidth: number): void {
    this.auraIntensity = auraIntensity;
    this.ribbonWidth = ribbonWidth;
    for (let i = 0; i < this.pool.length; i++) {
      const mats = this.pool[i].materials;
      for (let m = 0; m < mats.length; m++) {
        if (mats[m].uniforms.uIntensity) {
          mats[m].uniforms.uIntensity.value = auraIntensity;
        }
      }
    }
  }

  /**
   * Registers a plain-data Layer 5 `IEffectRecipeSpec` dynamically at runtime
   * with zero new shaders or code changes.
   */
  public registerComposableRecipe(recipe: IEffectRecipeSpec): void {
    this.composableRecipesBySlug.set(recipe.slug, recipe);
  }

  /**
   * Registers origin/target world anchors for a Layer 5 composable recipe instance.
   */
  public setRecipeAnchors(
    handle: string,
    origin: IVector3,
    target: IVector3,
    seed = 9101,
  ): void {
    if (this.disposed) return;
    let anchors = this.recipeAnchorsByHandle.get(handle);
    if (!anchors) {
      anchors = {
        origin: { x: origin.x, y: origin.y, z: origin.z },
        target: { x: target.x, y: target.y, z: target.z },
        seed,
      };
      this.recipeAnchorsByHandle.set(handle, anchors);
    } else {
      anchors.origin.x = origin.x;
      anchors.origin.y = origin.y;
      anchors.origin.z = origin.z;
      anchors.target.x = target.x;
      anchors.target.y = target.y;
      anchors.target.z = target.z;
      anchors.seed = seed;
    }
    const active = this.activeComposableByHandle.get(handle);
    if (active) {
      this.rebuildComposablePaths(active, anchors);
    }
  }

  /**
   * Registers world-space arc anchors before/after spawning a `tcg.spell.ribbon`,
   * `tcg.combat.clash`, `tcg.spell.counter`, or `tcg.discard.trail`.
   */
  public setRibbonAnchors(
    handle: string,
    start: IVector3,
    end: IVector3,
    arcLift = 1.55,
    lateralSwing = 0.45,
  ): void {
    if (this.disposed) return;
    let anchors = this.ribbonAnchorsByHandle.get(handle);
    if (!anchors) {
      anchors = {
        start: { x: start.x, y: start.y, z: start.z },
        end: { x: end.x, y: end.y, z: end.z },
        arcLift,
        lateralSwing,
      };
      this.ribbonAnchorsByHandle.set(handle, anchors);
    } else {
      anchors.start.x = start.x;
      anchors.start.y = start.y;
      anchors.start.z = start.z;
      anchors.end.x = end.x;
      anchors.end.y = end.y;
      anchors.end.z = end.z;
      anchors.arcLift = arcLift;
      anchors.lateralSwing = lateralSwing;
    }
    const rig = this.activeByHandle.get(handle);
    if (
      rig &&
      (rig.kind === EVfxEffectKind.SpellRibbon ||
        rig.kind === EVfxEffectKind.CombatClash ||
        rig.kind === EVfxEffectKind.CounterFizzle ||
        rig.kind === EVfxEffectKind.DiscardTrail)
    ) {
      this.rebuildRibbonGeometryInPlace(rig, anchors);
    }
  }

  /**
   * Registers Five-Axis spell spec & world anchors before/after spawning `tcg.spell.cast`.
   */
  public setSpellConfig(
    handle: string,
    spec: ISpellCastSpec,
    origin: IVector3,
    target: IVector3,
    seed = 9001,
  ): void {
    if (this.disposed) return;
    let cfg = this.spellConfigByHandle.get(handle);
    if (!cfg) {
      cfg = {
        spec,
        origin: { x: origin.x, y: origin.y, z: origin.z },
        target: { x: target.x, y: target.y, z: target.z },
        seed,
      };
      this.spellConfigByHandle.set(handle, cfg);
    } else {
      cfg.spec = spec;
      cfg.origin.x = origin.x;
      cfg.origin.y = origin.y;
      cfg.origin.z = origin.z;
      cfg.target.x = target.x;
      cfg.target.y = target.y;
      cfg.target.z = target.z;
      cfg.seed = seed;
    }
    const rig = this.activeByHandle.get(handle);
    if (rig && rig.kind === EVfxEffectKind.SpellCast) {
      this.rebuildSpellCastGeometriesInPlace(rig, cfg, 0);
    }
  }

  public spawn(instance: IVfxInstance, effect: string): void {
    if (this.disposed) return;

    if (
      this.activeByHandle.has(instance.handle) ||
      this.activeComposableByHandle.has(instance.handle)
    ) {
      this.releaseRig(instance.handle);
    }

    const composable =
      this.composableRecipesBySlug.get(effect) ??
      this.composableRecipesBySlug.get(instance.slug);
    const legacyRecipe =
      this.recipesBySlug.get(effect) ?? this.recipesBySlug.get(instance.slug);

    if (
      composable &&
      (!legacyRecipe ||
        legacyRecipe.effectKind === EVfxEffectKind.RecipeDriven ||
        composable.effectKind === EVfxEffectKind.RecipeDriven)
    ) {
      this.spawnComposableRecipe(instance, composable);
      return;
    }

    const kind = legacyRecipe ? legacyRecipe.effectKind : this.resolveEffectKind(effect);
    const spellCfg = kind === EVfxEffectKind.SpellCast ? this.spellConfigByHandle.get(instance.handle) : undefined;
    const incomingCost = spellCfg ? spellCfg.spec.cost : legacyRecipe ? legacyRecipe.cost : 10;
    const incomingPriority = legacyRecipe ? legacyRecipe.priority : 50;

    // Enforce ORC maxBudgetCost via automatic oldest-lowest-priority stealing
    this.enforceBudgetBeforeSpawn(incomingCost);

    const rig = this.acquireRig(kind);
    rig.inUse = true;
    rig.handle = instance.handle;
    rig.cost = incomingCost;
    rig.priority = incomingPriority;
    rig.spawnOrder = ++this.spawnCounter;
    rig.fadingOut = false;
    rig.fadeOutMs = 0;
    rig.fadeElapsedMs = 0;
    rig.lastProgress = instance.progress;
    rig.lastStrobeTick = -1;
    rig.group.visible = true;

    const palette = resolveEnergyPalette(this.energyFamily);
    for (let m = 0; m < rig.materials.length; m++) {
      const mat = rig.materials[m];
      applyPaletteToMaterial(mat, palette, instance.style.tint);
      if (mat.uniforms.uOpacity) {
        mat.uniforms.uOpacity.value = instance.style.opacity;
      }
    }

    if (
      kind === EVfxEffectKind.SpellRibbon ||
      kind === EVfxEffectKind.CombatClash ||
      kind === EVfxEffectKind.CounterFizzle ||
      kind === EVfxEffectKind.DiscardTrail
    ) {
      const anchors = this.ribbonAnchorsByHandle.get(instance.handle);
      if (anchors) {
        this.rebuildRibbonGeometryInPlace(rig, anchors);
      }
    }

    if (kind === EVfxEffectKind.SpellCast && spellCfg) {
      this.rebuildSpellCastGeometriesInPlace(rig, spellCfg, 0);
    }

    this.applyDetailBudgetToRig(rig);
    this.activeByHandle.set(instance.handle, rig);
    this.update(instance);
  }

  public update(instance: IVfxInstance): void {
    if (this.disposed) return;

    const composableRig = this.activeComposableByHandle.get(instance.handle);
    if (composableRig) {
      this.updateComposableRig(composableRig, instance);
      return;
    }

    const rig = this.activeByHandle.get(instance.handle);
    if (!rig) return;

    const p = clamp01(instance.progress);
    const timeSec = instance.elapsedMs * 0.001 * Math.max(0.05, instance.style.speed);
    rig.lastProgress = p;

    let fadeScalar = 1.0;
    if (rig.fadingOut && rig.fadeOutMs > 0) {
      fadeScalar = Math.max(0, 1 - rig.fadeElapsedMs / rig.fadeOutMs);
      if (fadeScalar <= 0.001) {
        this.releaseRig(instance.handle);
        return;
      }
    }

    const finalOpacity = instance.style.opacity * fadeScalar;
    const scale = Math.max(0.05, instance.style.scale);
    const allowShells = this.detailTier >= EDetailTier.Medium;

    const isWorldAnchored =
      rig.kind === EVfxEffectKind.SpellRibbon ||
      rig.kind === EVfxEffectKind.CombatClash ||
      rig.kind === EVfxEffectKind.SpellCast ||
      rig.kind === EVfxEffectKind.CounterFizzle ||
      rig.kind === EVfxEffectKind.DiscardTrail;

    if (!isWorldAnchored) {
      rig.group.position.set(instance.position.x, instance.position.y, instance.position.z);
      rig.group.scale.set(scale, scale, scale);
    } else {
      rig.group.position.set(0, 0, 0);
      rig.group.scale.set(1, 1, 1);
    }

    const palette = resolveEnergyPalette(this.energyFamily);
    const scaledElapsedMs = timeSec * 1000.0;
    for (let m = 0; m < rig.materials.length; m++) {
      const mat = rig.materials[m];
      applyPaletteToMaterial(mat, palette, instance.style.tint);
      if (mat.uniforms.uProgress) mat.uniforms.uProgress.value = p;
      if (mat.uniforms.uElapsedMs) mat.uniforms.uElapsedMs.value = scaledElapsedMs;
      if (mat.uniforms.uTime) mat.uniforms.uTime.value = timeSec;
      if (mat.uniforms.uOpacity) mat.uniforms.uOpacity.value = finalOpacity;
    }

    const emitter = rig.moteEmitter;
    if (emitter) {
      emitter.visible = false;
      emitter.progress = p;
      emitter.timeSec = timeSec;
      emitter.opacity = finalOpacity;
      emitter.intensity = this.auraIntensity;
      emitter.tint.r = instance.style.tint.r;
      emitter.tint.g = instance.style.tint.g;
      emitter.tint.b = instance.style.tint.b;
      emitter.tint.a = instance.style.tint.a;
    }

    switch (rig.kind) {
      case EVfxEffectKind.LandingShockwave: {
        const raritySpec = resolveRaritySpec(this.rarityTier);
        const boost = raritySpec.slamScaleBoost;
        if (rig.primaryMesh) {
          const s = (0.85 + p * 2.15) * boost;
          rig.primaryMesh.scale.set(s, 1, s);
          rig.primaryMesh.position.y = 0.025;
        }
        if (rig.secondaryMesh) {
          rig.secondaryMesh.visible = raritySpec.ringCount >= 2 && this.detailTier >= EDetailTier.Medium;
          const s2 = (0.65 + p * 1.75) * boost;
          rig.secondaryMesh.scale.set(s2, 1, s2);
          rig.secondaryMesh.position.y = 0.042;
          rig.secondaryMesh.rotation.y = -p * 1.8;
        }
        if (emitter) {
          emitter.visible = true;
          emitter.origin.x = instance.position.x;
          emitter.origin.y = instance.position.y + 0.04;
          emitter.origin.z = instance.position.z;
          emitter.baseCount = Math.round(28 * raritySpec.moteMultiplier);
        }
        break;
      }

      case EVfxEffectKind.RevealSigil: {
        if (rig.primaryMesh) {
          const s = 0.72 + p * 1.95;
          rig.primaryMesh.scale.set(s, 1, s);
          rig.primaryMesh.position.y = 0.035;
          rig.primaryMesh.rotation.y = p * 1.6;
        }
        if (rig.secondaryMesh) {
          rig.secondaryMesh.visible = this.detailTier >= EDetailTier.Medium;
          const s2 = 0.55 + p * 1.35;
          rig.secondaryMesh.scale.set(s2, 1, s2);
          rig.secondaryMesh.position.y = 0.05;
          rig.secondaryMesh.rotation.y = -p * 2.1;
        }
        if (emitter) {
          emitter.visible = true;
          emitter.origin.x = instance.position.x;
          emitter.origin.y = instance.position.y + 0.05;
          emitter.origin.z = instance.position.z;
        }
        break;
      }

      case EVfxEffectKind.StandeePedestal: {
        if (rig.primaryMesh) {
          rig.primaryMesh.position.y = 0.024;
        }
        break;
      }

      case EVfxEffectKind.MythicPillar: {
        if (rig.primaryMesh) {
          rig.primaryMesh.visible = allowShells;
          const beamW = 0.65 + Math.sin(p * Math.PI) * 0.55;
          rig.primaryMesh.scale.set(beamW, 0.8 + p * 0.35, beamW);
          rig.primaryMesh.position.y = 0.02;
        }
        if (rig.secondaryMesh) {
          const ringS = 1.0 + p * 2.85;
          rig.secondaryMesh.scale.set(ringS, 1, ringS);
          rig.secondaryMesh.position.y = 0.032;
        }
        if (rig.tertiaryMesh) {
          rig.tertiaryMesh.visible = this.detailTier >= EDetailTier.Medium;
          const ringS2 = 0.75 + p * 2.2;
          rig.tertiaryMesh.scale.set(ringS2, 1, ringS2);
          rig.tertiaryMesh.position.y = 0.048;
          rig.tertiaryMesh.rotation.y = -p * 2.4;
        }
        if (emitter) {
          emitter.visible = true;
          emitter.origin.x = instance.position.x;
          emitter.origin.y = instance.position.y + 0.08;
          emitter.origin.z = instance.position.z;
        }
        break;
      }

      case EVfxEffectKind.CardAura: {
        if (rig.primaryMesh) {
          rig.primaryMesh.position.y = 0.022;
          const pulseMat = rig.primaryMesh.material as THREE.ShaderMaterial;
          if (pulseMat.uniforms.uPulse) {
            pulseMat.uniforms.uPulse.value = 0.5 + 0.5 * Math.sin(timeSec * 3.1);
          }
          if (pulseMat.uniforms.uIntensity) {
            pulseMat.uniforms.uIntensity.value = this.auraIntensity;
          }
        }
        if (emitter) {
          emitter.visible = true;
          emitter.origin.x = instance.position.x;
          emitter.origin.y = instance.position.y + 0.04;
          emitter.origin.z = instance.position.z;
        }
        break;
      }

      case EVfxEffectKind.SelectionRing: {
        if (rig.primaryMesh) {
          rig.primaryMesh.position.y = 0.032;
        }
        break;
      }

      case EVfxEffectKind.WardDome: {
        if (rig.primaryMesh) {
          rig.primaryMesh.visible = allowShells;
          const breathe = 1.0 + Math.sin(timeSec * 2.4) * 0.03;
          rig.primaryMesh.scale.set(0.95 * breathe, 0.82 * breathe, 1.28 * breathe);
          rig.primaryMesh.position.y = 0.02;
        }
        break;
      }

      case EVfxEffectKind.SleepMotes: {
        if (emitter) {
          emitter.visible = true;
          emitter.origin.x = instance.position.x;
          emitter.origin.y = instance.position.y + 0.14;
          emitter.origin.z = instance.position.z;
        }
        break;
      }

      case EVfxEffectKind.BuffPulse: {
        if (rig.primaryMesh) {
          const ringS = 0.9 + p * 1.5;
          rig.primaryMesh.scale.set(ringS, 1, ringS);
          rig.primaryMesh.position.y = 0.028;
        }
        if (rig.secondaryMesh) {
          rig.secondaryMesh.visible = allowShells;
          const domeS = 0.72 + Math.sin(p * Math.PI) * 0.34;
          rig.secondaryMesh.scale.set(domeS, domeS * 0.9, domeS * 1.25);
          rig.secondaryMesh.position.y = 0.02;
        }
        if (emitter) {
          emitter.visible = true;
          emitter.origin.x = instance.position.x;
          emitter.origin.y = instance.position.y + 0.05;
          emitter.origin.z = instance.position.z;
        }
        break;
      }

      case EVfxEffectKind.BuffSpiral: {
        if (rig.primaryMesh) {
          rig.primaryMesh.visible = this.detailTier >= EDetailTier.Medium;
          rig.primaryMesh.rotation.y = p * 2.4;
        }
        if (rig.secondaryMesh) {
          rig.secondaryMesh.visible = this.detailTier >= EDetailTier.High;
          rig.secondaryMesh.rotation.y = p * 2.4;
        }
        if (rig.tertiaryMesh) {
          const ringS = 0.85 + p * 1.65;
          rig.tertiaryMesh.scale.set(ringS, 1, ringS);
          rig.tertiaryMesh.position.y = 0.03;
        }
        if (emitter) {
          emitter.visible = true;
          emitter.origin.x = instance.position.x;
          emitter.origin.y = instance.position.y + 0.06;
          emitter.origin.z = instance.position.z;
        }
        break;
      }

      case EVfxEffectKind.BanishDissolve: {
        if (rig.primaryMesh) {
          const s = 0.75 + p * 1.65;
          rig.primaryMesh.scale.set(s, 1, s);
          rig.primaryMesh.position.y = 0.03;
        }
        if (emitter) {
          emitter.visible = true;
          emitter.origin.x = instance.position.x;
          emitter.origin.y = instance.position.y + 0.08;
          emitter.origin.z = instance.position.z;
        }
        break;
      }

      case EVfxEffectKind.SpellRibbon: {
        const anchors = this.ribbonAnchorsByHandle.get(instance.handle);
        if (anchors && rig.secondaryMesh) {
          const impactP = clamp01((p - 0.56) / 0.44);
          rig.secondaryMesh.visible = impactP > 0.001;
          rig.secondaryMesh.position.set(anchors.end.x, anchors.end.y + 0.03, anchors.end.z);
          const impactS = 0.65 + impactP * 1.85;
          rig.secondaryMesh.scale.set(impactS, 1, impactS);
          const impactMat = rig.secondaryMesh.material as THREE.ShaderMaterial;
          if (impactMat.uniforms.uProgress) impactMat.uniforms.uProgress.value = impactP;
        }
        if (anchors && emitter) {
          const impactP = clamp01((p - 0.52) / 0.48);
          emitter.visible = impactP > 0.001;
          emitter.origin.x = anchors.end.x;
          emitter.origin.y = anchors.end.y + 0.04;
          emitter.origin.z = anchors.end.z;
          emitter.progress = impactP;
        }
        break;
      }

      case EVfxEffectKind.CombatClash: {
        const anchors = this.ribbonAnchorsByHandle.get(instance.handle);
        if (!anchors) break;

        if (rig.tertiaryMesh) {
          const windP = clamp01(p / 0.30);
          rig.tertiaryMesh.visible = p < 0.34;
          rig.tertiaryMesh.position.set(anchors.start.x, 0.03, anchors.start.z);
          const ws = 0.7 + windP * 1.35;
          rig.tertiaryMesh.scale.set(ws, 1, ws);
          const windMat = rig.tertiaryMesh.material as THREE.ShaderMaterial;
          if (windMat.uniforms.uProgress) windMat.uniforms.uProgress.value = windP;
        }

        if (rig.primaryMesh) {
          const slashTrailP = clamp01((p - 0.20) / 0.38);
          rig.primaryMesh.visible = p >= 0.18 && p <= 0.64;
          const trailMat = rig.primaryMesh.material as THREE.ShaderMaterial;
          if (trailMat.uniforms.uProgress) trailMat.uniforms.uProgress.value = slashTrailP;
        }

        const impactP = clamp01((p - 0.48) / 0.42);
        if (rig.quaternaryMesh) {
          rig.quaternaryMesh.visible = impactP > 0.001 && impactP < 0.99;
          const dx = anchors.end.x - anchors.start.x;
          const dz = anchors.end.z - anchors.start.z;
          const yaw = Math.atan2(dx, dz);
          rig.quaternaryMesh.position.set(anchors.end.x, anchors.end.y + 0.55, anchors.end.z);
          rig.quaternaryMesh.rotation.set(-0.32, yaw, 0.28);
          const slashS = 0.95 + impactP * 0.55;
          rig.quaternaryMesh.scale.set(slashS, slashS, 1);
          const slashMat = rig.quaternaryMesh.material as THREE.ShaderMaterial;
          if (slashMat.uniforms.uProgress) slashMat.uniforms.uProgress.value = impactP;
        }

        const waveP = clamp01((p - 0.48) / 0.52);
        if (rig.secondaryMesh) {
          rig.secondaryMesh.visible = waveP > 0.001;
          rig.secondaryMesh.position.set(anchors.end.x, 0.032, anchors.end.z);
          const s = 0.8 + waveP * 2.15;
          rig.secondaryMesh.scale.set(s, 1, s);
          const waveMat = rig.secondaryMesh.material as THREE.ShaderMaterial;
          if (waveMat.uniforms.uProgress) waveMat.uniforms.uProgress.value = waveP;
        }
        if (emitter) {
          emitter.visible = waveP > 0.001;
          emitter.origin.x = anchors.end.x;
          emitter.origin.y = 0.08;
          emitter.origin.z = anchors.end.z;
          emitter.progress = waveP;
        }
        break;
      }

      case EVfxEffectKind.SpellCast: {
        const cfg = this.spellConfigByHandle.get(instance.handle);
        if (!cfg) break;
        const { spec, origin, target } = cfg;

        // Stage 1: Origin Spell Circle (0.00 -> 0.28)
        if (rig.tertiaryMesh) {
          const origP = clamp01(p / 0.28);
          rig.tertiaryMesh.visible = p < 0.34;
          rig.tertiaryMesh.position.set(origin.x, 0.034, origin.z);
          rig.tertiaryMesh.rotation.y = p * 3.8;
          const os = 0.85 + origP * 1.45;
          rig.tertiaryMesh.scale.set(os, 1, os);
          const oMat = rig.tertiaryMesh.material as THREE.ShaderMaterial;
          if (oMat.uniforms.uProgress) oMat.uniforms.uProgress.value = origP;
        }

        // Stage 2: Travel (0.15 -> 0.65)
        const travelP = clamp01((p - 0.15) / 0.50);
        if (spec.deliveryKind === ESpellDeliveryKind.LightningBeam) {
          // Zero-GC 20Hz quantized N/B-plane lightning strobe into existing DynamicDrawUsage Float32Array
          const strobeTick = Math.floor(instance.elapsedMs / 50);
          if (strobeTick !== rig.lastStrobeTick) {
            rig.lastStrobeTick = strobeTick;
            this.updateLightningStrobeInPlace(rig, cfg, instance.elapsedMs);
          }
          if (rig.primaryMesh) {
            rig.primaryMesh.visible = p >= 0.14 && p <= 0.78;
            const lMat = rig.primaryMesh.material as THREE.ShaderMaterial;
            if (lMat.uniforms.uProgress) lMat.uniforms.uProgress.value = clamp01((p - 0.14) / 0.62);
          }
          for (let i = 0; i < rig.extraMeshes.length; i++) {
            rig.extraMeshes[i].visible = false;
          }
        } else if (spec.deliveryKind === ESpellDeliveryKind.MultiMissile) {
          if (rig.primaryMesh) {
            rig.primaryMesh.visible = p >= 0.15 && p <= 0.72;
            const m0 = rig.primaryMesh.material as THREE.ShaderMaterial;
            if (m0.uniforms.uProgress) m0.uniforms.uProgress.value = clamp01((p - 0.15) / 0.48);
          }
          for (let i = 0; i < rig.extraMeshes.length; i++) {
            const mesh = rig.extraMeshes[i];
            if (i < 2) {
              const delay = (i + 1) * 0.065;
              const mp = clamp01((p - (0.15 + delay)) / 0.48);
              mesh.visible = p >= 0.15 + delay && mp < 1;
              const mm = mesh.material as THREE.ShaderMaterial;
              if (mm.uniforms.uProgress) mm.uniforms.uProgress.value = mp;
            } else {
              mesh.visible = false;
            }
          }
        } else {
          // Single ArcBolt + blazing orb core along curve (zero-GC Bernstein evaluation)
          if (rig.primaryMesh) {
            rig.primaryMesh.visible = p >= 0.15 && p <= 0.72;
            const rMat = rig.primaryMesh.material as THREE.ShaderMaterial;
            if (rMat.uniforms.uProgress) rMat.uniforms.uProgress.value = travelP;
          }
          const orbMesh = rig.extraMeshes[2];
          if (orbMesh) {
            const showOrb = allowShells && p >= 0.16 && p <= 0.66;
            orbMesh.visible = showOrb;
            if (showOrb) {
              evaluateArcBezierPointInPlace(origin, target, spec.arcLift, 0.35, travelP, _scratchOrbPos);
              orbMesh.position.set(_scratchOrbPos.x, _scratchOrbPos.y, _scratchOrbPos.z);
              const baseOrb = 0.24 * (spec.areaShape === ESpellAreaShape.Circle ? 1.35 : 0.85);
              const s = baseOrb * (0.7 + Math.sin(travelP * Math.PI) * 0.45);
              orbMesh.scale.set(s, s, s);
            }
          }
          if (rig.extraMeshes[0]) rig.extraMeshes[0].visible = false;
          if (rig.extraMeshes[1]) rig.extraMeshes[1].visible = false;
        }

        // Stage 3 & 4: Impact Fresnel Shell + Ground Area Decal + Linger Motes
        const impactP = clamp01((p - 0.60) / 0.30);
        const lingerP = clamp01((p - 0.60) / 0.40);

        if (rig.secondaryMesh) {
          rig.secondaryMesh.visible = allowShells && impactP > 0.001 && impactP < 0.99;
          rig.secondaryMesh.position.set(target.x, 0.04, target.z);
          const shellBase = spec.areaShape === ESpellAreaShape.Circle ? 1.45 : 0.92;
          const domeS = shellBase * (0.45 + Math.sin(impactP * Math.PI) * 0.85);
          rig.secondaryMesh.scale.set(domeS, domeS * 0.88, domeS);
          const shellMat = rig.secondaryMesh.material as THREE.ShaderMaterial;
          if (shellMat.uniforms.uProgress) shellMat.uniforms.uProgress.value = impactP;
        }

        if (rig.quaternaryMesh) {
          rig.quaternaryMesh.visible = lingerP > 0.001;
          rig.quaternaryMesh.position.set(target.x, 0.036, target.z);
          const dx = target.x - origin.x;
          const dz = target.z - origin.z;
          rig.quaternaryMesh.rotation.y = Math.atan2(dx, dz);
          const areaScale =
            spec.areaShape === ESpellAreaShape.Circle
              ? 2.85
              : spec.areaShape === ESpellAreaShape.Cone
                ? 2.6
                : spec.areaShape === ESpellAreaShape.Line
                  ? 2.4
                  : 1.7;
          const grow = 0.72 + Math.min(1, lingerP * 2.2) * 0.28;
          rig.quaternaryMesh.scale.set(areaScale * grow, 1, areaScale * grow);
          const decalMat = rig.quaternaryMesh.material as THREE.ShaderMaterial;
          if (decalMat.uniforms.uShape) decalMat.uniforms.uShape.value = spec.areaShape;
          if (decalMat.uniforms.uProgress) decalMat.uniforms.uProgress.value = lingerP;
        }

        if (emitter) {
          emitter.visible = lingerP > 0.001;
          emitter.origin.x = target.x;
          emitter.origin.y = 0.06;
          emitter.origin.z = target.z;
          emitter.progress = lingerP;
        }
        break;
      }

      case EVfxEffectKind.CounterFizzle: {
        const anchors = this.ribbonAnchorsByHandle.get(instance.handle);
        if (!anchors) break;

        const midX = (anchors.start.x + anchors.end.x) * 0.5;
        const midZ = (anchors.start.z + anchors.end.z) * 0.5;
        const midY = Math.max(anchors.start.y, anchors.end.y) + anchors.arcLift * 0.78;

        if (rig.primaryMesh) {
          const boltP = Math.min(0.46, p * 0.96);
          const fizzleFade = p > 0.48 ? Math.max(0, 1 - (p - 0.48) / 0.22) : 1.0;
          rig.primaryMesh.visible = fizzleFade > 0.01;
          const rMat = rig.primaryMesh.material as THREE.ShaderMaterial;
          if (rMat.uniforms.uProgress) rMat.uniforms.uProgress.value = boltP;
          if (rMat.uniforms.uOpacity) rMat.uniforms.uOpacity.value = finalOpacity * fizzleFade;
        }

        const barrierP = clamp01((p - 0.36) / 0.62);
        if (rig.secondaryMesh) {
          rig.secondaryMesh.visible = barrierP > 0.001;
          const dx = anchors.end.x - anchors.start.x;
          const dz = anchors.end.z - anchors.start.z;
          rig.secondaryMesh.position.set(midX, midY, midZ);
          rig.secondaryMesh.rotation.set(0, Math.atan2(dx, dz), 0);
          const pop = 0.6 + Math.min(1, barrierP * 4.0) * 0.62;
          rig.secondaryMesh.scale.set(pop, pop, 1);
          const bMat = rig.secondaryMesh.material as THREE.ShaderMaterial;
          if (bMat.uniforms.uProgress) bMat.uniforms.uProgress.value = barrierP;
        }

        if (emitter) {
          const shardP = clamp01((p - 0.44) / 0.56);
          emitter.visible = shardP > 0.001;
          emitter.origin.x = midX;
          emitter.origin.y = midY - 0.25;
          emitter.origin.z = midZ;
          emitter.progress = shardP;
        }
        break;
      }

      case EVfxEffectKind.GraveyardSettle: {
        const ringScale = 1.65 * instance.style.scale;
        if (rig.primaryMesh) {
          rig.primaryMesh.position.set(0, 0.032, 0);
          rig.primaryMesh.scale.set(ringScale, 1, ringScale);
          const mat = rig.primaryMesh.material as THREE.ShaderMaterial;
          if (mat.uniforms.uIntensity) mat.uniforms.uIntensity.value = 0.78 * this.auraIntensity;
        }
        if (emitter) {
          emitter.visible = true;
          emitter.origin.x = instance.position.x;
          emitter.origin.y = instance.position.y + 0.06;
          emitter.origin.z = instance.position.z;
        }
        break;
      }

      case EVfxEffectKind.DiscardTrail: {
        const anchors = this.ribbonAnchorsByHandle.get(instance.handle);
        if (rig.primaryMesh) {
          rig.primaryMesh.visible = p < 0.99;
        }
        if (emitter && anchors) {
          const endP = clamp01((p - 0.52) / 0.48);
          emitter.visible = endP > 0.001;
          emitter.origin.x = anchors.end.x;
          emitter.origin.y = anchors.end.y + 0.06;
          emitter.origin.z = anchors.end.z;
          emitter.progress = endP;
        }
        break;
      }

      case EVfxEffectKind.BounceSwirl: {
        const swirlScale = 1.85 * instance.style.scale;
        if (rig.primaryMesh) {
          rig.primaryMesh.position.set(0, 0.05 + p * 0.55, 0);
          rig.primaryMesh.scale.set(swirlScale, 1, swirlScale);
          rig.primaryMesh.rotation.y = p * Math.PI * 1.4;
        }
        if (emitter) {
          emitter.visible = true;
          emitter.origin.x = instance.position.x;
          emitter.origin.y = instance.position.y + 0.06 + p * 0.35;
          emitter.origin.z = instance.position.z;
        }
        break;
      }

      case EVfxEffectKind.DeckShuffle: {
        const ringScale = 1.95 * instance.style.scale;
        if (rig.primaryMesh) {
          rig.primaryMesh.position.set(0, 0.04, 0);
          rig.primaryMesh.scale.set(ringScale, 1, ringScale);
        }
        if (emitter) {
          emitter.visible = true;
          emitter.origin.x = instance.position.x;
          emitter.origin.y = instance.position.y + 0.12;
          emitter.origin.z = instance.position.z;
        }
        break;
      }

      case EVfxEffectKind.TutorPillar: {
        const ringScale = 2.25 * instance.style.scale;
        if (rig.primaryMesh) {
          rig.primaryMesh.visible = allowShells;
          rig.primaryMesh.position.set(0, 0.04, 0);
          const pillarRad = (0.75 + Math.sin(p * Math.PI) * 0.35) * instance.style.scale;
          rig.primaryMesh.scale.set(pillarRad, 0.85 + Math.sin(p * Math.PI) * 0.3, pillarRad);
        }
        if (rig.secondaryMesh) {
          rig.secondaryMesh.position.set(0, 0.036, 0);
          rig.secondaryMesh.scale.set(ringScale, 1, ringScale);
        }
        if (emitter) {
          emitter.visible = true;
          emitter.origin.x = instance.position.x;
          emitter.origin.y = instance.position.y + 0.14;
          emitter.origin.z = instance.position.z;
        }
        break;
      }

      case EVfxEffectKind.TurnUntapWave: {
        const waveScale = 4.2 * instance.style.scale;
        if (rig.primaryMesh) {
          rig.primaryMesh.position.set(0, 0.048, 0);
          rig.primaryMesh.scale.set(waveScale, 1, waveScale * 0.74);
        }
        if (emitter) {
          emitter.visible = true;
          emitter.origin.x = instance.position.x;
          emitter.origin.y = instance.position.y + 0.08;
          emitter.origin.z = instance.position.z;
        }
        break;
      }

      case EVfxEffectKind.DrawSpark:
      default: {
        if (emitter) {
          emitter.visible = true;
          emitter.origin.x = instance.position.x;
          emitter.origin.y = instance.position.y + 0.08;
          emitter.origin.z = instance.position.z;
        }
        break;
      }
    }

    this.motesDirty = true;
  }

  /**
   * Batches ALL active particle emitters from ALL concurrent legacy rigs and
   * Layer 5 composable stages into ONE SINGLE `THREE.InstancedMesh` draw call (`MAX_MOTES = 512`).
   * Call once per render frame right before `renderer.render()`.
   */
  public flushMotes(): void {
    if (this.disposed) return;
    this.motesDirty = false;
    this.moteBatcher.beginFrame();

    if (this.detailTier === EDetailTier.Low) {
      this.moteBatcher.endFrame();
      return;
    }

    const defaultPalette = resolveEnergyPalette(this.energyFamily);

    // 1. Legacy pooled rigs
    for (const rig of this.activeByHandle.values()) {
      const em = rig.moteEmitter;
      if (!em || !em.enabled || !em.visible) continue;
      const count = resolveDetailMoteBudget(em.baseCount, this.detailTier);
      if (count <= 0) continue;
      const pal =
        em.familyOverride > 0
          ? resolveEnergyPalette(em.familyOverride as EVfxEnergyFamily)
          : defaultPalette;
      this.moteBatcher.submitEmitter(
        em.origin.x,
        em.origin.y,
        em.origin.z,
        em.pattern,
        em.progress,
        em.timeSec,
        em.opacity,
        em.intensity,
        em.spread,
        em.quadSize,
        count,
        em.seed,
        pal,
        em.tint,
      );
    }

    // 2. Layer 5 composable recipe stages
    for (const crig of this.activeComposableByHandle.values()) {
      for (let i = 0; i < crig.stages.length; i++) {
        const em = crig.stages[i].moteEmitter;
        if (!em || !em.enabled || !em.visible) continue;
        const count = resolveDetailMoteBudget(em.baseCount, this.detailTier);
        if (count <= 0) continue;
        const fam =
          em.familyOverride > 0
            ? (em.familyOverride as EVfxEnergyFamily)
            : crig.recipe.lockDefaultFamily
              ? crig.recipe.defaultFamily
              : this.energyFamily;
        const pal = resolveEnergyPalette(fam);
        this.moteBatcher.submitEmitter(
          em.origin.x,
          em.origin.y,
          em.origin.z,
          em.pattern,
          em.progress,
          em.timeSec,
          em.opacity,
          em.intensity,
          em.spread,
          em.quadSize,
          count,
          em.seed,
          pal,
          em.tint,
        );
      }
    }

    this.moteBatcher.endFrame();
  }

  public stepFadeOuts(deltaMs: number): void {
    if (this.disposed || deltaMs <= 0) return;
    _scratchReleaseHandles.length = 0;

    for (const [handle, rig] of this.activeByHandle.entries()) {
      if (!rig.fadingOut) continue;
      rig.fadeElapsedMs += deltaMs;
      const alpha = rig.fadeOutMs > 0 ? Math.max(0, 1 - rig.fadeElapsedMs / rig.fadeOutMs) : 0;
      for (let m = 0; m < rig.materials.length; m++) {
        if (rig.materials[m].uniforms.uOpacity) {
          rig.materials[m].uniforms.uOpacity.value = alpha;
        }
      }
      if (rig.moteEmitter) {
        rig.moteEmitter.opacity = alpha;
        this.motesDirty = true;
      }
      if (alpha <= 0.001) {
        _scratchReleaseHandles.push(handle);
      }
    }

    for (const [handle, crig] of this.activeComposableByHandle.entries()) {
      if (!crig.fadingOut) continue;
      crig.fadeElapsedMs += deltaMs;
      const alpha = crig.fadeOutMs > 0 ? Math.max(0, 1 - crig.fadeElapsedMs / crig.fadeOutMs) : 0;
      for (let s = 0; s < crig.stages.length; s++) {
        const st = crig.stages[s];
        if (st.ribbon) st.ribbon.material.uniforms.uOpacity.value = alpha;
        if (st.decal) st.decal.material.uniforms.uOpacity.value = alpha;
        if (st.shell) st.shell.material.uniforms.uOpacity.value = alpha;
        if (st.moteEmitter) {
          st.moteEmitter.opacity = alpha;
          this.motesDirty = true;
        }
      }
      if (alpha <= 0.001) {
        _scratchReleaseHandles.push(handle);
      }
    }

    // Advance cue-triggered transient VFX instances cleanly & auto-despawn when done
    for (const [handle, inst] of this.cueOneShots.entries()) {
      inst.elapsedMs += deltaMs;
      inst.progress = Math.min(1, inst.elapsedMs / Math.max(1, inst.durationMs));
      this.update(inst);
      if (inst.progress >= 1) {
        this.cueOneShots.delete(handle);
        this.despawn(handle, 120);
      }
    }

    for (let i = 0; i < _scratchReleaseHandles.length; i++) {
      this.releaseRig(_scratchReleaseHandles[i]);
    }
    _scratchReleaseHandles.length = 0;
  }

  /**
   * Routes a typed `TWEEN_STEP_KIND_CUE` payload straight to a pooled VFX rig.
   * Implements `IVfxCueSink` so `CueRouter` triggers shockwaves, slashes, pillars,
   * spell bursts, and counter shatters without scattered progress thresholds.
   */
  public handleTimelineCue(payload: ITimelineCuePayload, clockMs: number): string | null {
    if (this.disposed || !payload.vfxEffectSlug) return null;

    const slug = payload.vfxEffectSlug;
    const recipe = this.recipesBySlug.get(slug);
    const composable = this.composableRecipesBySlug.get(slug);
    const durationMs = recipe?.durationMs ?? composable?.durationMs ?? 560;
    const handle = `cue_vfx_${++this.spawnCounter}_${payload.cueKind}`;

    // Configure ribbon or spell anchors for travelling / directional cues
    if (
      payload.cueKind === ECardCueKind.CardAttackLunge ||
      payload.cueKind === ECardCueKind.CardShatter ||
      payload.cueKind === ECardCueKind.SpellCounterShatter
    ) {
      this.setRibbonAnchors(handle, payload.position, payload.targetPosition, 0.72, 0.14);
    } else if (
      payload.cueKind === ECardCueKind.SpellTravelLaunch ||
      payload.cueKind === ECardCueKind.ChainLinkResolve
    ) {
      const isBuff = slug === 'tcg.spell.buff' || slug === 'tcg.card.buff';
      if (!isBuff) {
        this.setSpellConfig(
          handle,
          {
            slug: `cue.${slug}`,
            name: payload.cueId,
            deliveryKind: ESpellDeliveryKind.ArcBolt,
            areaShape: ESpellAreaShape.Circle,
            defaultFamily: payload.energyFamily,
            cost: recipe?.cost ?? 16,
            durationMs,
            missileCount: 1,
            arcLift: 1.05,
            ribbonWidth: 0.24,
            jitterAmp: 0,
            lingerMs: 260,
          },
          payload.position,
          payload.targetPosition,
          9000 + this.spawnCounter,
        );
      }
    }

    const spawnPos =
      payload.cueKind === ECardCueKind.SpellImpactBurst ||
      payload.cueKind === ECardCueKind.CardAttackHitstop ||
      payload.cueKind === ECardCueKind.CardGraveyardLand
        ? payload.targetPosition
        : payload.position;

    const inst: IVfxInstance = {
      handle,
      slug,
      pack: this.pack,
      style: {
        scale: Math.max(0.75, Math.min(1.45, payload.intensity)),
        tint: { r: 1, g: 1, b: 1, a: 1 },
        speed: 1.0,
        opacity: 1.0,
      },
      startedAt: clockMs,
      elapsedMs: 0,
      durationMs,
      position: { x: spawnPos.x, y: spawnPos.y, z: spawnPos.z },
      progress: 0,
    };

    this.spawn(inst, slug);
    this.update(inst);
    this.cueOneShots.set(handle, inst);
    return handle;
  }

  public clearCueOneShots(): void {
    for (const handle of Array.from(this.cueOneShots.keys())) {
      this.cueOneShots.delete(handle);
      this.despawn(handle, 0);
    }
  }

  public despawn(handle: string, fadeOutMs: number): void {
    if (this.disposed) return;
    const rig = this.activeByHandle.get(handle);
    if (rig) {
      if (!(fadeOutMs > 0)) {
        this.releaseRig(handle);
        return;
      }
      rig.fadingOut = true;
      rig.fadeOutMs = fadeOutMs;
      rig.fadeElapsedMs = 0;
      return;
    }

    const crig = this.activeComposableByHandle.get(handle);
    if (!crig) return;
    if (!(fadeOutMs > 0)) {
      this.releaseRig(handle);
      return;
    }
    crig.fadingOut = true;
    crig.fadeOutMs = fadeOutMs;
    crig.fadeElapsedMs = 0;
  }

  public cost(): number {
    let total = 0;
    for (const rig of this.activeByHandle.values()) {
      total += rig.cost;
    }
    for (const crig of this.activeComposableByHandle.values()) {
      total += crig.cost;
    }
    return total;
  }

  public activeCount(): number {
    return this.activeByHandle.size + this.activeComposableByHandle.size;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (let i = 0; i < this.pool.length; i++) {
      const rig = this.pool[i];
      for (let m = 0; m < rig.materials.length; m++) {
        rig.materials[m].dispose();
      }
      for (let b = 0; b < rig.ribbonBuffers.length; b++) {
        rig.ribbonBuffers[b].dispose();
      }
      this.root.remove(rig.group);
    }
    this.pool.length = 0;
    this.activeByHandle.clear();

    for (let i = 0; i < this.composablePool.length; i++) {
      const crig = this.composablePool[i];
      for (let s = 0; s < crig.stages.length; s++) {
        const st = crig.stages[s];
        st.ribbon?.dispose();
        st.decal?.dispose();
        st.shell?.dispose();
      }
      this.root.remove(crig.group);
    }
    this.composablePool.length = 0;
    this.activeComposableByHandle.clear();
    this.recipeAnchorsByHandle.clear();
    this.ribbonAnchorsByHandle.clear();
    this.spellConfigByHandle.clear();
    this.cueOneShots.clear();

    this.moteBatcher.dispose();
    this.root.remove(this.moteBatcher.mesh);
    this.sharedGeos.dispose();

    if (this.root.parent) {
      this.root.parent.remove(this.root);
    }
  }

  // -------------------------------------------------------------------------
  // Budget Stealing Policy (Evicts Oldest Lowest-Priority Active Instance)
  // -------------------------------------------------------------------------

  private enforceBudgetBeforeSpawn(incomingCost: number): void {
    const cap = this.getMaxBudgetCost();
    let safety = this.activeByHandle.size + this.activeComposableByHandle.size + 1;
    while (this.cost() + incomingCost > cap && safety-- > 0) {
      let victimHandle: string | null = null;
      let victimPriority = Infinity;
      let victimOrder = Infinity;

      for (const [handle, rig] of this.activeByHandle.entries()) {
        if (
          rig.priority < victimPriority ||
          (rig.priority === victimPriority && rig.spawnOrder < victimOrder)
        ) {
          victimPriority = rig.priority;
          victimOrder = rig.spawnOrder;
          victimHandle = handle;
        }
      }

      for (const [handle, crig] of this.activeComposableByHandle.entries()) {
        if (
          crig.priority < victimPriority ||
          (crig.priority === victimPriority && crig.spawnOrder < victimOrder)
        ) {
          victimPriority = crig.priority;
          victimOrder = crig.spawnOrder;
          victimHandle = handle;
        }
      }

      if (!victimHandle) break;
      this.despawn(victimHandle, 0);
      this.stolenCount += 1;
    }
  }

  // -------------------------------------------------------------------------
  // Internal Pool Management (Zero Runtime Geometry/Material Allocations)
  // -------------------------------------------------------------------------

  private resolveEffectKind(effect: string): EVfxEffectKind {
    if (effect.includes('graveyard')) return EVfxEffectKind.GraveyardSettle;
    if (effect.includes('discard')) return EVfxEffectKind.DiscardTrail;
    if (effect.includes('bounce')) return EVfxEffectKind.BounceSwirl;
    if (effect.includes('shuffle')) return EVfxEffectKind.DeckShuffle;
    if (effect.includes('tutor')) return EVfxEffectKind.TutorPillar;
    if (effect.includes('untap')) return EVfxEffectKind.TurnUntapWave;
    if (effect.includes('shockwave')) return EVfxEffectKind.LandingShockwave;
    if (effect.includes('reveal')) return EVfxEffectKind.RevealSigil;
    if (effect.includes('pedestal')) return EVfxEffectKind.StandeePedestal;
    if (effect.includes('pillar')) return EVfxEffectKind.MythicPillar;
    if (effect.includes('ward')) return EVfxEffectKind.WardDome;
    if (effect.includes('sleep')) return EVfxEffectKind.SleepMotes;
    if (effect.includes('clash')) return EVfxEffectKind.CombatClash;
    if (effect.includes('counter')) return EVfxEffectKind.CounterFizzle;
    if (effect.includes('spell.buff')) return EVfxEffectKind.BuffSpiral;
    if (effect.includes('spell.cast')) return EVfxEffectKind.SpellCast;
    if (effect.includes('aura')) return EVfxEffectKind.CardAura;
    if (effect.includes('selection')) return EVfxEffectKind.SelectionRing;
    if (effect.includes('ribbon')) return EVfxEffectKind.SpellRibbon;
    if (effect.includes('buff')) return EVfxEffectKind.BuffPulse;
    if (effect.includes('banish')) return EVfxEffectKind.BanishDissolve;
    if (effect.includes('draw')) return EVfxEffectKind.DrawSpark;
    return EVfxEffectKind.LandingShockwave;
  }

  private releaseRig(handle: string): void {
    const rig = this.activeByHandle.get(handle);
    if (rig) {
      rig.inUse = false;
      rig.handle = null;
      rig.fadingOut = false;
      rig.group.visible = false;
      if (rig.moteEmitter) rig.moteEmitter.visible = false;
      this.activeByHandle.delete(handle);
      this.motesDirty = true;
    }
    const crig = this.activeComposableByHandle.get(handle);
    if (crig) {
      crig.inUse = false;
      crig.handle = null;
      crig.fadingOut = false;
      crig.group.visible = false;
      for (let s = 0; s < crig.stages.length; s++) {
        const em = crig.stages[s].moteEmitter;
        if (em) em.visible = false;
      }
      this.activeComposableByHandle.delete(handle);
      this.motesDirty = true;
    }
    this.recipeAnchorsByHandle.delete(handle);
    this.ribbonAnchorsByHandle.delete(handle);
    this.spellConfigByHandle.delete(handle);
  }

  private acquireRig(kind: EVfxEffectKind): IPooledRig {
    for (let i = 0; i < this.pool.length; i++) {
      const candidate = this.pool[i];
      if (!candidate.inUse && candidate.kind === kind) {
        return candidate;
      }
    }
    // Pool exhausted only if caller raises maxBudgetCost beyond pre-warmed counts
    this.runtimeAllocations += 1;
    const created = this.buildRig(kind);
    this.pool.push(created);
    this.root.add(created.group);
    return created;
  }

  private buildRig(kind: EVfxEffectKind): IPooledRig {
    const group = new THREE.Group();
    group.visible = false;
    const materials: THREE.ShaderMaterial[] = [];
    const ribbonBuffers: DynamicRibbonBuffer[] = [];
    const pathCaches: IFlatPathCache[] = [];
    const extraMeshes: THREE.Mesh[] = [];
    let primaryMesh: THREE.Mesh | null = null;
    let secondaryMesh: THREE.Mesh | null = null;
    let tertiaryMesh: THREE.Mesh | null = null;
    let quaternaryMesh: THREE.Mesh | null = null;
    let moteEmitter: IMoteEmitterState | null = null;

    switch (kind) {
      case EVfxEffectKind.LandingShockwave:
      case EVfxEffectKind.RevealSigil: {
        const ringMat = createShockwaveRingMaterial(this.energyFamily);
        primaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, ringMat);
        primaryMesh.renderOrder = 22;
        group.add(primaryMesh);
        materials.push(ringMat);

        const ringMat2 = createShockwaveRingMaterial(this.energyFamily);
        secondaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, ringMat2);
        secondaryMesh.renderOrder = 21;
        group.add(secondaryMesh);
        materials.push(ringMat2);

        moteEmitter = createMoteEmitterState(EMotePatternKind.Burst, 28, 1.1, 0.16, 1337);
        break;
      }

      case EVfxEffectKind.StandeePedestal: {
        const pedMat = createStandeePedestalMaterial(this.energyFamily);
        primaryMesh = new THREE.Mesh(this.sharedGeos.unitPedestalQuad, pedMat);
        primaryMesh.renderOrder = 19;
        group.add(primaryMesh);
        materials.push(pedMat);
        break;
      }

      case EVfxEffectKind.MythicPillar: {
        const pillarMat = createMythicPillarMaterial(this.energyFamily);
        primaryMesh = new THREE.Mesh(this.sharedGeos.unitPillar, pillarMat);
        primaryMesh.renderOrder = 28;
        group.add(primaryMesh);
        materials.push(pillarMat);

        const ringMat = createShockwaveRingMaterial(this.energyFamily);
        secondaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, ringMat);
        secondaryMesh.renderOrder = 22;
        group.add(secondaryMesh);
        materials.push(ringMat);

        const ringMat2 = createShockwaveRingMaterial(this.energyFamily);
        tertiaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, ringMat2);
        tertiaryMesh.renderOrder = 23;
        group.add(tertiaryMesh);
        materials.push(ringMat2);

        moteEmitter = createMoteEmitterState(EMotePatternKind.Burst, 34, 1.45, 0.18, 2111);
        break;
      }

      case EVfxEffectKind.CardAura: {
        const auraMat = createCardAuraMaterial(this.energyFamily);
        primaryMesh = new THREE.Mesh(this.sharedGeos.unitAuraQuad, auraMat);
        primaryMesh.renderOrder = 18;
        group.add(primaryMesh);
        materials.push(auraMat);

        moteEmitter = createMoteEmitterState(EMotePatternKind.LoopOrbit, 14, 0.85, 0.13, 4242);
        break;
      }

      case EVfxEffectKind.SelectionRing: {
        const selMat = createSelectionRingMaterial(this.energyFamily);
        primaryMesh = new THREE.Mesh(this.sharedGeos.unitAuraQuad, selMat);
        primaryMesh.renderOrder = 20;
        group.add(primaryMesh);
        materials.push(selMat);
        break;
      }

      case EVfxEffectKind.WardDome: {
        const wardMat = createWardHexDomeMaterial(this.energyFamily);
        primaryMesh = new THREE.Mesh(this.sharedGeos.unitDome, wardMat);
        primaryMesh.renderOrder = 24;
        group.add(primaryMesh);
        materials.push(wardMat);
        break;
      }

      case EVfxEffectKind.SleepMotes: {
        moteEmitter = createMoteEmitterState(
          EMotePatternKind.LoopOrbit,
          12,
          0.65,
          0.12,
          5501,
          EVfxEnergyFamily.Cold,
        );
        break;
      }

      case EVfxEffectKind.SpellRibbon: {
        const rBuf = new DynamicRibbonBuffer(MAX_RIBBON_SAMPLES);
        ribbonBuffers.push(rBuf);
        const ribbonMat = createRibbonKernelMaterial(this.energyFamily, ERibbonLateralMode.Frame, false);
        primaryMesh = new THREE.Mesh(rBuf.geometry, ribbonMat);
        primaryMesh.renderOrder = 26;
        group.add(primaryMesh);
        materials.push(ribbonMat);

        const impactMat = createShockwaveRingMaterial(this.energyFamily);
        secondaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, impactMat);
        secondaryMesh.renderOrder = 23;
        secondaryMesh.visible = false;
        group.add(secondaryMesh);
        materials.push(impactMat);

        moteEmitter = createMoteEmitterState(EMotePatternKind.Burst, 22, 1.05, 0.15, 6103);
        break;
      }

      case EVfxEffectKind.CombatClash: {
        const trailBuf = new DynamicRibbonBuffer(MAX_RIBBON_SAMPLES);
        ribbonBuffers.push(trailBuf);
        const trailMat = createRibbonKernelMaterial(this.energyFamily, ERibbonLateralMode.Frame, false);
        primaryMesh = new THREE.Mesh(trailBuf.geometry, trailMat);
        primaryMesh.renderOrder = 26;
        group.add(primaryMesh);
        materials.push(trailMat);

        const waveMat = createShockwaveRingMaterial(this.energyFamily);
        secondaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, waveMat);
        secondaryMesh.renderOrder = 23;
        secondaryMesh.visible = false;
        group.add(secondaryMesh);
        materials.push(waveMat);

        const windMat = createShockwaveRingMaterial(this.energyFamily);
        tertiaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, windMat);
        tertiaryMesh.renderOrder = 21;
        group.add(tertiaryMesh);
        materials.push(windMat);

        const slashMat = createImpactSlashMaterial(this.energyFamily);
        quaternaryMesh = new THREE.Mesh(this.sharedGeos.unitVerticalQuad, slashMat);
        quaternaryMesh.renderOrder = 29;
        quaternaryMesh.visible = false;
        group.add(quaternaryMesh);
        materials.push(slashMat);

        moteEmitter = createMoteEmitterState(EMotePatternKind.ShatterShards, 26, 1.25, 0.16, 7109);
        break;
      }

      case EVfxEffectKind.SpellCast: {
        // 3 pre-allocated DynamicRibbonBuffers (primary + 2 MultiMissile), zero runtime BufferGeometry allocs
        const buf0 = new DynamicRibbonBuffer(MAX_RIBBON_SAMPLES);
        const buf1 = new DynamicRibbonBuffer(MAX_RIBBON_SAMPLES);
        const buf2 = new DynamicRibbonBuffer(MAX_RIBBON_SAMPLES);
        ribbonBuffers.push(buf0, buf1, buf2);
        pathCaches.push(createFlatPathCache());

        // Single ribbon material supports both ArcBolt (uBoltMode=0) and LightningBeam (uBoltMode=1)
        const mat0 = createRibbonKernelMaterial(this.energyFamily, ERibbonLateralMode.Frame, false);
        primaryMesh = new THREE.Mesh(buf0.geometry, mat0);
        primaryMesh.renderOrder = 26;
        group.add(primaryMesh);
        materials.push(mat0);

        const mat1 = createRibbonKernelMaterial(this.energyFamily, ERibbonLateralMode.Frame, false);
        const missile1 = new THREE.Mesh(buf1.geometry, mat1);
        missile1.renderOrder = 26;
        missile1.visible = false;
        group.add(missile1);
        materials.push(mat1);

        const mat2 = createRibbonKernelMaterial(this.energyFamily, ERibbonLateralMode.Frame, false);
        const missile2 = new THREE.Mesh(buf2.geometry, mat2);
        missile2.renderOrder = 26;
        missile2.visible = false;
        group.add(missile2);
        materials.push(mat2);

        const orbMat = createConditionShellMaterial(this.energyFamily);
        const orbMesh = new THREE.Mesh(this.sharedGeos.unitSphere, orbMat);
        orbMesh.renderOrder = 28;
        orbMesh.visible = false;
        group.add(orbMesh);
        materials.push(orbMat);
        extraMeshes.push(missile1, missile2, orbMesh);

        const shellMat = createConditionShellMaterial(this.energyFamily);
        secondaryMesh = new THREE.Mesh(this.sharedGeos.unitDome, shellMat);
        secondaryMesh.renderOrder = 27;
        secondaryMesh.visible = false;
        group.add(secondaryMesh);
        materials.push(shellMat);

        const originMat = createShockwaveRingMaterial(this.energyFamily);
        tertiaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, originMat);
        tertiaryMesh.renderOrder = 21;
        group.add(tertiaryMesh);
        materials.push(originMat);

        const decalMat = createAreaDecalMaterial(this.energyFamily);
        quaternaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, decalMat);
        quaternaryMesh.renderOrder = 22;
        quaternaryMesh.visible = false;
        group.add(quaternaryMesh);
        materials.push(decalMat);

        moteEmitter = createMoteEmitterState(EMotePatternKind.Burst, 28, 1.35, 0.17, 8117);
        break;
      }

      case EVfxEffectKind.CounterFizzle: {
        const buf = new DynamicRibbonBuffer(MAX_RIBBON_SAMPLES);
        ribbonBuffers.push(buf);
        const ribbonMat = createRibbonKernelMaterial(this.energyFamily, ERibbonLateralMode.Frame, false);
        primaryMesh = new THREE.Mesh(buf.geometry, ribbonMat);
        primaryMesh.renderOrder = 26;
        group.add(primaryMesh);
        materials.push(ribbonMat);

        const barrierMat = createCounterSigilMaterial(this.energyFamily);
        secondaryMesh = new THREE.Mesh(this.sharedGeos.unitVerticalQuad, barrierMat);
        secondaryMesh.renderOrder = 29;
        secondaryMesh.visible = false;
        group.add(secondaryMesh);
        materials.push(barrierMat);

        moteEmitter = createMoteEmitterState(EMotePatternKind.ShatterShards, 26, 1.1, 0.15, 9127);
        break;
      }

      case EVfxEffectKind.BuffSpiral: {
        const matA = createRibbonKernelMaterial(this.energyFamily, ERibbonLateralMode.Frame, false);
        primaryMesh = new THREE.Mesh(this.sharedGeos.unitHelixA, matA);
        primaryMesh.renderOrder = 26;
        group.add(primaryMesh);
        materials.push(matA);

        const matB = createRibbonKernelMaterial(this.energyFamily, ERibbonLateralMode.Frame, false);
        secondaryMesh = new THREE.Mesh(this.sharedGeos.unitHelixB, matB);
        secondaryMesh.renderOrder = 26;
        group.add(secondaryMesh);
        materials.push(matB);

        const ringMat = createShockwaveRingMaterial(this.energyFamily);
        tertiaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, ringMat);
        tertiaryMesh.renderOrder = 22;
        group.add(tertiaryMesh);
        materials.push(ringMat);

        moteEmitter = createMoteEmitterState(EMotePatternKind.Burst, 22, 1.05, 0.16, 1021);
        break;
      }

      case EVfxEffectKind.BuffPulse: {
        const ringMat = createShockwaveRingMaterial(this.energyFamily);
        primaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, ringMat);
        primaryMesh.renderOrder = 21;
        group.add(primaryMesh);
        materials.push(ringMat);

        const shellMat = createConditionShellMaterial(this.energyFamily);
        secondaryMesh = new THREE.Mesh(this.sharedGeos.unitDome, shellMat);
        secondaryMesh.renderOrder = 24;
        group.add(secondaryMesh);
        materials.push(shellMat);

        moteEmitter = createMoteEmitterState(EMotePatternKind.Burst, 20, 1.05, 0.15, 1131);
        break;
      }

      case EVfxEffectKind.BanishDissolve: {
        const ringMat = createShockwaveRingMaterial(this.energyFamily);
        primaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, ringMat);
        primaryMesh.renderOrder = 21;
        group.add(primaryMesh);
        materials.push(ringMat);

        moteEmitter = createMoteEmitterState(EMotePatternKind.ShatterShards, 28, 1.25, 0.16, 1241);
        break;
      }

      case EVfxEffectKind.GraveyardSettle: {
        const ringMat = createShockwaveRingMaterial(this.energyFamily);
        primaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, ringMat);
        primaryMesh.renderOrder = 21;
        group.add(primaryMesh);
        materials.push(ringMat);

        moteEmitter = createMoteEmitterState(EMotePatternKind.Burst, 18, 0.9, 0.14, 1351);
        break;
      }

      case EVfxEffectKind.DiscardTrail: {
        const buf = new DynamicRibbonBuffer(MAX_RIBBON_SAMPLES);
        ribbonBuffers.push(buf);
        const ribbonMat = createRibbonKernelMaterial(this.energyFamily, ERibbonLateralMode.Frame, false);
        primaryMesh = new THREE.Mesh(buf.geometry, ribbonMat);
        primaryMesh.renderOrder = 25;
        group.add(primaryMesh);
        materials.push(ribbonMat);

        moteEmitter = createMoteEmitterState(EMotePatternKind.Burst, 14, 0.85, 0.14, 1461);
        break;
      }

      case EVfxEffectKind.BounceSwirl: {
        const swirlMat = createBounceSwirlMaterial(this.energyFamily);
        primaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, swirlMat);
        primaryMesh.renderOrder = 23;
        group.add(primaryMesh);
        materials.push(swirlMat);

        moteEmitter = createMoteEmitterState(EMotePatternKind.Burst, 18, 1.05, 0.15, 1571);
        break;
      }

      case EVfxEffectKind.DeckShuffle: {
        const ringMat = createShockwaveRingMaterial(this.energyFamily);
        primaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, ringMat);
        primaryMesh.renderOrder = 22;
        group.add(primaryMesh);
        materials.push(ringMat);

        moteEmitter = createMoteEmitterState(EMotePatternKind.Burst, 18, 0.95, 0.14, 1681);
        break;
      }

      case EVfxEffectKind.TutorPillar: {
        const pillarMat = createMythicPillarMaterial(this.energyFamily);
        primaryMesh = new THREE.Mesh(this.sharedGeos.unitPillar, pillarMat);
        primaryMesh.renderOrder = 24;
        group.add(primaryMesh);
        materials.push(pillarMat);

        const ringMat = createShockwaveRingMaterial(this.energyFamily);
        secondaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, ringMat);
        secondaryMesh.renderOrder = 22;
        group.add(secondaryMesh);
        materials.push(ringMat);

        moteEmitter = createMoteEmitterState(EMotePatternKind.Burst, 26, 1.25, 0.16, 1791);
        break;
      }

      case EVfxEffectKind.TurnUntapWave: {
        const waveMat = createTurnWaveMaterial(this.energyFamily);
        primaryMesh = new THREE.Mesh(this.sharedGeos.unitQuad, waveMat);
        primaryMesh.renderOrder = 22;
        group.add(primaryMesh);
        materials.push(waveMat);

        moteEmitter = createMoteEmitterState(EMotePatternKind.Burst, 24, 2.4, 0.16, 1891);
        break;
      }

      case EVfxEffectKind.DrawSpark:
      default: {
        moteEmitter = createMoteEmitterState(EMotePatternKind.Burst, 16, 0.85, 0.14, 1991);
        break;
      }
    }

    return {
      kind,
      group,
      primaryMesh,
      secondaryMesh,
      tertiaryMesh,
      quaternaryMesh,
      extraMeshes,
      ribbonBuffers,
      pathCaches,
      moteEmitter,
      materials,
      inUse: false,
      handle: null,
      cost: 10,
      priority: 50,
      spawnOrder: 0,
      fadeOutMs: 0,
      fadeElapsedMs: 0,
      fadingOut: false,
      lastProgress: 0,
      lastStrobeTick: -1,
    };
  }

  private rebuildRibbonGeometryInPlace(rig: IPooledRig, anchors: IRibbonAnchors): void {
    if (rig.ribbonBuffers.length === 0) return;
    const segments =
      this.detailTier === EDetailTier.Low ? 16 : this.detailTier === EDetailTier.Medium ? 28 : 44;
    const sampleCount = writeArcSamplesInPlace(
      anchors.start,
      anchors.end,
      anchors.arcLift,
      anchors.lateralSwing,
      segments,
      _scratchPos,
      _scratchTan,
      _scratchNorm,
      _scratchBin,
      _scratchAlong,
    );
    const width = rig.kind === EVfxEffectKind.DiscardTrail ? 0.18 : this.ribbonWidth;
    rig.ribbonBuffers[0].writeFromFlatArrays(
      _scratchPos,
      _scratchTan,
      _scratchBin,
      _scratchAlong,
      sampleCount,
      width,
      ERibbonLateralMode.Frame,
      true,
    );
  }

  private updateLightningStrobeInPlace(
    rig: IPooledRig,
    cfg: ISpellCastConfig,
    elapsedMs: number,
  ): void {
    const cache = rig.pathCaches[0];
    const buf = rig.ribbonBuffers[0];
    if (!cache || !buf || cache.sampleCount < 2) return;
    applyBoltJitterInPlace(
      cache.pos,
      cache.norm,
      cache.bin,
      cache.along,
      cache.sampleCount,
      cfg.spec.jitterAmp || 0.34,
      elapsedMs,
      20,
      cfg.seed,
      _scratchJitterPos,
    );
    buf.writeFromFlatArrays(
      _scratchJitterPos,
      cache.tan,
      cache.bin,
      cache.along,
      cache.sampleCount,
      cfg.spec.ribbonWidth || 0.19,
      ERibbonLateralMode.Frame,
      true,
    );
  }

  private rebuildSpellCastGeometriesInPlace(
    rig: IPooledRig,
    cfg: ISpellCastConfig,
    elapsedMs: number,
  ): void {
    if (!rig.primaryMesh || rig.ribbonBuffers.length === 0) return;
    const { spec, origin, target } = cfg;
    const segs =
      this.detailTier === EDetailTier.Low ? 16 : this.detailTier === EDetailTier.Medium ? 28 : 40;
    const mat0 = rig.primaryMesh.material as THREE.ShaderMaterial;

    if (spec.deliveryKind === ESpellDeliveryKind.LightningBeam) {
      if (mat0.uniforms.uBoltMode) mat0.uniforms.uBoltMode.value = 1.0;
      const cache = rig.pathCaches[0];
      if (cache) {
        cache.sampleCount = writeLineSamplesInPlace(
          origin,
          target,
          Math.min(28, segs),
          cache.pos,
          cache.tan,
          cache.norm,
          cache.bin,
          cache.along,
        );
        this.updateLightningStrobeInPlace(rig, cfg, elapsedMs);
      }
      return;
    }

    if (mat0.uniforms.uBoltMode) mat0.uniforms.uBoltMode.value = 0.0;

    if (spec.deliveryKind === ESpellDeliveryKind.MultiMissile) {
      const mSegs = Math.max(14, segs - 8);
      const width = spec.ribbonWidth || 0.16;
      for (let i = 0; i < 3; i++) {
        const buf = rig.ribbonBuffers[i];
        if (!buf) continue;
        const swing = i === 0 ? -1.1 : i === 1 ? 0.05 : 1.15;
        const liftMul = i === 0 ? 0.85 : i === 1 ? 1.18 : 0.92;
        const count = writeArcSamplesInPlace(
          origin,
          target,
          spec.arcLift * liftMul,
          swing,
          mSegs,
          _scratchPos,
          _scratchTan,
          _scratchNorm,
          _scratchBin,
          _scratchAlong,
        );
        buf.writeFromFlatArrays(
          _scratchPos,
          _scratchTan,
          _scratchBin,
          _scratchAlong,
          count,
          width,
          ERibbonLateralMode.Frame,
          true,
        );
      }
      return;
    }

    // Standard ArcBolt (Arcane Bolt / Fireball)
    const width = Math.max(spec.ribbonWidth, this.ribbonWidth);
    const count = writeArcSamplesInPlace(
      origin,
      target,
      spec.arcLift,
      0.35,
      segs,
      _scratchPos,
      _scratchTan,
      _scratchNorm,
      _scratchBin,
      _scratchAlong,
    );
    rig.ribbonBuffers[0].writeFromFlatArrays(
      _scratchPos,
      _scratchTan,
      _scratchBin,
      _scratchAlong,
      count,
      width,
      ERibbonLateralMode.Frame,
      true,
    );
  }

  private applyDetailBudgetToRig(rig: IPooledRig): void {
    const isSinglePass = this.detailTier <= EDetailTier.Medium;
    for (let m = 0; m < rig.materials.length; m++) {
      const uSinglePass = rig.materials[m].uniforms.uSinglePass;
      if (uSinglePass) {
        uSinglePass.value = isSinglePass ? 1.0 : 0.0;
      }
    }
    if (rig.secondaryMesh && rig.kind === EVfxEffectKind.LandingShockwave) {
      const raritySpec = resolveRaritySpec(this.rarityTier);
      rig.secondaryMesh.visible =
        raritySpec.ringCount >= 2 && this.detailTier >= EDetailTier.Medium;
    }
    if (rig.moteEmitter) {
      rig.moteEmitter.enabled = this.detailTier >= EDetailTier.Medium;
    }
  }

  // -------------------------------------------------------------------------
  // Layer 5 Pure-Data Composable Recipe Runner (Consumes L1–L4 Kernels Only)
  // -------------------------------------------------------------------------

  private spawnComposableRecipe(instance: IVfxInstance, recipe: IEffectRecipeSpec): void {
    // Enforce ORC maxBudgetCost via automatic stealing before activating
    this.enforceBudgetBeforeSpawn(recipe.cost);

    const rig = this.acquireComposableRig(recipe);
    rig.inUse = true;
    rig.handle = instance.handle;
    rig.cost = recipe.cost;
    rig.priority = recipe.priority;
    rig.spawnOrder = ++this.spawnCounter;
    rig.fadingOut = false;
    rig.fadeOutMs = 0;
    rig.fadeElapsedMs = 0;
    rig.group.visible = true;

    let anchors = this.recipeAnchorsByHandle.get(instance.handle);
    if (!anchors) {
      anchors = {
        origin: { x: instance.position.x, y: instance.position.y, z: instance.position.z },
        target: { x: instance.position.x, y: instance.position.y, z: instance.position.z },
        seed: 9101,
      };
      this.recipeAnchorsByHandle.set(instance.handle, anchors);
    }
    this.rebuildComposablePaths(rig, anchors);
    this.applyDetailBudgetToComposableRig(rig);
    this.activeComposableByHandle.set(instance.handle, rig);
    this.updateComposableRig(rig, instance);
  }

  private acquireComposableRig(recipe: IEffectRecipeSpec): IComposableRecipeRig {
    for (let i = 0; i < this.composablePool.length; i++) {
      const candidate = this.composablePool[i];
      if (!candidate.inUse && candidate.recipeSlug === recipe.slug) {
        return candidate;
      }
    }
    this.runtimeAllocations += 1;
    const created = this.buildComposableRig(recipe);
    this.composablePool.push(created);
    this.root.add(created.group);
    return created;
  }

  private buildComposableRig(recipe: IEffectRecipeSpec): IComposableRecipeRig {
    const group = new THREE.Group();
    group.name = `orc_l5_${recipe.slug}`;
    group.visible = false;

    const stages: IComposableStageRuntime[] = [];

    for (let i = 0; i < recipe.stages.length; i++) {
      const spec = recipe.stages[i];
      const stageFamily: EVfxEnergyFamily =
        spec.familyOverride > 0
          ? (spec.familyOverride as EVfxEnergyFamily)
          : recipe.lockDefaultFamily
            ? recipe.defaultFamily
            : this.energyFamily;

      let ribbon: RibbonKernel | null = null;
      let decal: DecalRingKernel | null = null;
      let shell: ShellKernel | null = null;
      let moteEmitter: IMoteEmitterState | null = null;
      let pathCache: IFlatPathCache | null = null;

      switch (spec.kernel) {
        case EKernelKind.Ribbon: {
          pathCache = createFlatPathCache();
          if (spec.pathMode === ERibbonPathMode.Helix) {
            pathCache.sampleCount = writeHelixSamplesInPlace(
              _scratchZeroVec,
              0.86,
              Math.max(0.8, spec.arcLift),
              spec.helixTurns,
              spec.helixPhase,
              32,
              pathCache.pos,
              pathCache.tan,
              pathCache.norm,
              pathCache.bin,
              pathCache.along,
            );
          } else {
            pathCache.sampleCount = writeArcSamplesInPlace(
              _defaultOrigin,
              _defaultTarget,
              spec.arcLift,
              spec.lateralSwing,
              28,
              pathCache.pos,
              pathCache.tan,
              pathCache.norm,
              pathCache.bin,
              pathCache.along,
            );
          }
          ribbon = new RibbonKernel(null, {
            lateralMode: spec.lateralMode,
            halfWidth: spec.ribbonWidth,
            taperEnds: true,
            boltStyle: spec.boltJitter > 0.001,
            family: stageFamily,
          });
          ribbon.updatePathFlat(
            pathCache.pos,
            pathCache.tan,
            pathCache.norm,
            pathCache.bin,
            pathCache.along,
            pathCache.sampleCount,
            spec.ribbonWidth,
          );
          group.add(ribbon.mesh);
          break;
        }

        case EKernelKind.DecalRing: {
          const vertical =
            spec.decalStyle === EDecalStyle.CounterHex ||
            spec.decalStyle === EDecalStyle.ImpactSlash;
          decal = new DecalRingKernel(
            {
              style: spec.decalStyle,
              areaShape: spec.areaShape,
              innerRadius: spec.innerRadius,
              outerRadius: spec.outerRadius,
              vertical,
              family: stageFamily,
            },
            vertical ? this.sharedGeos.unitVerticalQuad : this.sharedGeos.unitQuad,
          );
          group.add(decal.mesh);
          break;
        }

        case EKernelKind.Shell: {
          const sharedGeo =
            spec.shellShape === EShellShapeKind.Pillar
              ? this.sharedGeos.unitPillar
              : spec.shellShape === EShellShapeKind.Sphere
                ? this.sharedGeos.unitSphere
                : this.sharedGeos.unitDome;
          shell = new ShellKernel(
            {
              shape: spec.shellShape,
              family: stageFamily,
            },
            sharedGeo,
          );
          group.add(shell.mesh);
          break;
        }

        case EKernelKind.MoteSwarm: {
          // Batched directly into the single-draw-call GlobalMoteBatcher (zero extra InstancedMesh!)
          moteEmitter = createMoteEmitterState(
            spec.motePattern,
            Math.max(6, spec.moteCount),
            spec.moteSpread,
            spec.moteSize,
            4100 + i * 131,
            spec.familyOverride,
          );
          break;
        }

        default:
          break;
      }

      stages.push({
        spec,
        ribbon,
        decal,
        shell,
        moteEmitter,
        pathCache,
        lastStrobeTick: -1,
      });
    }

    return {
      recipeSlug: recipe.slug,
      recipe,
      group,
      stages,
      inUse: false,
      handle: null,
      cost: recipe.cost,
      priority: recipe.priority,
      spawnOrder: 0,
      fadeOutMs: 0,
      fadeElapsedMs: 0,
      fadingOut: false,
    };
  }

  private rebuildComposablePaths(rig: IComposableRecipeRig, anchors: IRecipeAnchors): void {
    const segs =
      this.detailTier === EDetailTier.Low ? 16 : this.detailTier === EDetailTier.Medium ? 28 : 40;
    for (let i = 0; i < rig.stages.length; i++) {
      const st = rig.stages[i];
      if (!st.ribbon || !st.pathCache) continue;
      const spec = st.spec;
      const cache = st.pathCache;

      if (spec.pathMode === ERibbonPathMode.Helix) {
        cache.sampleCount = writeHelixSamplesInPlace(
          _scratchZeroVec,
          0.86,
          Math.max(0.8, spec.arcLift),
          spec.helixTurns,
          spec.helixPhase,
          segs,
          cache.pos,
          cache.tan,
          cache.norm,
          cache.bin,
          cache.along,
        );
      } else if (spec.pathMode === ERibbonPathMode.Catenary) {
        cache.sampleCount = writeCatenarySamplesInPlace(
          anchors.origin,
          anchors.target,
          spec.arcLift * 0.4,
          segs,
          cache.pos,
          cache.tan,
          cache.norm,
          cache.bin,
          cache.along,
        );
      } else if (spec.pathMode === ERibbonPathMode.Line) {
        cache.sampleCount = writeLineSamplesInPlace(
          anchors.origin,
          anchors.target,
          segs,
          cache.pos,
          cache.tan,
          cache.norm,
          cache.bin,
          cache.along,
        );
      } else {
        cache.sampleCount = writeArcSamplesInPlace(
          anchors.origin,
          anchors.target,
          spec.arcLift,
          spec.lateralSwing,
          segs,
          cache.pos,
          cache.tan,
          cache.norm,
          cache.bin,
          cache.along,
        );
      }

      st.lastStrobeTick = -1;
      st.ribbon.updatePathFlat(
        cache.pos,
        cache.tan,
        cache.norm,
        cache.bin,
        cache.along,
        cache.sampleCount,
        spec.ribbonWidth,
        spec.boltJitter,
        0,
        spec.boltHz,
        anchors.seed,
      );
    }
  }

  private writeStageAnchorPositionInPlace(
    anchorKind: EStageAnchorKind,
    anchors: IRecipeAnchors,
    out: IVector3,
  ): void {
    switch (anchorKind) {
      case EStageAnchorKind.Target:
        out.x = anchors.target.x;
        out.y = anchors.target.y;
        out.z = anchors.target.z;
        return;
      case EStageAnchorKind.Midpoint:
        out.x = (anchors.origin.x + anchors.target.x) * 0.5;
        out.y = (anchors.origin.y + anchors.target.y) * 0.5;
        out.z = (anchors.origin.z + anchors.target.z) * 0.5;
        return;
      case EStageAnchorKind.WorldCenter:
        out.x = 0;
        out.y = 0.02;
        out.z = 0;
        return;
      case EStageAnchorKind.Origin:
      default:
        out.x = anchors.origin.x;
        out.y = anchors.origin.y;
        out.z = anchors.origin.z;
    }
  }

  private updateComposableRig(rig: IComposableRecipeRig, instance: IVfxInstance): void {
    const p = clamp01(instance.progress);
    const timeSec = instance.elapsedMs * 0.001 * Math.max(0.05, instance.style.speed);
    const scaleMul = Math.max(0.05, instance.style.scale);
    const allowShells = this.detailTier >= EDetailTier.Medium;

    let fadeScalar = 1.0;
    if (rig.fadingOut && rig.fadeOutMs > 0) {
      fadeScalar = Math.max(0, 1 - rig.fadeElapsedMs / rig.fadeOutMs);
      if (fadeScalar <= 0.001) {
        this.releaseRig(instance.handle);
        return;
      }
    }

    const finalOpacity = instance.style.opacity * fadeScalar;
    const anchors = this.recipeAnchorsByHandle.get(instance.handle);
    const orig = anchors ? anchors.origin : instance.position;
    const targ = anchors ? anchors.target : instance.position;
    const seed = anchors ? anchors.seed : 9101;
    const isLooping = rig.recipe.durationMs <= 0;

    for (let i = 0; i < rig.stages.length; i++) {
      const st = rig.stages[i];
      const spec = st.spec;
      const stageP = isLooping ? p : remapStageProgress(p, spec.start01, spec.end01);
      const visible = isLooping
        ? true
        : p >= spec.start01 && p <= spec.end01 && stageP > 0.0005 && stageP < 0.9995;

      const stageFamily: EVfxEnergyFamily =
        spec.familyOverride > 0
          ? (spec.familyOverride as EVfxEnergyFamily)
          : rig.recipe.lockDefaultFamily
            ? rig.recipe.defaultFamily
            : this.energyFamily;
      const palette = resolveEnergyPalette(stageFamily);
      if (anchors) {
        this.writeStageAnchorPositionInPlace(spec.anchor, anchors, _scratchAnchor);
      } else {
        _scratchAnchor.x = orig.x;
        _scratchAnchor.y = orig.y;
        _scratchAnchor.z = orig.z;
      }
      const intensity = spec.intensity * this.auraIntensity;

      if (st.decal) {
        st.decal.mesh.visible = visible;
        if (visible) {
          st.decal.setPalette(palette, instance.style.tint);
          const easeOut = 1 - Math.pow(1 - stageP, 2.2);
          const s = (spec.scaleStart + (spec.scaleEnd - spec.scaleStart) * easeOut) * scaleMul;
          st.decal.mesh.position.set(
            _scratchAnchor.x,
            _scratchAnchor.y + spec.offsetY,
            _scratchAnchor.z,
          );
          if (
            spec.decalStyle === EDecalStyle.ImpactSlash ||
            spec.decalStyle === EDecalStyle.CounterHex
          ) {
            const yaw = Math.atan2(targ.x - orig.x, targ.z - orig.z);
            st.decal.mesh.rotation.set(0, yaw, 0);
            st.decal.mesh.scale.set(s, s, 1);
          } else {
            st.decal.mesh.rotation.set(0, stageP * spec.spinRad, 0);
            st.decal.mesh.scale.set(s, 1, s);
          }
          st.decal.updateUniforms(stageP, timeSec, finalOpacity, intensity, seed);
        }
      }

      if (st.shell) {
        st.shell.mesh.visible = visible && allowShells;
        if (st.shell.mesh.visible) {
          st.shell.setPalette(palette, instance.style.tint);
          st.shell.mesh.position.set(
            _scratchAnchor.x,
            _scratchAnchor.y + spec.offsetY,
            _scratchAnchor.z,
          );
          if (spec.shellShape === EShellShapeKind.Pillar) {
            const bell = Math.sin(stageP * Math.PI);
            const w = (spec.scaleStart + (spec.scaleEnd - spec.scaleStart) * bell) * scaleMul;
            st.shell.mesh.scale.set(w, (0.82 + stageP * 0.34) * scaleMul, w);
          } else if (spec.shellShape === EShellShapeKind.WardHex) {
            const breathe = 1.0 + Math.sin(timeSec * 2.4) * 0.03;
            st.shell.mesh.scale.set(
              spec.scaleStart * breathe * scaleMul,
              0.82 * breathe * scaleMul,
              spec.scaleStart * 1.32 * breathe * scaleMul,
            );
          } else {
            const bell = Math.sin(stageP * Math.PI);
            const baseMul = spec.shellShape === EShellShapeKind.Sphere ? 0.32 : 1.0;
            const s =
              (spec.scaleStart + (spec.scaleEnd - spec.scaleStart) * bell) * scaleMul * baseMul;
            st.shell.mesh.scale.set(s, s * 0.85, s);
          }
          st.shell.updateUniforms(stageP, timeSec, finalOpacity, intensity, seed);
        }
      }

      if (st.ribbon) {
        st.ribbon.mesh.visible = visible;
        if (visible) {
          st.ribbon.setPalette(palette, instance.style.tint);
          if (spec.pathMode === ERibbonPathMode.Helix) {
            st.ribbon.mesh.position.set(
              _scratchAnchor.x,
              _scratchAnchor.y + spec.offsetY,
              _scratchAnchor.z,
            );
            st.ribbon.mesh.rotation.set(0, stageP * spec.spinRad, 0);
          } else {
            st.ribbon.mesh.position.set(0, 0, 0);
            st.ribbon.mesh.rotation.set(0, 0, 0);
            if (spec.boltJitter > 0.001 && st.pathCache && st.pathCache.sampleCount >= 2) {
              const hz = Math.max(1, spec.boltHz);
              const strobeTick = Math.floor(instance.elapsedMs * 0.001 * hz);
              if (strobeTick !== st.lastStrobeTick) {
                st.lastStrobeTick = strobeTick;
                st.ribbon.updatePathFlat(
                  st.pathCache.pos,
                  st.pathCache.tan,
                  st.pathCache.norm,
                  st.pathCache.bin,
                  st.pathCache.along,
                  st.pathCache.sampleCount,
                  spec.ribbonWidth,
                  spec.boltJitter,
                  instance.elapsedMs,
                  hz,
                  seed,
                );
              }
            }
          }
          st.ribbon.updateUniforms(stageP, timeSec, finalOpacity, intensity, seed);
        }
      }

      if (st.moteEmitter) {
        st.moteEmitter.visible = visible && this.detailTier >= EDetailTier.Medium;
        if (st.moteEmitter.visible) {
          st.moteEmitter.origin.x = _scratchAnchor.x;
          st.moteEmitter.origin.y = _scratchAnchor.y + spec.offsetY;
          st.moteEmitter.origin.z = _scratchAnchor.z;
          st.moteEmitter.progress = stageP;
          st.moteEmitter.timeSec = timeSec;
          st.moteEmitter.opacity = finalOpacity;
          st.moteEmitter.intensity = intensity;
          st.moteEmitter.tint.r = instance.style.tint.r;
          st.moteEmitter.tint.g = instance.style.tint.g;
          st.moteEmitter.tint.b = instance.style.tint.b;
          st.moteEmitter.tint.a = instance.style.tint.a;
        }
      }
    }

    this.motesDirty = true;
  }

  private applyDetailBudgetToComposableRig(rig: IComposableRecipeRig): void {
    const isSinglePass = this.detailTier <= EDetailTier.Medium;
    const allowShells = this.detailTier >= EDetailTier.Medium;
    for (let i = 0; i < rig.stages.length; i++) {
      const st = rig.stages[i];
      if (st.ribbon) {
        st.ribbon.setSinglePass(isSinglePass);
      }
      if (st.shell && !allowShells) {
        st.shell.mesh.visible = false;
      }
      if (st.moteEmitter) {
        st.moteEmitter.enabled = this.detailTier >= EDetailTier.Medium;
      }
    }
  }
}
