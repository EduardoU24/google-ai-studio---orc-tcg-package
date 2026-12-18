/**
 * OpenRollClient (ORC) — Wave 3 Interactive 3D Targeting Arrow & Reticle
 *
 * Pure Three.js portable module (zero React/DOM imports).
 * Builds a dynamic arc-length CubicBezierCurve3 ribbon with computeFrenetFrames
 * (`aAlong` 0..1), animated flowing chevrons (`stepAA`), and a rotating Target
 * Reticle snapped to the hovered target slot/card.
 *
 * Supports all 4 ETargetingState UX feedback styles:
 *  - Neutral: Cool arcane violet (#7c5cff)
 *  - ValidAttack: Fiery crimson/amber lock-on pulse
 *  - ValidBuff: Radiant gold/emerald lock-on
 *  - Invalid: Dimmed desaturated dashed arc + crisp X reticle
 */

import * as THREE from 'three';
import {
  ERibbonLateralMode,
  ETargetingState,
  EVfxEnergyFamily,
  type IVector3,
} from '../contracts';
import {
  applyPaletteToMaterial,
  createDeterministicClockUniforms,
  createEnergyRampUniforms,
  GLSL_CLOCK_UNIFORMS,
  GLSL_ENERGY_RAMP_UNIFORMS,
  GLSL_VARYINGS_RIBBON,
  GLSL_VARYINGS_UV,
  GLSL_VERTEX_PIXEL_SCALE_HELPER,
  type IDeterministicClockUniforms,
  type IEnergyRampUniforms,
  type ITypedShaderMaterial,
  L2_SURFACES_GLSL_COMMON,
  resolveEnergyPalette,
  SDF_QUAD_AA_PADDING,
} from './l2-surfaces';
import {
  MAX_RIBBON_SAMPLES,
  writeArcSamplesInPlace,
} from './l3-paths';
import { DynamicRibbonBuffer } from './l4-kernels';

// Module-scope reusable scratch buffers for zero-GC targeting arc updates
const TARGETING_ARC_SEGMENTS = 32;
const _arcPos = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
const _arcTan = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
const _arcNorm = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
const _arcBin = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
const _arcAlong = new Float32Array(MAX_RIBBON_SAMPLES + 1);
const _arcStart: IVector3 = { x: 0, y: 0, z: 0 };
const _arcEnd: IVector3 = { x: 0, y: 0, z: 0 };

export interface ITargetingChevronUniforms
  extends IEnergyRampUniforms,
    IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
  uState: { value: number };
}

export interface ITargetingReticleUniforms
  extends IEnergyRampUniforms,
    IDeterministicClockUniforms {
  [uniform: string]: THREE.IUniform;
  uState: { value: number };
}

function createTargetingChevronMaterial(
  family: EVfxEnergyFamily,
): ITypedShaderMaterial<ITargetingChevronUniforms> {
  const ramp = createEnergyRampUniforms(family);
  const clock = createDeterministicClockUniforms(3001);
  const uniforms: ITargetingChevronUniforms = {
    ...ramp,
    ...clock,
    uState: { value: ETargetingState.Neutral },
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
      uniform float uState;
      ${GLSL_VARYINGS_RIBBON}

      void main() {
        float tSec = resolveClockSec(uElapsedMs, uTime);
        float crossDist = abs(vUv.y - 0.5) * 2.0;
        bool isAttack = uState > 0.5 && uState < 1.5;
        bool isBuff = uState > 1.5 && uState < 2.5;
        bool isInvalid = uState > 2.5;

        // Smooth taper at origin, sharp arrowhead flare near target tip
        float originFade = smoothstep(0.0, 0.14, vAlong);
        float tipFade = 1.0 - smoothstep(0.95, 1.0, vAlong);

        // Directional chevron pattern flowing from origin -> target
        float chevronCoord = fract(vAlong * 7.5 - tSec * (isInvalid ? 1.0 : 3.2) - (1.0 - crossDist) * 0.42);
        float chevron = isInvalid
          ? stepAA(0.45, fract(vAlong * 10.0)) * (1.0 - stepAA(0.78, fract(vAlong * 10.0)))
          : stepAA(0.24, chevronCoord) * (1.0 - stepAA(0.78, chevronCoord));

        // Hot inner core + softer colored outer halo (two-pass feel with sub-pixel hairline stability)
        float core = stableBandMask(crossDist, 0.30, vViewPixelScale);
        float halo = 1.0 - smoothstep(0.25, 0.96, crossDist);

        // Arrowhead tip near vAlong 0.86..0.98
        float tipSpan = smoothstep(0.84, 0.92, vAlong) * (1.0 - smoothstep(0.96, 1.0, vAlong));
        float tipShape = 1.0 - stepAA(max(0.08, (1.0 - vAlong) * 7.0), crossDist);

        vec3 coreC = uCoreColor;
        vec3 midC = uMidColor;
        vec3 edgeC = uEdgeColor;

        if (isAttack) {
          coreC = vec3(1.0, 0.95, 0.78);
          midC = vec3(1.0, 0.34, 0.18);
          edgeC = vec3(0.62, 0.08, 0.12);
        } else if (isBuff) {
          coreC = vec3(0.96, 1.0, 0.88);
          midC = vec3(0.96, 0.82, 0.34);
          edgeC = vec3(0.18, 0.72, 0.48);
        } else if (isInvalid) {
          coreC = vec3(0.76, 0.62, 0.66);
          midC = vec3(0.64, 0.28, 0.34);
          edgeC = vec3(0.32, 0.14, 0.18);
        }

        float pulse = isInvalid ? 0.65 : (0.85 + 0.15 * sin(tSec * 8.0));
        float heat = clamp(core * 0.9 + chevron * 0.5 + tipSpan * tipShape, 0.0, 1.0);
        vec3 col = energyRamp(toonRamp(heat, 4.0), coreC, midC, edgeC);

        float alpha = clamp(chevron * halo * 0.85 + core * 0.45 + tipSpan * tipShape * 0.95, 0.0, 1.0)
          * originFade * tipFade * uOpacity * (isInvalid ? 0.52 : 1.0);
        if (alpha < 0.008) discard;

        float boost = isInvalid ? 0.95 : (1.35 * pulse);
        gl_FragColor = vec4(col * boost, alpha);
      }
    `,
  }) as ITypedShaderMaterial<ITargetingChevronUniforms>;
}

function createTargetingReticleMaterial(
  family: EVfxEnergyFamily,
): ITypedShaderMaterial<ITargetingReticleUniforms> {
  const ramp = createEnergyRampUniforms(family);
  const clock = createDeterministicClockUniforms(3002);
  const uniforms: ITargetingReticleUniforms = {
    ...ramp,
    ...clock,
    uState: { value: ETargetingState.Neutral },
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
      ${GLSL_VARYINGS_UV}

      void main() {
        float tSec = resolveClockSec(uElapsedMs, uTime);
        vec2 p = sdfPaddedCoords(vUv);
        float r = length(p);
        if (r > ORC_SDF_QUAD_PAD) discard;

        bool isAttack = uState > 0.5 && uState < 1.5;
        bool isBuff = uState > 1.5 && uState < 2.5;
        bool isInvalid = uState > 2.5;

        float ang = atan(p.y, p.x);
        float rotAng = ang + tSec * (isAttack ? 2.6 : 1.4);

        // Outer crisp rotating segmented ring with sub-pixel hairline stability
        float ring = stableBandMask(r - 0.71, 0.05, vViewPixelScale);
        float segMask = stepAA(-0.15, sin(rotAng * 4.0));

        // 4 cardinal lock-on chevron ticks
        float ticks = stepAA(0.92, abs(cos(rotAng * 2.0))) * discRingMask(vUv, 0.46, 0.88, -ORC_PI, ORC_PI);

        // Inner center glyph: crosshair dot for valid, crisp X for invalid
        float centerDot = discCore(vUv, 0.14);
        float xA = stableBandMask(p.x - p.y, 0.06, vViewPixelScale);
        float xB = stableBandMask(p.x + p.y, 0.06, vViewPixelScale);
        float xBounds = 1.0 - stepAA(0.42, max(abs(p.x), abs(p.y)));
        float xMark = clamp(xA + xB, 0.0, 1.0) * xBounds;

        vec3 coreC = uCoreColor;
        vec3 midC = uMidColor;
        vec3 edgeC = uEdgeColor;
        if (isAttack) {
          coreC = vec3(1.0, 0.96, 0.8);
          midC = vec3(1.0, 0.32, 0.16);
          edgeC = vec3(0.6, 0.06, 0.1);
        } else if (isBuff) {
          coreC = vec3(0.96, 1.0, 0.88);
          midC = vec3(0.96, 0.8, 0.3);
          edgeC = vec3(0.16, 0.72, 0.45);
        } else if (isInvalid) {
          coreC = vec3(0.92, 0.72, 0.74);
          midC = vec3(0.85, 0.24, 0.30);
          edgeC = vec3(0.42, 0.08, 0.12);
        }

        float halo = (1.0 - smoothstep(0.55, 0.95, r)) * 0.25;
        float shape = isInvalid
          ? clamp(ring * segMask * 0.75 + xMark * 0.95, 0.0, 1.0)
          : clamp(ring * (0.4 + segMask * 0.6) + ticks * 0.95 + centerDot * 0.8 + halo, 0.0, 1.0);

        float heat = clamp(ticks + centerDot + xMark + ring * 0.6, 0.0, 1.0);
        vec3 col = energyRamp(toonRamp(heat, 4.0), coreC, midC, edgeC);

        float alpha = shape * uOpacity;
        if (alpha < 0.008) discard;
        gl_FragColor = vec4(col * (isInvalid ? 1.15 : 1.45), alpha);
      }
    `,
  }) as ITypedShaderMaterial<ITargetingReticleUniforms>;
}

export class TargetingArcRig {
  public readonly group: THREE.Group;
  private readonly ribbonBuffer: DynamicRibbonBuffer;
  private readonly ribbonMesh: THREE.Mesh;
  private readonly ribbonMat: ITypedShaderMaterial<ITargetingChevronUniforms>;
  private readonly reticleMesh: THREE.Mesh;
  private readonly reticleMat: ITypedShaderMaterial<ITargetingReticleUniforms>;
  private readonly reticleGeo: THREE.PlaneGeometry;
  private disposed = false;

  constructor(parent: THREE.Object3D, family: EVfxEnergyFamily = EVfxEnergyFamily.Arcane) {
    this.group = new THREE.Group();
    this.group.name = 'orc_targeting_arc';
    this.group.visible = false;
    parent.add(this.group);

    this.ribbonBuffer = new DynamicRibbonBuffer(MAX_RIBBON_SAMPLES);
    _arcStart.x = 0;
    _arcStart.y = 0.3;
    _arcStart.z = 0;
    _arcEnd.x = 0;
    _arcEnd.y = 0.3;
    _arcEnd.z = -2;
    const initCount = writeArcSamplesInPlace(
      _arcStart,
      _arcEnd,
      1.2,
      0,
      TARGETING_ARC_SEGMENTS,
      _arcPos,
      _arcTan,
      _arcNorm,
      _arcBin,
      _arcAlong,
    );
    this.ribbonBuffer.writeFromFlatArrays(
      _arcPos,
      _arcTan,
      _arcBin,
      _arcAlong,
      initCount,
      0.16,
      ERibbonLateralMode.Frame,
      true,
    );

    this.ribbonMat = createTargetingChevronMaterial(family);
    this.ribbonMesh = new THREE.Mesh(this.ribbonBuffer.geometry, this.ribbonMat);
    this.ribbonMesh.renderOrder = 32;
    this.ribbonMesh.frustumCulled = true;
    this.group.add(this.ribbonMesh);

    // +5% SDF AA quad padding prevents reticle outer ring AA from hard-clipping
    this.reticleGeo = new THREE.PlaneGeometry(
      1.48 * SDF_QUAD_AA_PADDING,
      1.48 * SDF_QUAD_AA_PADDING,
    );
    this.reticleGeo.rotateX(-Math.PI / 2);
    this.reticleGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1.45);
    this.reticleMat = createTargetingReticleMaterial(family);
    this.reticleMesh = new THREE.Mesh(this.reticleGeo, this.reticleMat);
    this.reticleMesh.renderOrder = 31;
    this.reticleMesh.frustumCulled = true;
    this.group.add(this.reticleMesh);
  }

  public getRibbonGeometry(): THREE.BufferGeometry {
    return this.ribbonBuffer.geometry;
  }

  public getMaterials(): [
    ITypedShaderMaterial<ITargetingChevronUniforms>,
    ITypedShaderMaterial<ITargetingReticleUniforms>,
  ] {
    return [this.ribbonMat, this.reticleMat];
  }

  public setEnergyFamily(family: EVfxEnergyFamily): void {
    const pal = resolveEnergyPalette(family);
    applyPaletteToMaterial(this.ribbonMat, pal);
    applyPaletteToMaterial(this.reticleMat, pal);
  }

  public show(
    origin: IVector3,
    target: IVector3,
    state: ETargetingState,
    elapsedMs: number,
  ): void {
    if (this.disposed) return;
    this.group.visible = true;

    const dist = Math.hypot(target.x - origin.x, target.z - origin.z);
    const dynamicApexLift = Math.min(2.6, 0.72 + dist * 0.34);

    _arcStart.x = origin.x;
    _arcStart.y = origin.y + 0.18;
    _arcStart.z = origin.z;
    _arcEnd.x = target.x;
    _arcEnd.y = target.y + 0.12;
    _arcEnd.z = target.z;

    const count = writeArcSamplesInPlace(
      _arcStart,
      _arcEnd,
      dynamicApexLift,
      0,
      TARGETING_ARC_SEGMENTS,
      _arcPos,
      _arcTan,
      _arcNorm,
      _arcBin,
      _arcAlong,
    );
    this.ribbonBuffer.writeFromFlatArrays(
      _arcPos,
      _arcTan,
      _arcBin,
      _arcAlong,
      count,
      state === ETargetingState.Invalid ? 0.12 : 0.17,
      ERibbonLateralMode.Frame,
      true,
    );

    const timeSec = elapsedMs * 0.001;
    this.ribbonMat.uniforms.uElapsedMs.value = elapsedMs;
    this.ribbonMat.uniforms.uTime.value = timeSec;
    this.ribbonMat.uniforms.uState.value = state;

    const pulseScale =
      state === ETargetingState.ValidAttack || state === ETargetingState.ValidBuff
        ? 1.05 + 0.06 * Math.sin(timeSec * 8.0)
        : 0.94;
    this.reticleMesh.position.set(target.x, target.y + 0.06, target.z);
    this.reticleMesh.scale.set(pulseScale, 1, pulseScale);
    this.reticleMat.uniforms.uElapsedMs.value = elapsedMs;
    this.reticleMat.uniforms.uTime.value = timeSec;
    this.reticleMat.uniforms.uState.value = state;
  }

  public tick(timeSec: number): void {
    if (this.disposed || !this.group.visible) return;
    this.ribbonMat.uniforms.uElapsedMs.value = timeSec * 1000.0;
    this.ribbonMat.uniforms.uTime.value = timeSec;
    this.reticleMat.uniforms.uElapsedMs.value = timeSec * 1000.0;
    this.reticleMat.uniforms.uTime.value = timeSec;
  }

  public hide(): void {
    this.group.visible = false;
  }

  public isVisible(): boolean {
    return this.group.visible;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ribbonBuffer.dispose();
    this.ribbonMat.dispose();
    this.reticleGeo.dispose();
    this.reticleMat.dispose();
    if (this.group.parent) {
      this.group.parent.remove(this.group);
    }
  }
}
