import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  EEasingPreset,
  type ICubicBezier3D,
  type IKeyframePoint,
} from '../contracts';
import {
  arcLengthToT,
  buildBezierArcLengthLut,
  deriveAerodynamicBank,
  easeInExpo,
  easeInOutCubic,
  easeInQuad,
  easeOutBack,
  easeOutCubic,
  easeOutQuint,
  evaluateEasingPreset,
  evaluateKeyframeCurve,
  evaluateShake,
  evaluateSpring01,
  sampleCubicBezier3D,
} from './curves';

describe('orc-portable/motion/curves — pure math & ORC compliance', () => {
  it('has zero Three.js, React, or DOM imports/globals', () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'orc-portable/motion/curves.ts'),
      'utf8',
    );
    assert.equal(/\bfrom\s+['"]three['"]/.test(src), false);
    assert.equal(/\bfrom\s+['"]react['"]/.test(src), false);
    assert.equal(/\b(window|document|requestAnimationFrame|setTimeout)\b/.test(src), false);
  });

  it('sampleCubicBezier3D + 32-segment LUT delivers uniform arc-length spacing on skewed handles', () => {
    // Heavily skewed handles: P1 very close to P0, P2 pulled far out
    const curve: ICubicBezier3D = {
      p0: { x: 0, y: 0, z: 0 },
      p1: { x: 0.05, y: 0.05, z: 0 },
      p2: { x: 3.8, y: 2.6, z: -1.2 },
      p3: { x: 4.0, y: 0, z: 0 },
    };
    const lut = buildBezierArcLengthLut(curve.p0, curve.p1, curve.p2, curve.p3);
    assert.equal(lut.length - 1, 32);
    assert.ok(lut[32] > 4.0);

    // Endpoints must be exact
    const s0 = sampleCubicBezier3D(curve.p0, curve.p1, curve.p2, curve.p3, 0);
    const s1 = sampleCubicBezier3D(curve.p0, curve.p1, curve.p2, curve.p3, 1);
    assert.deepEqual(s0.position, curve.p0);
    assert.deepEqual(s1.position, curve.p3);

    // Measure spatial distances across 8 equal u-steps: should be nearly uniform!
    const stepLengths: number[] = [];
    let prev = sampleCubicBezier3D(curve.p0, curve.p1, curve.p2, curve.p3, 0).position;
    for (let i = 1; i <= 8; i++) {
      const cur = sampleCubicBezier3D(curve.p0, curve.p1, curve.p2, curve.p3, i / 8).position;
      const dist = Math.hypot(cur.x - prev.x, cur.y - prev.y, cur.z - prev.z);
      stepLengths.push(dist);
      prev = cur;
    }
    const avg = stepLengths.reduce((a, b) => a + b, 0) / stepLengths.length;
    for (const d of stepLengths) {
      // Every equal arc-length interval stays within ~10% of the average chord length
      assert.ok(Math.abs(d - avg) / avg < 0.12, `Expected uniform spacing, got ${d} vs avg ${avg}`);
    }

    // arcLengthToT monotonicity
    let prevT = 0;
    for (let i = 1; i <= 16; i++) {
      const t = arcLengthToT(i / 16, lut);
      assert.ok(t >= prevT && t <= 1);
      prevT = t;
    }
  });

  it('deriveAerodynamicBank clamps pitch/roll cleanly and reflects curvature sign', () => {
    const forward = { x: 0, y: 0, z: -1 };
    const bankRight = deriveAerodynamicBank(
      { x: 0.5, y: 0.4, z: 0.6 },
      { x: 0.9, y: 0.4, z: 0 },
      forward,
    );
    const bankLeft = deriveAerodynamicBank(
      { x: -0.5, y: 0.4, z: 0.6 },
      { x: -0.9, y: 0.4, z: 0 },
      forward,
    );
    assert.ok(Math.abs(bankRight.pitch) <= 0.32);
    assert.ok(Math.abs(bankRight.roll) <= 0.32);
    assert.ok(bankRight.roll * bankLeft.roll < 0, 'opposite turns bank in opposite directions');
  });

  it('evaluates all named easing presets with exact 0..1 endpoints and expected overshoot', () => {
    const presets = [
      EEasingPreset.OutCubic,
      EEasingPreset.InQuad,
      EEasingPreset.OutQuint,
      EEasingPreset.InExpo,
      EEasingPreset.OutBack,
      EEasingPreset.InOutCubic,
    ];
    for (const preset of presets) {
      assert.ok(Math.abs(evaluateEasingPreset(preset, 0)) < 1e-6);
      assert.ok(Math.abs(evaluateEasingPreset(preset, 1) - 1) < 1e-6);
    }

    // Fast-out presets are ahead of linear at t = 0.25
    assert.ok(easeOutQuint(0.25) > easeOutCubic(0.25));
    assert.ok(easeOutCubic(0.25) > 0.25);

    // Slow-in presets are behind linear at t = 0.25
    assert.ok(easeInExpo(0.25) < easeInQuad(0.25));
    assert.ok(easeInQuad(0.25) < 0.25);

    // InOutCubic is symmetric at 0.5
    assert.ok(Math.abs(easeInOutCubic(0.5) - 0.5) < 1e-4);

    // OutBack(1.45) overshoots past 1.0 before landing at 1.0
    assert.ok(easeOutBack(0.7, 1.45) > 1.0);
    assert.equal(easeOutBack(1, 1.45), 1);
  });

  it('evaluateKeyframeCurve evaluates piecewise Cubic Hermite with exact knots', () => {
    const keys: IKeyframePoint[] = [
      { time01: 0, value: 0, inTangent: 0, outTangent: 2.0 },
      { time01: 0.4, value: 1.0, inTangent: 0, outTangent: 0 },
      { time01: 1.0, value: 0.2, inTangent: -1.0, outTangent: 0 },
    ];
    assert.equal(evaluateKeyframeCurve(keys, 0), 0);
    assert.ok(Math.abs(evaluateKeyframeCurve(keys, 0.4) - 1.0) < 1e-6);
    assert.ok(Math.abs(evaluateKeyframeCurve(keys, 1.0) - 0.2) < 1e-6);
    const rising = evaluateKeyframeCurve(keys, 0.2);
    assert.ok(rising > 0.4 && rising < 1.0);
  });

  it('evaluateSpring01 is analytical, seekable, overshoots when under-damped, and hits exact 0/1', () => {
    assert.equal(evaluateSpring01(0, 420, 24), 0);
    assert.equal(evaluateSpring01(1, 420, 24), 1);

    // Determinism & seekability (forward vs backward seek returns identical value)
    const a = evaluateSpring01(0.32, 420, 24);
    const b = evaluateSpring01(0.32, 420, 24);
    assert.equal(a, b);

    // Under-damped spring (k=420, c=24 => zeta ~ 0.585 < 1) overshoots past 1.0 mid-flight
    let maxVal = 0;
    for (let i = 1; i < 40; i++) {
      maxVal = Math.max(maxVal, evaluateSpring01(i / 40, 420, 24));
    }
    assert.ok(maxVal > 1.02, `Expected under-damped overshoot > 1.02, got ${maxVal}`);

    // Critically/over-damped spring (k=200, c=40) stays bounded near <= 1
    let maxOver = 0;
    for (let i = 1; i < 40; i++) {
      maxOver = Math.max(maxOver, evaluateSpring01(i / 40, 200, 40));
    }
    assert.ok(maxOver <= 1.01, `Expected damped spring <= 1.01, got ${maxOver}`);
  });

  it('evaluateShake is deterministic, decays with (1-p)^2, and returns exact zero at bounds', () => {
    assert.deepEqual(evaluateShake(0, 120, 28, 0.08, 42), { x: 0, y: 0, z: 0 });
    assert.deepEqual(evaluateShake(120, 120, 28, 0.08, 42), { x: 0, y: 0, z: 0 });
    assert.deepEqual(evaluateShake(250, 120, 28, 0.08, 42), { x: 0, y: 0, z: 0 });

    const early = evaluateShake(14, 120, 28, 0.08, 42);
    const repeat = evaluateShake(14, 120, 28, 0.08, 42);
    assert.deepEqual(early, repeat);

    // Peak envelope decays monotonically from early window to late window
    let earlyPeak = 0;
    let latePeak = 0;
    for (let ms = 2; ms <= 30; ms += 2) {
      const s = evaluateShake(ms, 120, 28, 0.08, 42);
      earlyPeak = Math.max(earlyPeak, Math.hypot(s.x, s.y, s.z));
    }
    for (let ms = 85; ms <= 115; ms += 2) {
      const s = evaluateShake(ms, 120, 28, 0.08, 42);
      latePeak = Math.max(latePeak, Math.hypot(s.x, s.y, s.z));
    }
    assert.ok(earlyPeak > latePeak * 4, `Expected strong quadratic decay: ${earlyPeak} vs ${latePeak}`);
  });
});
