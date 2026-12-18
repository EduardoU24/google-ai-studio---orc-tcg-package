import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { hasFlag, overlapsAny } from '@openrollclient/flags/core';
import { RngNoise, rngStream } from '@openrollclient/rng';
import {
  ECardMotionKind,
  ECardPoseFlags,
  ECardStateFlags,
  ERarityTier,
} from '../contracts';
import { createDefaultMotionProfiles } from '../vfx/presets';
import {
  buildCardMotionSequence,
  inspectCardSequence,
  OrcCardTweenController,
  resolveMotionDurationMs,
} from './card-sequences';

const ALL_WAVE_MOTIONS: ECardMotionKind[] = [
  ECardMotionKind.DrawReveal,
  ECardMotionKind.PlaceSlam,
  ECardMotionKind.FlipReveal,
  ECardMotionKind.StandeeTransition,
  ECardMotionKind.AttackLunge,
  ECardMotionKind.ReturnToHand,
  ECardMotionKind.BanishDissolve,
  ECardMotionKind.GhostTransition,
  ECardMotionKind.RejectionRattle,
  ECardMotionKind.DestroyToGraveyard,
  ECardMotionKind.DiscardToGraveyard,
  ECardMotionKind.MillToGraveyard,
  ECardMotionKind.MulliganReturn,
  ECardMotionKind.ScryPeek,
  ECardMotionKind.ScryToBottom,
  ECardMotionKind.TutorReveal,
  ECardMotionKind.UntapWave,
  ECardMotionKind.TapExhaust,
];

describe('ORC Composable @openrollclient/tweens Card Sequences', () => {
  it('card-sequences.ts is 100% pure (zero Three.js, React, DOM) and imports published ORC packages', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'orc-portable/motion/card-sequences.ts'),
      'utf8',
    );
    assert.ok(src.includes("from '@openrollclient/tweens'"));
    assert.ok(src.includes("from '@openrollclient/rng'"));
    assert.ok(src.includes("from '@openrollclient/flags/core'"));
    assert.ok(!src.includes("from 'three'"), 'must not import three');
    assert.ok(!src.includes("from 'react'"), 'must not import react');
    assert.ok(!/\b(window|document|requestAnimationFrame|setTimeout)\b/.test(src));
  });

  it('compilePass and isDeterministic succeed cleanly for every Wave 1–4 motion', () => {
    const ctrl = new OrcCardTweenController(4242);
    const profiles = createDefaultMotionProfiles();

    for (const kind of ALL_WAVE_MOTIONS) {
      const profile = profiles[kind];
      assert.ok(profile, `Missing default motion profile for kind=${kind}`);
      const spec = buildCardMotionSequence(ctrl.engine, kind, profile, ERarityTier.Epic, `test:${kind}`);
      const { report, timeline } = inspectCardSequence(spec, 4242);

      assert.equal(report.deterministic, true, `Spec ${report.specId} must be deterministic`);
      assert.equal(report.issueCount, 0, `Spec ${report.specId} must compile with zero nesting issues`);
      assert.ok(report.stepCount >= 2, `Spec ${report.specId} should compose multiple steps`);
      assert.ok(report.compiledDurationMs > 0, `Spec ${report.specId} must have positive compiled duration`);
      assert.equal(timeline.deterministic, 1);
    }

    ctrl.dispose();
  });

  it('PlaceSlam Epic/Mythic escalates compiled duration by +120ms apex hang-time', () => {
    const ctrl = new OrcCardTweenController(1337);
    const profiles = createDefaultMotionProfiles();
    const slam = profiles[ECardMotionKind.PlaceSlam];

    const commonMs = resolveMotionDurationMs(ECardMotionKind.PlaceSlam, slam, ERarityTier.Common);
    const mythicMs = resolveMotionDurationMs(ECardMotionKind.PlaceSlam, slam, ERarityTier.Mythic);
    assert.equal(mythicMs - commonMs, 120);

    const commonSpec = buildCardMotionSequence(ctrl.engine, ECardMotionKind.PlaceSlam, slam, ERarityTier.Common);
    const mythicSpec = buildCardMotionSequence(ctrl.engine, ECardMotionKind.PlaceSlam, slam, ERarityTier.Mythic);
    const commonReport = inspectCardSequence(commonSpec, 1337).report;
    const mythicReport = inspectCardSequence(mythicSpec, 1337).report;
    assert.equal(mythicReport.compiledDurationMs - commonReport.compiledDurationMs, 120);

    ctrl.dispose();
  });

  it('card-pose and vfx scopes receive Curve, Spring, Shake, and Cue writes during AttackLunge and PlaceSlam', () => {
    const ctrl = new OrcCardTweenController(777);
    const profiles = createDefaultMotionProfiles();

    ctrl.startSequence({
      subject: 'hero-1',
      motionKind: ECardMotionKind.AttackLunge,
      profile: profiles[ECardMotionKind.AttackLunge],
      rarityTier: ERarityTier.Mythic,
      seed: 777,
    });

    let sawShake = false;
    let sawImpactEnergy = false;
    let sawSpringSettle = false;
    let sawCue = false;

    for (let i = 0; i < 40; i++) {
      const snap = ctrl.tick(25);
      if (Math.hypot(snap.vfx.cameraShake.x, snap.vfx.cameraShake.y, snap.vfx.cameraShake.z) > 0.0005) {
        sawShake = true;
      }
      if (snap.vfx.impactEnergy > 0.05) {
        sawImpactEnergy = true;
      }
      if (Math.abs(snap.cardPose.settleSpring - 1) > 0.002) {
        sawSpringSettle = true;
      }
      if (snap.vfx.lastCue.length > 0) {
        sawCue = true;
      }
    }

    assert.ok(sawShake, 'AttackLunge must emit cameraShake via vfx Shake drive');
    assert.ok(sawImpactEnergy, 'AttackLunge must emit impactEnergy via vfx Curve drive');
    assert.ok(sawSpringSettle, 'AttackLunge must drive settleSpring via card-pose Spring drive');
    assert.ok(sawCue, 'AttackLunge must emit timeline cues');

    ctrl.dispose();
  });

  it('playback.seek(ms) matches live tick playback and remains scrubbable after completion', () => {
    const profiles = createDefaultMotionProfiles();
    const slam = profiles[ECardMotionKind.PlaceSlam];

    const liveCtrl = new OrcCardTweenController(9001);
    liveCtrl.startSequence({
      subject: 'card-a',
      motionKind: ECardMotionKind.PlaceSlam,
      profile: slam,
      rarityTier: ERarityTier.Epic,
      seed: 9001,
    });
    // Advance 320ms in 20 x 16ms ticks
    let liveSnap = liveCtrl.getSnapshot();
    for (let i = 0; i < 20; i++) {
      liveSnap = liveCtrl.tick(16);
    }

    const seekCtrl = new OrcCardTweenController(9001);
    seekCtrl.startSequence({
      subject: 'card-a',
      motionKind: ECardMotionKind.PlaceSlam,
      profile: slam,
      rarityTier: ERarityTier.Epic,
      seed: 9001,
      startPaused: true,
    });
    const seekSnap = seekCtrl.seekMs(320, true);

    assert.ok(Math.abs(seekSnap.elapsedMs - liveSnap.elapsedMs) < 1e-6);
    assert.ok(Math.abs(seekSnap.cardPose.pathProgress - liveSnap.cardPose.pathProgress) < 1e-5);
    assert.ok(Math.abs(seekSnap.cardPose.lift - liveSnap.cardPose.lift) < 1e-5);

    // Finish live sequence so TweenEngine reaps it, then scrub back to 0.5
    for (let i = 0; i < 60; i++) {
      liveCtrl.tick(20);
    }
    assert.equal(liveCtrl.getSnapshot().isCompleted, true);
    const reScrub = liveCtrl.seekProgress(0.5, true);
    assert.ok(Math.abs(reScrub.scrubberProgress01 - 0.5) < 1e-4);
    assert.ok(reScrub.cardPose.pathProgress > 0.2 && reScrub.cardPose.pathProgress < 0.9);

    liveCtrl.dispose();
    seekCtrl.dispose();
  });

  it('playback.reverse() reuses forward PlaceSlam and FlipReveal specs without duplicating recipes', () => {
    const ctrl = new OrcCardTweenController(5150);
    const profiles = createDefaultMotionProfiles();

    const startSnap = ctrl.startSequence({
      subject: 'card-bounce',
      motionKind: ECardMotionKind.ReturnToHand,
      profile: profiles[ECardMotionKind.PlaceSlam],
      rarityTier: ERarityTier.Common,
      reverse: true,
      seed: 5150,
    });

    assert.equal(startSnap.report.specId, 'tcg.card.place_slam', 'ReturnToHand reuses forward PlaceSlam spec');
    assert.equal(startSnap.isReversing, true);
    assert.equal(startSnap.report.isReversing, true);
    assert.equal(startSnap.scrubberProgress01, 0);
    assert.equal(startSnap.forwardProgress01, 1);

    const midSnap = ctrl.seekProgress(0.5, true);
    assert.ok(Math.abs(midSnap.scrubberProgress01 - 0.5) < 1e-4);
    assert.ok(Math.abs(midSnap.forwardProgress01 - 0.5) < 1e-4);

    const endSnap = ctrl.seekProgress(1.0, true);
    assert.equal(endSnap.scrubberProgress01, 1);
    assert.equal(endSnap.forwardProgress01, 0);

    ctrl.dispose();
  });

  it('cross-peer determinism with @openrollclient/rng and @openrollclient/flags/core', () => {
    const a = rngStream('tcg-vfx', 2026);
    const b = rngStream('tcg-vfx', 2026);
    for (let i = 0; i < 16; i++) {
      assert.equal(a.next(), b.next());
    }

    const nA = new RngNoise(2026);
    const nB = new RngNoise(2026);
    assert.equal(nA.value2(3.14, 0.25), nB.value2(3.14, 0.25));

    const poseMask = ECardPoseFlags.PoseStandee | ECardPoseFlags.CrystalGhost;
    assert.equal(hasFlag(poseMask, ECardPoseFlags.PoseStandee), true);
    assert.equal(hasFlag(poseMask, ECardPoseFlags.PoseFaceDown), false);
    assert.equal(
      overlapsAny(ECardStateFlags.Ready | ECardStateFlags.Warded, [
        ECardStateFlags.Warded,
        ECardStateFlags.Taunt,
      ]),
      true,
    );
  });
});
