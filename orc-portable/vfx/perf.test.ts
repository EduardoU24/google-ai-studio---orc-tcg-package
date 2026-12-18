import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  EDetailTier,
  EMotePatternKind,
  ERibbonLateralMode,
  ETargetingState,
  EVfxEnergyFamily,
  type IVfxInstance,
} from '../contracts';
import { resolveEnergyPalette } from './l2-surfaces';
import { MAX_RIBBON_SAMPLES, writeArcSamplesInPlace } from './l3-paths';
import { DynamicRibbonBuffer, GlobalMoteBatcher, MAX_MOTES } from './l4-kernels';
import {
  createDefaultSpellSpecs,
  createDefaultVfxRecipes,
  resolveDetailMaxBudget,
  resolveDetailMoteBudget,
  TCG_VFX_PACK,
} from './presets';
import { TargetingArcRig } from './targeting-arc';
import { TcgVfxRealizer } from './tcg-realizer';

function makeInst(
  handle: string,
  progress = 0.25,
  durationMs = 1000,
  x = 0,
  z = 0,
  slug = 'tcg.landing.shockwave',
): IVfxInstance {
  return {
    handle,
    slug,
    pack: TCG_VFX_PACK,
    style: { scale: 1, tint: { r: 1, g: 1, b: 1, a: 1 }, speed: 1, opacity: 1 },
    startedAt: 0,
    elapsedMs: progress * durationMs,
    durationMs,
    position: { x, y: 0.06, z },
    progress,
  };
}

test('Detail tiers map to exact ORC default maxBudgetCost caps and mote budgets', () => {
  assert.equal(resolveDetailMaxBudget(EDetailTier.High), 100);
  assert.equal(resolveDetailMaxBudget(EDetailTier.Medium), 60);
  assert.equal(resolveDetailMaxBudget(EDetailTier.Low), 25);

  assert.equal(resolveDetailMoteBudget(32, EDetailTier.High), 32);
  assert.equal(resolveDetailMoteBudget(32, EDetailTier.Medium), 16);
  assert.equal(resolveDetailMoteBudget(32, EDetailTier.Low), 0);
});

test('TcgVfxRealizer enforces maxBudgetCost via oldest-lowest-priority stealing', () => {
  const scene = new THREE.Scene();
  const realizer = new TcgVfxRealizer(scene, createDefaultVfxRecipes());

  assert.equal(realizer.getMaxBudgetCost(), 100);

  // Spawn 8 high-cost effects exceeding default budget cap (100)
  for (let i = 0; i < 8; i++) {
    const inst = makeInst(`shock_${i}`, 0.2, 1000, i * 0.5, 0);
    realizer.spawn(inst, 'tcg.landing.shockwave');
    realizer.update(inst);
  }

  for (let i = 0; i < 4; i++) {
    const inst = makeInst(`ribbon_${i}`, 0.3, 1000, -1, i * 0.4);
    realizer.setRibbonAnchors(
      inst.handle,
      { x: -2, y: 0.2, z: i * 0.4 },
      { x: 2, y: 0.2, z: -i * 0.4 },
      1.2,
      0.1,
    );
    realizer.spawn(inst, 'tcg.spell.ribbon');
    realizer.update(inst);
  }

  const statsHigh = realizer.getBudgetStats();
  assert.ok(
    statsHigh.cost <= statsHigh.maxBudgetCost,
    `Expected cost (${statsHigh.cost}) <= maxBudgetCost (${statsHigh.maxBudgetCost})`,
  );
  assert.ok(statsHigh.stolenCount > 0, 'Expected stealing policy to reclaim older low-priority VFX');

  // Dropping detail tier to Medium (60) and Low (25) must immediately trim cost via stealing
  realizer.setDetailTier(EDetailTier.Medium);
  assert.equal(realizer.getMaxBudgetCost(), 60);
  assert.ok(realizer.cost() <= 60, `Expected cost <= 60 at Medium, got ${realizer.cost()}`);

  realizer.setDetailTier(EDetailTier.Low);
  assert.equal(realizer.getMaxBudgetCost(), 25);
  assert.ok(realizer.cost() <= 25, `Expected cost <= 25 at Low, got ${realizer.cost()}`);

  realizer.dispose();
  assert.equal(realizer.cost(), 0);
  assert.equal(realizer.activeCount(), 0);
});

test('GlobalMoteBatcher renders all concurrent effects in 1 InstancedMesh capped at MAX_MOTES', () => {
  const scene = new THREE.Scene();
  const realizer = new TcgVfxRealizer(scene, createDefaultVfxRecipes());
  realizer.setMaxBudgetCost(400);

  const batchMesh = realizer.getMoteBatchMesh();
  assert.ok(batchMesh instanceof THREE.InstancedMesh);
  assert.equal(batchMesh.count, 0);
  assert.equal(batchMesh.frustumCulled, false);

  // Spawn several mote-heavy effects at High detail (2)
  const handles: IVfxInstance[] = [];
  for (let i = 0; i < 6; i++) {
    const inst = makeInst(`mote_burst_${i}`, 0.35, 1000, i - 2.5, 0);
    realizer.spawn(inst, 'tcg.landing.shockwave');
    realizer.update(inst);
    handles.push(inst);
  }
  for (let i = 0; i < 3; i++) {
    const inst = makeInst(`draw_spark_${i}`, 0.4, 900, 3.5, i * 0.4);
    realizer.spawn(inst, 'tcg.draw.spark');
    realizer.update(inst);
    handles.push(inst);
  }

  realizer.flushMotes();
  const highMotes = realizer.getBudgetStats().activeMotes;
  assert.ok(highMotes > 0, 'High detail should emit batched motes');
  assert.ok(highMotes <= MAX_MOTES, `Active motes (${highMotes}) must not exceed MAX_MOTES (${MAX_MOTES})`);
  assert.equal(batchMesh.count, highMotes);

  // Medium detail (1) must emit roughly half as many motes
  realizer.setDetailTier(EDetailTier.Medium);
  realizer.flushMotes();
  const medMotes = realizer.getBudgetStats().activeMotes;
  assert.ok(medMotes > 0 && medMotes < highMotes, `Expected 0 < ${medMotes} < ${highMotes}`);

  // Low detail (0) must emit ZERO motes
  realizer.setDetailTier(EDetailTier.Low);
  realizer.flushMotes();
  assert.equal(realizer.getBudgetStats().activeMotes, 0);
  assert.equal(batchMesh.count, 0);

  // Direct GlobalMoteBatcher overflow clamp verification
  const batcher = new GlobalMoteBatcher(MAX_MOTES);
  const arcanePal = resolveEnergyPalette(EVfxEnergyFamily.Arcane);
  batcher.beginFrame();
  for (let i = 0; i < 30; i++) {
    batcher.submitEmitter(
      i * 0.1,
      0.2,
      0,
      EMotePatternKind.Burst,
      0.5,
      1.2,
      1,
      1,
      1.0,
      0.2,
      40,
      i + 1,
      arcanePal,
    );
  }
  batcher.endFrame();
  assert.equal(batcher.getActiveCount(), MAX_MOTES);
  assert.equal(batcher.mesh.count, MAX_MOTES);

  batcher.dispose();
  realizer.dispose();
});

test('DynamicRibbonBuffer updates in-place with DynamicDrawUsage and accurate boundingSphere across 20Hz strobes', () => {
  const buf = new DynamicRibbonBuffer(MAX_RIBBON_SAMPLES);
  const geoRef = buf.geometry;
  const posAttr = geoRef.getAttribute('position') as THREE.BufferAttribute;
  assert.equal(posAttr.usage, THREE.DynamicDrawUsage);

  const pos = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
  const tan = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
  const norm = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
  const bin = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
  const along = new Float32Array(MAX_RIBBON_SAMPLES + 1);

  const countA = writeArcSamplesInPlace(
    { x: -3, y: 0.2, z: -2 },
    { x: 3, y: 0.2, z: 2 },
    1.8,
    0.2,
    36,
    pos,
    tan,
    norm,
    bin,
    along,
  );
  buf.writeFromFlatArrays(pos, tan, bin, along, countA, 0.22, ERibbonLateralMode.Frame, true);
  assert.equal(buf.geometry, geoRef);
  assert.ok(geoRef.boundingSphere !== null);
  assert.ok(geoRef.boundingSphere!.radius > 2.0);
  assert.equal(geoRef.drawRange.count, (countA - 1) * 6);

  // Rewrite far across the board -> boundingSphere center shifts accurately with same BufferGeometry
  const countB = writeArcSamplesInPlace(
    { x: 10, y: 0.5, z: 10 },
    { x: 12, y: 0.5, z: 10 },
    1.0,
    0,
    24,
    pos,
    tan,
    norm,
    bin,
    along,
  );
  buf.writeFromFlatArrays(pos, tan, bin, along, countB, 0.22, ERibbonLateralMode.Frame, true);
  assert.equal(buf.geometry, geoRef);
  assert.ok(geoRef.boundingSphere!.center.x > 9.5);
  assert.ok(geoRef.boundingSphere!.center.z > 9.5);

  buf.dispose();
});

test('20Hz Lightning strobe & 12-Card Board Wipe burst produce zero runtime GPU allocations', () => {
  const scene = new THREE.Scene();
  const realizer = new TcgVfxRealizer(scene, createDefaultVfxRecipes());
  const spells = createDefaultSpellSpecs();
  const lightning = spells.find((s) => s.slug === 'spell.lightning_bolt')!;
  const fireball = spells.find((s) => s.slug === 'spell.fireball')!;

  // Simulate 12-card board wipe burst: 3 AoE + 3 Lightning (strobing across 20Hz buckets) + 3 Ribbons + 4 Draw Sparks
  const poison = makeInst('wipe_poison', 0.2, 1350, -2, -1);
  realizer.setRecipeAnchors(poison.handle, { x: -2, y: 0, z: -1 }, { x: -2, y: 0, z: -1 }, 11);
  realizer.spawn(poison, 'tcg.spell.poison_cloud');

  const fb = makeInst('wipe_fb', 0.3, 1100, 0, 1);
  realizer.setSpellConfig(fb.handle, fireball, { x: 0, y: 0.3, z: 1.5 }, { x: 0, y: 0.2, z: -1.5 }, 22);
  realizer.spawn(fb, 'tcg.spell.cast');

  const bolts: IVfxInstance[] = [];
  for (let i = 0; i < 3; i++) {
    const b = makeInst(`wipe_bolt_${i}`, 0.1, 1000, -2 + i, 0);
    realizer.setSpellConfig(
      b.handle,
      lightning,
      { x: -2 + i, y: 0.25, z: -2 },
      { x: 2 - i, y: 0.25, z: 1 },
      100 + i,
    );
    realizer.spawn(b, 'tcg.spell.cast');
    bolts.push(b);
  }

  for (let i = 0; i < 3; i++) {
    const r = makeInst(`wipe_ribbon_${i}`, 0.25, 1100, i, 0);
    realizer.setRibbonAnchors(r.handle, { x: -2, y: 0.2, z: i }, { x: 2, y: 0.2, z: -i }, 1.3, 0.2);
    realizer.spawn(r, 'tcg.spell.ribbon');
  }

  for (let i = 0; i < 4; i++) {
    const d = makeInst(`wipe_draw_${i}`, 0.2, 700, 4.5, -0.3);
    realizer.spawn(d, 'tcg.draw.spark');
  }

  // Step through 10 lightning 20Hz strobe buckets (50ms each)
  for (let step = 0; step < 10; step++) {
    for (const b of bolts) {
      b.elapsedMs = step * 55;
      b.progress = b.elapsedMs / b.durationMs;
      realizer.update(b);
    }
    realizer.flushMotes();
  }

  const stats = realizer.getBudgetStats();
  assert.equal(
    stats.runtimeAllocations,
    0,
    `Expected zero runtime pool allocations during board wipe, got ${stats.runtimeAllocations}`,
  );
  assert.ok(stats.cost <= stats.maxBudgetCost);

  realizer.dispose();
  assert.equal(realizer.getBudgetStats().activeMotes, 0);
});

test('TargetingArcRig reuses a single BufferGeometry across repeated show() calls', () => {
  const scene = new THREE.Scene();
  const rig = new TargetingArcRig(scene, EVfxEnergyFamily.Arcane);
  const initialGeo = rig.getRibbonGeometry();

  for (let i = 0; i < 20; i++) {
    rig.show(
      { x: -2, y: 0.1, z: 1.5 },
      { x: -2 + i * 0.25, y: 0.1, z: -2.0 },
      i % 2 === 0 ? ETargetingState.ValidAttack : ETargetingState.ValidBuff,
      i * 16,
    );
    assert.equal(rig.getRibbonGeometry(), initialGeo, 'TargetingArcRig must never allocate new BufferGeometry');
  }

  assert.ok(initialGeo.boundingSphere !== null && initialGeo.boundingSphere.radius > 0.5);
  rig.dispose();
});
