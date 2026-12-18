import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EBoardCardTransferFlags,
  ECardMotionKind,
  ECardPoseFlags,
  ERarityTier,
  type ICardFlightAnchors,
  type ICardFlightFrame,
} from '../contracts';
import {
  buildArcLengthRibbonFrames,
  buildLightningPathPoints,
  computeStaggerDelayMs,
  createArcBezierCurve,
  DEFAULT_CARD_DRAG_CONFIG,
  evaluateBillboardYaw,
  evaluateBuffSwellPose,
  evaluateCardDrag,
  evaluateCardFlightPose,
  evaluateCardHoverPose,
  evaluateCardSpring,
  evaluateDeckRiffleSlice,
  evaluateDefenderRecoilPose,
  evaluateDragTiltPose,
  evaluateFlipPose,
  evaluateHandFan,
  evaluateHandFanPose,
  evaluatePhaseTransitionEnvelope,
  evaluateReversedPlacementPose,
  evaluateScryArcPose,
  evaluateStandeePose,
  evaluateTapPose,
  resolveFlightDebugTrajectory,
  resolvePlaceSlamBeats,
  retargetCardFlight,
  stepHoverProgress,
} from './card-poses';
import {
  createDefaultMotionProfiles,
  DEFAULT_HAND_FAN_CONFIG,
  DEFAULT_HOVER_SPRING,
} from '../vfx/presets';

const SAMPLE_ANCHORS: ICardFlightAnchors = {
  startPos: { x: 4.5, y: 0.6, z: -0.35 },
  startRot: { x: 0, y: 0, z: Math.PI },
  startScale: { x: 1, y: 1, z: 1 },
  inspectPos: { x: 0.15, y: 2.55, z: 1.65 },
  inspectRot: { x: 0.62, y: 0, z: 0 },
  inspectScale: { x: 1.24, y: 1.24, z: 1.24 },
  endPos: { x: -1.35, y: 0.04, z: -0.46 },
  endRot: { x: 0, y: 0, z: 0 },
  endScale: { x: 1, y: 1, z: 1 },
};

test('evaluateCardFlightPose is deterministic and lands at exact target at progress === 1', () => {
  const profiles = createDefaultMotionProfiles();
  const profile = profiles[ECardMotionKind.DrawReveal];

  const frameMid: ICardFlightFrame = {
    progress: 0.48,
    elapsedMs: 710,
    durationMs: profile.durationMs,
    seed: 42,
    reducedMotion: false,
    transferFlags: EBoardCardTransferFlags.ToHand,
    startPoseFlags: ECardPoseFlags.PoseFaceDown,
    endPoseFlags: ECardPoseFlags.PoseBillboard,
  };

  const a = evaluateCardFlightPose(frameMid, SAMPLE_ANCHORS, profile);
  const b = evaluateCardFlightPose(frameMid, SAMPLE_ANCHORS, profile);
  assert.deepEqual(a, b, 'Identical inputs must produce identical pose outputs');

  const endFrame: ICardFlightFrame = { ...frameMid, progress: 1.0, elapsedMs: profile.durationMs };
  const landed = evaluateCardFlightPose(endFrame, SAMPLE_ANCHORS, profile);
  assert.deepEqual(landed.position, SAMPLE_ANCHORS.endPos);
  assert.deepEqual(landed.rotation, SAMPLE_ANCHORS.endRot);
  assert.deepEqual(landed.scale, SAMPLE_ANCHORS.endScale);
  assert.equal(landed.frontVisible, true);
});

test('reducedMotion === true snaps flights to exact target and crossfades BanishDissolve in place', () => {
  const profiles = createDefaultMotionProfiles();
  for (const profile of Object.values(profiles)) {
    const frame: ICardFlightFrame = {
      progress: 0.35,
      elapsedMs: 120,
      durationMs: profile.durationMs,
      seed: 99,
      reducedMotion: true,
      transferFlags: EBoardCardTransferFlags.ToBoard,
      startPoseFlags: ECardPoseFlags.PoseBillboard,
      endPoseFlags: ECardPoseFlags.PoseFlat,
    };
    const pose = evaluateCardFlightPose(frame, SAMPLE_ANCHORS, profile);
    if (profile.kind === ECardMotionKind.BanishDissolve) {
      assert.deepEqual(pose.position, SAMPLE_ANCHORS.startPos);
      assert.ok(Math.abs(pose.opacity - 0.65) < 1e-5);
      const endPose = evaluateCardFlightPose({ ...frame, progress: 1.0 }, SAMPLE_ANCHORS, profile);
      assert.equal(endPose.opacity, 0);
    } else {
      assert.deepEqual(pose.position, SAMPLE_ANCHORS.endPos);
      assert.deepEqual(pose.rotation, SAMPLE_ANCHORS.endRot);
      assert.deepEqual(pose.scale, SAMPLE_ANCHORS.endScale);
    }
  }
});

test('Wave 2 FlipReveal obeys 3-phase timing, strict 90-deg privacy gate, and reducedMotion crossfade', () => {
  // Phase 1 (0..0.22): anticipation lift with face still strictly hidden
  const p1 = evaluateFlipPose(0.15, true, false, false, 0.72);
  assert.equal(p1.frontVisible, false);
  assert.ok(p1.liftY > 0.3);
  assert.ok(p1.pitchX < 0);

  // Just before 90-degree edge crossing (~0.45): still strictly hidden
  const preCross = evaluateFlipPose(0.45, true, false, false, 0.72);
  assert.equal(preCross.frontVisible, false, 'Front art must NEVER leak before 90-deg edge crossing');

  // After 90-degree crossing (~0.52): revealed + sheen sweep active
  const postCross = evaluateFlipPose(0.52, true, false, false, 0.72);
  assert.equal(postCross.frontVisible, true);
  assert.ok(postCross.sheenSweep > 0);

  // Exact terminal rest at progress === 1
  const end = evaluateFlipPose(1.0, true, false, false, 0.72);
  assert.equal(end.liftY, 0);
  assert.equal(end.flipAngleRad, 0);
  assert.equal(end.scale, 1);
  assert.equal(end.frontVisible, true);

  // Reduced motion performs clean in-place crossfade without lift/spin
  const rm = evaluateFlipPose(0.4, true, false, true, 0.72);
  assert.equal(rm.liftY, 0);
  assert.equal(rm.frontVisible, false);
  assert.ok(rm.opacity < 1);
});

test('Wave 2 Standee bottom-edge pivot never clips tabletop and Billboard tracks camera yaw', () => {
  const cardHeight = 1.66;
  const halfH = cardHeight * 0.5;
  for (let p = 0; p <= 1; p += 0.1) {
    const res = evaluateStandeePose(p, true, false, cardHeight, true);
    const minRequiredY = Math.sin(Math.min(Math.PI, Math.max(0, res.rotationX))) * halfH - 1e-6;
    assert.ok(res.offsetY >= minRequiredY, `Card clipped tabletop at p=${p}`);
  }

  const standeeEnd = evaluateStandeePose(1.0, true, false, cardHeight, true);
  assert.ok(Math.abs(standeeEnd.rotationX - Math.PI * 0.5) < 1e-5);
  assert.equal(standeeEnd.pedestalAlpha, 1);
  assert.equal(
    standeeEnd.poseFlags,
    ECardPoseFlags.PoseStandee | ECardPoseFlags.PoseBillboard,
  );

  const yaw = evaluateBillboardYaw({ x: 0, y: 0, z: 0 }, { x: 5, y: 4, z: 5 });
  assert.ok(Math.abs(yaw - Math.PI * 0.25) < 1e-5);
});

test('Wave 2 Hover Lift & Micro-Parallax stays within ±10 deg and obeys 180ms/150ms budgets', () => {
  const hEnter = stepHoverProgress(0, true, 90, false);
  assert.ok(Math.abs(hEnter - 0.5) < 1e-5);
  const hExit = stepHoverProgress(1, false, 75, false);
  assert.ok(Math.abs(hExit - 0.5) < 1e-5);

  const pose = evaluateCardHoverPose(1.0, { x: 1, y: -1 }, false, true);
  assert.ok(Math.abs(pose.tiltX) <= 0.175);
  assert.ok(Math.abs(pose.tiltZ) <= 0.175);
  assert.ok(pose.liftY > 0.1);
});

test('evaluateDragTiltPose clamps velocity-driven banking to ±18 deg', () => {
  const pose = evaluateDragTiltPose({ x: 1, y: 0, z: 0 }, { x: 50, y: 0, z: -50 }, false);
  assert.ok(Math.abs(pose.rotation.z) <= 0.315);
  assert.ok(pose.position.y > 0.8);
});

test('Wave 3 AttackLunge includes Hit-Stop freeze, Defender Recoil flash, Buff Swell, and pinned Lightning', () => {
  const profiles = createDefaultMotionProfiles();
  const atkProfile = profiles[ECardMotionKind.AttackLunge];
  const atkAnchors: ICardFlightAnchors = {
    startPos: { x: -1.35, y: 0.04, z: -0.46 },
    startRot: { x: 0, y: 0, z: 0 },
    startScale: { x: 1, y: 1, z: 1 },
    inspectPos: { x: 0.45, y: 0.18, z: -2.42 },
    inspectRot: { x: 0, y: 0, z: 0 },
    inspectScale: { x: 1, y: 1, z: 1 },
    endPos: { x: -1.35, y: 0.04, z: -0.46 },
    endRot: { x: 0, y: 0, z: 0 },
    endScale: { x: 1, y: 1, z: 1 },
  };

  // Hit-stop window (0.48..0.56) freezes near clash point with hitFlash > 0
  const hitA = evaluateCardFlightPose(
    {
      progress: 0.50,
      elapsedMs: 340,
      durationMs: atkProfile.durationMs,
      seed: 12,
      reducedMotion: false,
      transferFlags: 0,
      startPoseFlags: ECardPoseFlags.PoseFlat,
      endPoseFlags: ECardPoseFlags.PoseFlat,
    },
    atkAnchors,
    atkProfile,
  );
  assert.ok(hitA.hitFlash > 0);

  // Defender recoil triggers strictly at progress >= 0.48
  const defPre = evaluateDefenderRecoilPose(0.40, atkAnchors.inspectPos, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: -1 }, false);
  assert.equal(defPre.hitFlash, 0);
  const defHit = evaluateDefenderRecoilPose(0.52, atkAnchors.inspectPos, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: -1 }, false);
  assert.ok(defHit.hitFlash > 0.5);
  assert.ok(defHit.rotation.x > 0.1);

  // Buff swell peaks at 1.12x at midpoint and returns to exact 1.0x
  const buffMid = evaluateBuffSwellPose(0.5, atkAnchors.startPos, { x: 0, y: 0, z: 0 }, false);
  assert.ok(Math.abs(buffMid.scale.x - 1.12) < 1e-4);
  const buffEnd = evaluateBuffSwellPose(1.0, atkAnchors.startPos, { x: 0, y: 0, z: 0 }, false);
  assert.equal(buffEnd.scale.x, 1);

  // 20Hz Lightning bolt endpoints stay pinned exactly to origin and target
  const boltPts = buildLightningPathPoints({ x: -1, y: 0.3, z: 1 }, { x: 2, y: 0.3, z: -2 }, 20, 0.35, 250, 777);
  assert.equal(boltPts.length, 21);
  assert.ok(Math.abs(boltPts[0].x - -1) < 1e-5 && Math.abs(boltPts[0].z - 1) < 1e-5);
  assert.ok(Math.abs(boltPts[20].x - 2) < 1e-5 && Math.abs(boltPts[20].z - -2) < 1e-5);
});

test('evaluateCardSpring converges cleanly to target', () => {
  let state = { value: 0, velocity: 0 };
  for (let i = 0; i < 120; i++) {
    state = evaluateCardSpring(state, 1.0, DEFAULT_HOVER_SPRING, 1 / 60);
  }
  assert.equal(state.value, 1.0);
  assert.equal(state.velocity, 0);
});

test('evaluateHandFanPose lifts hovered card and pushes neighbors symmetrically', () => {
  const base = { x: 0, y: 1.0, z: 4.0 };
  const idleMid = evaluateHandFanPose(1, 3, -1, 0, base, DEFAULT_HAND_FAN_CONFIG);
  const hoveredMid = evaluateHandFanPose(1, 3, 1, 1, base, DEFAULT_HAND_FAN_CONFIG);
  assert.ok(hoveredMid.position.y > idleMid.position.y);
  assert.ok(hoveredMid.scale.x > idleMid.scale.x);

  const leftIdle = evaluateHandFanPose(0, 3, -1, 0, base, DEFAULT_HAND_FAN_CONFIG);
  const leftPushed = evaluateHandFanPose(0, 3, 1, 1, base, DEFAULT_HAND_FAN_CONFIG);
  assert.ok(leftPushed.position.x < leftIdle.position.x);
});

test('buildArcLengthRibbonFrames returns normalized along 0..1 and parallel-transport frames', () => {
  const curve = createArcBezierCurve(
    { x: -2, y: 0.2, z: 1 },
    { x: 2, y: 0.2, z: -2 },
    1.5,
    0.4,
  );
  const frames = buildArcLengthRibbonFrames(curve, 24);
  assert.equal(frames.points.length, 25);
  assert.equal(frames.along[0], 0);
  assert.equal(frames.along[24], 1);
  assert.ok(frames.points[12].y > 0.8);
});

test('computeStaggerDelayMs respects 24ms step and 144ms cap', () => {
  assert.equal(computeStaggerDelayMs(0), 0);
  assert.equal(computeStaggerDelayMs(3), 72);
  assert.equal(computeStaggerDelayMs(10), 144);
});

test('Wave 4 DestroyToGraveyard fractures at 0..0.25, tumbles 0.25..0.70, and settles exact at 1.0', () => {
  const profiles = createDefaultMotionProfiles();
  const profile = profiles[ECardMotionKind.DestroyToGraveyard];
  const baseFrame: ICardFlightFrame = {
    progress: 0.15,
    elapsedMs: 140,
    durationMs: profile.durationMs,
    seed: 77,
    reducedMotion: false,
    transferFlags: EBoardCardTransferFlags.None,
    startPoseFlags: ECardPoseFlags.PoseFlat,
    endPoseFlags: ECardPoseFlags.PoseFlat,
  };

  const shatter = evaluateCardFlightPose(baseFrame, SAMPLE_ANCHORS, profile);
  assert.ok(shatter.fractureAmount > 0.3, 'Fracture glow must be active during 0..0.25 hold');

  const tumble = evaluateCardFlightPose({ ...baseFrame, progress: 0.48 }, SAMPLE_ANCHORS, profile);
  assert.ok(tumble.position.y > SAMPLE_ANCHORS.endPos.y + 0.5);

  const landed = evaluateCardFlightPose({ ...baseFrame, progress: 1.0 }, SAMPLE_ANCHORS, profile);
  assert.deepEqual(landed.position, SAMPLE_ANCHORS.endPos);
  assert.equal(landed.fractureAmount, 0);
});

test('Wave 4 MillToGraveyard strictly enforces 90-deg apex privacy gate before revealing card', () => {
  const profiles = createDefaultMotionProfiles();
  const profile = profiles[ECardMotionKind.MillToGraveyard];
  const baseFrame: ICardFlightFrame = {
    progress: 0.2,
    elapsedMs: 100,
    durationMs: profile.durationMs,
    seed: 88,
    reducedMotion: false,
    transferFlags: EBoardCardTransferFlags.None,
    startPoseFlags: ECardPoseFlags.PoseFaceDown,
    endPoseFlags: ECardPoseFlags.PoseFlat,
  };

  const preApex = evaluateCardFlightPose({ ...baseFrame, progress: 0.22 }, SAMPLE_ANCHORS, profile);
  assert.equal(preApex.frontVisible, false, 'Milled card must stay hidden before apex 90-deg crossing');

  const postApex = evaluateCardFlightPose({ ...baseFrame, progress: 0.72 }, SAMPLE_ANCHORS, profile);
  assert.equal(postApex.frontVisible, true, 'Milled card must be readable face-up after apex crossing');

  const landed = evaluateCardFlightPose({ ...baseFrame, progress: 1.0 }, SAMPLE_ANCHORS, profile);
  assert.deepEqual(landed.position, SAMPLE_ANCHORS.endPos);
  assert.equal(landed.frontVisible, true);
});

test('Wave 4 ReturnToHand explicitly reuses PlaceSlam trajectory in reverse', () => {
  const profiles = createDefaultMotionProfiles();
  const placeProfile = profiles[ECardMotionKind.PlaceSlam];
  const handToBoardAnchors: ICardFlightAnchors = {
    startPos: { x: 0, y: 1.1, z: 3.4 },
    startRot: { x: 0.5, y: 0, z: 0 },
    startScale: { x: 1, y: 1, z: 1 },
    inspectPos: { x: -1.35, y: 0.04, z: -0.46 },
    inspectRot: { x: 0, y: 0, z: 0 },
    inspectScale: { x: 1, y: 1, z: 1 },
    endPos: { x: -1.35, y: 0.04, z: -0.46 },
    endRot: { x: 0, y: 0, z: 0 },
    endScale: { x: 1, y: 1, z: 1 },
  };
  const frame: ICardFlightFrame = {
    progress: 0.3,
    elapsedMs: 160,
    durationMs: placeProfile.durationMs,
    seed: 55,
    reducedMotion: false,
    transferFlags: EBoardCardTransferFlags.ToHand,
    startPoseFlags: ECardPoseFlags.PoseFlat,
    endPoseFlags: ECardPoseFlags.PoseBillboard,
  };

  const bounced = evaluateReversedPlacementPose(frame, handToBoardAnchors, placeProfile);
  const forwardAtMirror = evaluateCardFlightPose(
    {
      ...frame,
      progress: 0.7,
      startPoseFlags: ECardPoseFlags.PoseBillboard,
      endPoseFlags: ECardPoseFlags.PoseFlat,
    },
    handToBoardAnchors,
    placeProfile,
  );
  assert.ok(Math.abs(bounced.position.x - forwardAtMirror.position.x) < 1e-5);
  assert.ok(Math.abs(bounced.position.y - forwardAtMirror.position.y) < 1e-5);
  assert.ok(Math.abs(bounced.position.z - forwardAtMirror.position.z) < 1e-5);
});

test('Wave 4 Library choreographies (Scry Arc, Deck Riffle, Tutor Hold, Untap Wave, Phase Envelope)', () => {
  const left = evaluateScryArcPose(0, 2, { x: 0, y: 2.75, z: 1.5 });
  const right = evaluateScryArcPose(1, 2, { x: 0, y: 2.75, z: 1.5 });
  assert.ok(left.position.x < 0 && right.position.x > 0);
  assert.ok(Math.abs(left.position.x + right.position.x) < 1e-5);

  const riffleStart = evaluateDeckRiffleSlice(2, 5, 0, false);
  const riffleMid = evaluateDeckRiffleSlice(2, 5, 0.4, false);
  const riffleEnd = evaluateDeckRiffleSlice(2, 5, 1.0, false);
  const riffleReduced = evaluateDeckRiffleSlice(2, 5, 0.4, true);
  assert.equal(riffleStart.liftY, 0);
  assert.ok(riffleMid.liftY > 0.1 && Math.abs(riffleMid.fanX) > 0.1);
  assert.equal(riffleEnd.liftY, 0);
  assert.equal(riffleReduced.liftY, 0);

  assert.equal(evaluatePhaseTransitionEnvelope(0), 0);
  assert.ok(Math.abs(evaluatePhaseTransitionEnvelope(0.5) - 1) < 1e-5);
  assert.ok(Math.abs(evaluatePhaseTransitionEnvelope(1)) < 1e-5);

  const profiles = createDefaultMotionProfiles();
  const tutorMid = evaluateCardFlightPose(
    {
      progress: 0.5,
      elapsedMs: 640,
      durationMs: profiles[ECardMotionKind.TutorReveal].durationMs,
      seed: 19,
      reducedMotion: false,
      transferFlags: EBoardCardTransferFlags.ToHand,
      startPoseFlags: ECardPoseFlags.PoseFaceDown,
      endPoseFlags: ECardPoseFlags.PoseBillboard,
    },
    SAMPLE_ANCHORS,
    profiles[ECardMotionKind.TutorReveal],
  );
  assert.equal(tutorMid.frontVisible, true);
  assert.ok(tutorMid.scale.x >= SAMPLE_ANCHORS.inspectScale.x);

  const untapEnd = evaluateCardFlightPose(
    {
      progress: 1.0,
      elapsedMs: 420,
      durationMs: profiles[ECardMotionKind.UntapWave].durationMs,
      seed: 21,
      reducedMotion: false,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: ECardPoseFlags.PoseFlat,
      endPoseFlags: ECardPoseFlags.PoseFlat,
    },
    SAMPLE_ANCHORS,
    profiles[ECardMotionKind.UntapWave],
  );
  assert.deepEqual(untapEnd.rotation, SAMPLE_ANCHORS.endRot);
});

test('ORC Audit: every motion kind is pure, seekable, reversible, exact at p=1, and obeys PoseFaceDown privacy', () => {
  const profiles = createDefaultMotionProfiles();
  const samplePs = [0, 0.12, 0.35, 0.5, 0.78, 1];

  for (const profile of Object.values(profiles)) {
    // 1) Forward & reverse seek determinism + exact terminal target at p === 1
    const forward = samplePs.map((progress) =>
      evaluateCardFlightPose(
        {
          progress,
          elapsedMs: progress * profile.durationMs,
          durationMs: profile.durationMs,
          seed: 123,
          reducedMotion: false,
          transferFlags: EBoardCardTransferFlags.ToBoard,
          startPoseFlags: ECardPoseFlags.PoseFaceDown,
          endPoseFlags: ECardPoseFlags.PoseFlat,
        },
        SAMPLE_ANCHORS,
        profile,
      ),
    );
    const backward = [...samplePs].reverse().map((progress) =>
      evaluateCardFlightPose(
        {
          progress,
          elapsedMs: progress * profile.durationMs,
          durationMs: profile.durationMs,
          seed: 123,
          reducedMotion: false,
          transferFlags: EBoardCardTransferFlags.ToBoard,
          startPoseFlags: ECardPoseFlags.PoseFaceDown,
          endPoseFlags: ECardPoseFlags.PoseFlat,
        },
        SAMPLE_ANCHORS,
        profile,
      ),
    );
    backward.reverse();
    assert.deepEqual(forward, backward, `Motion ${profile.kind} must be identically reversible`);

    const terminal = forward[forward.length - 1];
    assert.deepEqual(terminal.position, SAMPLE_ANCHORS.endPos);
    assert.deepEqual(terminal.rotation, SAMPLE_ANCHORS.endRot);
    assert.deepEqual(terminal.scale, SAMPLE_ANCHORS.endScale);

    // 2) Face-down -> face-down MUST NEVER expose front art at any progress in 0..1
    for (let p = 0; p <= 1.0001; p += 0.05) {
      const hiddenPose = evaluateCardFlightPose(
        {
          progress: Math.min(1, p),
          elapsedMs: p * profile.durationMs,
          durationMs: profile.durationMs,
          seed: 123,
          reducedMotion: false,
          transferFlags: EBoardCardTransferFlags.None,
          startPoseFlags: ECardPoseFlags.PoseFaceDown,
          endPoseFlags: ECardPoseFlags.PoseFaceDown,
        },
        SAMPLE_ANCHORS,
        profile,
      );
      assert.equal(
        hiddenPose.frontVisible,
        false,
        `Motion ${profile.kind} leaked frontVisible=true at p=${p.toFixed(2)} when PoseFaceDown`,
      );
    }
  }

  // 3) Reversed placement obeys exact target (placementAnchors.startPos) at p=1 and reducedMotion=true
  const placeProfile = profiles[ECardMotionKind.PlaceSlam];
  const revReduced = evaluateReversedPlacementPose(
    {
      progress: 0.4,
      elapsedMs: 200,
      durationMs: placeProfile.durationMs,
      seed: 9,
      reducedMotion: true,
      transferFlags: EBoardCardTransferFlags.ToHand,
      startPoseFlags: ECardPoseFlags.PoseFlat,
      endPoseFlags: ECardPoseFlags.PoseBillboard,
    },
    SAMPLE_ANCHORS,
    placeProfile,
  );
  assert.deepEqual(revReduced.position, SAMPLE_ANCHORS.startPos);
  assert.deepEqual(revReduced.rotation, SAMPLE_ANCHORS.startRot);
  assert.deepEqual(revReduced.scale, SAMPLE_ANCHORS.startScale);

  const revEnd = evaluateReversedPlacementPose(
    {
      progress: 1.0,
      elapsedMs: placeProfile.durationMs,
      durationMs: placeProfile.durationMs,
      seed: 9,
      reducedMotion: false,
      transferFlags: EBoardCardTransferFlags.ToHand,
      startPoseFlags: ECardPoseFlags.PoseFlat,
      endPoseFlags: ECardPoseFlags.PoseBillboard,
    },
    SAMPLE_ANCHORS,
    placeProfile,
  );
  assert.deepEqual(revEnd.position, SAMPLE_ANCHORS.startPos);

  // 4) Exact zero-residue terminal precision for BuffSwell & PhaseTransitionEnvelope
  const buffEnd = evaluateBuffSwellPose(1.0, { x: 1, y: 0.04, z: -2 }, { x: 0, y: 0, z: 0 }, false);
  assert.equal(buffEnd.position.y, 0.04);
  assert.equal(buffEnd.scale.x, 1);
  assert.equal(buffEnd.emissiveBoost, 0);
  assert.equal(buffEnd.sheenSweep, 0);
  assert.equal(evaluatePhaseTransitionEnvelope(1.0), 0);

  // 5) Exhaustive 90-deg privacy check for FlipReveal
  for (let i = 0; i <= 100; i++) {
    const p = i / 100;
    const res = evaluateFlipPose(p, true, false, false, 0.72);
    if (res.flipAngleRad > Math.PI * 0.5) {
      assert.equal(res.frontVisible, false, `FlipReveal leaked at p=${p}, angle=${res.flipAngleRad}`);
    } else {
      assert.equal(res.frontVisible, true, `FlipReveal stayed hidden past 90 deg at p=${p}`);
    }
  }
});

test('Motion Choreography A-G: DrawReveal beats, HandFan tightening/parting, Magnetic Drag, PlaceSlam rarity hang, TapExhaust, Retarget C1', () => {
  const profiles = createDefaultMotionProfiles();

  // Beat A: DrawReveal (~1350ms) strict privacy gate before 90° crossing & gentle inspection hover
  const drawProfile = profiles[ECardMotionKind.DrawReveal];
  assert.equal(drawProfile.durationMs, 1350);
  const drawPre = evaluateCardFlightPose(
    {
      progress: 0.12,
      elapsedMs: 162,
      durationMs: drawProfile.durationMs,
      seed: 1,
      reducedMotion: false,
      transferFlags: EBoardCardTransferFlags.ToHand,
      startPoseFlags: ECardPoseFlags.PoseFaceDown,
      endPoseFlags: ECardPoseFlags.PoseBillboard,
    },
    SAMPLE_ANCHORS,
    drawProfile,
  );
  assert.equal(drawPre.frontVisible, false, 'DrawReveal must stay face-down prior to 90-deg flip crossing');
  const drawInspect = evaluateCardFlightPose(
    {
      progress: 0.45,
      elapsedMs: 607,
      durationMs: drawProfile.durationMs,
      seed: 1,
      reducedMotion: false,
      transferFlags: EBoardCardTransferFlags.ToHand,
      startPoseFlags: ECardPoseFlags.PoseFaceDown,
      endPoseFlags: ECardPoseFlags.PoseBillboard,
    },
    SAMPLE_ANCHORS,
    drawProfile,
  );
  assert.equal(drawInspect.frontVisible, true);
  assert.ok(Math.abs(drawInspect.position.y - SAMPLE_ANCHORS.inspectPos.y) <= 0.03);

  // Beat B: Hand Fan tightens spacing from 3 -> 10 cards, steps Z by +0.004, and parts i±1 / i±2 neighbors
  const anchor = { x: 0, y: 1.0, z: 4.0 };
  const smallGap =
    evaluateHandFan(2, 3, -1, 0, anchor, DEFAULT_HAND_FAN_CONFIG).position.x -
    evaluateHandFan(1, 3, -1, 0, anchor, DEFAULT_HAND_FAN_CONFIG).position.x;
  const bigGap =
    evaluateHandFan(5, 10, -1, 0, anchor, DEFAULT_HAND_FAN_CONFIG).position.x -
    evaluateHandFan(4, 10, -1, 0, anchor, DEFAULT_HAND_FAN_CONFIG).position.x;
  assert.ok(bigGap < smallGap, 'Hand fan spacing must tighten as hand grows 1..10');

  const card1 = evaluateHandFan(1, 5, -1, 0, anchor, DEFAULT_HAND_FAN_CONFIG);
  const card3 = evaluateHandFan(3, 5, -1, 0, anchor, DEFAULT_HAND_FAN_CONFIG);
  assert.ok(Math.abs((card3.position.z - card1.position.z) - 2 * 0.004) < 1e-5);

  const hoverCard = evaluateHandFan(2, 5, 2, 1, anchor, DEFAULT_HAND_FAN_CONFIG);
  assert.equal(hoverCard.rotation.z, 0, 'Hovered hand card straightens rotZ to 0');
  assert.ok(Math.abs(hoverCard.scale.x - 1.18) < 1e-5);

  const n1Idle = evaluateHandFan(3, 5, -1, 0, anchor, DEFAULT_HAND_FAN_CONFIG);
  const n1Parted = evaluateHandFan(3, 5, 2, 1, anchor, DEFAULT_HAND_FAN_CONFIG);
  assert.ok(Math.abs((n1Parted.position.x - n1Idle.position.x) - 0.18) < 1e-4);

  const n2Idle = evaluateHandFan(4, 5, -1, 0, anchor, DEFAULT_HAND_FAN_CONFIG);
  const n2Parted = evaluateHandFan(4, 5, 2, 1, anchor, DEFAULT_HAND_FAN_CONFIG);
  assert.ok(Math.abs((n2Parted.position.x - n2Idle.position.x) - 0.08) < 1e-4);

  // Beat C: Dragging inertia & 25% magnetic pull + height dip 0.65 -> 0.45 + nose-down pitch over valid slot
  const freeDrag = evaluateCardDrag(
    {
      cursorPos: { x: 1.0, y: 0, z: 0.5 },
      velocity: { x: 18, y: 0, z: -12 },
      validSlotPos: null,
      hasValidSlot: false,
      reducedMotion: false,
      currentPitch: 0,
      currentRoll: 0,
      pitchVelocity: 0,
      rollVelocity: 0,
      dtSec: 1 / 60,
    },
    DEFAULT_CARD_DRAG_CONFIG,
  );
  assert.ok(Math.abs(freeDrag.transform.position.y - 0.65) < 1e-4);
  assert.ok(Math.abs(freeDrag.roll) <= (18 * Math.PI) / 180 + 1e-4);

  const magDrag = evaluateCardDrag(
    {
      cursorPos: { x: 1.0, y: 0, z: 0.5 },
      velocity: { x: 0, y: 0, z: 0 },
      validSlotPos: { x: 2.0, y: 0, z: 0.5 },
      hasValidSlot: true,
      reducedMotion: false,
      currentPitch: 0,
      currentRoll: 0,
      pitchVelocity: 0,
      rollVelocity: 0,
      dtSec: 1 / 60,
    },
    DEFAULT_CARD_DRAG_CONFIG,
  );
  assert.ok(Math.abs(magDrag.transform.position.x - 1.25) < 1e-5, '25% magnetic pull toward valid slot');
  assert.ok(Math.abs(magDrag.transform.position.y - 0.45) < 1e-4, 'Height dips from 0.65 -> 0.45 over valid slot');

  // Beat D: PlaceSlam Epic/Mythic +120ms apex hang-time escalation
  const slamProfile = profiles[ECardMotionKind.PlaceSlam];
  const commonBeats = resolvePlaceSlamBeats(slamProfile, ERarityTier.Common);
  const mythicBeats = resolvePlaceSlamBeats(slamProfile, ERarityTier.Mythic);
  assert.equal(mythicBeats.effectiveDurationMs, commonBeats.effectiveDurationMs + 120);
  assert.ok(mythicBeats.hangEnd > commonBeats.hangEnd);

  // Beat F: Tap / Exhaust (~260ms) micro hop +0.12 Y & OutBack(1.25) 0 -> -90 deg
  const tapProfile = profiles[ECardMotionKind.TapExhaust];
  assert.equal(tapProfile.durationMs, 260);
  const tapMid = evaluateTapPose(0.5, { x: 0, y: 0.04, z: 0 }, { x: 0, y: 0, z: 0 }, true, false, -Math.PI * 0.5, 0.12);
  assert.ok(Math.abs(tapMid.position.y - 0.16) < 1e-4, 'Midpoint hop reaches +0.12 Y');
  const tapEnd = evaluateTapPose(1.0, { x: 0, y: 0.04, z: 0 }, { x: 0, y: 0, z: 0 }, true, false, -Math.PI * 0.5, 0.12);
  assert.equal(tapEnd.position.y, 0.04);
  assert.equal(tapEnd.rotation.y, -Math.PI * 0.5);

  // Beat G: Interruptible mid-flight retargeting preserves P0 & aligns P1 along current motion tangent
  const retargeted = retargetCardFlight(
    drawInspect,
    SAMPLE_ANCHORS,
    { x: 3, y: 1.5, z: -2 },
    0.35,
  );
  assert.deepEqual(retargeted.p0, drawInspect.position);
  assert.deepEqual(retargeted.anchors.startPos, drawInspect.position);
  assert.ok(retargeted.p1.x > retargeted.p0.x, 'P1 projects forward along positive X velocity tangent');
  assert.ok(retargeted.anchors.entryTangent !== undefined);

  // Debug trajectory spec resolves cleanly for PlaceSlam
  const debugSpec = resolveFlightDebugTrajectory(SAMPLE_ANCHORS, slamProfile, 0.5);
  assert.equal(debugSpec.active, true);
  assert.equal(debugSpec.progress, 0.5);
  assert.ok(debugSpec.p1.y > SAMPLE_ANCHORS.endPos.y);
});



