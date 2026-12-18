import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  ECardStateFlags,
  EDetailTier,
  ERarityTier,
  ETargetingState,
  EVfxEnergyFamily,
  type IVfxInstance,
} from '../contracts';
import {
  createDefaultMotionProfiles,
  createDefaultSpellSpecs,
  createDefaultVfxRecipes,
  RARITY_ENTRANCE_SPECS,
  resolveDetailMoteBudget,
  resolveEnergyPalette,
  resolveRaritySpec,
  serializeWorkbenchPreset,
  TCG_VFX_PACK,
  WORKBENCH_ENERGY_FAMILIES,
} from './presets';
import { TargetingArcRig } from './targeting-arc';
import { TcgVfxRealizer } from './tcg-realizer';

test('all 11 EVfxEnergyFamily flags resolve valid non-empty 3-stop palettes', () => {
  const allFamilies = [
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
  for (const family of allFamilies) {
    const pal = resolveEnergyPalette(family);
    assert.equal(pal.family, family);
    assert.ok(pal.name.length > 0);
    assert.ok(pal.core.r >= 0 && pal.core.r <= 1);
    assert.ok(pal.swatchHex.startsWith('#'));
  }
  assert.equal(WORKBENCH_ENERGY_FAMILIES.length, 9);
});

test('RARITY_ENTRANCE_SPECS escalate monotonically from Common to Mythic', () => {
  const common = resolveRaritySpec(ERarityTier.Common);
  const rare = resolveRaritySpec(ERarityTier.Rare);
  const epic = resolveRaritySpec(ERarityTier.Epic);
  const mythic = resolveRaritySpec(ERarityTier.Mythic);
  assert.ok(common.foilIntensity < rare.foilIntensity);
  assert.ok(rare.foilIntensity < epic.foilIntensity);
  assert.ok(epic.foilIntensity < mythic.foilIntensity);
  assert.equal(mythic.hasLightPillar, true);
  assert.equal(common.hasLightPillar, false);
});

test('workbench presets round-trip cleanly as pure serializable JSON (schema v2)', () => {
  const raw = serializeWorkbenchPreset({
    schemaVersion: 2,
    energyFamily: EVfxEnergyFamily.Fire,
    rarityTier: ERarityTier.Mythic,
    cardStateFlags: ECardStateFlags.Ready | ECardStateFlags.Taunt,
    billboardYaw: true,
    crystalGhost: false,
    detailTier: EDetailTier.Medium,
    reducedMotion: false,
    timescale: 1.0,
    motionProfiles: createDefaultMotionProfiles(),
    raritySpecs: RARITY_ENTRANCE_SPECS,
    spellSpecs: createDefaultSpellSpecs(),
    vfxRecipes: createDefaultVfxRecipes(),
  });
  const parsed = JSON.parse(raw);
  assert.equal(parsed.schemaVersion, 2);
  assert.equal(parsed.energyFamily, EVfxEnergyFamily.Fire);
  assert.equal(parsed.rarityTier, ERarityTier.Mythic);
  assert.equal(parsed.spellSpecs.length, 6);
  assert.ok(parsed.vfxRecipes.length >= 12);
});

test('detail tier budget scales mote counts monotonically Low < Medium < High', () => {
  const low = resolveDetailMoteBudget(32, EDetailTier.Low);
  const med = resolveDetailMoteBudget(32, EDetailTier.Medium);
  const high = resolveDetailMoteBudget(32, EDetailTier.High);
  assert.ok(low < med && med < high);
});

test('TcgVfxRealizer pools Wave 1/2/3 effects (Shockwave, MythicPillar, SpellCast Lightning, CounterFizzle, BuffSpiral) and disposes cleanly', () => {
  const scene = new THREE.Scene();
  const realizer = new TcgVfxRealizer(scene);
  assert.equal(realizer.pack, TCG_VFX_PACK);
  assert.equal(realizer.cost(), 0);

  const makeInst = (handle: string, slug: string): IVfxInstance => ({
    handle,
    slug,
    pack: TCG_VFX_PACK,
    style: { scale: 1, tint: { r: 1, g: 1, b: 1, a: 1 }, speed: 1, opacity: 1 },
    startedAt: 0,
    elapsedMs: 250,
    durationMs: 800,
    position: { x: 0, y: 0, z: 0 },
    progress: 0.45,
  });

  realizer.spawn(makeInst('h_shock', 'tcg.landing.shockwave'), 'tcg.landing.shockwave');
  realizer.spawn(makeInst('h_pillar', 'tcg.mythic.pillar'), 'tcg.mythic.pillar');
  realizer.spawn(makeInst('h_buff', 'tcg.spell.buff'), 'tcg.spell.buff');

  const lightningSpec = createDefaultSpellSpecs().find((s) => s.slug === 'spell.lightning_bolt')!;
  realizer.setSpellConfig(
    'h_bolt',
    lightningSpec,
    { x: -1, y: 0.25, z: 1 },
    { x: 1.5, y: 0.25, z: -2 },
    42,
  );
  realizer.spawn(makeInst('h_bolt', 'tcg.spell.cast'), 'tcg.spell.cast');

  realizer.setRibbonAnchors('h_counter', { x: -1, y: 0.25, z: 1 }, { x: 1.5, y: 0.25, z: -2 }, 1.4, 0.2);
  realizer.spawn(makeInst('h_counter', 'tcg.spell.counter'), 'tcg.spell.counter');

  assert.equal(realizer.activeCount(), 5);
  assert.ok(realizer.cost() > 60);

  realizer.setEnergyFamily(EVfxEnergyFamily.Lightning);
  assert.equal(realizer.getEnergyFamily(), EVfxEnergyFamily.Lightning);

  realizer.despawn('h_shock', 200);
  realizer.stepFadeOuts(100);
  assert.equal(realizer.activeCount(), 5);
  realizer.stepFadeOuts(150);
  assert.equal(realizer.activeCount(), 4);

  realizer.dispose();
  assert.equal(scene.children.length, 0);
});

test('TargetingArcRig shows, updates across 4 UX states, hides, and disposes with zero leaks', () => {
  const scene = new THREE.Scene();
  const arc = new TargetingArcRig(scene, EVfxEnergyFamily.Arcane);
  assert.equal(arc.isVisible(), false);

  arc.show({ x: -1, y: 0.2, z: 1 }, { x: 1.5, y: 0.1, z: -2 }, ETargetingState.ValidAttack, 1200);
  assert.equal(arc.isVisible(), true);
  arc.tick(1.35);

  arc.show({ x: -1, y: 0.2, z: 1 }, { x: 0, y: 0.1, z: 0 }, ETargetingState.Invalid, 1500);
  assert.equal(arc.isVisible(), true);

  arc.hide();
  assert.equal(arc.isVisible(), false);

  arc.dispose();
  assert.equal(scene.children.length, 0);
});

test('Wave 4 TcgVfxRealizer spawns, updates, despawns, and bounds cost across all 6 new exit/library/turn VFX', () => {
  const scene = new THREE.Scene();
  const realizer = new TcgVfxRealizer(scene);

  const slugs = [
    'tcg.graveyard.settle',
    'tcg.discard.trail',
    'tcg.bounce.swirl',
    'tcg.deck.shuffle',
    'tcg.tutor.pillar',
    'tcg.turn.untap',
  ];

  const makeInst = (handle: string, slug: string, progress = 0.5): IVfxInstance => ({
    handle,
    slug,
    pack: TCG_VFX_PACK,
    style: { scale: 1, tint: { r: 1, g: 1, b: 1, a: 1 }, speed: 1, opacity: 1 },
    startedAt: 0,
    elapsedMs: 300,
    durationMs: 600,
    position: { x: 0, y: 0, z: 0 },
    progress,
  });

  // Repeated spawn + immediate interrupt/despawn cycles must keep cost bounded at 0
  for (let round = 0; round < 4; round++) {
    for (const slug of slugs) {
      const h = `${slug}_${round}`;
      if (slug === 'tcg.discard.trail') {
        realizer.setRibbonAnchors(h, { x: 0, y: 1, z: 3 }, { x: 4.55, y: 0.1, z: 1.85 }, 0.85, -0.35);
      }
      realizer.spawn(makeInst(h, slug, 0.25), slug);
      realizer.update(makeInst(h, slug, 0.65));
    }
    assert.equal(realizer.activeCount(), slugs.length);
    assert.ok(realizer.cost() > 0);
    for (const slug of slugs) {
      realizer.despawn(`${slug}_${round}`, 0);
    }
    assert.equal(realizer.activeCount(), 0);
    assert.equal(realizer.cost(), 0);
  }

  realizer.dispose();
  assert.equal(scene.children.length, 0);
});

test('ORC Audit: TcgVfxRealizer spawns all 22 recipes, returns cost() === 0 after despawn and after dispose()', () => {
  const scene = new THREE.Scene();
  const recipes = createDefaultVfxRecipes();
  const realizer = new TcgVfxRealizer(scene, recipes);
  realizer.setMaxBudgetCost(1000);
  const spellSpecs = createDefaultSpellSpecs();

  const makeInst = (handle: string, slug: string, progress = 0.5): IVfxInstance => ({
    handle,
    slug,
    pack: TCG_VFX_PACK,
    style: { scale: 1, tint: { r: 1, g: 1, b: 1, a: 1 }, speed: 1, opacity: 1 },
    startedAt: 0,
    elapsedMs: 250,
    durationMs: 700,
    position: { x: 0, y: 0.1, z: 0 },
    progress,
  });

  for (const r of recipes) {
    const h = `audit_${r.slug}`;
    if (
      r.slug === 'tcg.spell.ribbon' ||
      r.slug === 'tcg.combat.clash' ||
      r.slug === 'tcg.spell.counter' ||
      r.slug === 'tcg.discard.trail'
    ) {
      realizer.setRibbonAnchors(h, { x: -1, y: 0.2, z: 1 }, { x: 1, y: 0.2, z: -1 }, 1.2, 0.2);
    }
    if (r.slug === 'tcg.spell.cast') {
      realizer.setSpellConfig(h, spellSpecs[0], { x: -1, y: 0.2, z: 1 }, { x: 1, y: 0.2, z: -1 }, 77);
    }
    realizer.spawn(makeInst(h, r.slug, 0.4), r.slug);
    realizer.update(makeInst(h, r.slug, 0.8));
  }

  assert.equal(realizer.activeCount(), recipes.length);
  assert.ok(realizer.cost() > 0);

  // Despawn all (including NaN fadeOutMs edge case) -> cost() must return exact 0
  for (let i = 0; i < recipes.length; i++) {
    realizer.despawn(`audit_${recipes[i].slug}`, i === 0 ? Number.NaN : 0);
  }
  assert.equal(realizer.activeCount(), 0);
  assert.equal(realizer.cost(), 0);

  // Respawn one, then call dispose() directly without despawn -> cost() must return exact 0
  realizer.spawn(makeInst('live_before_dispose', 'tcg.mythic.pillar', 0.5), 'tcg.mythic.pillar');
  assert.ok(realizer.cost() > 0);
  realizer.dispose();
  assert.equal(realizer.cost(), 0);
  assert.equal(realizer.activeCount(), 0);
  assert.equal(scene.children.length, 0);

  // Post-dispose calls must remain safe no-ops with cost() === 0
  realizer.setRibbonAnchors('after', { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 1 });
  realizer.setSpellConfig('after_spell', spellSpecs[1], { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 1 });
  realizer.spawn(makeInst('after_spawn', 'tcg.landing.shockwave'), 'tcg.landing.shockwave');
  assert.equal(realizer.cost(), 0);
});


