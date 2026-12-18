import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ECardCueKind,
  ECardMotionKind,
  ERarityTier,
  ESpellStackLinkState,
  EVfxEnergyFamily,
  type ITimelineCuePayload,
  type IVfxCueSink,
} from '../contracts';
import { createDefaultMotionProfiles } from '../vfx/presets';
import { OrcCardTweenController } from './card-sequences';
import {
  computeSpellStackCueSchedule,
  createDefaultThreeSpellChain,
  evaluateSpellStackFrame,
} from './spell-stack';

describe('Timeline Cues (TWEEN_STEP_KIND_CUE), Camera Impulse & 3-Spell LIFO Stack', () => {
  const profiles = createDefaultMotionProfiles();

  it('compiles exact authored cue beats for Draw, PlaceSlam, AttackLunge, SpellCast, Counter, and Exits', () => {
    const ctrl = new OrcCardTweenController(42);

    // 1. Draw: card.peel (0.00), card.flip.midpoint (0.16), card.reveal.sheen (0.28), card.hand.tuck (0.96)
    const drawSnap = ctrl.startSequence({
      subject: 'hero',
      motionKind: ECardMotionKind.DrawReveal,
      profile: profiles[ECardMotionKind.DrawReveal],
      rarityTier: ERarityTier.Epic,
      seed: 101,
    });
    assert.deepEqual(
      drawSnap.cueMarkers.map((m) => m.cueId),
      ['card.peel', 'card.flip.midpoint', 'card.reveal.sheen', 'card.hand.tuck'],
    );
    assert.ok(Math.abs(drawSnap.cueMarkers[0].time01 - 0.0) < 0.01);
    assert.ok(Math.abs(drawSnap.cueMarkers[1].time01 - 0.16) < 0.01);
    assert.ok(Math.abs(drawSnap.cueMarkers[2].time01 - 0.28) < 0.01);
    assert.ok(Math.abs(drawSnap.cueMarkers[3].time01 - 0.96) < 0.01);

    // 2. PlaceSlam: card.lift (0.00), card.apex.charge (0.34), card.slam.impact (0.64)
    const slamSnap = ctrl.startSequence({
      subject: 'hero',
      motionKind: ECardMotionKind.PlaceSlam,
      profile: profiles[ECardMotionKind.PlaceSlam],
      rarityTier: ERarityTier.Mythic,
      seed: 102,
    });
    assert.deepEqual(
      slamSnap.cueMarkers.map((m) => m.cueId),
      ['card.lift', 'card.apex.charge', 'card.slam.impact'],
    );
    assert.ok(Math.abs(slamSnap.cueMarkers[0].time01 - 0.0) < 0.01);
    assert.ok(Math.abs(slamSnap.cueMarkers[1].time01 - 0.34) < 0.015);
    assert.ok(Math.abs(slamSnap.cueMarkers[2].time01 - 0.64) < 0.015);

    // 3. AttackLunge: card.attack.windup (0.00), card.attack.lunge (0.24), card.attack.hitstop (0.46), card.attack.return (0.54)
    const atkSnap = ctrl.startSequence({
      subject: 'hero',
      motionKind: ECardMotionKind.AttackLunge,
      profile: profiles[ECardMotionKind.AttackLunge],
      rarityTier: ERarityTier.Rare,
      seed: 103,
    });
    assert.deepEqual(
      atkSnap.cueMarkers.map((m) => m.cueId),
      ['card.attack.windup', 'card.attack.lunge', 'card.attack.hitstop', 'card.attack.return'],
    );
    assert.ok(Math.abs(atkSnap.cueMarkers[1].time01 - 0.24) < 0.015);
    assert.ok(Math.abs(atkSnap.cueMarkers[2].time01 - 0.46) < 0.015);
    assert.ok(Math.abs(atkSnap.cueMarkers[3].time01 - 0.54) < 0.015);

    // 4. SpellCast: spell.cast.circle (0.00), spell.travel.launch (0.15), spell.impact.burst (0.60)
    const spellSnap = ctrl.startSequence({
      subject: 'hero',
      motionKind: ECardMotionKind.SpellCast,
      profile: profiles[ECardMotionKind.SpellCast],
      seed: 104,
    });
    assert.deepEqual(
      spellSnap.cueMarkers.map((m) => m.cueId),
      ['spell.cast.circle', 'spell.travel.launch', 'spell.impact.burst'],
    );
    assert.ok(Math.abs(spellSnap.cueMarkers[1].time01 - 0.15) < 0.015);
    assert.ok(Math.abs(spellSnap.cueMarkers[2].time01 - 0.60) < 0.015);

    // 5. Counterspell: emits spell.counter.shatter at mid-flight interrupt
    const counterSnap = ctrl.startSequence({
      subject: 'hero',
      motionKind: ECardMotionKind.SpellCast,
      profile: profiles[ECardMotionKind.SpellCast],
      isCounterSpell: true,
      seed: 105,
    });
    assert.deepEqual(
      counterSnap.cueMarkers.map((m) => m.cueId),
      ['spell.cast.circle', 'spell.travel.launch', 'spell.counter.shatter'],
    );

    // 6. Exits: card.shatter + card.graveyard.land, and card.banish.ignite
    const destroySnap = ctrl.startSequence({
      subject: 'hero',
      motionKind: ECardMotionKind.DestroyToGraveyard,
      profile: profiles[ECardMotionKind.DestroyToGraveyard],
      seed: 106,
    });
    assert.deepEqual(
      destroySnap.cueMarkers.map((m) => m.cueId),
      ['card.shatter', 'card.graveyard.land'],
    );

    const banishSnap = ctrl.startSequence({
      subject: 'hero',
      motionKind: ECardMotionKind.BanishDissolve,
      profile: profiles[ECardMotionKind.BanishDissolve],
      seed: 107,
    });
    assert.deepEqual(
      banishSnap.cueMarkers.map((m) => m.cueId),
      ['card.banish.ignite'],
    );

    ctrl.dispose();
  });

  it('routes live-forward VFX cues into IVfxCueSink, scales apex intensity by ERarityTier, and exposes onCue for orc.audio/haptics', () => {
    const ctrl = new OrcCardTweenController(777);
    const vfxCalls: ITimelineCuePayload[] = [];
    const listenerCalls: Array<{ cueId: string; payload: ITimelineCuePayload }> = [];

    const mockSink: IVfxCueSink = {
      handleTimelineCue(payload) {
        vfxCalls.push(payload);
        return `mock_${vfxCalls.length}`;
      },
    };
    ctrl.bindVfxSink(mockSink);
    const unsub = ctrl.onCue((cueId, payload) => {
      listenerCalls.push({ cueId, payload });
    });

    // Run Mythic PlaceSlam live forward
    ctrl.startSequence({
      subject: 'mythic-hero',
      motionKind: ECardMotionKind.PlaceSlam,
      profile: profiles[ECardMotionKind.PlaceSlam],
      rarityTier: ERarityTier.Mythic,
      energyFamily: EVfxEnergyFamily.Fire,
      position: { x: 1, y: 0, z: -1 },
      targetPosition: { x: 1, y: 0, z: -1 },
    });
    for (let i = 0; i < 45; i++) {
      ctrl.tick(20);
    }

    const mythicApex = listenerCalls.find((c) => c.cueId === 'card.apex.charge');
    const mythicSlam = listenerCalls.find((c) => c.cueId === 'card.slam.impact');
    assert.ok(mythicApex, 'card.apex.charge must fire');
    assert.ok(mythicSlam, 'card.slam.impact must fire');
    assert.equal(mythicApex.payload.vfxEffectSlug, 'tcg.mythic.pillar');
    assert.equal(mythicSlam.payload.vfxEffectSlug, 'tcg.landing.shockwave');
    assert.equal(mythicSlam.payload.audioSlot, 'sfx.card.slam_thud');
    assert.equal(mythicSlam.payload.hapticSlot, 'haptic.impact.heavy');
    assert.ok(vfxCalls.some((v) => v.cueKind === ECardCueKind.CardSlamImpact));

    // Compare against Common PlaceSlam intensity scaling
    listenerCalls.length = 0;
    ctrl.startSequence({
      subject: 'common-hero',
      motionKind: ECardMotionKind.PlaceSlam,
      profile: profiles[ECardMotionKind.PlaceSlam],
      rarityTier: ERarityTier.Common,
      energyFamily: EVfxEnergyFamily.Arcane,
    });
    for (let i = 0; i < 45; i++) {
      ctrl.tick(20);
    }
    const commonApex = listenerCalls.find((c) => c.cueId === 'card.apex.charge');
    assert.ok(commonApex);
    assert.ok(
      mythicApex.payload.intensity > commonApex.payload.intensity,
      'Mythic apex charge intensity must exceed Common',
    );
    assert.equal(commonApex.payload.vfxEffectSlug, 'tcg.reveal.sigil');

    // Verify scrubbing does not spuriously spawn VFX side effects
    const vfxCountBeforeScrub = vfxCalls.length;
    ctrl.seekProgress(0.35, true);
    ctrl.seekProgress(0.7, true);
    assert.equal(vfxCalls.length, vfxCountBeforeScrub);

    unsub();
    ctrl.dispose();
  });

  it('drives additive camera-impulse (-1.2 deg FOV punch-in + 40ms thump) on Mythic Slam & Clash, and zeroes under reducedMotion', () => {
    const ctrl = new OrcCardTweenController(999);
    ctrl.startSequence({
      subject: 'mythic-slam',
      motionKind: ECardMotionKind.PlaceSlam,
      profile: profiles[ECardMotionKind.PlaceSlam],
      rarityTier: ERarityTier.Mythic,
      seed: 404,
    });

    // At apex (~0.34), FOV punch-in reaches approx -1.2 deg
    const apexSnap = ctrl.seekProgress(0.35, true);
    assert.ok(
      apexSnap.cameraImpulse.fovOffset <= -1.0 && apexSnap.cameraImpulse.fovOffset >= -1.25,
      `Expected ~ -1.2 deg FOV punch-in at apex, got ${apexSnap.cameraImpulse.fovOffset}`,
    );

    // At impact (~0.66), 40ms vertical thump produces non-zero additive offset
    const thumpSnap = ctrl.seekProgress(0.66, true);
    const hasImpulse =
      Math.abs(thumpSnap.cameraImpulse.posOffset.y) > 0.0001 ||
      Math.abs(thumpSnap.cameraImpulse.rollOffset) > 0.0001;
    assert.ok(hasImpulse, 'Expected additive camera thump/roll impulse at slam impact');

    // Reduced motion immediately zeroes all camera-impulse channels
    ctrl.setReducedMotion(true);
    const rmSnap = ctrl.seekProgress(0.35, true);
    assert.deepEqual(rmSnap.cameraImpulse, {
      posOffset: { x: 0, y: 0, z: 0 },
      fovOffset: 0,
      rollOffset: 0,
    });

    // Completed playback returns cleanly to zero
    ctrl.setReducedMotion(false);
    const endSnap = ctrl.seekProgress(1.0, true);
    assert.equal(endSnap.cameraImpulse.fovOffset, 0);
    assert.equal(endSnap.cameraImpulse.rollOffset, 0);

    ctrl.dispose();
  });

  it('evaluates 3-Spell LIFO Chain Stack deterministically (Counterspell -> Buff Ward -> Fireball), seekable & reversible', () => {
    const links = createDefaultThreeSpellChain(
      { x: 0, y: 0.14, z: -2.2 },
      { x: -1.35, y: 0.14, z: 0.85 },
    );
    assert.equal(links.length, 3);

    // Schedule resolves strictly LIFO: stack index 2 -> 1 -> 0
    const schedule = computeSpellStackCueSchedule(links);
    const focusOrder = schedule
      .filter((c) => c.cueKind === ECardCueKind.ChainLinkFocus)
      .map((c) => c.stackIndex);
    assert.deepEqual(focusOrder, [2, 1, 0]);

    // At p = 0.15 (end of stack assembly): all 3 cards visible & floating with active tethers
    const assembled = evaluateSpellStackFrame(0.15, links, false);
    assert.equal(assembled.items.length, 3);
    for (const item of assembled.items) {
      assert.ok(item.tetherOpacity > 0.3, `Expected active tether for ${item.label}`);
      assert.ok(item.transform.position.y > 1.2, `Expected floating stack height for ${item.label}`);
    }

    // At p = 0.30 (Link 2 Counterspell active), Link 2 is Resolving/Focusing while 1 & 0 wait
    const link2Active = evaluateSpellStackFrame(0.30, links, false);
    assert.equal(link2Active.activeStackIndex, 2);
    assert.ok(
      link2Active.items[2].state === ESpellStackLinkState.Resolving ||
        link2Active.items[2].state === ESpellStackLinkState.Focusing,
    );
    assert.equal(link2Active.items[0].state, ESpellStackLinkState.Waiting);

    // At p = 0.56 (Link 1 Buff Ward active), Link 2 is already Resolved in Graveyard
    const link1Active = evaluateSpellStackFrame(0.56, links, false);
    assert.equal(link1Active.activeStackIndex, 1);
    assert.equal(link1Active.items[2].state, ESpellStackLinkState.Resolved);
    assert.ok(
      link1Active.items[1].state === ESpellStackLinkState.Resolving ||
        link1Active.items[1].state === ESpellStackLinkState.Focusing,
    );

    // At p = 0.84 (Link 0 Fireball active), Links 2 & 1 are Resolved
    const link0Active = evaluateSpellStackFrame(0.84, links, false);
    assert.equal(link0Active.activeStackIndex, 0);
    assert.equal(link0Active.items[2].state, ESpellStackLinkState.Resolved);
    assert.equal(link0Active.items[1].state, ESpellStackLinkState.Resolved);

    // At p = 1.0: all 3 links settled cleanly in Graveyard with tethers off
    const done = evaluateSpellStackFrame(1.0, links, false);
    for (const item of done.items) {
      assert.equal(item.state, ESpellStackLinkState.Resolved);
      assert.equal(item.tetherOpacity, 0);
    }

    // Seeking backwards from 1.0 -> 0.30 produces bit-identical output
    const rewound = evaluateSpellStackFrame(0.30, links, false);
    assert.deepEqual(rewound, link2Active);

    // Compiled TweenEngine SpellChainStack sequence is 100% deterministic
    const ctrl = new OrcCardTweenController(5150);
    const snap = ctrl.startSequence({
      subject: 'chain',
      motionKind: ECardMotionKind.SpellChainStack,
      profile: profiles[ECardMotionKind.SpellChainStack],
      stackLinks: links,
      seed: 5150,
    });
    assert.equal(snap.report.deterministic, true);
    assert.equal(snap.report.issueCount, 0);
    assert.equal(snap.cueMarkers.length, schedule.length);
    ctrl.dispose();
  });
});
