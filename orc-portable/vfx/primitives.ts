/**
 * OpenRollClient (ORC) — Composable Procedural VFX Shader & Geometry Primitives Facade
 *
 * Strictly delegates to the Five-Layer Composable VFX Architecture:
 *  - L1 (`l1-envelopes.ts`): `L1_ENVELOPES_GLSL_COMMON`, `seededRandom`
 *  - L2 (`l2-surfaces.ts`):  `L2_SURFACES_GLSL_COMMON`, `createEnergyRampUniforms`, `applyPaletteToMaterial`
 *  - L3 (`l3-paths.ts`):     `samplePath`
 *  - L4 (`l4-kernels.ts`):   `buildRibbonGeometryFromSamples`, `createRibbonKernelMaterial`,
 *                            `createDecalRingKernelMaterial`, `createShellKernelMaterial`
 *
 * ZERO duplicated `energyRamp`, `rimFresnel`, `stepAA`, or `worleyDissolveMask` GLSL anywhere.
 * Retains card-surface & tabletop-specific shaders (CardFace dissolve/foil/fracture,
 * CardAura, SelectionRing, CrystalGhost, BoardSlotHighlight, AimingRibbon, StandeePedestal,
 * CardStateOrnament, PhaseDivider) all consuming L2 canonical GLSL chunks.
 */

import * as THREE from 'three';
import { rngStream } from '@openrollclient/rng';
import {
  EDecalStyle,
  EDragValidity,
  ERibbonLateralMode,
  EShellShapeKind,
  ESpellAreaShape,
  EVfxEnergyFamily,
} from '../contracts';
import { L1_ENVELOPES_GLSL_COMMON } from './l1-envelopes';
import {
  applyPaletteToMaterial,
  createDeterministicClockUniforms,
  createEnergyRampUniforms,
  GLSL_CLOCK_UNIFORMS,
  GLSL_ENERGY_RAMP_UNIFORMS,
  GLSL_VARYINGS_POINT_MOTE,
  GLSL_VARYINGS_RIBBON,
  GLSL_VARYINGS_SURFACE,
  GLSL_VARYINGS_UV,
  GLSL_VERTEX_PIXEL_SCALE_HELPER,
  type IDeterministicClockUniforms,
  type IEnergyRampUniforms,
  type ITypedShaderMaterial,
  L2_SURFACES_GLSL_COMMON,
} from './l2-surfaces';
import { samplePath } from './l3-paths';
import {
  buildRibbonGeometryFromSamples,
  createDecalRingKernelMaterial,
  createRibbonKernelMaterial,
  createShellKernelMaterial,
} from './l4-kernels';

// Canonical Layer 1 & Layer 2 GLSL & Palette Re-Exports
export const ORC_VFX_GLSL_VERTEX_COMMON = L1_ENVELOPES_GLSL_COMMON;
export const ORC_VFX_GLSL_COMMON = L2_SURFACES_GLSL_COMMON;
export {
  applyPaletteToMaterial,
  createDeterministicClockUniforms,
  createEnergyRampUniforms,
  type IDeterministicClockUniforms,
  type IEnergyRampUniforms,
  type ITypedShaderMaterial,
};

// ---------------------------------------------------------------------------
// L4 Kernel-Delegated VFX Primitive Builders (Zero Duplicated Shader Code)
// ---------------------------------------------------------------------------

export function createShockwaveRingMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Arcane,
): THREE.ShaderMaterial {
  return createDecalRingKernelMaterial(family, EDecalStyle.Shockwave, ESpellAreaShape.Circle);
}

export function createArcLengthRibbonGeometry(
  curve: THREE.CubicBezierCurve3,
  segments = 40,
  halfWidth = 0.18,
): THREE.BufferGeometry {
  const samples = samplePath(curve, segments);
  return buildRibbonGeometryFromSamples(samples, halfWidth, ERibbonLateralMode.Frame, true);
}

export function createSpellRibbonMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Arcane,
): THREE.ShaderMaterial {
  return createRibbonKernelMaterial(family, ERibbonLateralMode.Frame, false);
}

export function createLightningBoltMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Lightning,
): THREE.ShaderMaterial {
  return createRibbonKernelMaterial(family, ERibbonLateralMode.Frame, true);
}

export function createConditionShellMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Divine,
): THREE.ShaderMaterial {
  return createShellKernelMaterial(family, EShellShapeKind.Dome);
}

export function createMythicPillarMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Divine,
): THREE.ShaderMaterial {
  return createShellKernelMaterial(family, EShellShapeKind.Pillar);
}

export function createWardHexDomeMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Arcane,
): THREE.ShaderMaterial {
  return createShellKernelMaterial(family, EShellShapeKind.WardHex);
}

export function createImpactSlashMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Fire,
): THREE.ShaderMaterial {
  return createDecalRingKernelMaterial(family, EDecalStyle.ImpactSlash, ESpellAreaShape.Circle);
}

export function createCounterSigilMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Cold,
): THREE.ShaderMaterial {
  return createDecalRingKernelMaterial(family, EDecalStyle.CounterHex, ESpellAreaShape.Circle);
}

export function createAreaDecalMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Fire,
): THREE.ShaderMaterial {
  return createDecalRingKernelMaterial(family, EDecalStyle.AreaShape, ESpellAreaShape.Circle);
}

export function createBounceSwirlMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Cold,
): THREE.ShaderMaterial {
  return createDecalRingKernelMaterial(family, EDecalStyle.Swirl, ESpellAreaShape.Circle);
}

export function createTurnWaveMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Divine,
): THREE.ShaderMaterial {
  return createDecalRingKernelMaterial(family, EDecalStyle.TurnWave, ESpellAreaShape.Circle);
}

// ---------------------------------------------------------------------------
// Card & Tabletop Surface Shaders (All Consuming Canonical L2 GLSL Chunks)
// ---------------------------------------------------------------------------

export interface ICardAuraUniforms extends IEnergyRampUniforms, IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
  uIntensity: { value: number };
  uPulse: { value: number };
}

export function createCardAuraMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Arcane,
): ITypedShaderMaterial<ICardAuraUniforms> {
  const ramp = createEnergyRampUniforms(family);
  const clock = createDeterministicClockUniforms(1001);
  const uniforms: ICardAuraUniforms = {
    ...ramp,
    ...clock,
    uIntensity: { value: 1.0 },
    uPulse: { value: 0.0 },
  };
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms,
    vertexShader: /* glsl */ `
      ${GLSL_CLOCK_UNIFORMS}
      ${GLSL_VARYINGS_UV}
      ${GLSL_VERTEX_PIXEL_SCALE_HELPER}
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPixelScale = computeViewPixelScale(projectionMatrix, mvPos, uViewportHeight);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${L2_SURFACES_GLSL_COMMON}
      ${GLSL_ENERGY_RAMP_UNIFORMS}
      ${GLSL_CLOCK_UNIFORMS}
      uniform float uIntensity;
      uniform float uPulse;
      ${GLSL_VARYINGS_UV}

      void main() {
        float tSec = resolveClockSec(uElapsedMs, uTime);
        vec2 p = sdfPaddedCoords(vUv);
        float d = sdRoundedBox(p, vec2(0.71, 0.76), 0.09);

        float outside = stepAA(-0.02, d);
        float falloff = 1.0 - smoothstep(0.0, 0.27, d);

        vec2 flowUv = vec2(p.x * 3.8, p.y * 3.2 - tSec * 1.15);
        float n = fbm3(flowUv);
        float wispEdge = 0.05 + n * 0.20 + uPulse * 0.06;
        float celFlame = stepAA(0.0, wispEdge - max(d, 0.0)) * outside;
        float crispRim = stableBandMask(d - 0.003, 0.028, vViewPixelScale);

        float combined = clamp(crispRim * 1.0 + celFlame * 0.58 + falloff * outside * 0.28, 0.0, 1.0);
        float heat = clamp(crispRim * 0.95 + (1.0 - smoothstep(0.0, 0.16, d)) * n * 0.85 + uPulse * 0.35, 0.0, 1.0);
        vec3 col = energyRamp(toonRamp(heat, 4.0), uCoreColor, uMidColor, uEdgeColor);

        float alpha = combined * uOpacity * uIntensity * (0.78 + uPulse * 0.32);
        if (alpha < 0.008) discard;
        gl_FragColor = vec4(col * 1.15, alpha);
      }
    `,
  }) as ITypedShaderMaterial<ICardAuraUniforms>;
}

export interface ISelectionRingUniforms extends IEnergyRampUniforms, IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
  uIntensity: { value: number };
}

export function createSelectionRingMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Arcane,
): ITypedShaderMaterial<ISelectionRingUniforms> {
  const ramp = createEnergyRampUniforms(family);
  const clock = createDeterministicClockUniforms(1002);
  const uniforms: ISelectionRingUniforms = {
    ...ramp,
    ...clock,
    uIntensity: { value: 1.0 },
  };
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms,
    vertexShader: /* glsl */ `
      ${GLSL_CLOCK_UNIFORMS}
      ${GLSL_VARYINGS_UV}
      ${GLSL_VERTEX_PIXEL_SCALE_HELPER}
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPixelScale = computeViewPixelScale(projectionMatrix, mvPos, uViewportHeight);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${L2_SURFACES_GLSL_COMMON}
      ${GLSL_ENERGY_RAMP_UNIFORMS}
      ${GLSL_CLOCK_UNIFORMS}
      uniform float uIntensity;
      ${GLSL_VARYINGS_UV}

      void main() {
        float tSec = resolveClockSec(uElapsedMs, uTime);
        vec2 p = sdfPaddedCoords(vUv);
        float d = sdRoundedBox(p, vec2(0.80, 0.84), 0.11);
        float line = stableBandMask(d, 0.022, vViewPixelScale);
        vec2 ap = abs(p);
        float cornerMask = stepAA(0.46, ap.x) * stepAA(0.48, ap.y);
        float angle = atan(p.y, p.x);
        float sweep = 0.55 + 0.45 * sin(angle * 2.0 - tSec * 3.0);
        float halo = (1.0 - smoothstep(0.0, 0.12, abs(d))) * 0.28;

        float mask = clamp(line * (0.45 + cornerMask * 0.55) * sweep + cornerMask * line * 0.65 + halo * 0.6, 0.0, 1.0);
        float heat = clamp(cornerMask * 0.9 + sweep * 0.45, 0.0, 1.0);
        vec3 col = energyRamp(toonRamp(heat, 3.0), uCoreColor, uMidColor, uEdgeColor);

        float alpha = mask * uOpacity * uIntensity;
        if (alpha < 0.008) discard;
        gl_FragColor = vec4(col * 1.25, alpha);
      }
    `,
  }) as ITypedShaderMaterial<ISelectionRingUniforms>;
}

export interface ICrystalGhostUniforms extends IEnergyRampUniforms, IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
  uValidity: { value: number };
}

export function createCrystalGhostMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Arcane,
): ITypedShaderMaterial<ICrystalGhostUniforms> {
  const ramp = createEnergyRampUniforms(family);
  const clock = createDeterministicClockUniforms(1003);
  const uniforms: ICrystalGhostUniforms = {
    ...ramp,
    ...clock,
    uValidity: { value: EDragValidity.Valid },
  };
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    toneMapped: true,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    uniforms,
    vertexShader: /* glsl */ `
      ${GLSL_CLOCK_UNIFORMS}
      ${GLSL_VARYINGS_SURFACE}
      ${GLSL_VERTEX_PIXEL_SCALE_HELPER}

      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        vec4 mvPos = viewMatrix * worldPos;
        vViewPixelScale = computeViewPixelScale(projectionMatrix, mvPos, uViewportHeight);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${L2_SURFACES_GLSL_COMMON}
      ${GLSL_ENERGY_RAMP_UNIFORMS}
      ${GLSL_CLOCK_UNIFORMS}
      uniform float uValidity;
      ${GLSL_VARYINGS_SURFACE}

      void main() {
        float tSec = resolveClockSec(uElapsedMs, uTime);
        vec2 p = vUv * 2.0 - 1.0;
        float d = sdRoundedBox(p, vec2(0.92, 0.94), 0.09);
        if (d > 0.01) discard;

        bool isInvalid = uValidity > 1.5;
        float fres = rimFresnel(vNormalWorld, vViewDir, 2.0);
        float borderBand = stableBandMask(d + 0.038, 0.038, vViewPixelScale);
        float innerRule = stableBandMask(d + 0.109, 0.012, vViewPixelScale);

        float perimAngle = atan(p.y, p.x);
        float validRunes = 0.72 + 0.28 * stepAA(0.0, sin(perimAngle * 16.0 - tSec * 3.5));
        float invalidDash = stepAA(0.0, sin(perimAngle * 14.0 + tSec * 5.0));

        float diamond = 1.0 - stepAA(0.24, abs(p.x) * 1.15 + abs(p.y) * 0.85);
        float diamondRing = diamond * stepAA(0.18, abs(p.x) * 1.15 + abs(p.y) * 0.85);
        float crossA = stableBandMask(p.x - p.y * 0.72, 0.045, vViewPixelScale);
        float crossB = stableBandMask(p.x + p.y * 0.72, 0.045, vViewPixelScale);
        float crossBound = 1.0 - stepAA(0.42, max(abs(p.x), abs(p.y)));
        float invalidCross = clamp(crossA + crossB, 0.0, 1.0) * crossBound;
        float scan = smoothstep(0.0, 1.0, sin((p.x + p.y) * 5.0 - tSec * 2.4) * 0.5 + 0.5);

        vec3 validCore = mix(uCoreColor, vec3(0.75, 1.0, 0.88), 0.35);
        vec3 validMid = mix(uMidColor, vec3(0.22, 0.88, 0.62), 0.42);
        vec3 validEdge = mix(uEdgeColor, vec3(0.08, 0.35, 0.32), 0.45);

        vec3 invalidCore = vec3(1.0, 0.88, 0.86);
        vec3 invalidMid = vec3(0.96, 0.26, 0.32);
        vec3 invalidEdge = vec3(0.45, 0.06, 0.12);

        float heat = isInvalid
          ? clamp(borderBand * invalidDash + invalidCross * 0.9 + fres * 0.4, 0.0, 1.0)
          : clamp(borderBand * validRunes + diamondRing * 0.85 + innerRule * 0.6 + scan * 0.25 + fres * 0.4, 0.0, 1.0);

        vec3 col = isInvalid
          ? energyRamp(toonRamp(heat, 3.0), invalidCore, invalidMid, invalidEdge)
          : energyRamp(toonRamp(heat, 4.0), validCore, validMid, validEdge);

        float bodyAlpha = 0.24 + fres * 0.25 + scan * 0.08;
        float glyphAlpha = isInvalid
          ? (borderBand * invalidDash * 0.75 + invalidCross * 0.7)
          : (borderBand * validRunes * 0.72 + innerRule * 0.42 + diamondRing * 0.65);

        float alpha = clamp(bodyAlpha + glyphAlpha, 0.0, 0.92) * uOpacity;
        gl_FragColor = vec4(col * 1.15, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  }) as ITypedShaderMaterial<ICrystalGhostUniforms>;
}

export function createMoteBufferGeometry(maxCount: number, seed: number): THREE.BufferGeometry {
  const rng = rngStream('tcg-vfx', seed);
  const positions = new Float32Array(maxCount * 3);
  const seeds = new Float32Array(maxCount * 4);

  for (let i = 0; i < maxCount; i++) {
    const angle = rng.next() * Math.PI * 2;
    const radius = rng.float(0.28, 1.23);
    const height = rng.float(0.35, 1.6);
    const phase = rng.next();
    positions[i * 3] = Math.cos(angle) * radius * 0.25;
    positions[i * 3 + 1] = 0.05;
    positions[i * 3 + 2] = Math.sin(angle) * radius * 0.25;

    seeds[i * 4] = angle;
    seeds[i * 4 + 1] = radius;
    seeds[i * 4 + 2] = height;
    seeds[i * 4 + 3] = phase;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
  return geometry;
}

export interface IMoteParticlesUniforms extends IEnergyRampUniforms, IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
  uProgress: { value: number };
  uSpread: { value: number };
  uPointSize: { value: number };
  uLooping: { value: number };
}

export function createMoteParticlesMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Arcane,
  looping = false,
): ITypedShaderMaterial<IMoteParticlesUniforms> {
  const ramp = createEnergyRampUniforms(family);
  const clock = createDeterministicClockUniforms(1004);
  const uniforms: IMoteParticlesUniforms = {
    ...ramp,
    ...clock,
    uProgress: { value: 0.0 },
    uSpread: { value: 1.0 },
    uPointSize: { value: 18.0 },
    uLooping: { value: looping ? 1.0 : 0.0 },
  };
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
    side: THREE.FrontSide,
    blending: THREE.AdditiveBlending,
    uniforms,
    vertexShader: /* glsl */ `
      ${L1_ENVELOPES_GLSL_COMMON}
      attribute vec4 aSeed;
      ${GLSL_CLOCK_UNIFORMS}
      uniform float uProgress;
      uniform float uSpread;
      uniform float uPointSize;
      uniform float uLooping;
      ${GLSL_VARYINGS_POINT_MOTE}

      void main() {
        float tSec = resolveClockSec(uElapsedMs, uTime);
        float angle = aSeed.x;
        float radius = aSeed.y * uSpread;
        float height = aSeed.z * uSpread;
        float phase = aSeed.w;

        vec3 p;
        if (uLooping > 0.5) {
          float t = fract(tSec * 0.38 + phase);
          float a = angle + tSec * (0.45 + phase * 0.4);
          p.x = cos(a) * (0.62 + radius * 0.28);
          p.y = 0.06 + t * height * 0.85;
          p.z = sin(a) * (0.86 + radius * 0.24);
          vAlpha = pinnedEnvelope(t);
          vHeat = 0.45 + 0.55 * (1.0 - t);
        } else {
          float t = clamp((uProgress - phase * 0.16) / 0.84, 0.0, 1.0);
          float ease = 1.0 - pow(1.0 - t, 3.0);
          float swirl = angle + ease * 0.8;
          p.x = cos(swirl) * radius * (0.35 + ease * 1.15);
          p.y = 0.04 + sin(t * ORC_PI) * height * 0.55 + ease * height * 0.65;
          p.z = sin(swirl) * radius * (0.35 + ease * 1.15);
          vAlpha = attackDecay(t, 0.12, 0.52);
          vHeat = 1.0 - t * 0.7;
        }

        vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mvPos;
        gl_PointSize = clamp((uPointSize * (0.65 + phase * 0.7)) / max(1.5, -mvPos.z), 4.0, 26.0);
      }
    `,
    fragmentShader: /* glsl */ `
      ${L2_SURFACES_GLSL_COMMON}
      ${GLSL_ENERGY_RAMP_UNIFORMS}
      ${GLSL_CLOCK_UNIFORMS}
      ${GLSL_VARYINGS_POINT_MOTE}

      void main() {
        vec2 uv = gl_PointCoord * 2.0 - 1.0;
        float dDiamond = abs(uv.x) + abs(uv.y);
        float dStar = abs(uv.x) * 0.65 + abs(uv.y) * 1.35;
        float d = min(dDiamond, min(dStar, abs(uv.x) * 1.35 + abs(uv.y) * 0.65));
        float shape = 1.0 - smoothstep(0.65, 0.95, d);
        if (shape < 0.01) discard;

        float core = 1.0 - smoothstep(0.12, 0.48, dDiamond);
        vec3 col = energyRamp(toonRamp(clamp(vHeat * 0.6 + core * 0.55, 0.0, 1.0), 4.0), uCoreColor, uMidColor, uEdgeColor);
        gl_FragColor = vec4(col * 1.35, shape * vAlpha * uOpacity);
      }
    `,
  }) as ITypedShaderMaterial<IMoteParticlesUniforms>;
}

export interface IDissolveCardFaceUniforms extends IEnergyRampUniforms, IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
  uMap: { value: THREE.Texture };
  uDissolve: { value: number };
  uEdgeWidth: { value: number };
  uEmissiveBoost: { value: number };
  uFoilIntensity: { value: number };
  uSheenSweep: { value: number };
  uGhostMix: { value: number };
  uTappedMix: { value: number };
  uHitFlash: { value: number };
  uFracture: { value: number };
  uMulliganMark: { value: number };
}

export function createDissolveCardFaceMaterial(
  texture: THREE.Texture,
  family: EVfxEnergyFamily = EVfxEnergyFamily.Arcane,
): ITypedShaderMaterial<IDissolveCardFaceUniforms> {
  const ramp = createEnergyRampUniforms(family);
  const clock = createDeterministicClockUniforms(0.0);
  const uniforms: IDissolveCardFaceUniforms = {
    ...ramp,
    ...clock,
    uMap: { value: texture },
    uDissolve: { value: 0.0 },
    uEdgeWidth: { value: 0.06 },
    uEmissiveBoost: { value: 0.0 },
    uFoilIntensity: { value: 0.45 },
    uSheenSweep: { value: 0.0 },
    uGhostMix: { value: 0.0 },
    uTappedMix: { value: 0.0 },
    uHitFlash: { value: 0.0 },
    uFracture: { value: 0.0 },
    uMulliganMark: { value: 0.0 },
  };
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: true,
    depthTest: true,
    toneMapped: true,
    side: THREE.FrontSide,
    blending: THREE.NormalBlending,
    uniforms,
    vertexShader: /* glsl */ `
      ${GLSL_CLOCK_UNIFORMS}
      ${GLSL_VARYINGS_SURFACE}
      ${GLSL_VERTEX_PIXEL_SCALE_HELPER}

      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        vec4 mvPos = viewMatrix * worldPos;
        vViewPixelScale = computeViewPixelScale(projectionMatrix, mvPos, uViewportHeight);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${L2_SURFACES_GLSL_COMMON}
      ${GLSL_ENERGY_RAMP_UNIFORMS}
      ${GLSL_CLOCK_UNIFORMS}
      uniform sampler2D uMap;
      uniform float uDissolve;
      uniform float uEdgeWidth;
      uniform float uEmissiveBoost;
      uniform float uFoilIntensity;
      uniform float uSheenSweep;
      uniform float uGhostMix;
      uniform float uTappedMix;
      uniform float uHitFlash;
      uniform float uFracture;
      uniform float uMulliganMark;
      ${GLSL_VARYINGS_SURFACE}

      void main() {
        float tSec = resolveClockSec(uElapsedMs, uTime);
        vec4 tex = texture2D(uMap, vUv);

        // Canonical L2 cellular Worley + fBM dissolve mask (zero duplicated dissolve math)
        vec3 dMask = worleyDissolveMask(vUv, uDissolve, uEdgeWidth, uSeed);
        if (dMask.x < 0.5) {
          discard;
        }
        float burnBand = dMask.y;
        float hotCore = dMask.z;

        vec3 N = normalize(vNormalWorld);
        vec3 V = normalize(vViewDir);
        float ndotv = clamp(dot(N, V), 0.0, 1.0);
        float fres = rimFresnel(N, V, 2.5);
        vec3 energyTint = energyRamp(toonRamp(clamp(burnBand + uEmissiveBoost * 0.5, 0.0, 1.0), 4.0), uCoreColor, uMidColor, uEdgeColor);

        // Linear RGBA card artwork (WebGL2 sRGB decode -> tonemapping_fragment + colorspace_fragment)
        vec3 baseRgb = tex.rgb * 1.04;

        if (uTappedMix > 0.001) {
          float luma = dot(baseRgb, vec3(0.299, 0.587, 0.114));
          vec3 coolMuted = mix(vec3(luma), vec3(luma * 0.72, luma * 0.78, luma * 1.02), 0.65);
          baseRgb = mix(baseRgb, coolMuted * 0.78, clamp(uTappedMix, 0.0, 1.0));
        }

        vec3 fractureGlow = vec3(0.0);
        if (uFracture > 0.001) {
          float fAmt = clamp(uFracture, 0.0, 1.0);
          float luma = dot(baseRgb, vec3(0.299, 0.587, 0.114));
          vec3 bruised = mix(vec3(luma * 0.45, luma * 0.40, luma * 0.72), vec3(0.62, 0.12, 0.30), 0.42);
          baseRgb = mix(baseRgb, bruised, fAmt * 0.85);
          vec2 crackCell = worley2D(vUv * vec2(3.8, 5.2) + vec2(uSeed * 0.9, 1.3));
          float hairline = stableBandMask(crackCell.y, 0.085, vViewPixelScale);
          float coreLine = stableBandMask(crackCell.y, 0.036, vViewPixelScale);
          vec3 crackCol = mix(vec3(0.74, 0.34, 1.0), vec3(1.0, 0.28, 0.42), 0.62);
          fractureGlow = (crackCol * hairline * 1.85 + vec3(1.55, 1.1, 1.25) * coreLine * 1.35) * fAmt;
        }

        vec2 p = vUv * 2.0 - 1.0;
        float borderBand = stepAA(0.74, max(abs(p.x), abs(p.y)));
        float viewPhase = (vUv.x * 0.85 + vUv.y * 0.55) + (1.0 - ndotv) * 1.35;
        vec3 holoSpec = 0.5 + 0.5 * cos(ORC_TAU * (viewPhase * 1.4 + vec3(0.0, 0.33, 0.67)));
        float diagLine = exp(-pow(fract(vUv.x * 0.72 + vUv.y * 0.45 - (1.0 - ndotv) * 0.9) - 0.5, 2.0) * 42.0);
        float foilContribution = uFoilIntensity * (diagLine * 0.24 + borderBand * 0.22 + fres * 0.14);

        float sweepCenter = mix(-0.35, 1.35, clamp(uSheenSweep, 0.0, 1.0));
        float sweepMask = uSheenSweep > 0.005
          ? exp(-pow((vUv.x * 0.78 + vUv.y * 0.42) - sweepCenter, 2.0) * 58.0) * (1.0 - smoothstep(0.9, 1.0, uSheenSweep))
          : 0.0;

        vec3 lit = baseRgb * (1.0 + fres * 0.14)
          + mix(holoSpec, uCoreColor, 0.45) * foilContribution
          + mix(vec3(1.0), uCoreColor, 0.35) * sweepMask * 0.72
          + energyTint * (uEmissiveBoost * 0.34 + fres * uEmissiveBoost * 0.42)
          + fractureGlow;

        if (uMulliganMark > 0.001) {
          float mAmt = clamp(uMulliganMark, 0.0, 1.0);
          float mBox = sdRoundedBox(p, vec2(0.92, 0.94), 0.06);
          float mRim = stableBandMask(mBox + 0.03, 0.045, vViewPixelScale);
          float topTag = (1.0 - stepAA(0.18, length(p - vec2(0.0, 0.76)))) * stepAA(-0.22, p.y - 0.76);
          vec3 amberCol = vec3(1.0, 0.76, 0.24);
          lit += amberCol * (mRim * 1.15 + topTag * 0.85) * mAmt;
        }

        float finalAlpha = tex.a * uOpacity;
        if (uGhostMix > 0.001) {
          float g = clamp(uGhostMix, 0.0, 1.0);
          float gBox = sdRoundedBox(p, vec2(0.92, 0.94), 0.07);
          float gRim = stableBandMask(gBox + 0.032, 0.042, vViewPixelScale);
          float scan = exp(-pow(fract((vUv.x * 0.65 + vUv.y * 0.85) - tSec * 0.55) - 0.5, 2.0) * 48.0);
          vec3 ghostCore = mix(vec3(0.24, 0.22, 0.56), uMidColor, 0.38);
          vec3 ghostEdge = mix(vec3(0.76, 0.72, 1.0), uCoreColor, 0.5);
          vec3 ghostRgb = ghostCore * (0.65 + baseRgb * 0.35) + ghostEdge * (fres * 0.95 + gRim * 1.1 + scan * 0.55);
          lit = mix(lit, ghostRgb, g);
          float ghostAlpha = clamp(0.28 + fres * 0.48 + gRim * 0.55 + scan * 0.16, 0.0, 0.92);
          finalAlpha = mix(finalAlpha, ghostAlpha * uOpacity, g);
        }

        vec3 burnRgb = energyTint * 1.65 + mix(uCoreColor, vec3(1.55, 1.48, 1.38), 0.65) * hotCore * 1.35;
        vec3 finalRgb = mix(lit, burnRgb, burnBand) + vec3(1.45, 1.38, 1.32) * clamp(uHitFlash, 0.0, 1.0);

        gl_FragColor = vec4(finalRgb, finalAlpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  }) as ITypedShaderMaterial<IDissolveCardFaceUniforms>;
}

export interface IBoardSlotHighlightUniforms
  extends IEnergyRampUniforms,
    IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
  uState: { value: number };
  uHoverPulse: { value: number };
}

export function createBoardSlotHighlightMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Arcane,
): ITypedShaderMaterial<IBoardSlotHighlightUniforms> {
  const ramp = createEnergyRampUniforms(family);
  const clock = createDeterministicClockUniforms(1005);
  const uniforms: IBoardSlotHighlightUniforms = {
    ...ramp,
    ...clock,
    uState: { value: 0.0 },
    uHoverPulse: { value: 0.0 },
  };
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms,
    vertexShader: /* glsl */ `
      ${GLSL_CLOCK_UNIFORMS}
      ${GLSL_VARYINGS_UV}
      ${GLSL_VERTEX_PIXEL_SCALE_HELPER}
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPixelScale = computeViewPixelScale(projectionMatrix, mvPos, uViewportHeight);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${L2_SURFACES_GLSL_COMMON}
      ${GLSL_ENERGY_RAMP_UNIFORMS}
      ${GLSL_CLOCK_UNIFORMS}
      uniform float uState;
      uniform float uHoverPulse;
      ${GLSL_VARYINGS_UV}

      void main() {
        float tSec = resolveClockSec(uElapsedMs, uTime);
        vec2 p = vUv * 2.0 - 1.0;
        float d = sdRoundedBox(p, vec2(0.88, 0.90), 0.08);
        if (d > 0.04) discard;

        float border = stableBandMask(d + 0.015, 0.03, vViewPixelScale);
        vec2 ap = abs(p);
        float corners = stepAA(0.50, ap.x) * stepAA(0.52, ap.y);
        float innerFill = (1.0 - stepAA(-0.04, d));
        float pulse = 0.72 + 0.28 * sin(tSec * 4.2);

        if (uState < 0.5) {
          float idleAlpha = (border * corners * 0.28 + border * 0.08 + uHoverPulse * (border * 0.45 + innerFill * 0.14));
          vec3 col = energyRamp(0.55 + uHoverPulse * 0.35, uCoreColor, uMidColor, uEdgeColor);
          gl_FragColor = vec4(col, idleAlpha * uOpacity);
          return;
        }

        if (uState > 2.5 && uState < 3.5) {
          float ang = atan(p.y, p.x);
          float dash = stepAA(0.0, sin(ang * 14.0 + tSec * 6.0));
          float crossA = stableBandMask(p.x - p.y * 0.72, 0.045, vViewPixelScale);
          float crossB = stableBandMask(p.x + p.y * 0.72, 0.045, vViewPixelScale);
          float crossBound = 1.0 - stepAA(0.38, max(abs(p.x), abs(p.y)));
          float xMark = clamp(crossA + crossB, 0.0, 1.0) * crossBound;
          vec3 warnCol = energyRamp(toonRamp(border * dash * 0.8 + xMark, 3.0), vec3(1.0, 0.86, 0.84), vec3(0.98, 0.24, 0.32), vec3(0.45, 0.06, 0.12));
          float alpha = clamp(border * dash * 0.92 + xMark * 0.72 + innerFill * 0.18, 0.0, 0.95) * uOpacity;
          gl_FragColor = vec4(warnCol * 1.2, alpha);
          return;
        }

        if (uState > 4.5) {
          float r = length(p * vec2(1.0, 1.3));
          float ring = stableBandMask(r - 0.455, 0.035, vViewPixelScale);
          float ticks = stepAA(0.90, abs(cos(atan(p.y, p.x) * 2.0 + tSec * 2.5))) * stepAA(0.30, r) * (1.0 - stepAA(0.58, r));
          vec3 lockCol = energyRamp(toonRamp(clamp(ring + ticks + corners * border, 0.0, 1.0), 4.0), vec3(1.0, 0.95, 0.82), vec3(1.0, 0.42, 0.22), vec3(0.62, 0.12, 0.16));
          float alpha = clamp(border * (0.65 + corners * 0.35) + ring * 0.85 + ticks * 0.9 + innerFill * 0.2, 0.0, 1.0) * uOpacity;
          gl_FragColor = vec4(lockCol * 1.35, alpha);
          return;
        }

        bool isHovered = uState > 1.5;
        bool isSynergy = uState > 3.5;
        float diamond = (1.0 - stepAA(0.24, abs(p.x) * 1.15 + abs(p.y) * 0.85))
          * stepAA(0.18, abs(p.x) * 1.15 + abs(p.y) * 0.85);

        vec3 coreC = isSynergy ? mix(uCoreColor, vec3(1.0, 0.97, 0.80), 0.55) : uCoreColor;
        vec3 midC = isSynergy ? mix(uMidColor, vec3(0.96, 0.77, 0.32), 0.52) : mix(uMidColor, vec3(0.28, 0.92, 0.68), isHovered ? 0.35 : 0.15);
        vec3 edgeC = uEdgeColor;

        float heat = clamp(border * 0.85 + corners * 0.4 + (isSynergy ? diamond * 0.9 : 0.0), 0.0, 1.0);
        vec3 col = energyRamp(toonRamp(heat, 4.0), coreC, midC, edgeC);

        float baseAlpha = isHovered
          ? (border * 0.95 + corners * border * 0.4 + innerFill * 0.24 + diamond * 0.65)
          : (border * (0.42 + corners * 0.35) * pulse + innerFill * 0.09 + (isSynergy ? diamond * 0.4 : 0.0));

        gl_FragColor = vec4(col * (isHovered ? 1.35 : 1.05), clamp(baseAlpha, 0.0, 0.96) * uOpacity);
      }
    `,
  }) as ITypedShaderMaterial<IBoardSlotHighlightUniforms>;
}

export interface IAimingRibbonUniforms extends IEnergyRampUniforms, IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
  uLocked: { value: number };
}

export function createAimingRibbonMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Arcane,
): ITypedShaderMaterial<IAimingRibbonUniforms> {
  const ramp = createEnergyRampUniforms(family);
  const clock = createDeterministicClockUniforms(1006);
  const uniforms: IAimingRibbonUniforms = {
    ...ramp,
    ...clock,
    uLocked: { value: 0.0 },
  };
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aAlong;
      ${GLSL_CLOCK_UNIFORMS}
      ${GLSL_VARYINGS_RIBBON}
      ${GLSL_VERTEX_PIXEL_SCALE_HELPER}
      void main() {
        vAlong = aAlong;
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPixelScale = computeViewPixelScale(projectionMatrix, mvPos, uViewportHeight);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${L2_SURFACES_GLSL_COMMON}
      ${GLSL_ENERGY_RAMP_UNIFORMS}
      ${GLSL_CLOCK_UNIFORMS}
      uniform float uLocked;
      ${GLSL_VARYINGS_RIBBON}

      void main() {
        float tSec = resolveClockSec(uElapsedMs, uTime);
        float crossDist = abs(vUv.y - 0.5) * 2.0;
        float chevron = fract(vAlong * 8.0 - tSec * 2.8 - (1.0 - crossDist) * 0.35);
        float dash = stepAA(0.28, chevron) * (1.0 - stepAA(0.84, chevron));
        float core = stableBandMask(crossDist, 0.45, vViewPixelScale);
        float edgeMask = 1.0 - stepAA(0.92, crossDist);
        float env = smoothstep(0.0, 0.08, vAlong) * (1.0 - smoothstep(0.94, 1.0, vAlong));

        vec3 coreC = mix(uCoreColor, vec3(1.0, 0.95, 0.78), uLocked * 0.5);
        vec3 midC = mix(uMidColor, vec3(1.0, 0.45, 0.22), uLocked * 0.55);
        vec3 col = energyRamp(toonRamp(clamp(core * 0.8 + dash * 0.5, 0.0, 1.0), 4.0), coreC, midC, uEdgeColor);

        float alpha = (dash * edgeMask * 0.85 + core * 0.35) * env * uOpacity;
        if (alpha < 0.008) discard;
        gl_FragColor = vec4(col * (1.25 + uLocked * 0.4), alpha);
      }
    `,
  }) as ITypedShaderMaterial<IAimingRibbonUniforms>;
}

export function createRibbonFromPointsGeometry(
  points: THREE.Vector3[],
  halfWidth = 0.14,
  taperEnds = true,
): THREE.BufferGeometry {
  const count = Math.max(2, points.length);
  const vertCount = count * 2;
  const positions = new Float32Array(vertCount * 3);
  const tangents = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const along = new Float32Array(vertCount);
  const sides = new Float32Array(vertCount);
  const indices: number[] = [];

  const tangent = new THREE.Vector3();
  const side = new THREE.Vector3();
  const upRef = new THREE.Vector3(0, 1, 0);
  const altUp = new THREE.Vector3(1, 0, 0);

  for (let i = 0; i < count; i++) {
    const pt = points[i];
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(count - 1, i + 1)];
    tangent.subVectors(next, prev);
    if (tangent.lengthSq() < 1e-6) tangent.set(0, 1, 0);
    else tangent.normalize();

    const ref = Math.abs(tangent.y) > 0.92 ? altUp : upRef;
    side.crossVectors(tangent, ref).normalize();

    const s = i / (count - 1);
    const taper = taperEnds ? Math.max(0.16, Math.sin(s * Math.PI)) : 1.0;
    const hw = halfWidth * taper;

    const i0 = i * 2;
    const i1 = i0 + 1;
    positions[i0 * 3] = pt.x - side.x * hw;
    positions[i0 * 3 + 1] = pt.y - side.y * hw;
    positions[i0 * 3 + 2] = pt.z - side.z * hw;

    positions[i1 * 3] = pt.x + side.x * hw;
    positions[i1 * 3 + 1] = pt.y + side.y * hw;
    positions[i1 * 3 + 2] = pt.z + side.z * hw;

    tangents[i0 * 3] = tangent.x;
    tangents[i0 * 3 + 1] = tangent.y;
    tangents[i0 * 3 + 2] = tangent.z;
    tangents[i1 * 3] = tangent.x;
    tangents[i1 * 3 + 1] = tangent.y;
    tangents[i1 * 3 + 2] = tangent.z;

    uvs[i0 * 2] = s;
    uvs[i0 * 2 + 1] = 0;
    uvs[i1 * 2] = s;
    uvs[i1 * 2 + 1] = 1;
    along[i0] = s;
    along[i1] = s;
    sides[i0] = -hw;
    sides[i1] = hw;

    if (i < count - 1) {
      indices.push(i0, i0 + 2, i1, i1, i0 + 2, i1 + 2);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aTangent', new THREE.BufferAttribute(tangents, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aAlong', new THREE.BufferAttribute(along, 1));
  geo.setAttribute('aSide', new THREE.BufferAttribute(sides, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export interface IStandeePedestalUniforms
  extends IEnergyRampUniforms,
    IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
  uIntensity: { value: number };
}

export function createStandeePedestalMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Arcane,
): ITypedShaderMaterial<IStandeePedestalUniforms> {
  const ramp = createEnergyRampUniforms(family);
  const clock = createDeterministicClockUniforms(1007);
  const uniforms: IStandeePedestalUniforms = {
    ...ramp,
    ...clock,
    uIntensity: { value: 1.0 },
  };
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms,
    vertexShader: /* glsl */ `
      ${GLSL_CLOCK_UNIFORMS}
      ${GLSL_VARYINGS_UV}
      ${GLSL_VERTEX_PIXEL_SCALE_HELPER}
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPixelScale = computeViewPixelScale(projectionMatrix, mvPos, uViewportHeight);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${L2_SURFACES_GLSL_COMMON}
      ${GLSL_ENERGY_RAMP_UNIFORMS}
      ${GLSL_CLOCK_UNIFORMS}
      uniform float uIntensity;
      ${GLSL_VARYINGS_UV}

      void main() {
        float tSec = resolveClockSec(uElapsedMs, uTime);
        vec2 p = sdfPaddedCoords(vUv);
        float r = length(vec2(p.x * 0.92, p.y * 1.48));
        if (r > ORC_SDF_QUAD_PAD) discard;

        float outerRing = stableBandMask(r - 0.82, 0.06, vViewPixelScale);
        float innerRing = stableBandMask(r - 0.59, 0.03, vViewPixelScale);
        float ang = atan(p.y, p.x);
        float ticks = stepAA(0.35, sin(ang * 10.0 + tSec * 1.8)) * stepAA(0.64, r) * (1.0 - stepAA(0.74, r));
        float glow = (1.0 - smoothstep(0.0, 0.85, r)) * 0.24;

        float mask = clamp(outerRing + innerRing * 0.72 + ticks * 0.75 + glow, 0.0, 1.0);
        vec3 col = energyRamp(toonRamp(clamp(outerRing * 0.95 + innerRing * 0.6, 0.0, 1.0), 4.0), uCoreColor, uMidColor, uEdgeColor);
        float alpha = mask * uOpacity * uIntensity;
        if (alpha < 0.008) discard;
        gl_FragColor = vec4(col * 1.4, alpha);
      }
    `,
  }) as ITypedShaderMaterial<IStandeePedestalUniforms>;
}

export interface ICardStateOrnamentUniforms
  extends IEnergyRampUniforms,
    IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
  uStateMask: { value: number };
}

export function createCardStateOrnamentMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Arcane,
): ITypedShaderMaterial<ICardStateOrnamentUniforms> {
  const ramp = createEnergyRampUniforms(family);
  const clock = createDeterministicClockUniforms(1008);
  const uniforms: ICardStateOrnamentUniforms = {
    ...ramp,
    ...clock,
    uStateMask: { value: 0.0 },
  };
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms,
    vertexShader: /* glsl */ `
      ${GLSL_CLOCK_UNIFORMS}
      ${GLSL_VARYINGS_UV}
      ${GLSL_VERTEX_PIXEL_SCALE_HELPER}
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPixelScale = computeViewPixelScale(projectionMatrix, mvPos, uViewportHeight);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${L2_SURFACES_GLSL_COMMON}
      ${GLSL_ENERGY_RAMP_UNIFORMS}
      ${GLSL_CLOCK_UNIFORMS}
      uniform float uStateMask;
      ${GLSL_VARYINGS_UV}

      void main() {
        bool hasReady = mod(floor(uStateMask), 2.0) >= 0.5;
        bool hasTaunt = mod(floor(uStateMask / 16.0), 2.0) >= 0.5;
        bool hasLethal = mod(floor(uStateMask / 32.0), 2.0) >= 0.5;
        if (!hasReady && !hasTaunt && !hasLethal) discard;

        float tSec = resolveClockSec(uElapsedMs, uTime);
        vec2 p = vUv * 2.0 - 1.0;
        float d = sdRoundedBox(p, vec2(0.76, 0.80), 0.08);
        vec3 accumCol = vec3(0.0);
        float accumA = 0.0;

        if (hasReady) {
          float pulse = 0.65 + 0.35 * sin(tSec * 3.2);
          float rim = stableBandMask(d - 0.015, 0.04, vViewPixelScale);
          float soft = (1.0 - smoothstep(0.0, 0.16, abs(d))) * 0.35;
          vec3 readyCol = mix(uMidColor, vec3(0.28, 0.96, 0.72), 0.68);
          accumCol += readyCol * (rim * 1.25 + soft) * pulse;
          accumA = max(accumA, (rim * 0.85 + soft) * pulse);
        }

        if (hasTaunt) {
          float shieldRim = stableBandMask(d, 0.045, vViewPixelScale);
          float crestTop = (1.0 - stepAA(0.18, abs(p.x) * 1.3 + abs(p.y - 0.84) * 1.6)) * stepAA(0.74, p.y);
          float crestBot = (1.0 - stepAA(0.18, abs(p.x) * 1.3 + abs(p.y + 0.84) * 1.6)) * stepAA(0.74, -p.y);
          float tauntMask = clamp(shieldRim + crestTop + crestBot, 0.0, 1.0);
          vec3 goldCol = vec3(1.0, 0.84, 0.36);
          accumCol += goldCol * tauntMask * 1.45;
          accumA = max(accumA, tauntMask * 0.95);
        }

        if (hasLethal) {
          vec2 ap = abs(p);
          float cornerDist = length(ap - vec2(0.76, 0.80));
          float spark = (1.0 - stepAA(0.16 + 0.04 * sin(tSec * 6.5), cornerDist));
          float diag = stepAA(0.55, ap.x) * stepAA(0.58, ap.y) * stableBandMask(d - 0.01, 0.05, vViewPixelScale);
          float lethalMask = clamp(spark * 0.95 + diag, 0.0, 1.0);
          vec3 lethalCol = mix(vec3(1.0, 0.22, 0.42), vec3(0.74, 0.26, 1.0), 0.45);
          accumCol += lethalCol * lethalMask * 1.5;
          accumA = max(accumA, lethalMask * 0.92);
        }

        if (accumA < 0.01) discard;
        gl_FragColor = vec4(accumCol, clamp(accumA, 0.0, 1.0) * uOpacity);
      }
    `,
  }) as ITypedShaderMaterial<ICardStateOrnamentUniforms>;
}

export interface IPhaseDividerUniforms extends IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
  uFromPhase: { value: number };
  uToPhase: { value: number };
  uTransition: { value: number };
  uOpacity: { value: number };
}

export function createPhaseDividerMaterial(): ITypedShaderMaterial<IPhaseDividerUniforms> {
  const clock = createDeterministicClockUniforms(1009);
  const uniforms: IPhaseDividerUniforms = {
    ...clock,
    uFromPhase: { value: 0.0 },
    uToPhase: { value: 0.0 },
    uTransition: { value: 1.0 },
    uOpacity: { value: 0.88 },
  };
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms,
    vertexShader: /* glsl */ `
      ${GLSL_CLOCK_UNIFORMS}
      ${GLSL_VARYINGS_UV}
      ${GLSL_VERTEX_PIXEL_SCALE_HELPER}
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPixelScale = computeViewPixelScale(projectionMatrix, mvPos, uViewportHeight);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${L2_SURFACES_GLSL_COMMON}
      ${GLSL_CLOCK_UNIFORMS}
      uniform float uFromPhase;
      uniform float uToPhase;
      uniform float uTransition;
      uniform float uOpacity;
      ${GLSL_VARYINGS_UV}

      vec3 phaseColor(float phase) {
        if (phase > 1.5) return vec3(0.38, 0.88, 0.86);
        if (phase > 0.5) return vec3(1.0, 0.36, 0.24);
        return vec3(0.56, 0.42, 1.0);
      }

      void main() {
        float tSec = resolveClockSec(uElapsedMs, uTime);
        float x = vUv.x * 2.0 - 1.0;
        float y = abs(vUv.y * 2.0 - 1.0);

        float endFade = 1.0 - smoothstep(0.76, 1.0, abs(x));
        float coreLine = stableBandMask(y, 0.24, vViewPixelScale);
        float halo = 1.0 - smoothstep(0.18, 0.96, y);
        float ticks = stepAA(0.45, sin(vUv.x * 46.0 - tSec * 2.6)) * (1.0 - stepAA(0.56, y));
        float centerDiamond = 1.0 - stepAA(0.055, abs(x) * 1.4 + y * 0.12);

        float t = clamp(uTransition, 0.0, 1.0);
        float waveRadius = t * 1.15;
        float blendMask = 1.0 - smoothstep(waveRadius - 0.18, waveRadius + 0.05, abs(x));
        float wavePulse = exp(-pow((abs(x) - waveRadius) * 7.5, 2.0)) * sin(t * ORC_PI);

        vec3 colFrom = phaseColor(uFromPhase);
        vec3 colTo = phaseColor(uToPhase);
        vec3 col = mix(colFrom, colTo, blendMask);

        float pulseBoost = 1.0 + wavePulse * 1.35 + centerDiamond * 0.45;
        float alpha = (coreLine * 0.58 + halo * 0.22 + ticks * 0.24 + centerDiamond * 0.72 + wavePulse * 0.55) * endFade * uOpacity;
        if (alpha < 0.008) discard;
        gl_FragColor = vec4(col * pulseBoost, clamp(alpha, 0.0, 0.95));
      }
    `,
  }) as ITypedShaderMaterial<IPhaseDividerUniforms>;
}
