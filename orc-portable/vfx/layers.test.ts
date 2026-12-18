import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  EDecalStyle,
  EDetailTier,
  EKernelKind,
  EMotePatternKind,
  ERibbonLateralMode,
  EShellShapeKind,
  ESpellAreaShape,
  EVfxEnergyFamily,
  type IVfxInstance,
} from '../contracts';
import {
  attackDecay,
  flicker,
  hashSeed,
  L1_ENVELOPES_GLSL_COMMON,
  pinnedEnvelope,
  quantise,
  remapStageProgress,
} from './l1-envelopes';
import {
  ENERGY_PALETTES,
  energyRamp,
  L2_SURFACES_GLSL_COMMON,
  toonRamp,
} from './l2-surfaces';
import {
  applyBoltJitterToSamples,
  catenaryPoint,
  createArcBezierCurve,
  createLinePathCurve,
  evaluatePathPoint,
  sampleCatenaryPath,
  sampleHelixPath,
  samplePath,
} from './l3-paths';
import {
  DecalRingKernel,
  MoteSwarmKernel,
  RibbonKernel,
  ShellKernel,
} from './l4-kernels';
import {
  createComposableEffectRecipes,
  resolveComposableRecipe,
  TCG_VFX_PACK,
} from './l5-recipes';
import { TcgVfxRealizer } from './tcg-realizer';

describe('ORC Five-Layer Composable VFX Architecture', () => {
  it('Layer 1: attackDecay, pinnedEnvelope, flicker, quantise, and hashSeed are pure and deterministic', () => {
    assert.equal(attackDecay(0, 0.1, 0.3), 0);
    assert.equal(attackDecay(1, 0.1, 0.3), 0);
    assert.equal(attackDecay(0.5, 0.1, 0.3), 1);

    assert.ok(Math.abs(pinnedEnvelope(0)) < 1e-6);
    assert.ok(Math.abs(pinnedEnvelope(1)) < 1e-6);
    assert.ok(Math.abs(pinnedEnvelope(0.5) - 1) < 1e-6);

    assert.equal(quantise(0.5, 4), 0.5);
    assert.equal(quantise(0.13, 4), 0.25);

    // Same seed/index/time produces identical values across peers
    assert.equal(hashSeed(1337, 42), hashSeed(1337, 42));
    assert.notEqual(hashSeed(1337, 42), hashSeed(1337, 43));
    assert.equal(flicker(250, 20, 7919), flicker(250, 20, 7919));

    assert.equal(remapStageProgress(0.1, 0.2, 0.8), -1);
    assert.equal(remapStageProgress(0.2, 0.2, 0.8), 0);
    assert.ok(Math.abs(remapStageProgress(0.5, 0.2, 0.8) - 0.5) < 1e-12);
    assert.equal(remapStageProgress(0.8, 0.2, 0.8), 1);
    assert.equal(remapStageProgress(0.9, 0.2, 0.8), -1);

    assert.ok(L1_ENVELOPES_GLSL_COMMON.includes('attackDecay'));
    assert.ok(L1_ENVELOPES_GLSL_COMMON.includes('pinnedEnvelope'));
  });

  it('Layer 2: energyRamp covers all 11 EVfxEnergyFamily values and exports single canonical GLSL chunk', () => {
    const allFamilies: EVfxEnergyFamily[] = [
      EVfxEnergyFamily.Arcane,
      EVfxEnergyFamily.Divine,
      EVfxEnergyFamily.Primal,
      EVfxEnergyFamily.Fire,
      EVfxEnergyFamily.Cold,
      EVfxEnergyFamily.Lightning,
      EVfxEnergyFamily.Acid,
      EVfxEnergyFamily.Necrotic,
      EVfxEnergyFamily.Radiant,
      EVfxEnergyFamily.Force,
      EVfxEnergyFamily.Poison,
    ];
    for (const fam of allFamilies) {
      assert.ok(ENERGY_PALETTES[fam], `Missing palette for family ${fam}`);
      const low = energyRamp(0.0, fam);
      const mid = energyRamp(0.5, fam);
      const high = energyRamp(1.0, fam);
      assert.ok(high.r >= low.r || high.g >= low.g || high.b >= low.b);
      assert.equal(mid.a, 1.0);
    }

    assert.equal(toonRamp(0.5, 4), 0.5);
    assert.ok(L2_SURFACES_GLSL_COMMON.includes('vec3 energyRamp('));
    assert.ok(L2_SURFACES_GLSL_COMMON.includes('float rimFresnel('));
    assert.ok(L2_SURFACES_GLSL_COMMON.includes('float stepAA('));
    assert.ok(L2_SURFACES_GLSL_COMMON.includes('float discRingMask('));
    assert.ok(L2_SURFACES_GLSL_COMMON.includes('float radialFalloff('));
    assert.ok(L2_SURFACES_GLSL_COMMON.includes('vec3 worleyDissolveMask('));
  });

  it('Layer 3: samplePath, catenaryPoint, sampleHelixPath, and applyBoltJitterToSamples preserve endpoint pins', () => {
    const a = { x: -2, y: 0.5, z: 2 };
    const b = { x: 2, y: 0.5, z: -2 };

    const curve = createArcBezierCurve(a, b, 1.5, 0.3);
    const sampled = samplePath(curve, 24);
    assert.equal(sampled.samples.length, 25);
    assert.ok(Math.abs(sampled.points[0].x - a.x) < 1e-4);
    assert.ok(Math.abs(sampled.points[24].x - b.x) < 1e-4);

    const midPt = evaluatePathPoint(curve, 0.5);
    assert.ok(midPt.position.y > 1.2);
    assert.equal(midPt.arc, 0.5);

    // Catenary pins exact endpoints and sags at midpoint
    const cat0 = catenaryPoint(a, b, 0.8, 0);
    const catMid = catenaryPoint(a, b, 0.8, 0.5);
    const cat1 = catenaryPoint(a, b, 0.8, 1);
    assert.deepEqual(cat0, a);
    assert.deepEqual(cat1, b);
    assert.ok(catMid.y < a.y - 0.7);

    const catSamples = sampleCatenaryPath(a, b, 0.5, 16);
    assert.equal(catSamples.samples.length, 17);

    // Bolt jitter strictly pins endpoints via L1 pinnedEnvelope
    const lineSamples = samplePath(createLinePathCurve(a, b), 20);
    const j0 = applyBoltJitterToSamples(lineSamples, 0.35, 0, 20, 7919);
    const j1 = applyBoltJitterToSamples(lineSamples, 0.35, 100, 20, 7919);
    assert.ok(Math.abs(j0.points[0].x - a.x) < 1e-5);
    assert.ok(Math.abs(j0.points[20].x - b.x) < 1e-5);
    assert.notEqual(j0.points[10].x, j1.points[10].x);

    const helix = sampleHelixPath({ x: 0, y: 0, z: 0 }, 0.8, 2.5, 2.0, 0, 24);
    assert.equal(helix.samples.length, 25);
    assert.ok(helix.points[24].y > helix.points[0].y + 2.2);
  });

  it('Layer 4: All 4 kernels (Ribbon, DecalRing w/ Square, Shell, InstancedMesh MoteSwarm) construct & dispose cleanly', () => {
    const samples = samplePath(
      createArcBezierCurve({ x: 0, y: 0.2, z: 1 }, { x: 0, y: 0.2, z: -1 }, 1.2, 0.1),
      16,
    );

    const ribbonFrame = new RibbonKernel(samples, {
      lateralMode: ERibbonLateralMode.Frame,
      halfWidth: 0.18,
      taperEnds: true,
      boltStyle: false,
      family: EVfxEnergyFamily.Arcane,
    });
    const ribbonBillboard = new RibbonKernel(samples, {
      lateralMode: ERibbonLateralMode.Billboard,
      halfWidth: 0.2,
      taperEnds: true,
      boltStyle: true,
      family: EVfxEnergyFamily.Lightning,
    });
    assert.ok(ribbonFrame.mesh.geometry.getAttribute('aAlong'));
    assert.equal(ribbonBillboard.material.uniforms.uBillboard.value, 1.0);
    ribbonBillboard.updatePath(samples, 0.2, 0.3, 120, 20, 7919);

    const decalSquare = new DecalRingKernel({
      style: EDecalStyle.AreaShape,
      areaShape: ESpellAreaShape.Square,
      innerRadius: 0.2,
      outerRadius: 0.9,
      vertical: false,
      family: EVfxEnergyFamily.Poison,
    });
    assert.equal(decalSquare.material.uniforms.uShape.value, ESpellAreaShape.Square);

    const shellPillar = new ShellKernel({
      shape: EShellShapeKind.Pillar,
      family: EVfxEnergyFamily.Radiant,
    });
    assert.equal(shellPillar.material.uniforms.uShellMode.value, EShellShapeKind.Pillar);

    const motes = new MoteSwarmKernel({
      maxCount: 36,
      seed: 1234,
      pattern: EMotePatternKind.RisingCloud,
      spread: 1.5,
      quadSize: 0.3,
      family: EVfxEnergyFamily.Poison,
    });
    assert.ok(motes.mesh instanceof THREE.InstancedMesh);
    assert.equal(motes.mesh.count, 36);
    motes.setBudgetCount(14);
    assert.equal(motes.mesh.count, 14);

    ribbonFrame.dispose();
    ribbonBillboard.dispose();
    decalSquare.dispose();
    shellPillar.dispose();
    motes.dispose();
  });

  it('Layer 5: Poison Cloud AoE & Radiant Resurrection Pillar are pure JSON-serializable recipes executed via TcgVfxRealizer with zero leaks', () => {
    const recipes = createComposableEffectRecipes();
    const roundTrip = JSON.parse(JSON.stringify(recipes));
    assert.deepEqual(roundTrip, recipes);

    const poison = resolveComposableRecipe('tcg.spell.poison_cloud');
    const radiant = resolveComposableRecipe('tcg.spell.radiant_resurrection');
    assert.ok(poison, 'Poison Cloud AoE recipe must exist in L5');
    assert.ok(radiant, 'Radiant Resurrection Pillar recipe must exist in L5');
    assert.equal(poison.defaultFamily, EVfxEnergyFamily.Poison);
    assert.equal(radiant.defaultFamily, EVfxEnergyFamily.Radiant);
    assert.ok(poison.stages.some((s) => s.kernel === EKernelKind.MoteSwarm));
    assert.ok(radiant.stages.some((s) => s.kernel === EKernelKind.Shell && s.shellShape === EShellShapeKind.Pillar));

    const scene = new THREE.Scene();
    const realizer = new TcgVfxRealizer(scene);

    const makeInst = (handle: string, slug: string, progress: number): IVfxInstance => ({
      handle,
      pack: TCG_VFX_PACK,
      slug,
      position: { x: 0, y: 0.04, z: 0 },
      startedAt: 0,
      elapsedMs: progress * 1000,
      durationMs: 1200,
      progress,
      style: {
        opacity: 1,
        scale: 1,
        speed: 1,
        tint: { r: 1, g: 1, b: 1, a: 1 },
      },
    });

    realizer.setRecipeAnchors('h_poison', { x: 0, y: 0.1, z: 1.8 }, { x: 0, y: 0.04, z: -1.8 }, 555);
    realizer.spawn(makeInst('h_poison', 'tcg.spell.poison_cloud', 0.65), 'tcg.spell.poison_cloud');
    assert.equal(realizer.activeCount(), 1);
    assert.equal(realizer.cost(), poison.cost);

    realizer.setRecipeAnchors('h_radiant', { x: 0, y: 0.04, z: 0 }, { x: 0, y: 0.04, z: 0 }, 777);
    realizer.spawn(makeInst('h_radiant', 'tcg.spell.radiant_resurrection', 0.55), 'tcg.spell.radiant_resurrection');
    assert.equal(realizer.activeCount(), 2);
    assert.equal(realizer.cost(), poison.cost + radiant.cost);

    // Detail tier scaling updates instanced mote counts without throwing
    realizer.setDetailTier(EDetailTier.Low);
    realizer.update(makeInst('h_poison', 'tcg.spell.poison_cloud', 0.72));
    realizer.update(makeInst('h_radiant', 'tcg.spell.radiant_resurrection', 0.62));
    realizer.setDetailTier(EDetailTier.High);

    // Clean despawn drops active count & cost strictly to 0
    realizer.despawn('h_poison', 0);
    realizer.despawn('h_radiant', 0);
    assert.equal(realizer.activeCount(), 0);
    assert.equal(realizer.cost(), 0);

    realizer.dispose();
    assert.equal(realizer.cost(), 0);
  });
});
