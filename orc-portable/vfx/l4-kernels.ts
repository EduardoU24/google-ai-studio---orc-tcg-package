/**
 * OpenRollClient (ORC) — VFX Layer 4: Pooled Zero-GC Three.js Kernels & Global Batchers
 *
 * Strict Layer 4 boundary:
 *  - Depends ONLY on `contracts.ts`, L1 (`l1-envelopes.ts`), L2 (`l2-surfaces.ts`),
 *    L3 (`l3-paths.ts`), and `three`.
 *  - Zero per-frame heap allocations:
 *      1. Shared Immutable Singleton Geometries (`createSharedVfxGeometries`: UnitQuad, UnitSphere, UnitDome, UnitPillar)
 *      2. `DynamicRibbonBuffer` (`MAX_RIBBON_SAMPLES = 64`, `THREE.DynamicDrawUsage`) updated in-place with exact `boundingSphere`
 *      3. `GlobalMoteBatcher` (`MAX_MOTES = 512`, single `THREE.InstancedMesh` draw call across ALL concurrent effects)
 *      4. Parameterized self-disposing kernels: `RibbonKernel`, `DecalRingKernel`, `ShellKernel`, `MoteSwarmKernel`
 *  - All shaders strictly import L1/L2 canonical GLSL chunks (zero duplicated color/fresnel math).
 */

import * as THREE from 'three';
import { rngStream } from '@openrollclient/rng';
import {
  EDecalStyle,
  EMotePatternKind,
  ERibbonLateralMode,
  EShellShapeKind,
  ESpellAreaShape,
  EVfxEnergyFamily,
  type IEnergyPaletteSpec,
  type IPathSamples,
  type IVfxColor,
} from '../contracts';
import {
  attackDecay,
  clamp01,
  L1_ENVELOPES_GLSL_COMMON,
  pinnedEnvelope,
  smoothstep01,
} from './l1-envelopes';
import {
  applyPaletteToMaterial,
  createDeterministicClockUniforms,
  createEnergyRampUniforms,
  GLSL_CLOCK_UNIFORMS,
  GLSL_ENERGY_RAMP_UNIFORMS,
  GLSL_VARYINGS_MOTE_BATCH,
  GLSL_VARYINGS_MOTE_SWARM,
  GLSL_VARYINGS_RIBBON,
  GLSL_VARYINGS_SURFACE,
  GLSL_VARYINGS_UV,
  GLSL_VERTEX_PIXEL_SCALE_HELPER,
  type IDeterministicClockUniforms,
  type IEnergyRampUniforms,
  type ITypedShaderMaterial,
  L2_SURFACES_GLSL_COMMON,
  resolveEnergyPalette,
  SDF_QUAD_AA_PADDING,
  toonRamp,
} from './l2-surfaces';
import {
  applyBoltJitterInPlace,
  MAX_RIBBON_SAMPLES,
  writeHelixSamplesInPlace,
} from './l3-paths';

/** Fixed single-draw-call particle capacity across ALL concurrent tabletop VFX. */
export const MAX_MOTES = 512;

const MAX_RIBBON_VERTS = (MAX_RIBBON_SAMPLES + 1) * 2;
const MAX_RIBBON_INDICES = MAX_RIBBON_SAMPLES * 6;

// Module-scope scratch flat buffers for RibbonKernel / shared builders (zero per-frame allocs)
const _scratchBasePos = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
const _scratchTan = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
const _scratchNorm = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
const _scratchBin = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
const _scratchAlong = new Float32Array(MAX_RIBBON_SAMPLES + 1);
const _scratchJitterPos = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
const _batchMoteRng = rngStream('tcg-vfx', 1337);

// ---------------------------------------------------------------------------
// 0. Shared Immutable Singleton Geometries (Rings, Decals, Orbs, Domes, Pillars)
// ---------------------------------------------------------------------------

export interface ISharedVfxGeometries {
  unitQuad: THREE.PlaneGeometry;
  unitVerticalQuad: THREE.PlaneGeometry;
  unitAuraQuad: THREE.PlaneGeometry;
  unitPedestalQuad: THREE.PlaneGeometry;
  unitSphere: THREE.SphereGeometry;
  unitDome: THREE.SphereGeometry;
  unitPillar: THREE.CylinderGeometry;
  unitHelixA: THREE.BufferGeometry;
  unitHelixB: THREE.BufferGeometry;
  dispose: () => void;
}

function buildStaticHelixGeometry(phaseOffset: number): THREE.BufferGeometry {
  const count = writeHelixSamplesInPlace(
    { x: 0, y: 0, z: 0 },
    0.84,
    1.95,
    1.75,
    phaseOffset,
    36,
    _scratchBasePos,
    _scratchTan,
    _scratchNorm,
    _scratchBin,
    _scratchAlong,
  );
  const buf = new DynamicRibbonBuffer(count - 1);
  buf.writeFromFlatArrays(
    _scratchBasePos,
    _scratchTan,
    _scratchBin,
    _scratchAlong,
    count,
    0.11,
    ERibbonLateralMode.Frame,
    true,
  );
  return buf.geometry;
}

export function createSharedVfxGeometries(): ISharedVfxGeometries {
  // +5% SDF AA quad padding prevents outer AA ramps from hard-clipping at cardinal edges
  const unitQuad = new THREE.PlaneGeometry(SDF_QUAD_AA_PADDING, SDF_QUAD_AA_PADDING, 1, 1);
  unitQuad.rotateX(-Math.PI / 2);
  unitQuad.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1.45);

  const unitVerticalQuad = new THREE.PlaneGeometry(
    1.75 * SDF_QUAD_AA_PADDING,
    1.75 * SDF_QUAD_AA_PADDING,
    1,
    1,
  );
  unitVerticalQuad.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1.65);

  const unitAuraQuad = new THREE.PlaneGeometry(
    1.62 * SDF_QUAD_AA_PADDING,
    2.22 * SDF_QUAD_AA_PADDING,
    1,
    1,
  );
  unitAuraQuad.rotateX(-Math.PI / 2);
  unitAuraQuad.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1.85);

  const unitPedestalQuad = new THREE.PlaneGeometry(
    1.48 * SDF_QUAD_AA_PADDING,
    1.12 * SDF_QUAD_AA_PADDING,
    1,
    1,
  );
  unitPedestalQuad.rotateX(-Math.PI / 2);
  unitPedestalQuad.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1.25);

  // Unit sphere (radius 1.0) scaled per use for projectile orbs / impact spheres
  const unitSphere = new THREE.SphereGeometry(1.0, 16, 12);
  unitSphere.computeBoundingSphere();

  // Unit half-dome shell for BuffPulse / WardDome / Spell impact
  const unitDome = new THREE.SphereGeometry(1.05, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.55);
  unitDome.computeBoundingSphere();

  // Sculpted vertical radiant light pillar
  const unitPillar = new THREE.CylinderGeometry(0.36, 0.68, 4.2, 20, 1, true);
  unitPillar.translate(0, 2.1, 0);
  unitPillar.computeBoundingSphere();

  const unitHelixA = buildStaticHelixGeometry(0);
  const unitHelixB = buildStaticHelixGeometry(Math.PI);

  return {
    unitQuad,
    unitVerticalQuad,
    unitAuraQuad,
    unitPedestalQuad,
    unitSphere,
    unitDome,
    unitPillar,
    unitHelixA,
    unitHelixB,
    dispose: () => {
      unitQuad.dispose();
      unitVerticalQuad.dispose();
      unitAuraQuad.dispose();
      unitPedestalQuad.dispose();
      unitSphere.dispose();
      unitDome.dispose();
      unitPillar.dispose();
      unitHelixA.dispose();
      unitHelixB.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// 1. DynamicRibbonBuffer & RibbonKernel (MAX_RIBBON_SAMPLES=64, DynamicDrawUsage)
// ---------------------------------------------------------------------------

export interface IRibbonKernelConfig {
  lateralMode: ERibbonLateralMode;
  halfWidth: number;
  taperEnds: boolean;
  boltStyle: boolean;
  family: EVfxEnergyFamily;
}

/**
 * Fixed-capacity pre-allocated ribbon BufferGeometry updated strictly in-place via
 * `THREE.DynamicDrawUsage`. Zero GC churn during 20 Hz lightning strobes or targeting drags.
 * Accurately maintains `geometry.boundingSphere` on every write so frustum culling never
 * hides long arcs prematurely when panning the tabletop camera.
 */
export class DynamicRibbonBuffer {
  public readonly geometry: THREE.BufferGeometry;
  public readonly maxSegments: number;

  private readonly posArray: Float32Array;
  private readonly tanArray: Float32Array;
  private readonly uvArray: Float32Array;
  private readonly alongArray: Float32Array;
  private readonly sideArray: Float32Array;

  private readonly posAttr: THREE.BufferAttribute;
  private readonly tanAttr: THREE.BufferAttribute;
  private readonly uvAttr: THREE.BufferAttribute;
  private readonly alongAttr: THREE.BufferAttribute;
  private readonly sideAttr: THREE.BufferAttribute;
  private disposed = false;

  constructor(maxSegments = MAX_RIBBON_SAMPLES) {
    this.maxSegments = Math.max(4, Math.min(MAX_RIBBON_SAMPLES, Math.floor(maxSegments)));
    const maxVerts = (this.maxSegments + 1) * 2;
    const maxIndices = this.maxSegments * 6;

    this.posArray = new Float32Array(maxVerts * 3);
    this.tanArray = new Float32Array(maxVerts * 3);
    this.uvArray = new Float32Array(maxVerts * 2);
    this.alongArray = new Float32Array(maxVerts);
    this.sideArray = new Float32Array(maxVerts);

    const indices = new Uint16Array(maxIndices);
    for (let i = 0; i < this.maxSegments; i++) {
      const i0 = i * 2;
      const i1 = i0 + 1;
      const base = i * 6;
      indices[base] = i0;
      indices[base + 1] = i0 + 2;
      indices[base + 2] = i1;
      indices[base + 3] = i1;
      indices[base + 4] = i0 + 2;
      indices[base + 5] = i1 + 2;
    }

    this.posAttr = new THREE.BufferAttribute(this.posArray, 3);
    this.tanAttr = new THREE.BufferAttribute(this.tanArray, 3);
    this.uvAttr = new THREE.BufferAttribute(this.uvArray, 2);
    this.alongAttr = new THREE.BufferAttribute(this.alongArray, 1);
    this.sideAttr = new THREE.BufferAttribute(this.sideArray, 1);

    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.tanAttr.setUsage(THREE.DynamicDrawUsage);
    this.uvAttr.setUsage(THREE.DynamicDrawUsage);
    this.alongAttr.setUsage(THREE.DynamicDrawUsage);
    this.sideAttr.setUsage(THREE.DynamicDrawUsage);

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setAttribute('aTangent', this.tanAttr);
    this.geometry.setAttribute('uv', this.uvAttr);
    this.geometry.setAttribute('aAlong', this.alongAttr);
    this.geometry.setAttribute('aSide', this.sideAttr);
    this.geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 4.0);
    this.geometry.setDrawRange(0, 0);
  }

  /**
   * Writes ribbon vertices strictly in-place from flat Float32Arrays (zero heap allocations)
   * and updates `geometry.boundingSphere` accurately.
   */
  public writeFromFlatArrays(
    pos: Float32Array,
    tan: Float32Array,
    bin: Float32Array,
    along: Float32Array,
    sampleCount: number,
    halfWidth: number,
    lateralMode: ERibbonLateralMode = ERibbonLateralMode.Frame,
    taperEnds = true,
  ): void {
    if (this.disposed) return;
    const maxSamples = this.maxSegments + 1;
    const count = Math.max(2, Math.min(maxSamples, Math.floor(sampleCount)));

    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const px = pos[i3];
      const py = pos[i3 + 1];
      const pz = pos[i3 + 2];
      const tx = tan[i3];
      const ty = tan[i3 + 1];
      const tz = tan[i3 + 2];
      const bx = bin[i3];
      const by = bin[i3 + 1];
      const bz = bin[i3 + 2];
      const s = along[i];

      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (pz < minZ) minZ = pz;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
      if (pz > maxZ) maxZ = pz;

      const taper = taperEnds ? Math.max(0.14, Math.sin(s * Math.PI)) : 1.0;
      const hw = halfWidth * taper;

      const v0 = i * 2;
      const v1 = v0 + 1;
      const v0_3 = v0 * 3;
      const v1_3 = v1 * 3;

      if (lateralMode === ERibbonLateralMode.Frame) {
        this.posArray[v0_3] = px - bx * hw;
        this.posArray[v0_3 + 1] = py - by * hw;
        this.posArray[v0_3 + 2] = pz - bz * hw;
        this.posArray[v1_3] = px + bx * hw;
        this.posArray[v1_3 + 1] = py + by * hw;
        this.posArray[v1_3 + 2] = pz + bz * hw;
      } else {
        this.posArray[v0_3] = px;
        this.posArray[v0_3 + 1] = py;
        this.posArray[v0_3 + 2] = pz;
        this.posArray[v1_3] = px;
        this.posArray[v1_3 + 1] = py;
        this.posArray[v1_3 + 2] = pz;
      }

      this.tanArray[v0_3] = tx;
      this.tanArray[v0_3 + 1] = ty;
      this.tanArray[v0_3 + 2] = tz;
      this.tanArray[v1_3] = tx;
      this.tanArray[v1_3 + 1] = ty;
      this.tanArray[v1_3 + 2] = tz;

      const v0_2 = v0 * 2;
      const v1_2 = v1 * 2;
      this.uvArray[v0_2] = s;
      this.uvArray[v0_2 + 1] = 0;
      this.uvArray[v1_2] = s;
      this.uvArray[v1_2 + 1] = 1;

      this.alongArray[v0] = s;
      this.alongArray[v1] = s;
      this.sideArray[v0] = -hw;
      this.sideArray[v1] = hw;
    }

    this.posAttr.needsUpdate = true;
    this.tanAttr.needsUpdate = true;
    this.uvAttr.needsUpdate = true;
    this.alongAttr.needsUpdate = true;
    this.sideAttr.needsUpdate = true;
    this.geometry.setDrawRange(0, (count - 1) * 6);

    // Accurate in-place boundingSphere update (zero allocations)
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const rx = (maxX - minX) * 0.5;
    const ry = (maxY - minY) * 0.5;
    const rz = (maxZ - minZ) * 0.5;
    const radius = Math.hypot(rx, ry, rz) + Math.max(0.55, halfWidth * 2.5);
    const bs = this.geometry.boundingSphere!;
    bs.center.set(cx, cy, cz);
    bs.radius = radius;
  }

  /**
   * Writes ribbon vertices in-place from an `IPathSamples` object.
   */
  public writeFromSamples(
    samples: IPathSamples,
    halfWidth: number,
    lateralMode: ERibbonLateralMode = ERibbonLateralMode.Frame,
    taperEnds = true,
  ): void {
    const count = Math.min(this.maxSegments + 1, samples.samples.length);
    for (let i = 0; i < count; i++) {
      const s = samples.samples[i];
      const i3 = i * 3;
      _scratchBasePos[i3] = s.position.x;
      _scratchBasePos[i3 + 1] = s.position.y;
      _scratchBasePos[i3 + 2] = s.position.z;
      _scratchTan[i3] = s.tangent.x;
      _scratchTan[i3 + 1] = s.tangent.y;
      _scratchTan[i3 + 2] = s.tangent.z;
      _scratchBin[i3] = s.binormal.x;
      _scratchBin[i3 + 1] = s.binormal.y;
      _scratchBin[i3 + 2] = s.binormal.z;
      _scratchAlong[i] = s.arc;
    }
    this.writeFromFlatArrays(
      _scratchBasePos,
      _scratchTan,
      _scratchBin,
      _scratchAlong,
      count,
      halfWidth,
      lateralMode,
      taperEnds,
    );
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.geometry.dispose();
  }
}

/**
 * Builds a standalone ribbon BufferGeometry from L3 `IPathSamples` (backward-compatible helper).
 */
export function buildRibbonGeometryFromSamples(
  samples: IPathSamples,
  halfWidth: number,
  lateralMode: ERibbonLateralMode = ERibbonLateralMode.Frame,
  taperEnds = true,
): THREE.BufferGeometry {
  const count = Math.max(2, Math.min(MAX_RIBBON_SAMPLES + 1, samples.samples.length));
  const buf = new DynamicRibbonBuffer(count - 1);
  buf.writeFromSamples(samples, halfWidth, lateralMode, taperEnds);
  return buf.geometry;
}

export interface IRibbonKernelUniforms extends IEnergyRampUniforms, IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
  uProgress: { value: number };
  uIntensity: { value: number };
  uBillboard: { value: number };
  uBoltMode: { value: number };
  uSinglePass: { value: number };
}

export function createRibbonKernelMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Arcane,
  lateralMode: ERibbonLateralMode = ERibbonLateralMode.Frame,
  boltStyle = false,
): ITypedShaderMaterial<IRibbonKernelUniforms> {
  const ramp = createEnergyRampUniforms(family);
  const clock = createDeterministicClockUniforms(7919);
  const uniforms: IRibbonKernelUniforms = {
    ...ramp,
    ...clock,
    uProgress: { value: 0.0 },
    uIntensity: { value: 1.0 },
    uBillboard: { value: lateralMode === ERibbonLateralMode.Billboard ? 1.0 : 0.0 },
    uBoltMode: { value: boltStyle ? 1.0 : 0.0 },
    uSinglePass: { value: 0.0 },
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
      attribute float aSide;
      attribute vec3 aTangent;
      ${GLSL_CLOCK_UNIFORMS}
      uniform float uBillboard;
      ${GLSL_VARYINGS_RIBBON}
      ${GLSL_VERTEX_PIXEL_SCALE_HELPER}

      void main() {
        vAlong = aAlong;
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        if (uBillboard > 0.5) {
          vec3 worldTan = normalize(mat3(modelMatrix) * aTangent);
          vec3 viewDir = normalize(cameraPosition - worldPos.xyz);
          vec3 lateral = cross(worldTan, viewDir);
          float latLen = length(lateral);
          lateral = latLen > 0.001 ? lateral / latLen : vec3(1.0, 0.0, 0.0);
          worldPos.xyz += lateral * aSide;
        }
        vec4 mvPos = viewMatrix * worldPos;
        vViewPixelScale = computeViewPixelScale(projectionMatrix, mvPos, uViewportHeight);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      ${L2_SURFACES_GLSL_COMMON}
      ${GLSL_ENERGY_RAMP_UNIFORMS}
      ${GLSL_CLOCK_UNIFORMS}
      uniform float uProgress;
      uniform float uIntensity;
      uniform float uBoltMode;
      uniform float uSinglePass;
      ${GLSL_VARYINGS_RIBBON}

      void main() {
        float tSec = resolveClockSec(uElapsedMs, uTime);
        float crossDist = abs(vUv.y - 0.5) * 2.0;

        if (uBoltMode > 0.5) {
          float core = stableBandMask(crossDist, 0.28, vViewPixelScale);
          float halo = uSinglePass > 0.5 ? core * 0.55 : (1.0 - smoothstep(0.22, 0.96, crossDist));
          float crackle = 0.72 + 0.28 * sin(vAlong * 28.0 - tSec * 38.0 + uSeed * 0.01);
          float env = attackDecay(uProgress, 0.1, 0.42);
          float span = stepAA(0.0, vAlong) * (1.0 - stepAA(min(1.0, uProgress * 2.4), vAlong));
          vec3 col = energyRamp(toonRamp(clamp(core * 0.9 + halo * 0.5, 0.0, 1.0), 4.0), uCoreColor, uMidColor, uEdgeColor);
          vec3 finalRgb = col * halo * 1.45 + vec3(1.65, 1.72, 1.95) * core;
          float alpha = clamp(halo * 0.72 + core * 0.95, 0.0, 1.0) * crackle * env * span * uOpacity * uIntensity;
          if (alpha < 0.008) discard;
          gl_FragColor = vec4(finalRgb, alpha);
          return;
        }

        // Standard flowing spell/helix/trail ribbon
        float head = uProgress * 1.35;
        float tail = max(0.0, head - 0.58);
        float inSpan = stepAA(tail, vAlong) * (1.0 - stepAA(head, vAlong));
        float env = pinnedEnvelope(vAlong) * attackDecay(uProgress, 0.08, 0.25);

        if (uSinglePass > 0.5) {
          // Simplified single-pass ribbon for Medium detail tier
          float band = stableBandMask(crossDist, 0.72, vViewPixelScale);
          vec3 col = energyRamp(toonRamp(clamp(1.0 - crossDist * 0.65, 0.0, 1.0), 3.0), uCoreColor, uMidColor, uEdgeColor);
          float alpha = band * inSpan * env * uOpacity * uIntensity;
          if (alpha < 0.008) discard;
          gl_FragColor = vec4(col * 1.25, alpha);
          return;
        }

        float flow = fbm3(vec2(vAlong * 7.0 - tSec * 6.0 + uSeed * 0.01, vUv.y * 3.0));
        float coreBand = stableBandMask(crossDist, 0.32 + flow * 0.22, vViewPixelScale);
        float outerBand = 1.0 - stepAA(0.86, crossDist);
        float headSpark = exp(-pow((vAlong - min(head, 1.0)) * 9.0, 2.0)) * (1.0 - crossDist);

        float heat = clamp(coreBand * 0.85 + headSpark * 1.1 + flow * 0.35, 0.0, 1.0);
        vec3 col = energyRamp(toonRamp(heat, 4.0), uCoreColor, uMidColor, uEdgeColor);
        float alpha = clamp(outerBand * 0.65 + coreBand * 0.55 + headSpark, 0.0, 1.0) * inSpan * env * uOpacity * uIntensity;
        if (alpha < 0.006) discard;
        gl_FragColor = vec4(col * 1.35, alpha);
      }
    `,
  }) as ITypedShaderMaterial<IRibbonKernelUniforms>;
}

export class RibbonKernel {
  public readonly mesh: THREE.Mesh;
  public readonly material: ITypedShaderMaterial<IRibbonKernelUniforms>;
  public readonly buffer: DynamicRibbonBuffer;
  private readonly config: IRibbonKernelConfig;
  private disposed = false;

  constructor(initialSamples: IPathSamples | null, config: IRibbonKernelConfig) {
    this.config = { ...config };
    this.buffer = new DynamicRibbonBuffer(MAX_RIBBON_SAMPLES);
    if (initialSamples) {
      this.buffer.writeFromSamples(
        initialSamples,
        config.halfWidth,
        config.lateralMode,
        config.taperEnds,
      );
    }
    this.material = createRibbonKernelMaterial(
      config.family,
      config.lateralMode,
      config.boltStyle,
    );
    this.mesh = new THREE.Mesh(this.buffer.geometry, this.material);
    this.mesh.renderOrder = 26;
    // DynamicRibbonBuffer maintains an accurate padded boundingSphere on every write!
    this.mesh.frustumCulled = true;
  }

  /**
   * Zero-GC in-place path update from caller-owned flat Float32Arrays.
   */
  public updatePathFlat(
    basePos: Float32Array,
    baseTan: Float32Array,
    baseNorm: Float32Array,
    baseBin: Float32Array,
    along: Float32Array,
    sampleCount: number,
    halfWidth = this.config.halfWidth,
    boltJitter = 0,
    elapsedMs = 0,
    boltHz = 20,
    seed = 7919,
  ): void {
    if (this.disposed) return;
    if (boltJitter > 0.0001) {
      applyBoltJitterInPlace(
        basePos,
        baseNorm,
        baseBin,
        along,
        sampleCount,
        boltJitter,
        elapsedMs,
        boltHz,
        seed,
        _scratchJitterPos,
      );
      this.buffer.writeFromFlatArrays(
        _scratchJitterPos,
        baseTan,
        baseBin,
        along,
        sampleCount,
        halfWidth,
        this.config.lateralMode,
        this.config.taperEnds,
      );
    } else {
      this.buffer.writeFromFlatArrays(
        basePos,
        baseTan,
        baseBin,
        along,
        sampleCount,
        halfWidth,
        this.config.lateralMode,
        this.config.taperEnds,
      );
    }
  }

  /**
   * Backward-compatible in-place path update from `IPathSamples` (zero BufferGeometry allocs).
   */
  public updatePath(
    baseSamples: IPathSamples,
    halfWidth = this.config.halfWidth,
    boltJitter = 0,
    elapsedMs = 0,
    boltHz = 20,
    seed = 7919,
  ): void {
    if (this.disposed) return;
    const count = Math.min(MAX_RIBBON_SAMPLES + 1, baseSamples.samples.length);
    for (let i = 0; i < count; i++) {
      const s = baseSamples.samples[i];
      const i3 = i * 3;
      _scratchBasePos[i3] = s.position.x;
      _scratchBasePos[i3 + 1] = s.position.y;
      _scratchBasePos[i3 + 2] = s.position.z;
      _scratchTan[i3] = s.tangent.x;
      _scratchTan[i3 + 1] = s.tangent.y;
      _scratchTan[i3 + 2] = s.tangent.z;
      _scratchNorm[i3] = s.normal.x;
      _scratchNorm[i3 + 1] = s.normal.y;
      _scratchNorm[i3 + 2] = s.normal.z;
      _scratchBin[i3] = s.binormal.x;
      _scratchBin[i3 + 1] = s.binormal.y;
      _scratchBin[i3 + 2] = s.binormal.z;
      _scratchAlong[i] = s.arc;
    }
    this.updatePathFlat(
      _scratchBasePos,
      _scratchTan,
      _scratchNorm,
      _scratchBin,
      _scratchAlong,
      count,
      halfWidth,
      boltJitter,
      elapsedMs,
      boltHz,
      seed,
    );
  }

  public setSinglePass(singlePass: boolean): void {
    this.material.uniforms.uSinglePass.value = singlePass ? 1.0 : 0.0;
  }

  public setBoltMode(boltStyle: boolean): void {
    this.material.uniforms.uBoltMode.value = boltStyle ? 1.0 : 0.0;
  }

  public setEnergyFamily(family: EVfxEnergyFamily, tint?: IVfxColor): void {
    applyPaletteToMaterial(this.material, resolveEnergyPalette(family), tint);
  }

  public setPalette(palette: IEnergyPaletteSpec, tint?: IVfxColor): void {
    applyPaletteToMaterial(this.material, palette, tint);
  }

  public updateUniforms(
    progress: number,
    timeSec: number,
    opacity: number,
    intensity = 1,
    seed?: number,
  ): void {
    this.material.uniforms.uProgress.value = progress;
    this.material.uniforms.uElapsedMs.value = timeSec * 1000.0;
    this.material.uniforms.uTime.value = timeSec;
    this.material.uniforms.uOpacity.value = opacity;
    this.material.uniforms.uIntensity.value = intensity;
    if (seed !== undefined) {
      this.material.uniforms.uSeed.value = seed;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.buffer.dispose();
    this.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// 2. DecalRingKernel (Sigils, Shockwaves & Point/Circle/Cone/Line/Square Areas)
// ---------------------------------------------------------------------------

export interface IDecalRingKernelConfig {
  style: EDecalStyle;
  areaShape: ESpellAreaShape;
  innerRadius: number;
  outerRadius: number;
  vertical: boolean;
  family: EVfxEnergyFamily;
}

export interface IDecalRingKernelUniforms extends IEnergyRampUniforms, IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
  uProgress: { value: number };
  uIntensity: { value: number };
  uStyle: { value: number };
  uShape: { value: number };
  uInnerRadius: { value: number };
  uOuterRadius: { value: number };
  uPulse: { value: number };
}

export function createDecalRingKernelMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Arcane,
  style: EDecalStyle = EDecalStyle.Shockwave,
  areaShape: ESpellAreaShape = ESpellAreaShape.Circle,
  innerRadius = 0.22,
  outerRadius = 0.9,
): ITypedShaderMaterial<IDecalRingKernelUniforms> {
  const ramp = createEnergyRampUniforms(family);
  const clock = createDeterministicClockUniforms(4109);
  const uniforms: IDecalRingKernelUniforms = {
    ...ramp,
    ...clock,
    uProgress: { value: 0.0 },
    uIntensity: { value: 1.0 },
    uStyle: { value: style },
    uShape: { value: areaShape },
    uInnerRadius: { value: innerRadius },
    uOuterRadius: { value: outerRadius },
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
      uniform float uProgress;
      uniform float uIntensity;
      uniform float uStyle;
      uniform float uShape;
      uniform float uInnerRadius;
      uniform float uOuterRadius;
      uniform float uPulse;
      ${GLSL_VARYINGS_UV}

      void main() {
        float tSec = resolveClockSec(uElapsedMs, uTime);
        vec2 p = sdfPaddedCoords(vUv);
        float r = length(p);
        float angle = atan(p.y, p.x);

        // Style 1: AreaShape (0=Point, 1=Circle, 2=Cone, 3=Line, 4=Square)
        if (uStyle > 0.5 && uStyle < 1.5) {
          float mask = 0.0;
          float edge = 0.0;
          if (uShape > 3.5) {
            float d = sdRoundedBox(p, vec2(0.84, 0.84), 0.06);
            mask = 1.0 - stepAA(0.0, d);
            edge = stepAA(-0.085, d) * mask;
            float innerSq = stableBandMask(d + 0.21, 0.03, vViewPixelScale);
            edge = max(edge, innerSq * 0.72);
          } else if (uShape > 2.5) {
            float d = sdRoundedBox(p, vec2(0.28, 0.92), 0.1);
            mask = 1.0 - stepAA(0.0, d);
            edge = stepAA(-0.08, d) * mask;
          } else if (uShape > 1.5) {
            float ang = abs(atan(p.x, p.y + 0.85));
            float coneR = length(p - vec2(0.0, -0.85));
            float inWedge = (1.0 - stepAA(0.58, ang)) * (1.0 - stepAA(1.68, coneR)) * stepAA(0.12, coneR);
            mask = inWedge;
            edge = stepAA(1.56, coneR) * inWedge;
          } else {
            float maxR = uShape < 0.5 ? 0.62 : uOuterRadius;
            mask = 1.0 - stepAA(maxR, r);
            edge = discRingMask(vUv, max(0.05, maxR - 0.09), maxR, -ORC_PI, ORC_PI);
            float inner = stableBandMask(r - maxR * 0.61, 0.03, vViewPixelScale);
            edge = max(edge, inner * 0.8);
          }
          if (mask < 0.01) discard;
          float env = attackDecay(uProgress, 0.14, 0.55);
          float swirl = 0.72 + 0.28 * sin(angle * 8.0 + tSec * 3.0);
          float nSmoke = fbm3(p * 3.2 + vec2(tSec * 0.55, -tSec * 0.4));
          float heat = clamp(edge * 0.95 + radialFalloff(vUv, 1.4) * 0.35 + nSmoke * 0.28, 0.0, 1.0);
          vec3 col = energyRamp(toonRamp(heat, 4.0), uCoreColor, uMidColor, uEdgeColor);
          float alpha = clamp(edge * 0.95 * swirl + mask * (0.22 + nSmoke * 0.22), 0.0, 1.0) * env * uOpacity * uIntensity;
          if (alpha < 0.008) discard;
          gl_FragColor = vec4(col * 1.4, alpha);
          return;
        }

        // Style 2: Bounce Swirl
        if (uStyle > 1.5 && uStyle < 2.5) {
          if (r > ORC_SDF_QUAD_PAD) discard;
          float pEase = 1.0 - pow(1.0 - clamp(uProgress, 0.0, 1.0), 2.5);
          float spiral = sin(angle * 3.0 - r * 9.5 + uProgress * 9.0 + tSec * 2.0);
          float arm = stepAA(0.28, spiral) * stepAA(0.14, r) * (1.0 - stepAA(0.92, r));
          float ringR = mix(0.28, 0.86, pEase);
          float outerArc = stableBandMask(r - (ringR - 0.03), 0.03, vViewPixelScale) * stepAA(-0.15, sin(angle * 2.0 + uProgress * 6.0));
          float env = attackDecay(uProgress, 0.1, 0.55);
          float mask = clamp(arm * 0.78 + outerArc * 0.95, 0.0, 1.0);
          vec3 col = energyRamp(toonRamp(clamp(outerArc * 0.9 + arm * 0.6, 0.0, 1.0), 4.0), uCoreColor, uMidColor, uEdgeColor);
          float alpha = mask * env * uOpacity * uIntensity;
          if (alpha < 0.008) discard;
          gl_FragColor = vec4(col * 1.32, alpha);
          return;
        }

        // Style 3: Turn Untap Wave
        if (uStyle > 2.5 && uStyle < 3.5) {
          if (r > ORC_SDF_QUAD_PAD) discard;
          float pEase = 1.0 - pow(1.0 - clamp(uProgress, 0.0, 1.0), 2.1);
          float front = mix(0.10, 0.94, pEase);
          float crest = discRingMask(vUv, front - 0.10, front, -ORC_PI, ORC_PI);
          float trail = smoothstep(front - 0.32, front - 0.05, r) * (1.0 - stepAA(front, r)) * 0.55;
          float ticks = stepAA(0.45, sin(angle * 24.0 + tSec * 2.2)) * discRingMask(vUv, front - 0.15, front - 0.02, -ORC_PI, ORC_PI);
          float env = attackDecay(uProgress, 0.08, 0.45);
          float mask = clamp(crest + trail + ticks * 0.82, 0.0, 1.0);
          vec3 col = energyRamp(toonRamp(clamp(crest * 0.98 + ticks * 0.72 + trail * 0.55, 0.0, 1.0), 4.0), uCoreColor, uMidColor, uEdgeColor);
          float alpha = mask * env * uOpacity * uIntensity;
          if (alpha < 0.008) discard;
          gl_FragColor = vec4(col * 1.92, clamp(alpha * 1.25, 0.0, 0.98));
          return;
        }

        // Style 7: Counter Hex Sigil
        if (uStyle > 6.5 && uStyle < 7.5) {
          vec2 ap = abs(p);
          float hexR = max(ap.x * 0.866025 + ap.y * 0.5, ap.y);
          if (hexR > 0.99) discard;
          float outerHex = stableBandMask(hexR - 0.83, 0.07, vViewPixelScale);
          float innerHex = stableBandMask(hexR - 0.50, 0.04, vViewPixelScale);
          float crossA = stableBandMask(p.x - p.y, 0.055, vViewPixelScale);
          float crossB = stableBandMask(p.x + p.y, 0.055, vViewPixelScale);
          float crossMask = clamp(crossA + crossB, 0.0, 1.0) * (1.0 - stepAA(0.52, hexR));
          float shatter = smoothstep(0.45, 0.98, uProgress);
          float shards = valueNoise(p * 6.5 + vec2(tSec * 0.5 + uSeed * 0.01));
          if (shatter > 0.05 && shards < shatter) discard;
          float env = attackDecay(uProgress, 0.12, 0.45);
          float mask = clamp(outerHex + innerHex * 0.8 + crossMask * 0.92 + (1.0 - hexR) * 0.22, 0.0, 1.0);
          vec3 col = energyRamp(toonRamp(clamp(outerHex + crossMask * 0.85, 0.0, 1.0), 4.0), uCoreColor, uMidColor, uEdgeColor);
          float alpha = mask * env * uOpacity * uIntensity;
          if (alpha < 0.008) discard;
          gl_FragColor = vec4(col * 1.5, alpha);
          return;
        }

        // Style 8: Impact Slash Crescent
        if (uStyle > 7.5) {
          float rOuter = length(p - vec2(-0.18, -0.10));
          float rInner = length(p - vec2(-0.34, -0.18));
          float crescent = (1.0 - stepAA(0.86, rOuter)) * stepAA(0.62, rInner);
          float span = stepAA(-1.3, angle) * (1.0 - stepAA(1.3, angle));
          float core = (1.0 - stepAA(0.81, rOuter)) * stepAA(0.70, rInner);
          float sweepHead = mix(-1.4, 1.5, clamp(uProgress * 1.4, 0.0, 1.0));
          float sweepMask = (1.0 - stepAA(sweepHead, angle)) * stepAA(sweepHead - 1.7, angle);
          float env = attackDecay(uProgress, 0.12, 0.55);
          float mask = crescent * span * sweepMask;
          vec3 col = energyRamp(toonRamp(clamp(core * 0.95 + mask * 0.4, 0.0, 1.0), 4.0), uCoreColor, uMidColor, uEdgeColor);
          vec3 hot = vec3(1.5) * core * mask;
          float alpha = mask * env * uOpacity * uIntensity;
          if (alpha < 0.008) discard;
          gl_FragColor = vec4(col * 1.35 + hot, alpha);
          return;
        }

        // Style 0 (Default): Expanding Shockwave / Rune Ring (padded quad — zero cardinal clipping)
        if (r > ORC_SDF_QUAD_PAD) discard;
        float pEase = 1.0 - pow(1.0 - clamp(uProgress, 0.0, 1.0), 3.0);
        float radius = mix(uInnerRadius, uOuterRadius, pEase);
        float ringW = mix(0.11, 0.025, pEase);
        float outerRing = stableBandMask(r - radius, ringW, vViewPixelScale);
        float innerRing = stableBandMask(r - radius * 0.68, 0.02, vViewPixelScale);
        float runeTicks = stepAA(0.55, sin(angle * 16.0 + tSec * 2.5)) *
          discRingMask(vUv, radius - 0.08, radius + 0.04, -ORC_PI, ORC_PI);
        float n = fbm3(vec2(angle * 2.0, r * 6.0 - tSec * 1.8));
        float env = attackDecay(uProgress, 0.06, 0.65);
        float mask = clamp(outerRing + innerRing * 0.65 + runeTicks * 0.72, 0.0, 1.0);
        float heat = clamp(outerRing * 0.95 + runeTicks * 0.6 + n * 0.25, 0.0, 1.0);
        vec3 col = energyRamp(toonRamp(heat, 4.0), uCoreColor, uMidColor, uEdgeColor);
        float alpha = mask * env * uOpacity * uIntensity;
        if (alpha < 0.008) discard;
        gl_FragColor = vec4(col * 1.35, alpha);
      }
    `,
  }) as ITypedShaderMaterial<IDecalRingKernelUniforms>;
}

export class DecalRingKernel {
  public readonly mesh: THREE.Mesh;
  public readonly material: ITypedShaderMaterial<IDecalRingKernelUniforms>;
  private readonly ownsGeometry: boolean;
  private readonly geometry: THREE.BufferGeometry;
  private disposed = false;

  constructor(config: IDecalRingKernelConfig, sharedGeometry?: THREE.BufferGeometry) {
    this.ownsGeometry = !sharedGeometry;
    if (sharedGeometry) {
      this.geometry = sharedGeometry;
    } else {
      const geo = new THREE.PlaneGeometry(SDF_QUAD_AA_PADDING, SDF_QUAD_AA_PADDING, 1, 1);
      if (!config.vertical) {
        geo.rotateX(-Math.PI / 2);
      }
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1.45);
      this.geometry = geo;
    }

    this.material = createDecalRingKernelMaterial(
      config.family,
      config.style,
      config.areaShape,
      config.innerRadius,
      config.outerRadius,
    );
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.renderOrder = config.vertical ? 29 : 22;
  }

  public setEnergyFamily(family: EVfxEnergyFamily, tint?: IVfxColor): void {
    applyPaletteToMaterial(this.material, resolveEnergyPalette(family), tint);
  }

  public setPalette(palette: IEnergyPaletteSpec, tint?: IVfxColor): void {
    applyPaletteToMaterial(this.material, palette, tint);
  }

  public updateUniforms(
    progress: number,
    timeSec: number,
    opacity: number,
    intensity = 1,
    seed?: number,
  ): void {
    this.material.uniforms.uProgress.value = progress;
    this.material.uniforms.uElapsedMs.value = timeSec * 1000.0;
    this.material.uniforms.uTime.value = timeSec;
    this.material.uniforms.uOpacity.value = opacity;
    this.material.uniforms.uIntensity.value = intensity;
    if (seed !== undefined) {
      this.material.uniforms.uSeed.value = seed;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.ownsGeometry) {
      this.geometry.dispose();
    }
    this.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// 3. ShellKernel (Fresnel Domes, Impact Spheres, Ward Hex Shields & Pillars)
// ---------------------------------------------------------------------------

export interface IShellKernelConfig {
  shape: EShellShapeKind;
  family: EVfxEnergyFamily;
}

export interface IShellKernelUniforms extends IEnergyRampUniforms, IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
  uProgress: { value: number };
  uIntensity: { value: number };
  uShellMode: { value: number };
}

export function createShellKernelMaterial(
  family: EVfxEnergyFamily = EVfxEnergyFamily.Divine,
  shape: EShellShapeKind = EShellShapeKind.Dome,
): ITypedShaderMaterial<IShellKernelUniforms> {
  const ramp = createEnergyRampUniforms(family);
  const clock = createDeterministicClockUniforms(5113);
  const uniforms: IShellKernelUniforms = {
    ...ramp,
    ...clock,
    uProgress: { value: 0.0 },
    uIntensity: { value: 1.0 },
    uShellMode: { value: shape },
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
      uniform float uProgress;
      uniform float uIntensity;
      uniform float uShellMode;
      ${GLSL_VARYINGS_SURFACE}

      void main() {
        float tSec = resolveClockSec(uElapsedMs, uTime);

        // Mode 2: Radiant / Mythic Vertical Light Pillar
        if (uShellMode > 1.5 && uShellMode < 2.5) {
          float ndotv = abs(dot(normalize(vNormalWorld), normalize(vViewDir)));
          float coreBeam = pow(ndotv, 1.85);
          float innerCore = pow(ndotv, 4.5);
          float vertFade = smoothstep(0.0, 0.12, vUv.y) * (1.0 - smoothstep(0.52, 1.0, vUv.y));
          float flutes = 0.5 + 0.5 * sin(vUv.x * ORC_TAU * 6.0 + tSec * 2.4);
          float streaks = stepAA(0.42, fbm3(vec2(vUv.x * 12.0, vUv.y * 4.0 - tSec * 3.8)));
          float env = attackDecay(uProgress, 0.12, 0.58);
          float heat = clamp(innerCore * 0.72 + streaks * 0.32 + flutes * 0.18, 0.0, 0.95);
          vec3 col = energyRamp(toonRamp(heat, 4.0), uCoreColor, uMidColor, uEdgeColor);
          vec3 hotCore = uCoreColor * 0.55 * innerCore * vertFade;
          float alpha = clamp((coreBeam * 0.44 + streaks * 0.30 + flutes * 0.14) * vertFade * env * uOpacity * uIntensity, 0.0, 0.82);
          if (alpha < 0.008) discard;
          gl_FragColor = vec4(col * 0.98 + hotCore, alpha);
          return;
        }

        // Mode 3: Warded Hexagonal Fresnel Shield
        if (uShellMode > 2.5) {
          float fres = rimFresnel(vNormalWorld, vViewDir, 2.0);
          float hex = stableBandMask(hexEdge(vUv * vec2(14.0, 8.0)), 0.065, vViewPixelScale);
          float sweep = 0.55 + 0.45 * sin(vUv.y * 14.0 - tSec * 3.0);
          float heat = clamp(fres * 0.82 + hex * 0.65 * sweep, 0.0, 0.95);
          vec3 col = energyRamp(toonRamp(heat, 4.0), uCoreColor, uMidColor, uEdgeColor);
          float alpha = clamp((fres * 0.54 + hex * 0.34 * (0.4 + fres * 0.6)) * uOpacity * uIntensity, 0.0, 0.82);
          if (alpha < 0.008) discard;
          gl_FragColor = vec4(col * 1.12, alpha);
          return;
        }

        // Mode 0/1: Rim Fresnel Dome / Impact Sphere with cel-banded wisps
        float fres = rimFresnel(vNormalWorld, vViewDir, 2.35);
        float riseBand = stepAA(0.56, sin(vUv.y * 20.0 - tSec * 6.5));
        float cloudNoise = fbm3(vec2(vUv.x * 6.0 + tSec * 0.6, vUv.y * 5.0 - tSec * 0.9));
        float env = attackDecay(uProgress, 0.14, 0.48);
        float heat = clamp(fres * 0.72 + riseBand * 0.20 + cloudNoise * 0.22, 0.0, 0.88);
        vec3 col = energyRamp(toonRamp(heat, 4.0), uCoreColor, uMidColor, uEdgeColor);
        float alpha = clamp((fres * 0.48 + riseBand * 0.15 + cloudNoise * 0.16) * env * uOpacity * uIntensity, 0.0, 0.68);
        if (alpha < 0.006) discard;
        gl_FragColor = vec4(col * 0.94, alpha);
      }
    `,
  }) as ITypedShaderMaterial<IShellKernelUniforms>;
}

export class ShellKernel {
  public readonly mesh: THREE.Mesh;
  public readonly material: ITypedShaderMaterial<IShellKernelUniforms>;
  private readonly ownsGeometry: boolean;
  private readonly geometry: THREE.BufferGeometry;
  private disposed = false;

  constructor(config: IShellKernelConfig, sharedGeometry?: THREE.BufferGeometry) {
    this.ownsGeometry = !sharedGeometry;
    if (sharedGeometry) {
      this.geometry = sharedGeometry;
    } else if (config.shape === EShellShapeKind.Pillar) {
      const geo = new THREE.CylinderGeometry(0.36, 0.68, 4.2, 20, 1, true);
      geo.translate(0, 2.1, 0);
      this.geometry = geo;
    } else if (config.shape === EShellShapeKind.Sphere) {
      this.geometry = new THREE.SphereGeometry(0.32, 16, 12);
    } else {
      this.geometry = new THREE.SphereGeometry(1.05, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.55);
    }

    this.material = createShellKernelMaterial(config.family, config.shape);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.renderOrder = config.shape === EShellShapeKind.Pillar ? 28 : 25;
  }

  public setEnergyFamily(family: EVfxEnergyFamily, tint?: IVfxColor): void {
    applyPaletteToMaterial(this.material, resolveEnergyPalette(family), tint);
  }

  public setPalette(palette: IEnergyPaletteSpec, tint?: IVfxColor): void {
    applyPaletteToMaterial(this.material, palette, tint);
  }

  public updateUniforms(
    progress: number,
    timeSec: number,
    opacity: number,
    intensity = 1,
    seed?: number,
  ): void {
    this.material.uniforms.uProgress.value = progress;
    this.material.uniforms.uElapsedMs.value = timeSec * 1000.0;
    this.material.uniforms.uTime.value = timeSec;
    this.material.uniforms.uOpacity.value = opacity;
    this.material.uniforms.uIntensity.value = intensity;
    if (seed !== undefined) {
      this.material.uniforms.uSeed.value = seed;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.ownsGeometry) {
      this.geometry.dispose();
    }
    this.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// 4. GlobalMoteBatcher — SINGLE InstancedMesh Draw Call (MAX_MOTES = 512)
// ---------------------------------------------------------------------------

/**
 * Renders ALL active particles (sparks, embers, spores, sleep motes, shatter shards)
 * across ALL concurrent TCG effects in ONE SINGLE `THREE.InstancedMesh` draw call.
 *
 * Uses 3 pre-allocated `THREE.DynamicDrawUsage` `InstancedBufferAttribute`s:
 *  - `aInstancePos`    (vec3: world XYZ)
 *  - `aInstanceParams` (vec4: quadSize, alpha, shapeKind, heat)
 *  - `aInstanceColor`  (vec4: r, g, b, brightnessMul)
 *
 * Zero per-frame heap allocations.
 */
export interface IGlobalMoteBatchUniforms extends IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
}

export class GlobalMoteBatcher {
  public readonly mesh: THREE.InstancedMesh;
  public readonly material: ITypedShaderMaterial<IGlobalMoteBatchUniforms>;
  public readonly capacity: number;

  private readonly geometry: THREE.InstancedBufferGeometry;
  private readonly posArray: Float32Array;
  private readonly paramsArray: Float32Array;
  private readonly colorArray: Float32Array;

  private readonly posAttr: THREE.InstancedBufferAttribute;
  private readonly paramsAttr: THREE.InstancedBufferAttribute;
  private readonly colorAttr: THREE.InstancedBufferAttribute;

  private activeCount = 0;
  private disposed = false;

  constructor(capacity = MAX_MOTES) {
    this.capacity = Math.max(32, Math.floor(capacity));

    // +5% SDF AA quad padding prevents mote/cloud puffs from hard-clipping at quad edges
    const baseQuad = new THREE.PlaneGeometry(SDF_QUAD_AA_PADDING, SDF_QUAD_AA_PADDING, 1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = baseQuad.index;
    geo.attributes.position = baseQuad.attributes.position;
    geo.attributes.uv = baseQuad.attributes.uv;
    baseQuad.dispose();

    this.posArray = new Float32Array(this.capacity * 3);
    this.paramsArray = new Float32Array(this.capacity * 4);
    this.colorArray = new Float32Array(this.capacity * 4);

    this.posAttr = new THREE.InstancedBufferAttribute(this.posArray, 3);
    this.paramsAttr = new THREE.InstancedBufferAttribute(this.paramsArray, 4);
    this.colorAttr = new THREE.InstancedBufferAttribute(this.colorArray, 4);

    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    this.paramsAttr.setUsage(THREE.DynamicDrawUsage);
    this.colorAttr.setUsage(THREE.DynamicDrawUsage);

    geo.setAttribute('aInstancePos', this.posAttr);
    geo.setAttribute('aInstanceParams', this.paramsAttr);
    geo.setAttribute('aInstanceColor', this.colorAttr);
    // Explicit tabletop-wide bounds for the pooled particle manager
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.5, 0), 28);
    this.geometry = geo;

    const uniforms: IGlobalMoteBatchUniforms = {
      ...createDeterministicClockUniforms(1337),
    };
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      toneMapped: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms,
      vertexShader: /* glsl */ `
        attribute vec3 aInstancePos;
        attribute vec4 aInstanceParams;
        attribute vec4 aInstanceColor;
        ${GLSL_CLOCK_UNIFORMS}
        ${GLSL_VARYINGS_MOTE_BATCH}

        void main() {
          vUv = uv;
          vParams = aInstanceParams;
          vColor = aInstanceColor;
          vec4 mvCenter = modelViewMatrix * vec4(aInstancePos, 1.0);
          mvCenter.xy += position.xy * aInstanceParams.x;
          gl_Position = projectionMatrix * mvCenter;
        }
      `,
      fragmentShader: /* glsl */ `
        ${L2_SURFACES_GLSL_COMMON}
        ${GLSL_CLOCK_UNIFORMS}
        ${GLSL_VARYINGS_MOTE_BATCH}

        void main() {
          vec2 p = sdfPaddedCoords(vUv);
          float alphaIn = vParams.y;
          float shapeKind = vParams.z;
          float heat = vParams.w;

          float shape = 0.0;
          float core = 0.0;

          if (shapeKind > 0.5 && shapeKind < 1.5) {
            // Cel-banded billowing spore/cloud puff (Poison Cloud AoE)
            float r = length(p);
            float wobble = fbm3(p * 2.6 + vec2(heat * 3.0)) * 0.24;
            float puff = 1.0 - stepAA(0.72 + wobble, r);
            float rim = discRingMask(vUv, 0.48, 0.74, -ORC_PI, ORC_PI) * 0.52;
            shape = clamp(puff * 0.75 + rim, 0.0, 1.0);
            core = radialFalloff(vUv, 1.8) * 0.75;
          } else if (shapeKind > 1.5) {
            // Crisp crystalline shatter shard
            float d = abs(p.x) * 1.45 + abs(p.y) * 0.72;
            shape = 1.0 - stepAA(0.86, d);
            core = 1.0 - stepAA(0.38, d);
          } else {
            // Crisp 4-point star / arcane spark SDF
            float dDiamond = abs(p.x) + abs(p.y);
            float dStar = abs(p.x) * 0.65 + abs(p.y) * 1.35;
            float d = min(dDiamond, min(dStar, abs(p.x) * 1.35 + abs(p.y) * 0.65));
            shape = 1.0 - smoothstep(0.62, 0.94, d);
            core = 1.0 - smoothstep(0.12, 0.48, dDiamond);
          }

          if (shape < 0.01) discard;
          float alpha = shape * alphaIn;
          if (alpha < 0.008) discard;
          vec3 rgb = mix(vColor.rgb, vec3(1.0), core * 0.28) * vColor.a;
          gl_FragColor = vec4(rgb, alpha);
        }
      `,
    }) as ITypedShaderMaterial<IGlobalMoteBatchUniforms>;

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, this.capacity);
    this.mesh.name = 'orc_global_mote_batcher';
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.renderOrder = 27;
    // Pooled global manager spans all active board slots via aInstancePos
    this.mesh.frustumCulled = false;

    const identity = new THREE.Matrix4();
    for (let i = 0; i < this.capacity; i++) {
      this.mesh.setMatrixAt(i, identity);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public beginFrame(): void {
    this.activeCount = 0;
  }

  /**
   * Deterministic zero-GC particle submission directly into `aInstancePos`,
   * `aInstanceParams`, and `aInstanceColor` typed arrays.
   */
  public submitEmitter(
    originX: number,
    originY: number,
    originZ: number,
    pattern: EMotePatternKind,
    progress: number,
    timeSec: number,
    opacity: number,
    intensity: number,
    spread: number,
    quadSize: number,
    desiredCount: number,
    seed: number,
    palette: IEnergyPaletteSpec,
    tint?: IVfxColor,
  ): void {
    if (this.disposed || desiredCount <= 0 || opacity <= 0.005) return;
    const remaining = this.capacity - this.activeCount;
    if (remaining <= 0) return;

    const count = Math.min(remaining, Math.floor(desiredCount));
    const tintR = tint ? tint.r : 1;
    const tintG = tint ? tint.g : 1;
    const tintB = tint ? tint.b : 1;

    const isCloud = pattern === EMotePatternKind.RisingCloud;
    const isShard = pattern === EMotePatternKind.ShatterShards;
    const shapeKind = isCloud ? 1.0 : isShard ? 2.0 : 0.0;
    const alphaMul = (isCloud ? 0.54 : 0.96) * opacity * intensity;
    const brightMul = isCloud ? 0.92 : 1.32;

    const moteRng = _batchMoteRng;
    moteRng.reseed(seed | 0);

    for (let i = 0; i < count; i++) {
      const idx = this.activeCount;
      const angle = moteRng.next() * Math.PI * 2;
      const radius = moteRng.float(0.24, 1.2) * spread;
      const height = moteRng.float(0.4, 1.85) * spread;
      const phase = moteRng.next();

      let lx = 0;
      let ly = 0;
      let lz = 0;
      let scaleMul = 0.65 + phase * 0.7;
      let pAlpha = 0;
      let heat = 0.5;

      if (pattern === EMotePatternKind.LoopOrbit) {
        const rawT = timeSec * 0.38 + phase;
        const t = rawT - Math.floor(rawT);
        const a = angle + timeSec * (0.45 + phase * 0.4);
        lx = Math.cos(a) * (0.62 + radius * 0.28);
        ly = 0.08 + t * height * 0.85;
        lz = Math.sin(a) * (0.86 + radius * 0.24);
        pAlpha = pinnedEnvelope(t);
        heat = 0.45 + 0.55 * (1.0 - t);
      } else if (pattern === EMotePatternKind.RisingCloud) {
        const t = clamp01((progress - phase * 0.24) / 0.76);
        const ease = 1.0 - Math.pow(1.0 - t, 2.2);
        const drift = angle + Math.sin(timeSec * 1.4 + phase * Math.PI * 2) * 0.45;
        const r = radius * (0.24 + ease * 0.88);
        lx = Math.cos(drift) * r;
        ly = 0.08 + ease * height * 0.42 + Math.sin(t * Math.PI) * 0.18;
        lz = Math.sin(drift) * r;
        scaleMul = (0.72 + ease * 0.68) * (0.68 + phase * 0.55);
        pAlpha = attackDecay(t, 0.16, 0.48);
        heat = 0.25 + 0.55 * (1.0 - t * 0.55);
      } else if (pattern === EMotePatternKind.ShatterShards) {
        const t = clamp01((progress - phase * 0.1) / 0.9);
        const ease = 1.0 - Math.pow(1.0 - t, 3.0);
        const r = radius * (0.2 + ease * 1.45);
        lx = Math.cos(angle) * r;
        ly = 0.15 + Math.sin(t * Math.PI) * height * 0.75;
        lz = Math.sin(angle) * r;
        pAlpha = attackDecay(t, 0.08, 0.55);
        heat = 1.0 - t * 0.5;
      } else {
        // Burst (radial rising luminous sparks)
        const t = clamp01((progress - phase * 0.16) / 0.84);
        const ease = 1.0 - Math.pow(1.0 - t, 3.0);
        const swirl = angle + ease * 0.85;
        const r = radius * (0.32 + ease * 1.12);
        lx = Math.cos(swirl) * r;
        ly = 0.06 + Math.sin(t * Math.PI) * height * 0.55 + ease * height * 0.85;
        lz = Math.sin(swirl) * r;
        pAlpha = attackDecay(t, 0.12, 0.52);
        heat = 1.0 - t * 0.65;
      }

      const finalAlpha = Math.min(1.0, pAlpha * alphaMul);
      if (finalAlpha < 0.01) continue;

      // Evaluate L2 3-stop procedural ramp inline (zero object allocation)
      const qHeat = toonRamp(clamp01(heat), 4);
      const tLow = smoothstep01(0.05, 0.55, qHeat);
      const tHigh = smoothstep01(0.58, 0.94, qHeat);
      const lr = palette.edge.r + (palette.mid.r - palette.edge.r) * tLow;
      const lg = palette.edge.g + (palette.mid.g - palette.edge.g) * tLow;
      const lb = palette.edge.b + (palette.mid.b - palette.edge.b) * tLow;
      const cr = (lr + (palette.core.r - lr) * tHigh) * tintR;
      const cg = (lg + (palette.core.g - lg) * tHigh) * tintG;
      const cb = (lb + (palette.core.b - lb) * tHigh) * tintB;

      const p3 = idx * 3;
      this.posArray[p3] = originX + lx;
      this.posArray[p3 + 1] = originY + ly;
      this.posArray[p3 + 2] = originZ + lz;

      const p4 = idx * 4;
      this.paramsArray[p4] = quadSize * scaleMul;
      this.paramsArray[p4 + 1] = finalAlpha;
      this.paramsArray[p4 + 2] = shapeKind;
      this.paramsArray[p4 + 3] = heat;

      this.colorArray[p4] = cr;
      this.colorArray[p4 + 1] = cg;
      this.colorArray[p4 + 2] = cb;
      this.colorArray[p4 + 3] = brightMul;

      this.activeCount = idx + 1;
    }
  }

  public endFrame(): void {
    if (this.disposed) return;
    this.mesh.count = this.activeCount;
    this.mesh.visible = this.activeCount > 0;
    if (this.activeCount > 0) {
      this.posAttr.needsUpdate = true;
      this.paramsAttr.needsUpdate = true;
      this.colorAttr.needsUpdate = true;
    }
  }

  public getActiveCount(): number {
    return this.activeCount;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.activeCount = 0;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.geometry.dispose();
    this.material.dispose();
  }
}

// ---------------------------------------------------------------------------
// 5. Standalone MoteSwarmKernel (Retained for Standalone Kernel Usage & Tests)
// ---------------------------------------------------------------------------

export interface IMoteSwarmKernelConfig {
  maxCount: number;
  seed: number;
  pattern: EMotePatternKind;
  spread: number;
  quadSize: number;
  family: EVfxEnergyFamily;
}

export interface IMoteSwarmUniforms extends IEnergyRampUniforms, IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
  uProgress: { value: number };
  uIntensity: { value: number };
  uSpread: { value: number };
  uQuadSize: { value: number };
  uPattern: { value: number };
}

export class MoteSwarmKernel {
  public readonly mesh: THREE.InstancedMesh;
  public readonly material: ITypedShaderMaterial<IMoteSwarmUniforms>;
  private readonly geometry: THREE.InstancedBufferGeometry;
  private readonly maxCount: number;
  private disposed = false;

  constructor(config: IMoteSwarmKernelConfig) {
    this.maxCount = Math.max(4, Math.floor(config.maxCount));

    // +5% SDF AA quad padding prevents mote puffs from clipping at outer quad bounds
    const baseQuad = new THREE.PlaneGeometry(SDF_QUAD_AA_PADDING, SDF_QUAD_AA_PADDING, 1, 1);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = baseQuad.index;
    geo.attributes.position = baseQuad.attributes.position;
    geo.attributes.uv = baseQuad.attributes.uv;
    baseQuad.dispose();

    const seeds = new Float32Array(this.maxCount * 4);
    const stream = rngStream('tcg-vfx', config.seed);
    for (let i = 0; i < this.maxCount; i++) {
      const angle = stream.next() * Math.PI * 2;
      const radius = stream.float(0.24, 1.2);
      const height = stream.float(0.4, 1.85);
      const phase = stream.next();
      seeds[i * 4] = angle;
      seeds[i * 4 + 1] = radius;
      seeds[i * 4 + 2] = height;
      seeds[i * 4 + 3] = phase;
    }
    geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.0, 0), Math.max(3.5, config.spread * 2.5));
    this.geometry = geo;

    const ramp = createEnergyRampUniforms(config.family);
    const clock = createDeterministicClockUniforms(config.seed);
    const uniforms: IMoteSwarmUniforms = {
      ...ramp,
      ...clock,
      uProgress: { value: 0.0 },
      uIntensity: { value: 1.0 },
      uSpread: { value: config.spread },
      uQuadSize: { value: config.quadSize },
      uPattern: { value: config.pattern },
    };
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: true,
      toneMapped: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms,
      vertexShader: /* glsl */ `
        ${L1_ENVELOPES_GLSL_COMMON}
        attribute vec4 aSeed;
        ${GLSL_CLOCK_UNIFORMS}
        uniform float uProgress;
        uniform float uSpread;
        uniform float uQuadSize;
        uniform float uPattern;
        ${GLSL_VARYINGS_MOTE_SWARM}

        void main() {
          float tSec = resolveClockSec(uElapsedMs, uTime);
          vUv = uv;
          vPattern = uPattern;
          float angle = aSeed.x;
          float radius = aSeed.y * uSpread;
          float height = aSeed.z * uSpread;
          float phase = aSeed.w;

          vec3 center = vec3(0.0);
          float scaleMul = 0.65 + phase * 0.7;

          if (uPattern > 0.5 && uPattern < 1.5) {
            float t = fract(tSec * 0.38 + phase);
            float a = angle + tSec * (0.45 + phase * 0.4);
            center = vec3(cos(a) * (0.62 + radius * 0.28), 0.08 + t * height * 0.85, sin(a) * (0.86 + radius * 0.24));
            vAlpha = pinnedEnvelope(t);
            vHeat = 0.45 + 0.55 * (1.0 - t);
          } else if (uPattern > 1.5 && uPattern < 2.5) {
            float t = clamp((uProgress - phase * 0.24) / 0.76, 0.0, 1.0);
            float ease = 1.0 - pow(1.0 - t, 2.2);
            float drift = angle + sin(tSec * 1.4 + phase * ORC_TAU) * 0.45;
            center = vec3(
              cos(drift) * radius * (0.24 + ease * 0.88),
              0.08 + ease * height * 0.42 + sin(t * ORC_PI) * 0.18,
              sin(drift) * radius * (0.24 + ease * 0.88)
            );
            scaleMul = (0.72 + ease * 0.68) * (0.68 + phase * 0.55);
            vAlpha = attackDecay(t, 0.16, 0.48);
            vHeat = 0.25 + 0.55 * (1.0 - t * 0.55);
          } else if (uPattern > 2.5) {
            float t = clamp((uProgress - phase * 0.1) / 0.9, 0.0, 1.0);
            float ease = 1.0 - pow(1.0 - t, 3.0);
            center = vec3(
              cos(angle) * radius * (0.2 + ease * 1.45),
              0.15 + sin(t * ORC_PI) * height * 0.75,
              sin(angle) * radius * (0.2 + ease * 1.45)
            );
            vAlpha = attackDecay(t, 0.08, 0.55);
            vHeat = 1.0 - t * 0.5;
          } else {
            float t = clamp((uProgress - phase * 0.16) / 0.84, 0.0, 1.0);
            float ease = 1.0 - pow(1.0 - t, 3.0);
            float swirl = angle + ease * 0.85;
            center = vec3(
              cos(swirl) * radius * (0.32 + ease * 1.12),
              0.06 + sin(t * ORC_PI) * height * 0.55 + ease * height * 0.85,
              sin(swirl) * radius * (0.32 + ease * 1.12)
            );
            vAlpha = attackDecay(t, 0.12, 0.52);
            vHeat = 1.0 - t * 0.65;
          }

          vec4 mvCenter = modelViewMatrix * vec4(center, 1.0);
          mvCenter.xy += position.xy * (uQuadSize * scaleMul);
          gl_Position = projectionMatrix * mvCenter;
        }
      `,
      fragmentShader: /* glsl */ `
        ${L2_SURFACES_GLSL_COMMON}
        ${GLSL_ENERGY_RAMP_UNIFORMS}
        ${GLSL_CLOCK_UNIFORMS}
        uniform float uIntensity;
        ${GLSL_VARYINGS_MOTE_SWARM}

        void main() {
          vec2 p = sdfPaddedCoords(vUv);
          float shape = 0.0;
          float core = 0.0;

          if (vPattern > 1.5 && vPattern < 2.5) {
            float r = length(p);
            float wobble = fbm3(p * 2.6 + vec2(vHeat * 3.0)) * 0.25;
            float puff = 1.0 - stepAA(0.72 + wobble, r);
            float rim = discRingMask(vUv, 0.48, 0.74, -ORC_PI, ORC_PI) * 0.55;
            shape = clamp(puff * 0.75 + rim, 0.0, 1.0);
            core = radialFalloff(vUv, 1.8) * 0.85;
          } else {
            float dDiamond = abs(p.x) + abs(p.y);
            float dStar = abs(p.x) * 0.65 + abs(p.y) * 1.35;
            float d = min(dDiamond, min(dStar, abs(p.x) * 1.35 + abs(p.y) * 0.65));
            shape = 1.0 - smoothstep(0.62, 0.94, d);
            core = 1.0 - smoothstep(0.12, 0.48, dDiamond);
          }

          if (shape < 0.01) discard;
          float cloudMul = (vPattern > 1.5 && vPattern < 2.5) ? 0.56 : 1.0;
          float brightMul = (vPattern > 1.5 && vPattern < 2.5) ? 0.92 : 1.32;
          vec3 col = energyRamp(toonRamp(clamp(vHeat * 0.55 + core * 0.48, 0.0, 0.94), 4.0), uCoreColor, uMidColor, uEdgeColor);
          float alpha = shape * vAlpha * uOpacity * uIntensity * cloudMul;
          if (alpha < 0.008) discard;
          gl_FragColor = vec4(col * brightMul, alpha);
        }
      `,
    }) as ITypedShaderMaterial<IMoteSwarmUniforms>;

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, this.maxCount);
    this.mesh.count = this.maxCount;
    this.mesh.renderOrder = 27;

    const identity = new THREE.Matrix4();
    for (let i = 0; i < this.maxCount; i++) {
      this.mesh.setMatrixAt(i, identity);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  public setBudgetCount(count: number): void {
    this.mesh.count = Math.max(0, Math.min(this.maxCount, Math.floor(count)));
  }

  public setEnergyFamily(family: EVfxEnergyFamily, tint?: IVfxColor): void {
    applyPaletteToMaterial(this.material, resolveEnergyPalette(family), tint);
  }

  public setPalette(palette: IEnergyPaletteSpec, tint?: IVfxColor): void {
    applyPaletteToMaterial(this.material, palette, tint);
  }

  public updateUniforms(
    progress: number,
    timeSec: number,
    opacity: number,
    intensity = 1,
    seed?: number,
  ): void {
    this.material.uniforms.uProgress.value = progress;
    this.material.uniforms.uElapsedMs.value = timeSec * 1000.0;
    this.material.uniforms.uTime.value = timeSec;
    this.material.uniforms.uOpacity.value = opacity;
    this.material.uniforms.uIntensity.value = intensity;
    if (seed !== undefined) {
      this.material.uniforms.uSeed.value = seed;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.geometry.dispose();
    this.material.dispose();
  }
}
