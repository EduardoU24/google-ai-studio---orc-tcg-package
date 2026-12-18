/**
 * Sandbox-only composite multi-part 3D TCG card, physical deck stack,
 * board slot pedestals, and CrystalGhost drag-preview builders.
 */

import * as THREE from 'three';
import {
  ECardStateFlags,
  EDragValidity,
  ERarityTier,
  EVfxEnergyFamily,
  type ICardTransform,
} from '../orc-portable/contracts';
import { evaluateDeckRiffleSlice } from '../orc-portable/motion/card-poses';
import {
  applyPaletteToMaterial,
  createBoardSlotHighlightMaterial,
  createCardStateOrnamentMaterial,
  createCrystalGhostMaterial,
  createDissolveCardFaceMaterial,
} from '../orc-portable/vfx/primitives';
import { resolveEnergyPalette, resolveRaritySpec } from '../orc-portable/vfx/presets';
import type { ISandboxCardSpec } from './card-textures';

export const CARD_WIDTH = 1.16;
export const CARD_HEIGHT = 1.66;
export const CARD_THICKNESS = 0.036;

export interface ICardRig {
  id: string;
  spec: ISandboxCardSpec;
  root: THREE.Group;
  bodyGroup: THREE.Group;
  frontMesh: THREE.Mesh;
  backMesh: THREE.Mesh;
  frameMesh: THREE.Mesh;
  coreMesh: THREE.Mesh;
  ornamentMesh: THREE.Mesh;
  shadowMesh: THREE.Mesh;
  trimMaterial: THREE.MeshStandardMaterial;
  frontMaterial: THREE.ShaderMaterial;
  backMaterial: THREE.ShaderMaterial;
  ornamentMaterial: THREE.ShaderMaterial;
  dispose: () => void;
}

export interface ICardVisualContext {
  timeSec: number;
  rarityTier: ERarityTier;
  stateFlags: number;
}

export interface ISharedCardResources {
  bodyGeo: THREE.BoxGeometry;
  trimTopGeo: THREE.BoxGeometry;
  trimSideGeo: THREE.BoxGeometry;
  faceGeo: THREE.PlaneGeometry;
  ornamentGeo: THREE.PlaneGeometry;
  shadowGeo: THREE.PlaneGeometry;
  bodyMat: THREE.MeshStandardMaterial;
  shadowMat: THREE.MeshBasicMaterial;
  backTexture: THREE.Texture;
  dispose: () => void;
}

export function createSharedCardResources(
  backTexture: THREE.Texture,
  shadowTexture: THREE.Texture,
): ISharedCardResources {
  const bodyGeo = new THREE.BoxGeometry(CARD_WIDTH, CARD_THICKNESS, CARD_HEIGHT);
  const trimTopGeo = new THREE.BoxGeometry(CARD_WIDTH + 0.018, CARD_THICKNESS + 0.008, 0.018);
  const trimSideGeo = new THREE.BoxGeometry(0.018, CARD_THICKNESS + 0.008, CARD_HEIGHT + 0.018);
  const faceGeo = new THREE.PlaneGeometry(CARD_WIDTH - 0.022, CARD_HEIGHT - 0.022);
  const ornamentGeo = new THREE.PlaneGeometry(CARD_WIDTH + 0.28, CARD_HEIGHT + 0.28);
  const shadowGeo = new THREE.PlaneGeometry(CARD_WIDTH * 1.48, CARD_HEIGHT * 1.44);
  shadowGeo.rotateX(-Math.PI / 2);

  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0x16192f,
    roughness: 0.62,
    metalness: 0.24,
  });

  const shadowMat = new THREE.MeshBasicMaterial({
    map: shadowTexture,
    transparent: true,
    opacity: 0.56,
    depthWrite: false,
  });

  return {
    bodyGeo,
    trimTopGeo,
    trimSideGeo,
    faceGeo,
    ornamentGeo,
    shadowGeo,
    bodyMat,
    shadowMat,
    backTexture,
    dispose: () => {
      bodyGeo.dispose();
      trimTopGeo.dispose();
      trimSideGeo.dispose();
      faceGeo.dispose();
      ornamentGeo.dispose();
      shadowGeo.dispose();
      bodyMat.dispose();
      shadowMat.dispose();
      backTexture.dispose();
      shadowTexture.dispose();
    },
  };
}

/**
 * Builds a composite multi-part 3D card mesh:
 * 1) Dark obsidian card core slab
 * 2) Per-card rarity-tinted metallic beveled rim frame (4 rails)
 * 3) Front art face with foil/sheen/ghost/tapped/hitFlash/dissolve shader
 * 4) Ornate back face with matching shader
 * 5) Card State ornament plane (Ready halo / Taunt crest / Lethal corner sparks)
 * 6) Detached contact shadow plane grounded on tabletop Y
 */
export function createCardRig(
  spec: ISandboxCardSpec,
  frontTexture: THREE.Texture,
  shared: ISharedCardResources,
  energyFamily: EVfxEnergyFamily,
): ICardRig {
  const root = new THREE.Group();
  root.name = `card_${spec.id}`;

  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const coreMesh = new THREE.Mesh(shared.bodyGeo, shared.bodyMat);
  coreMesh.castShadow = true;
  coreMesh.receiveShadow = true;
  coreMesh.userData.cardId = spec.id;
  bodyGroup.add(coreMesh);

  // Per-card rarity-reactive metallic rim bezel (tuned so RoomEnvironment adds crisp glint without white blowout)
  const trimMaterial = new THREE.MeshStandardMaterial({
    color: 0xc2983b,
    roughness: 0.44,
    metalness: 0.58,
    envMapIntensity: 0.55,
  });

  const frameMesh = new THREE.Mesh(shared.trimTopGeo, trimMaterial);
  frameMesh.position.set(0, 0, -CARD_HEIGHT * 0.5);
  bodyGroup.add(frameMesh);

  const trimBottom = new THREE.Mesh(shared.trimTopGeo, trimMaterial);
  trimBottom.position.set(0, 0, CARD_HEIGHT * 0.5);
  bodyGroup.add(trimBottom);

  const trimLeft = new THREE.Mesh(shared.trimSideGeo, trimMaterial);
  trimLeft.position.set(-CARD_WIDTH * 0.5, 0, 0);
  bodyGroup.add(trimLeft);

  const trimRight = new THREE.Mesh(shared.trimSideGeo, trimMaterial);
  trimRight.position.set(CARD_WIDTH * 0.5, 0, 0);
  bodyGroup.add(trimRight);

  // Front art plane (+Y normal facing upward when flat)
  const frontMaterial = createDissolveCardFaceMaterial(frontTexture, energyFamily);
  const frontMesh = new THREE.Mesh(shared.faceGeo, frontMaterial);
  frontMesh.rotation.x = -Math.PI / 2;
  frontMesh.position.y = CARD_THICKNESS * 0.5 + 0.004;
  frontMesh.userData.cardId = spec.id;
  bodyGroup.add(frontMesh);

  // Back art plane (-Y normal facing downward when flat, upward when flipped PI around Z)
  const backMaterial = createDissolveCardFaceMaterial(shared.backTexture, energyFamily);
  const backMesh = new THREE.Mesh(shared.faceGeo, backMaterial);
  backMesh.rotation.x = Math.PI / 2;
  backMesh.rotation.z = Math.PI;
  backMesh.position.y = -(CARD_THICKNESS * 0.5 + 0.004);
  backMesh.userData.cardId = spec.id;
  bodyGroup.add(backMesh);

  // Composable Card State Ornament plane (Ready / Taunt / Lethal via stepAA)
  const ornamentMaterial = createCardStateOrnamentMaterial(energyFamily);
  const ornamentMesh = new THREE.Mesh(shared.ornamentGeo, ornamentMaterial);
  ornamentMesh.rotation.x = -Math.PI / 2;
  ornamentMesh.position.y = CARD_THICKNESS * 0.5 + 0.009;
  ornamentMesh.renderOrder = 21;
  ornamentMesh.visible = false;
  bodyGroup.add(ornamentMesh);

  // Grounded contact shadow disc (lives on tabletop plane, tracks card X/Z & elevation)
  const shadowMesh = new THREE.Mesh(shared.shadowGeo, shared.shadowMat.clone());
  shadowMesh.position.y = 0.014;
  shadowMesh.renderOrder = 4;

  return {
    id: spec.id,
    spec,
    root,
    bodyGroup,
    frontMesh,
    backMesh,
    frameMesh,
    coreMesh,
    ornamentMesh,
    shadowMesh,
    trimMaterial,
    frontMaterial,
    backMaterial,
    ornamentMaterial,
    dispose: () => {
      trimMaterial.dispose();
      frontMaterial.dispose();
      backMaterial.dispose();
      ornamentMaterial.dispose();
      frontTexture.dispose();
      (shadowMesh.material as THREE.Material).dispose();
    },
  };
}

/**
 * Applies a pure headless ICardTransform + optional visual state context onto the Three.js card rig.
 * Enforces strict face-down privacy: hides frontMesh whenever frontVisible is false.
 */
export function applyCardTransformToRig(
  rig: ICardRig,
  transform: ICardTransform,
  tableY: number,
  energyFamily: EVfxEnergyFamily,
  ctx?: ICardVisualContext,
): void {
  const timeSec = ctx ? ctx.timeSec : 0;
  const rarityTier = ctx ? ctx.rarityTier : ERarityTier.Rare;
  const stateFlags = ctx ? ctx.stateFlags : ECardStateFlags.None;
  const raritySpec = resolveRaritySpec(rarityTier);

  const isTapped = (stateFlags & ECardStateFlags.Tapped) !== 0;
  const hasExplicitYaw = Math.abs(transform.rotation.y) > 0.001;
  const tappedYaw = isTapped && !hasExplicitYaw ? -Math.PI * 0.5 : 0;

  rig.root.position.set(transform.position.x, transform.position.y, transform.position.z);
  rig.bodyGroup.rotation.set(
    transform.rotation.x,
    transform.rotation.y + tappedYaw,
    transform.rotation.z,
  );
  rig.root.scale.set(transform.scale.x, transform.scale.y, transform.scale.z);

  const ghostMix = transform.ghostMix ?? 0;
  const opacity = transform.opacity ?? 1;
  const sheenSweep = transform.sheenSweep ?? 0;
  const hitFlash = transform.hitFlash ?? 0;
  const fractureAmount = transform.fractureAmount ?? 0;
  const mulliganMark = transform.mulliganMark ?? 0;

  // Clean completion hide: when fully dissolved or faded out, hide entire rig cleanly
  const isCompletelyGone = transform.dissolveAmount >= 0.99 || opacity <= 0.015;
  rig.root.visible = !isCompletelyGone;
  if (isCompletelyGone) {
    rig.shadowMesh.visible = false;
    return;
  }

  // Hard ORC privacy rule: unidentified / face-down cards NEVER render front art
  rig.frontMesh.visible = transform.frontVisible && transform.dissolveAmount < 0.99;
  rig.backMesh.visible = transform.dissolveAmount < 0.99;

  // Hide opaque metal frame & core during dissolve or CrystalGhost ethereal mode
  const bodyVisible = transform.dissolveAmount < 0.42 && ghostMix < 0.35 && opacity > 0.72;
  rig.coreMesh.visible = bodyVisible;
  for (const child of rig.bodyGroup.children) {
    if (
      child !== rig.frontMesh &&
      child !== rig.backMesh &&
      child !== rig.ornamentMesh
    ) {
      child.visible = bodyVisible;
    }
  }

  // Update rarity-reactive metallic rim tint (rich saturated bronze/sapphire/violet/gold without overexposure)
  rig.trimMaterial.color.setRGB(
    raritySpec.rimColor.r * 0.78,
    raritySpec.rimColor.g * 0.78,
    raritySpec.rimColor.b * 0.78,
  );

  const palette = resolveEnergyPalette(energyFamily);
  applyPaletteToMaterial(rig.frontMaterial, palette);
  applyPaletteToMaterial(rig.backMaterial, palette);
  applyPaletteToMaterial(rig.ornamentMaterial, palette);

  const needsTransparency = ghostMix > 0.05 || opacity < 0.99;
  rig.frontMaterial.depthWrite = !needsTransparency;
  rig.backMaterial.depthWrite = !needsTransparency;

  // Deterministic per-card seed derived from card ID characters
  let cardSeed = 1.0;
  for (let i = 0; i < rig.id.length; i++) {
    cardSeed = (cardSeed * 31 + rig.id.charCodeAt(i)) % 997;
  }

  for (const mat of [rig.frontMaterial, rig.backMaterial]) {
    mat.uniforms.uTime.value = timeSec;
    mat.uniforms.uDissolve.value = transform.dissolveAmount;
    mat.uniforms.uSeed.value = cardSeed * 0.013;
    mat.uniforms.uEmissiveBoost.value = transform.emissiveBoost;
    mat.uniforms.uFoilIntensity.value = raritySpec.foilIntensity;
    mat.uniforms.uSheenSweep.value = sheenSweep;
    mat.uniforms.uGhostMix.value = ghostMix;
    mat.uniforms.uOpacity.value = opacity;
    mat.uniforms.uTappedMix.value = isTapped ? 1.0 : 0.0;
    mat.uniforms.uHitFlash.value = hitFlash;
    mat.uniforms.uFracture.value = fractureAmount;
    mat.uniforms.uMulliganMark.value = mulliganMark;
  }

  // Card state ornaments (Ready | Taunt | Lethal)
  const ornamentBits =
    stateFlags & (ECardStateFlags.Ready | ECardStateFlags.Taunt | ECardStateFlags.Lethal);
  const showOrnament =
    ornamentBits !== 0 && transform.frontVisible && transform.dissolveAmount < 0.5;
  rig.ornamentMesh.visible = showOrnament;
  if (showOrnament) {
    rig.ornamentMaterial.uniforms.uTime.value = timeSec;
    rig.ornamentMaterial.uniforms.uStateMask.value = ornamentBits;
    rig.ornamentMaterial.uniforms.uOpacity.value = opacity * (1 - ghostMix * 0.45);
  }

  // Dynamic grounded contact shadow: widens, softens, and shifts slightly with elevation height
  const heightAboveTable = Math.max(0, transform.position.y - tableY);
  const shadowFade =
    Math.max(0, 1 - heightAboveTable / 3.8) *
    (1 - transform.dissolveAmount) *
    (1 - ghostMix * 0.55) *
    opacity;
  const shadowScale = 1 + heightAboveTable * 0.16;
  const lightShiftX = -heightAboveTable * 0.09;
  const lightShiftZ = -heightAboveTable * 0.07;
  rig.shadowMesh.position.set(
    transform.position.x + lightShiftX,
    tableY + 0.014,
    transform.position.z + lightShiftZ,
  );
  rig.shadowMesh.rotation.y = tappedYaw;
  rig.shadowMesh.scale.set(shadowScale, 1, shadowScale);
  (rig.shadowMesh.material as THREE.MeshBasicMaterial).opacity = 0.58 * shadowFade;
  rig.shadowMesh.visible = shadowFade > 0.02;
}

/**
 * Builds the composite physical Deck stack sitting in a sculpted obsidian-and-brass cradle.
 */
export function createDeckStackGroup(
  backTexture: THREE.Texture,
  position: THREE.Vector3,
  energyFamily: EVfxEnergyFamily = EVfxEnergyFamily.Arcane,
): {
  group: THREE.Group;
  hitMesh: THREE.Mesh;
  topY: number;
  bottomY: number;
  setHoverAmount: (amount: number, timeSec: number) => void;
  setRiffleProgress: (progress: number, reducedMotion: boolean) => void;
  setEnergyFamily: (family: EVfxEnergyFamily) => void;
  dispose: () => void;
} {
  const group = new THREE.Group();
  group.position.copy(position);

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const baseGeo = new THREE.BoxGeometry(CARD_WIDTH + 0.24, 0.08, CARD_HEIGHT + 0.24);
  const baseMat = new THREE.MeshStandardMaterial({
    color: 0x13162a,
    roughness: 0.72,
    metalness: 0.18,
  });
  const base = new THREE.Mesh(baseGeo, baseMat);
  base.position.y = 0.04;
  base.receiveShadow = true;
  base.castShadow = true;
  group.add(base);
  geometries.push(baseGeo);
  materials.push(baseMat);

  const bracketGeo = new THREE.BoxGeometry(0.18, 0.14, 0.18);
  const brassMat = new THREE.MeshStandardMaterial({
    color: 0xe6b84c,
    roughness: 0.26,
    metalness: 0.85,
  });
  const bx = (CARD_WIDTH + 0.22) * 0.5;
  const bz = (CARD_HEIGHT + 0.22) * 0.5;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const b = new THREE.Mesh(bracketGeo, brassMat);
      b.position.set(sx * bx, 0.07, sz * bz);
      group.add(b);
    }
  }
  geometries.push(bracketGeo);
  materials.push(brassMat);

  const cardCount = 16;
  const cardSliceH = 0.026;
  const stackGeo = new THREE.BoxGeometry(CARD_WIDTH, cardSliceH, CARD_HEIGHT);
  const edgeMat = new THREE.MeshStandardMaterial({
    color: 0x3b4066,
    roughness: 0.65,
    metalness: 0.18,
  });
  const instancedStack = new THREE.InstancedMesh(stackGeo, edgeMat, cardCount);
  instancedStack.castShadow = true;
  instancedStack.receiveShadow = true;

  const dummy = new THREE.Object3D();
  const applySliceMatrices = (riffleProgress: number, reducedMotion: boolean) => {
    for (let i = 0; i < cardCount; i++) {
      const off = evaluateDeckRiffleSlice(i, cardCount, riffleProgress, reducedMotion);
      dummy.position.set(
        Math.sin(i * 1.7) * 0.008 + off.fanX,
        0.08 + cardSliceH * 0.5 + i * (cardSliceH + 0.002) + off.liftY,
        Math.cos(i * 2.3) * 0.008,
      );
      dummy.rotation.set(0, Math.sin(i * 3.1) * 0.018, off.tiltZ);
      dummy.updateMatrix();
      instancedStack.setMatrixAt(i, dummy.matrix);
    }
    instancedStack.instanceMatrix.needsUpdate = true;
  };
  applySliceMatrices(0, false);
  instancedStack.computeBoundingSphere();
  group.add(instancedStack);
  geometries.push(stackGeo);
  materials.push(edgeMat);

  const topY = 0.08 + cardCount * (cardSliceH + 0.002) + 0.006;

  const topCardGroup = new THREE.Group();
  topCardGroup.position.y = topY;
  group.add(topCardGroup);

  const topCardSlabGeo = new THREE.BoxGeometry(CARD_WIDTH, 0.024, CARD_HEIGHT);
  const topCardSlab = new THREE.Mesh(topCardSlabGeo, baseMat);
  topCardSlab.position.y = -0.012;
  topCardGroup.add(topCardSlab);
  geometries.push(topCardSlabGeo);

  const topFaceGeo = new THREE.PlaneGeometry(CARD_WIDTH - 0.02, CARD_HEIGHT - 0.02);
  topFaceGeo.rotateX(-Math.PI / 2);
  const topFaceMat = new THREE.MeshStandardMaterial({
    map: backTexture,
    color: 0xffffff,
    roughness: 0.42,
    metalness: 0.14,
  });
  const topFace = new THREE.Mesh(topFaceGeo, topFaceMat);
  topFace.position.y = 0.002;
  topCardGroup.add(topFace);
  geometries.push(topFaceGeo);
  materials.push(topFaceMat);

  const haloGeo = new THREE.PlaneGeometry(CARD_WIDTH + 0.44, CARD_HEIGHT + 0.44);
  haloGeo.rotateX(-Math.PI / 2);
  const haloMat = createBoardSlotHighlightMaterial(energyFamily);
  haloMat.uniforms.uOpacity.value = 0.9;
  const haloMesh = new THREE.Mesh(haloGeo, haloMat);
  haloMesh.position.y = 0.024;
  haloMesh.renderOrder = 14;
  group.add(haloMesh);
  geometries.push(haloGeo);
  materials.push(haloMat);

  const hitGeo = new THREE.BoxGeometry(CARD_WIDTH + 0.28, topY + 0.18, CARD_HEIGHT + 0.28);
  const hitMat = new THREE.MeshBasicMaterial({ visible: false });
  const hitMesh = new THREE.Mesh(hitGeo, hitMat);
  hitMesh.position.y = (topY + 0.18) * 0.5;
  hitMesh.userData.isDeck = true;
  group.add(hitMesh);
  geometries.push(hitGeo);
  materials.push(hitMat);

  let currentRiffle = 0;

  return {
    group,
    hitMesh,
    topY: position.y + topY + 0.02,
    bottomY: position.y + 0.095,
    setHoverAmount: (amount: number, timeSec: number) => {
      const h = Math.max(0, Math.min(1, amount));
      if (currentRiffle <= 0.001 || currentRiffle >= 0.999) {
        topCardGroup.position.set(0, topY + h * 0.14, 0);
        topCardGroup.rotation.set(h * 0.06, 0, -h * 0.07);
      }
      haloMat.uniforms.uTime.value = timeSec;
      haloMat.uniforms.uState.value = h > 0.15 ? 4.0 : 0.0;
      haloMat.uniforms.uHoverPulse.value = h;
    },
    setRiffleProgress: (progress: number, reducedMotion: boolean) => {
      currentRiffle = progress;
      applySliceMatrices(progress, reducedMotion);
      const topOff = evaluateDeckRiffleSlice(cardCount - 1, cardCount, progress, reducedMotion);
      topCardGroup.position.set(topOff.fanX, topY + topOff.liftY, 0);
      topCardGroup.rotation.set(0, 0, topOff.tiltZ);
    },
    setEnergyFamily: (family: EVfxEnergyFamily) => {
      applyPaletteToMaterial(haloMat, resolveEnergyPalette(family));
    },
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}

/**
 * Wave 4 — Sculpted obsidian & spectral-rimmed Graveyard cradle beside the Deck.
 * Provides a crisp physical landing zone for Destroy / Discard / Mill arcs.
 */
export function createGraveyardStackGroup(
  position: THREE.Vector3,
  energyFamily: EVfxEnergyFamily = EVfxEnergyFamily.Necrotic,
): {
  group: THREE.Group;
  position: THREE.Vector3;
  getLandingY: (pileCount: number) => number;
  setPileCount: (count: number, timeSec: number, pulse?: number) => void;
  setEnergyFamily: (family: EVfxEnergyFamily) => void;
  dispose: () => void;
} {
  const group = new THREE.Group();
  group.position.copy(position);

  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const baseGeo = new THREE.BoxGeometry(CARD_WIDTH + 0.24, 0.055, CARD_HEIGHT + 0.24);
  const baseMat = new THREE.MeshStandardMaterial({
    color: 0x0f1021,
    roughness: 0.82,
    metalness: 0.2,
  });
  const base = new THREE.Mesh(baseGeo, baseMat);
  base.position.y = 0.0275;
  base.receiveShadow = true;
  group.add(base);
  geometries.push(baseGeo);
  materials.push(baseMat);

  // Dark slate corner brackets with subtle violet/silver edge sheen
  const cornerGeo = new THREE.BoxGeometry(0.16, 0.1, 0.16);
  const cornerMat = new THREE.MeshStandardMaterial({
    color: 0x574c8a,
    roughness: 0.38,
    metalness: 0.65,
  });
  const bx = (CARD_WIDTH + 0.2) * 0.5;
  const bz = (CARD_HEIGHT + 0.2) * 0.5;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const c = new THREE.Mesh(cornerGeo, cornerMat);
      c.position.set(sx * bx, 0.05, sz * bz);
      group.add(c);
    }
  }
  geometries.push(cornerGeo);
  materials.push(cornerMat);

  // Under-stack thickness indicator slab that grows cleanly as cards accumulate
  const pileGeo = new THREE.BoxGeometry(CARD_WIDTH * 0.94, 0.024, CARD_HEIGHT * 0.94);
  const pileMat = new THREE.MeshStandardMaterial({
    color: 0x262444,
    roughness: 0.72,
    metalness: 0.15,
  });
  const pileMesh = new THREE.Mesh(pileGeo, pileMat);
  pileMesh.position.y = 0.065;
  pileMesh.visible = false;
  group.add(pileMesh);
  geometries.push(pileGeo);
  materials.push(pileMat);

  // Spectral rim highlight frame
  const haloGeo = new THREE.PlaneGeometry(CARD_WIDTH + 0.36, CARD_HEIGHT + 0.36);
  haloGeo.rotateX(-Math.PI / 2);
  const haloMat = createBoardSlotHighlightMaterial(energyFamily);
  haloMat.uniforms.uOpacity.value = 0.72;
  const haloMesh = new THREE.Mesh(haloGeo, haloMat);
  haloMesh.position.y = 0.022;
  haloMesh.renderOrder = 14;
  group.add(haloMesh);
  geometries.push(haloGeo);
  materials.push(haloMat);

  return {
    group,
    position: position.clone(),
    getLandingY: (pileCount: number) =>
      position.y + 0.06 + CARD_THICKNESS * 0.5 + Math.min(8, Math.max(0, pileCount)) * 0.018,
    setPileCount: (count: number, timeSec: number, pulse = 0) => {
      const clamped = Math.min(8, Math.max(0, count));
      if (clamped > 1) {
        const h = (clamped - 1) * 0.018;
        pileMesh.visible = true;
        pileMesh.scale.set(1, Math.max(0.5, h / 0.024), 1);
        pileMesh.position.y = 0.055 + h * 0.5;
      } else {
        pileMesh.visible = false;
      }
      haloMat.uniforms.uTime.value = timeSec;
      haloMat.uniforms.uState.value = pulse > 0.15 ? 2.0 : 0.0;
      haloMat.uniforms.uHoverPulse.value = Math.max(0.22, pulse);
    },
    setEnergyFamily: (family: EVfxEnergyFamily) => {
      applyPaletteToMaterial(haloMat, resolveEnergyPalette(family));
    },
    dispose: () => {
      for (const g of geometries) g.dispose();
      for (const m of materials) m.dispose();
    },
  };
}

/**
 * Builds the ethereal CrystalGhost drag-preview card with valid/invalid rune shader.
 */
export function createCrystalGhostRig(energyFamily: EVfxEnergyFamily): {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  setValidity: (validity: EDragValidity) => void;
  setEnergyFamily: (family: EVfxEnergyFamily) => void;
  dispose: () => void;
} {
  const geo = new THREE.PlaneGeometry(CARD_WIDTH * 1.06, CARD_HEIGHT * 1.06);
  geo.rotateX(-Math.PI / 2);
  const material = createCrystalGhostMaterial(energyFamily);
  const mesh = new THREE.Mesh(geo, material);
  mesh.visible = false;
  mesh.renderOrder = 28;

  return {
    mesh,
    material,
    setValidity: (validity: EDragValidity) => {
      material.uniforms.uValidity.value = validity;
    },
    setEnergyFamily: (family: EVfxEnergyFamily) => {
      applyPaletteToMaterial(material, resolveEnergyPalette(family));
    },
    dispose: () => {
      geo.dispose();
      material.dispose();
    },
  };
}
