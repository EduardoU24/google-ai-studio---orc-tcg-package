/**
 * OpenRollClient (ORC) — VFX Layer 2: Surface, Mask & Palette Functions
 *
 * Strict Layer 2 boundary:
 *  - Depends ONLY on Layer 1 (`l1-envelopes.ts`), `contracts.ts`, and `THREE.Color`/`THREE.ShaderMaterial`.
 *  - Procedural 3-stop color ramps (zero external 1D LUT textures) covering all 11 EVfxEnergyFamily flags.
 *  - Single canonical GLSL surface & mask chunks (`energyRamp`, `rimFresnel`, `stepAA`,
 *    `discRingMask`, `radialFalloff`, `worleyDissolveMask`, `toonRamp`) shared by ALL shaders.
 */

import * as THREE from 'three';
import { Flags } from '@openrollclient/flags';
import { hasFlag } from '@openrollclient/flags/core';
import {
  EVfxEnergyFamily,
  type IEnergyPaletteSpec,
  type IVfxColor,
} from '../contracts';
import {
  clamp01,
  L1_ENVELOPES_GLSL_COMMON,
  smoothstep01,
} from './l1-envelopes';

// ---------------------------------------------------------------------------
// Canonical 11-Family Procedural Energy Palettes (Pure Serializable Data)
// ---------------------------------------------------------------------------

export const ENERGY_PALETTES: Record<EVfxEnergyFamily, IEnergyPaletteSpec> = {
  [EVfxEnergyFamily.Arcane]: {
    family: EVfxEnergyFamily.Arcane,
    name: 'Arcane',
    core: { r: 0.96, g: 0.92, b: 1.0, a: 1.0 },
    mid: { r: 0.56, g: 0.42, b: 1.0, a: 1.0 },
    edge: { r: 0.25, g: 0.14, b: 0.68, a: 1.0 },
    swatchHex: '#7c5cff',
  },
  [EVfxEnergyFamily.Divine]: {
    family: EVfxEnergyFamily.Divine,
    name: 'Divine',
    core: { r: 1.0, g: 0.98, b: 0.88, a: 1.0 },
    mid: { r: 0.96, g: 0.77, b: 0.32, a: 1.0 },
    edge: { r: 0.65, g: 0.38, b: 0.1, a: 1.0 },
    swatchHex: '#f5c451',
  },
  [EVfxEnergyFamily.Primal]: {
    family: EVfxEnergyFamily.Primal,
    name: 'Primal',
    core: { r: 0.9, g: 1.0, b: 0.86, a: 1.0 },
    mid: { r: 0.24, g: 0.84, b: 0.5, a: 1.0 },
    edge: { r: 0.08, g: 0.4, b: 0.22, a: 1.0 },
    swatchHex: '#3dd17a',
  },
  [EVfxEnergyFamily.Fire]: {
    family: EVfxEnergyFamily.Fire,
    name: 'Fire',
    core: { r: 1.0, g: 0.96, b: 0.76, a: 1.0 },
    mid: { r: 1.0, g: 0.44, b: 0.16, a: 1.0 },
    edge: { r: 0.6, g: 0.1, b: 0.08, a: 1.0 },
    swatchHex: '#fa6b29',
  },
  [EVfxEnergyFamily.Cold]: {
    family: EVfxEnergyFamily.Cold,
    name: 'Cold',
    core: { r: 0.94, g: 0.99, b: 1.0, a: 1.0 },
    mid: { r: 0.32, g: 0.8, b: 1.0, a: 1.0 },
    edge: { r: 0.1, g: 0.3, b: 0.68, a: 1.0 },
    swatchHex: '#52c7fa',
  },
  [EVfxEnergyFamily.Lightning]: {
    family: EVfxEnergyFamily.Lightning,
    name: 'Lightning',
    core: { r: 0.97, g: 0.99, b: 1.0, a: 1.0 },
    mid: { r: 0.46, g: 0.68, b: 1.0, a: 1.0 },
    edge: { r: 0.2, g: 0.24, b: 0.82, a: 1.0 },
    swatchHex: '#70a3ff',
  },
  [EVfxEnergyFamily.Acid]: {
    family: EVfxEnergyFamily.Acid,
    name: 'Acid',
    core: { r: 0.95, g: 1.0, b: 0.76, a: 1.0 },
    mid: { r: 0.64, g: 0.94, b: 0.2, a: 1.0 },
    edge: { r: 0.24, g: 0.48, b: 0.06, a: 1.0 },
    swatchHex: '#9eeb2e',
  },
  [EVfxEnergyFamily.Necrotic]: {
    family: EVfxEnergyFamily.Necrotic,
    name: 'Necrotic',
    core: { r: 0.86, g: 1.0, b: 0.88, a: 1.0 },
    mid: { r: 0.28, g: 0.76, b: 0.6, a: 1.0 },
    edge: { r: 0.16, g: 0.08, b: 0.32, a: 1.0 },
    swatchHex: '#47b894',
  },
  [EVfxEnergyFamily.Radiant]: {
    family: EVfxEnergyFamily.Radiant,
    name: 'Radiant',
    core: { r: 1.0, g: 1.0, b: 0.97, a: 1.0 },
    mid: { r: 1.0, g: 0.88, b: 0.56, a: 1.0 },
    edge: { r: 0.88, g: 0.56, b: 0.26, a: 1.0 },
    swatchHex: '#ffe08f',
  },
  [EVfxEnergyFamily.Force]: {
    family: EVfxEnergyFamily.Force,
    name: 'Force',
    core: { r: 0.96, g: 0.93, b: 1.0, a: 1.0 },
    mid: { r: 0.84, g: 0.38, b: 0.92, a: 1.0 },
    edge: { r: 0.38, g: 0.1, b: 0.56, a: 1.0 },
    swatchHex: '#d15ce0',
  },
  [EVfxEnergyFamily.Poison]: {
    family: EVfxEnergyFamily.Poison,
    name: 'Poison',
    core: { r: 0.88, g: 1.0, b: 0.8, a: 1.0 },
    mid: { r: 0.44, g: 0.78, b: 0.24, a: 1.0 },
    edge: { r: 0.16, g: 0.36, b: 0.12, a: 1.0 },
    swatchHex: '#6bc23d',
  },
};

export const WORKBENCH_ENERGY_FAMILIES: EVfxEnergyFamily[] = [
  EVfxEnergyFamily.Arcane,
  EVfxEnergyFamily.Divine,
  EVfxEnergyFamily.Primal,
  EVfxEnergyFamily.Fire,
  EVfxEnergyFamily.Cold,
  EVfxEnergyFamily.Lightning,
  EVfxEnergyFamily.Necrotic,
  EVfxEnergyFamily.Radiant,
  EVfxEnergyFamily.Force,
];

const ALL_ENERGY_FAMILIES_MASK =
  EVfxEnergyFamily.Arcane |
  EVfxEnergyFamily.Divine |
  EVfxEnergyFamily.Primal |
  EVfxEnergyFamily.Fire |
  EVfxEnergyFamily.Cold |
  EVfxEnergyFamily.Lightning |
  EVfxEnergyFamily.Acid |
  EVfxEnergyFamily.Poison |
  EVfxEnergyFamily.Necrotic |
  EVfxEnergyFamily.Radiant |
  EVfxEnergyFamily.Force;

export function resolveEnergyPalette(family: EVfxEnergyFamily): IEnergyPaletteSpec {
  const primary = hasFlag(ALL_ENERGY_FAMILIES_MASK, family)
    ? family
    : (Flags.first(family, ALL_ENERGY_FAMILIES_MASK) as EVfxEnergyFamily);
  return ENERGY_PALETTES[primary] ?? ENERGY_PALETTES[EVfxEnergyFamily.Arcane];
}

/**
 * Parameterized CPU-side 3-stop procedural energy ramp matching GLSL `energyRamp()`.
 * Covers all 11 EVfxEnergyFamily values with zero external LUTs.
 */
export function energyRamp(heat: number, family: EVfxEnergyFamily): IVfxColor {
  const pal = resolveEnergyPalette(family);
  const x = clamp01(heat);
  const tLow = smoothstep01(0.05, 0.55, x);
  const tHigh = smoothstep01(0.58, 0.94, x);

  const lr = pal.edge.r + (pal.mid.r - pal.edge.r) * tLow;
  const lg = pal.edge.g + (pal.mid.g - pal.edge.g) * tLow;
  const lb = pal.edge.b + (pal.mid.b - pal.edge.b) * tLow;

  return {
    r: lr + (pal.core.r - lr) * tHigh,
    g: lg + (pal.core.g - lg) * tHigh,
    b: lb + (pal.core.b - lb) * tHigh,
    a: 1.0,
  };
}

/**
 * FlatKit cel-stepped toon ramp on CPU (matches GLSL `toonRamp()`).
 */
export function toonRamp(ndl: number, steps: number): number {
  const s = Math.max(1, steps);
  return Math.floor(Math.min(0.999, clamp01(ndl)) * s + 0.5) / s;
}

// ---------------------------------------------------------------------------
// SDF Quad Padding & Typed Uniform / Varying Block Contracts (TSL-Isomorphic)
// ---------------------------------------------------------------------------

/**
 * Mandatory +5% quad geometry padding beyond outer SDF radius 1.0 so the
 * outer half of antialiasing ramps never hard-clips at the 4 cardinal edges.
 */
export const SDF_QUAD_AA_PADDING = 1.05;

export interface IEnergyRampUniforms {
  uCoreColor: { value: THREE.Color };
  uMidColor: { value: THREE.Color };
  uEdgeColor: { value: THREE.Color };
  uOpacity: { value: number };
}

export interface IDeterministicClockUniforms {
  uElapsedMs: { value: number };
  uTime: { value: number };
  uSeed: { value: number };
  uViewportHeight: { value: number };
}

export type ITypedShaderMaterial<TUniforms extends Record<string, THREE.IUniform>> = Omit<
  THREE.ShaderMaterial,
  'uniforms'
> & {
  uniforms: TUniforms;
};

export function createEnergyRampUniforms(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Arcane,
): IEnergyRampUniforms {
  const palette = resolveEnergyPalette(family);
  return {
    uCoreColor: { value: new THREE.Color(palette.core.r, palette.core.g, palette.core.b) },
    uMidColor: { value: new THREE.Color(palette.mid.r, palette.mid.g, palette.mid.b) },
    uEdgeColor: { value: new THREE.Color(palette.edge.r, palette.edge.g, palette.edge.b) },
    uOpacity: { value: 1.0 },
  };
}

export function createDeterministicClockUniforms(seed = 1): IDeterministicClockUniforms {
  return {
    uElapsedMs: { value: 0.0 },
    uTime: { value: 0.0 },
    uSeed: { value: seed },
    uViewportHeight: { value: 900.0 },
  };
}

export function applyPaletteToMaterial(
  material: THREE.ShaderMaterial,
  palette: IEnergyPaletteSpec,
  tint?: IVfxColor,
): void {
  const tr = tint ? tint.r : 1;
  const tg = tint ? tint.g : 1;
  const tb = tint ? tint.b : 1;

  if (material.uniforms.uCoreColor) {
    material.uniforms.uCoreColor.value.setRGB(
      palette.core.r * (0.4 + 0.6 * tr),
      palette.core.g * (0.4 + 0.6 * tg),
      palette.core.b * (0.4 + 0.6 * tb),
    );
  }
  if (material.uniforms.uMidColor) {
    material.uniforms.uMidColor.value.setRGB(
      palette.mid.r * tr,
      palette.mid.g * tg,
      palette.mid.b * tb,
    );
  }
  if (material.uniforms.uEdgeColor) {
    material.uniforms.uEdgeColor.value.setRGB(
      palette.edge.r * tr,
      palette.edge.g * tg,
      palette.edge.b * tb,
    );
  }
}

// ---------------------------------------------------------------------------
// Single-Source Shared GLSL Uniform & Varying Blocks (Zero Stage Drift)
// ---------------------------------------------------------------------------

export const GLSL_ENERGY_RAMP_UNIFORMS = /* glsl */ `
  uniform vec3 uCoreColor;
  uniform vec3 uMidColor;
  uniform vec3 uEdgeColor;
  uniform float uOpacity;
`;

export const GLSL_CLOCK_UNIFORMS = /* glsl */ `
  uniform float uElapsedMs;
  uniform float uTime;
  uniform float uSeed;
  uniform float uViewportHeight;
`;

export const GLSL_VARYINGS_UV = /* glsl */ `
  varying vec2 vUv;
  varying float vViewPixelScale;
`;

export const GLSL_VARYINGS_SURFACE = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vNormalWorld;
  varying vec3 vViewDir;
  varying float vViewPixelScale;
`;

export const GLSL_VARYINGS_RIBBON = /* glsl */ `
  varying float vAlong;
  varying vec2 vUv;
  varying float vViewPixelScale;
`;

export const GLSL_VARYINGS_MOTE_BATCH = /* glsl */ `
  varying vec2 vUv;
  varying vec4 vParams;
  varying vec4 vColor;
`;

export const GLSL_VARYINGS_MOTE_SWARM = /* glsl */ `
  varying vec2 vUv;
  varying float vHeat;
  varying float vAlpha;
  varying float vPattern;
`;

export const GLSL_VARYINGS_POINT_MOTE = /* glsl */ `
  varying float vHeat;
  varying float vAlpha;
`;

/**
 * Pure vertex-stage helper computing approximate world-space pixel width
 * from `projectionMatrix[1][1]` and view-space depth for sub-pixel hairline stability.
 */
export const GLSL_VERTEX_PIXEL_SCALE_HELPER = /* glsl */ `
  float computeViewPixelScale(mat4 proj, vec4 mvPos, float viewportHeightPx) {
    float depth = max(0.25, abs(mvPos.z));
    float projY = max(0.001, abs(proj[1][1]));
    float vpH = max(120.0, viewportHeightPx);
    return (2.0 * depth) / (projY * vpH);
  }
`;

// ---------------------------------------------------------------------------
// Layer 2 Shared GLSL Surface, Mask & Palette Chunks (Fragment Safe, TSL-Pure)
// ---------------------------------------------------------------------------

export const L2_SURFACES_GLSL_COMMON = /* glsl */ `
  ${L1_ENVELOPES_GLSL_COMMON}

  const float ORC_SDF_QUAD_PAD = 1.05;

  // TSL-isomorphic struct returned by stabilizeHairline (zero out/inout params)
  struct HairlineResult {
    float width;
    float coverage;
  };

  // Corrected Euclidean LAA step using length(vec2(dFdx(x), dFdy(x))) with 1e-5 floor
  // Keeps circles and rune rings perfectly round instead of Manhattan-rhombous.
  float stepAA(float edge, float x) {
    float grad = length(vec2(dFdx(x), dFdy(x)));
    float fw = max(grad * 0.70710678, 1e-5);
    return smoothstep(edge - fw, edge + fw, x);
  }

  // Single-argument signed-edge convenience LAA step (stepAA(0.0, v))
  float stepAA0(float v) {
    return stepAA(0.0, v);
  }

  // Maps UV 0..1 on a +5% AA-padded quad into [-1.05, +1.05] so radius 1.0 never clips
  vec2 sdfPaddedCoords(vec2 uv) {
    return (uv * 2.0 - 1.0) * ORC_SDF_QUAD_PAD;
  }

  // Pure TSL-isomorphic sub-pixel hairline stabilizer: clamps width >= 1.0 px and fades coverage
  HairlineResult stabilizeHairline(float desiredWidth, float pxWidth) {
    float safePx = max(pxWidth, 1e-5);
    float clampedWidth = max(desiredWidth, safePx);
    float coverage = clamp(desiredWidth / clampedWidth, 0.0, 1.0);
    return HairlineResult(clampedWidth, coverage);
  }

  // Pure SDF hairline band evaluator anchored to screen-space pixel width & view pixel scale
  float stableBandMask(float signedDist, float halfWidth, float viewPxScale) {
    float grad = max(length(vec2(dFdx(signedDist), dFdy(signedDist))), 1e-5);
    float minHalfPx = max(grad * 0.55, viewPxScale * 0.5);
    HairlineResult hr = stabilizeHairline(halfWidth, minHalfPx);
    return (1.0 - stepAA(hr.width, abs(signedDist))) * hr.coverage;
  }

  // Stylized FlatKit rim fresnel — single canonical pure definition across ALL ORC shaders
  float rimFresnel(vec3 normalDir, vec3 viewDir, float power) {
    float ndotv = clamp(dot(normalize(normalDir), normalize(viewDir)), 0.0, 1.0);
    return pow(1.0 - ndotv, power);
  }

  // FlatKit cel-stepped toon ramp
  float toonRamp(float ndl, float steps) {
    float s = max(1.0, steps);
    return floor(clamp(ndl, 0.0, 0.999) * s + 0.5) / s;
  }

  // Legacy alias delegating to toonRamp
  float celBand(float v, float steps) {
    return toonRamp(v, steps);
  }

  // Single canonical 3-stop procedural energy color ramp shared by ALL VFX & card shaders
  vec3 energyRamp(float heat, vec3 coreCol, vec3 midCol, vec3 edgeCol) {
    float x = clamp(heat, 0.0, 1.0);
    vec3 lowToMid = mix(edgeCol, midCol, smoothstep(0.05, 0.55, x));
    return mix(lowToMid, coreCol, smoothstep(0.58, 0.94, x));
  }

  // Legacy alias delegating directly to energyRamp
  vec3 sampleEnergyRamp(float t, vec3 coreCol, vec3 midCol, vec3 edgeCol) {
    return energyRamp(t, coreCol, midCol, edgeCol);
  }

  // Pure TSL-isomorphic filled AA disc core over +5% padded quad UVs
  float discCore(vec2 uv, float radius) {
    vec2 p = sdfPaddedCoords(uv);
    return 1.0 - stepAA(radius, length(p));
  }

  // Reusable AA radial disc/ring/arc mask over +5% padded quad UVs (arcStart/arcEnd in -PI..PI)
  float discRingMask(vec2 uv, float inner, float outer, float arcStart, float arcEnd) {
    vec2 p = sdfPaddedCoords(uv);
    float r = length(p);
    float radial = stepAA(inner, r) * (1.0 - stepAA(outer, r));
    if (arcEnd - arcStart >= ORC_TAU - 0.01) {
      return radial;
    }
    float ang = atan(p.y, p.x);
    float arcMask = stepAA(arcStart, ang) * (1.0 - stepAA(arcEnd, ang));
    return radial * arcMask;
  }

  // Smooth radial falloff over +5% padded quad UVs
  float radialFalloff(vec2 uv, float power) {
    vec2 p = sdfPaddedCoords(uv);
    float r = clamp(length(p), 0.0, 1.0);
    return pow(1.0 - r, max(0.25, power));
  }

  // Reusable layered fBM + Worley cellular dissolve mask:
  // returns vec3(visibleMask, burnBand, hotCore)
  vec3 worleyDissolveMask(vec2 uv, float progress, float edgeWidth, float seed) {
    vec2 seedOff = vec2(seed * 1.73, seed * 2.41);
    float nFbm = fbm3(uv * vec2(6.4, 8.8) + seedOff);
    vec2 wCell = worley2D(uv * vec2(5.2, 7.2) + seedOff * 0.65);
    float field = nFbm * 0.48 + clamp(wCell.x, 0.0, 1.0) * 0.28 + uv.y * 0.24;
    if (progress <= 0.001) {
      return vec3(1.0, 0.0, 0.0);
    }
    float visible = step(progress, field);
    float ew = max(0.025, edgeWidth);
    float edgeDist = field - progress;
    float burnBand = visible * (1.0 - smoothstep(0.0, ew, edgeDist));
    float hotCore = visible * (1.0 - smoothstep(0.0, ew * 0.36, edgeDist));
    return vec3(visible, burnBand, hotCore);
  }

  // Signed distance to a rounded rectangle centered at origin
  float sdRoundedBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + vec2(r);
    return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
  }

  // Procedural hexagonal grid edge distance
  float hexEdge(vec2 p) {
    vec2 r = vec2(1.0, 1.7320508);
    vec2 h = r * 0.5;
    vec2 a = mod(p, r) - h;
    vec2 b = mod(p - h, r) - h;
    vec2 gv = dot(a, a) < dot(b, b) ? a : b;
    float dist = max(abs(gv.x), dot(abs(gv), normalize(r)));
    return 0.5 - dist;
  }
`;
