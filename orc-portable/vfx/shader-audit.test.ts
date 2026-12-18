/**
 * OpenRollClient (ORC) — Shader Compatibility & WebGPU/TSL Future-Proofing Audit Tests
 *
 * Verifies every ORC GLSL & Three.js WebGL2 / TSL contract across all 17 materials in `orc-portable/vfx/`:
 *  1. Zero `onBeforeCompile` shader-cache traps.
 *  2. Zero `#ifdef` combinatorics in leaf helper chunks & exact vertex/fragment varying + uniform parity.
 *  3. +5% SDF AA quad padding, Euclidean LAA gradient (`length(vec2(dFdx, dFdy))`, zero `fwidth`),
 *     and `projectionMatrix[1][1]` sub-pixel hairline stability (`stabilizeHairline` / `stableBandMask`).
 *  4. Explicit depth/blending/toneMapped flags, ground decal `polygonOffset`, and `#include <colorspace_fragment>`
 *     on non-additive lit/toon shaders.
 *  5. TSL-isomorphic pure helper functions (zero `out`/`inout`, zero global uniform reads) + explicit
 *     deterministic clock uniforms (`uElapsedMs`, `uSeed`).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import {
  EDecalStyle,
  EMotePatternKind,
  ERibbonLateralMode,
  EShellShapeKind,
  ESpellAreaShape,
  EVfxEnergyFamily,
} from '../contracts';
import { L1_ENVELOPES_GLSL_COMMON } from './l1-envelopes';
import {
  L2_SURFACES_GLSL_COMMON,
  SDF_QUAD_AA_PADDING,
} from './l2-surfaces';
import {
  createDecalRingKernelMaterial,
  createRibbonKernelMaterial,
  createSharedVfxGeometries,
  createShellKernelMaterial,
  DecalRingKernel,
  GlobalMoteBatcher,
  MoteSwarmKernel,
} from './l4-kernels';
import {
  createAimingRibbonMaterial,
  createBoardSlotHighlightMaterial,
  createCardAuraMaterial,
  createCardStateOrnamentMaterial,
  createCrystalGhostMaterial,
  createDissolveCardFaceMaterial,
  createMoteParticlesMaterial,
  createPhaseDividerMaterial,
  createSelectionRingMaterial,
  createStandeePedestalMaterial,
} from './primitives';
import { TargetingArcRig } from './targeting-arc';

interface IAuditedMaterial {
  name: string;
  material: THREE.ShaderMaterial;
  category: 'additive' | 'translucent' | 'lit-card';
  isGroundDecal: boolean;
  expectsHairline: boolean;
}

function collectAllVfxMaterials(): {
  entries: IAuditedMaterial[];
  cleanup: () => void;
} {
  const dummyTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  const root = new THREE.Group();
  const batcher = new GlobalMoteBatcher(32);
  const swarm = new MoteSwarmKernel({
    maxCount: 8,
    seed: 101,
    pattern: EMotePatternKind.Burst,
    spread: 1.0,
    quadSize: 0.16,
    family: EVfxEnergyFamily.Arcane,
  });
  const targetingRig = new TargetingArcRig(root, EVfxEnergyFamily.Arcane);
  const [targetChevronMat, targetReticleMat] = targetingRig.getMaterials();

  const ribbonMat = createRibbonKernelMaterial(EVfxEnergyFamily.Arcane, ERibbonLateralMode.Frame, false);
  const boltMat = createRibbonKernelMaterial(EVfxEnergyFamily.Lightning, ERibbonLateralMode.Billboard, true);
  const decalMat = createDecalRingKernelMaterial(EVfxEnergyFamily.Arcane, EDecalStyle.Shockwave, ESpellAreaShape.Circle);
  const shellMat = createShellKernelMaterial(EVfxEnergyFamily.Divine, EShellShapeKind.Dome);
  const cardAuraMat = createCardAuraMaterial(EVfxEnergyFamily.Arcane);
  const selRingMat = createSelectionRingMaterial(EVfxEnergyFamily.Arcane);
  const crystalGhostMat = createCrystalGhostMaterial(EVfxEnergyFamily.Arcane);
  const moteParticlesMat = createMoteParticlesMaterial(EVfxEnergyFamily.Arcane, false);
  const cardFaceMat = createDissolveCardFaceMaterial(dummyTex, EVfxEnergyFamily.Arcane);
  const slotMat = createBoardSlotHighlightMaterial(EVfxEnergyFamily.Arcane);
  const aimRibbonMat = createAimingRibbonMaterial(EVfxEnergyFamily.Arcane);
  const pedestalMat = createStandeePedestalMaterial(EVfxEnergyFamily.Arcane);
  const ornamentMat = createCardStateOrnamentMaterial(EVfxEnergyFamily.Arcane);
  const dividerMat = createPhaseDividerMaterial();

  const entries: IAuditedMaterial[] = [
    { name: 'RibbonKernel(Frame)', material: ribbonMat, category: 'additive', isGroundDecal: false, expectsHairline: true },
    { name: 'RibbonKernel(BoltBillboard)', material: boltMat, category: 'additive', isGroundDecal: false, expectsHairline: true },
    { name: 'DecalRingKernel', material: decalMat, category: 'additive', isGroundDecal: true, expectsHairline: true },
    { name: 'ShellKernel', material: shellMat, category: 'additive', isGroundDecal: false, expectsHairline: true },
    { name: 'GlobalMoteBatcher', material: batcher.material, category: 'additive', isGroundDecal: false, expectsHairline: false },
    { name: 'MoteSwarmKernel', material: swarm.material, category: 'additive', isGroundDecal: false, expectsHairline: false },
    { name: 'CardAura', material: cardAuraMat, category: 'additive', isGroundDecal: true, expectsHairline: true },
    { name: 'SelectionRing', material: selRingMat, category: 'additive', isGroundDecal: true, expectsHairline: true },
    { name: 'CrystalGhost', material: crystalGhostMat, category: 'translucent', isGroundDecal: false, expectsHairline: true },
    { name: 'MoteParticles', material: moteParticlesMat, category: 'additive', isGroundDecal: false, expectsHairline: false },
    { name: 'DissolveCardFace', material: cardFaceMat, category: 'lit-card', isGroundDecal: false, expectsHairline: true },
    { name: 'BoardSlotHighlight', material: slotMat, category: 'additive', isGroundDecal: true, expectsHairline: true },
    { name: 'AimingRibbon', material: aimRibbonMat, category: 'additive', isGroundDecal: false, expectsHairline: true },
    { name: 'StandeePedestal', material: pedestalMat, category: 'additive', isGroundDecal: true, expectsHairline: true },
    { name: 'CardStateOrnament', material: ornamentMat, category: 'additive', isGroundDecal: true, expectsHairline: true },
    { name: 'PhaseDivider', material: dividerMat, category: 'additive', isGroundDecal: true, expectsHairline: true },
    { name: 'TargetingChevron', material: targetChevronMat, category: 'additive', isGroundDecal: false, expectsHairline: true },
    { name: 'TargetingReticle', material: targetReticleMat, category: 'additive', isGroundDecal: true, expectsHairline: true },
  ];

  const cleanup = () => {
    ribbonMat.dispose();
    boltMat.dispose();
    decalMat.dispose();
    shellMat.dispose();
    cardAuraMat.dispose();
    selRingMat.dispose();
    crystalGhostMat.dispose();
    moteParticlesMat.dispose();
    cardFaceMat.dispose();
    slotMat.dispose();
    aimRibbonMat.dispose();
    pedestalMat.dispose();
    ornamentMat.dispose();
    dividerMat.dispose();
    batcher.dispose();
    swarm.dispose();
    targetingRig.dispose();
    dummyTex.dispose();
  };

  return { entries, cleanup };
}

function extractGlslDeclarations(source: string, keyword: 'varying' | 'uniform'): Map<string, string> {
  const result = new Map<string, string>();
  const re = new RegExp(`\\b${keyword}\\s+([a-zA-Z0-9_]+)\\s+([a-zA-Z0-9_]+)\\s*;`, 'g');
  let match: RegExpExecArray | null = re.exec(source);
  while (match !== null) {
    result.set(match[2], match[1]);
    match = re.exec(source);
  }
  return result;
}

function listPortableSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listPortableSourceFiles(full));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('ORC Shader Compatibility & WebGPU/TSL Future-Proofing Audit', () => {
  it('1. Zero onBeforeCompile shader-cache traps anywhere in orc-portable/', () => {
    const files = listPortableSourceFiles(path.resolve('orc-portable'));
    assert.ok(files.length > 0);
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      assert.equal(
        text.includes('onBeforeCompile'),
        false,
        `Forbidden onBeforeCompile found in ${file}`,
      );
    }
  });

  it('2. Zero #ifdef combinatorics in L1/L2 leaf helpers and exact vertex/fragment varying + uniform parity', () => {
    for (const [label, chunk] of [
      ['L1_ENVELOPES_GLSL_COMMON', L1_ENVELOPES_GLSL_COMMON],
      ['L2_SURFACES_GLSL_COMMON', L2_SURFACES_GLSL_COMMON],
    ]) {
      assert.equal(/^\s*#(ifdef|ifndef|define|if)\b/m.test(chunk), false, `Preprocessor branch found in ${label}`);
    }

    const { entries, cleanup } = collectAllVfxMaterials();
    try {
      for (const entry of entries) {
        const vertVaryings = extractGlslDeclarations(entry.material.vertexShader, 'varying');
        const fragVaryings = extractGlslDeclarations(entry.material.fragmentShader, 'varying');
        assert.deepEqual(
          [...vertVaryings.entries()].sort(),
          [...fragVaryings.entries()].sort(),
          `Varying mismatch between vertex & fragment in ${entry.name}`,
        );

        const vertUniforms = extractGlslDeclarations(entry.material.vertexShader, 'uniform');
        const fragUniforms = extractGlslDeclarations(entry.material.fragmentShader, 'uniform');
        const allUniforms = new Set([...vertUniforms.keys(), ...fragUniforms.keys()]);
        for (const uName of allUniforms) {
          assert.ok(
            uName in entry.material.uniforms,
            `Uniform "${uName}" declared in GLSL of ${entry.name} is missing from material.uniforms`,
          );
        }
      }
    } finally {
      cleanup();
    }
  });

  it('3. Enforces +5% SDF quad padding, Euclidean LAA stepAA (zero raw fwidth), and sub-pixel hairline stability', () => {
    assert.ok(SDF_QUAD_AA_PADDING >= 1.05, 'SDF_QUAD_AA_PADDING must be >= 1.05 (+5%)');

    // Verify zero raw fwidth() calls across all orc-portable/vfx/ source files
    const vfxFiles = listPortableSourceFiles(path.resolve('orc-portable/vfx'));
    for (const file of vfxFiles) {
      const text = fs.readFileSync(file, 'utf8');
      assert.equal(/\bfwidth\s*\(/.test(text), false, `Manhattan fwidth() found in ${file}`);
    }

    // Verify Euclidean gradient LAA & epsilon floor in stepAA
    assert.ok(
      L2_SURFACES_GLSL_COMMON.includes('length(vec2(dFdx(x), dFdy(x)))'),
      'stepAA must use Euclidean gradient length(vec2(dFdx(x), dFdy(x)))',
    );
    assert.ok(
      L2_SURFACES_GLSL_COMMON.includes('1e-5'),
      'stepAA must clamp gradient with safe 1e-5 epsilon floor',
    );

    // Verify shared SDF quads are padded by +5%
    const shared = createSharedVfxGeometries();
    try {
      const checkQuadExtent = (geo: THREE.PlaneGeometry, baseW: number, baseH: number, label: string) => {
        const params = geo.parameters;
        assert.ok(
          Math.abs(params.width - baseW * SDF_QUAD_AA_PADDING) < 1e-5,
          `${label} width should be padded by +5%`,
        );
        assert.ok(
          Math.abs(params.height - baseH * SDF_QUAD_AA_PADDING) < 1e-5,
          `${label} height should be padded by +5%`,
        );
      };
      checkQuadExtent(shared.unitQuad, 1.0, 1.0, 'unitQuad');
      checkQuadExtent(shared.unitVerticalQuad, 1.75, 1.75, 'unitVerticalQuad');
      checkQuadExtent(shared.unitAuraQuad, 1.62, 2.22, 'unitAuraQuad');
      checkQuadExtent(shared.unitPedestalQuad, 1.48, 1.12, 'unitPedestalQuad');
    } finally {
      shared.dispose();
    }

    // Verify standalone DecalRingKernel fallback quad is padded by +5%
    const standaloneDecal = new DecalRingKernel({
      style: EDecalStyle.Shockwave,
      areaShape: ESpellAreaShape.Circle,
      innerRadius: 0.2,
      outerRadius: 0.9,
      vertical: false,
      family: EVfxEnergyFamily.Arcane,
    });
    try {
      const posAttr = standaloneDecal.mesh.geometry.getAttribute('position');
      let maxAbsX = 0;
      for (let i = 0; i < posAttr.count; i++) {
        maxAbsX = Math.max(maxAbsX, Math.abs(posAttr.getX(i)));
      }
      assert.ok(
        Math.abs(maxAbsX - 0.5 * SDF_QUAD_AA_PADDING) < 1e-5,
        'DecalRingKernel fallback quad must be padded by +5%',
      );
    } finally {
      standaloneDecal.dispose();
    }

    // Verify sub-pixel hairline stability (`proj[1][1]` + `stableBandMask`) on thin-border/ring/ribbon shaders
    const { entries, cleanup } = collectAllVfxMaterials();
    try {
      for (const entry of entries) {
        if (!entry.expectsHairline) continue;
        assert.ok(
          entry.material.vertexShader.includes('proj[1][1]') &&
            entry.material.vertexShader.includes('vViewPixelScale'),
          `${entry.name} vertex shader must compute vViewPixelScale from projectionMatrix[1][1]`,
        );
        assert.ok(
          entry.material.fragmentShader.includes('stableBandMask('),
          `${entry.name} fragment shader must use stableBandMask() for sub-pixel hairline stability`,
        );
      }
    } finally {
      cleanup();
    }
  });

  it('4. Enforces explicit depth/blending/toneMapped flags, ground polygonOffset, and FlatKit colorspace_fragment', () => {
    const { entries, cleanup } = collectAllVfxMaterials();
    try {
      for (const entry of entries) {
        const m = entry.material;
        assert.equal(typeof m.transparent, 'boolean', `${entry.name}: transparent must be explicit`);
        assert.equal(typeof m.depthWrite, 'boolean', `${entry.name}: depthWrite must be explicit`);
        assert.equal(m.depthTest, true, `${entry.name}: depthTest must be explicitly true`);
        assert.equal(typeof m.toneMapped, 'boolean', `${entry.name}: toneMapped must be explicit`);

        if (entry.category === 'additive') {
          assert.equal(m.transparent, true, `${entry.name}: additive must be transparent`);
          assert.equal(m.depthWrite, false, `${entry.name}: additive must have depthWrite: false`);
          assert.equal(m.blending, THREE.AdditiveBlending, `${entry.name}: must use AdditiveBlending`);
          assert.equal(m.toneMapped, false, `${entry.name}: additive must have toneMapped: false`);
        } else if (entry.category === 'translucent') {
          assert.equal(m.transparent, true, `${entry.name}: translucent must be transparent`);
          assert.equal(m.depthWrite, false, `${entry.name}: translucent ghost must have depthWrite: false`);
          assert.equal(m.blending, THREE.NormalBlending, `${entry.name}: translucent must use NormalBlending`);
          assert.equal(m.toneMapped, true, `${entry.name}: translucent must have toneMapped: true`);
          assert.ok(
            m.fragmentShader.includes('#include <colorspace_fragment>'),
            `${entry.name}: non-additive shader must include #include <colorspace_fragment>`,
          );
        } else {
          assert.equal(m.transparent, true, `${entry.name}: dissolve card face must be transparent`);
          assert.equal(m.depthWrite, true, `${entry.name}: solid card face must have depthWrite: true`);
          assert.equal(m.blending, THREE.NormalBlending, `${entry.name}: card face must use NormalBlending`);
          assert.equal(m.toneMapped, true, `${entry.name}: card face must have toneMapped: true`);
          assert.ok(
            m.fragmentShader.includes('#include <colorspace_fragment>'),
            `${entry.name}: lit/toon card face must include #include <colorspace_fragment>`,
          );
        }

        if (entry.isGroundDecal) {
          assert.equal(m.polygonOffset, true, `${entry.name}: ground decal must enable polygonOffset`);
          assert.ok(m.polygonOffsetFactor < 0, `${entry.name}: polygonOffsetFactor must be negative`);
          assert.ok(m.polygonOffsetUnits < 0, `${entry.name}: polygonOffsetUnits must be negative`);
        }
      }
    } finally {
      cleanup();
    }
  });

  it('5. Enforces TSL-isomorphic pure helpers (zero out/inout) and explicit deterministic clock uniforms', () => {
    const requiredPureHelpers = [
      'attackDecay(',
      'pinnedEnvelope(',
      'resolveClockSec(',
      'boltJitter(',
      'energyRamp(',
      'rimFresnel(',
      'stepAA(',
      'discCore(',
      'stabilizeHairline(',
      'worleyDissolveMask(',
    ];
    for (const helper of requiredPureHelpers) {
      assert.ok(
        L2_SURFACES_GLSL_COMMON.includes(helper),
        `Missing TSL-isomorphic pure GLSL helper: ${helper}`,
      );
    }

    // Verify ZERO out/inout qualifiers in any GLSL helper or shader
    const { entries, cleanup } = collectAllVfxMaterials();
    try {
      for (const entry of entries) {
        const combined = `${entry.material.vertexShader}\n${entry.material.fragmentShader}`;
        assert.equal(
          /\b(out|inout)\s+(float|vec[234]|mat[234]|int|bool)\b/.test(combined),
          false,
          `TSL-incompatible out/inout parameter found in ${entry.name}`,
        );

        // Verify explicit deterministic clock uniforms on every material
        assert.ok(
          'uElapsedMs' in entry.material.uniforms,
          `${entry.name} must expose explicit uElapsedMs uniform`,
        );
        assert.ok(
          'uSeed' in entry.material.uniforms,
          `${entry.name} must expose explicit uSeed uniform`,
        );
      }
    } finally {
      cleanup();
    }
  });
});
