/**
 * Sandbox-only procedural CanvasTexture generator for ORC TCG card faces,
 * ornate card back, and etched dark-indigo tabletop mat markings.
 * Zero external image/network dependencies.
 */

import * as THREE from 'three';
import { EBoardRowKind } from '../orc-portable/contracts';

export interface ISandboxCardSpec {
  id: string;
  name: string;
  subtitle: string;
  cost: number;
  attack: number;
  defense: number;
  preferredRow: EBoardRowKind;
  isTotemOnly: boolean;
  accentHex: string;
  secondaryHex: string;
  bgTopHex: string;
  bgBottomHex: string;
  emblemType: number; // 0: Star, 1: Flame, 2: Shield, 3: Leaf, 4: Bolt, 5: Totem
}

export const SANDBOX_CARD_CATALOG: ISandboxCardSpec[] = [
  {
    id: 'astral-chronomancer',
    name: 'Astral Chronomancer',
    subtitle: 'Arcane Weaver',
    cost: 4,
    attack: 4,
    defense: 5,
    preferredRow: EBoardRowKind.Allies,
    isTotemOnly: false,
    accentHex: '#c4b5fd',
    secondaryHex: '#7c5cff',
    bgTopHex: '#352b74',
    bgBottomHex: '#18183c',
    emblemType: 0,
  },
  {
    id: 'solaris-vanguard',
    name: 'Solaris Vanguard',
    subtitle: 'Divine Sentinel',
    cost: 5,
    attack: 6,
    defense: 6,
    preferredRow: EBoardRowKind.Attack,
    isTotemOnly: false,
    accentHex: '#fde047',
    secondaryHex: '#d97706',
    bgTopHex: '#4f3a1c',
    bgBottomHex: '#201a28',
    emblemType: 2,
  },
  {
    id: 'ember-wyrmling',
    name: 'Ember Wyrmling',
    subtitle: 'Pyre Striker',
    cost: 3,
    attack: 5,
    defense: 3,
    preferredRow: EBoardRowKind.Attack,
    isTotemOnly: false,
    accentHex: '#fdba74',
    secondaryHex: '#ea580c',
    bgTopHex: '#562124',
    bgBottomHex: '#231320',
    emblemType: 1,
  },
  {
    id: 'verdant-oracle',
    name: 'Verdant Oracle',
    subtitle: 'Primal Conduit',
    cost: 3,
    attack: 3,
    defense: 5,
    preferredRow: EBoardRowKind.Allies,
    isTotemOnly: false,
    accentHex: '#86efac',
    secondaryHex: '#16a34a',
    bgTopHex: '#1b4737',
    bgBottomHex: '#13242b',
    emblemType: 3,
  },
  {
    id: 'storm-archon',
    name: 'Storm Archon',
    subtitle: 'Tempest Caller',
    cost: 6,
    attack: 7,
    defense: 5,
    preferredRow: EBoardRowKind.Attack,
    isTotemOnly: false,
    accentHex: '#93c5fd',
    secondaryHex: '#3b82f6',
    bgTopHex: '#1d3768',
    bgBottomHex: '#141e38',
    emblemType: 4,
  },
  {
    id: 'obsidian-obelisk',
    name: 'Obsidian Obelisk',
    subtitle: 'Runic Totem',
    cost: 2,
    attack: 0,
    defense: 6,
    preferredRow: EBoardRowKind.Totems,
    isTotemOnly: true,
    accentHex: '#d8b4fe',
    secondaryHex: '#9333ea',
    bgTopHex: '#3b2466',
    bgBottomHex: '#191433',
    emblemType: 5,
  },
  {
    id: 'void-reaver',
    name: 'Void Reaver',
    subtitle: 'Necrotic Stalker',
    cost: 4,
    attack: 5,
    defense: 4,
    preferredRow: EBoardRowKind.Attack,
    isTotemOnly: false,
    accentHex: '#6ee7b7',
    secondaryHex: '#0f766e',
    bgTopHex: '#1e3a3a',
    bgBottomHex: '#141126',
    emblemType: 4,
  },
  {
    id: 'celestial-scribe',
    name: 'Celestial Scribe',
    subtitle: 'Radiant Archivist',
    cost: 2,
    attack: 2,
    defense: 4,
    preferredRow: EBoardRowKind.Allies,
    isTotemOnly: false,
    accentHex: '#fef08a',
    secondaryHex: '#eab308',
    bgTopHex: '#4a3d1c',
    bgBottomHex: '#191830',
    emblemType: 0,
  },
  {
    id: 'frost-warder',
    name: 'Frost Warder',
    subtitle: 'Glacial Bastion',
    cost: 4,
    attack: 3,
    defense: 7,
    preferredRow: EBoardRowKind.Allies,
    isTotemOnly: false,
    accentHex: '#bae6fd',
    secondaryHex: '#0284c7',
    bgTopHex: '#173854',
    bgBottomHex: '#101a30',
    emblemType: 2,
  },
  {
    id: 'cinder-catalyst',
    name: 'Cinder Catalyst',
    subtitle: 'Ash Conduit',
    cost: 1,
    attack: 2,
    defense: 2,
    preferredRow: EBoardRowKind.Totems,
    isTotemOnly: false,
    accentHex: '#fca5a5',
    secondaryHex: '#dc2626',
    bgTopHex: '#521b22',
    bgBottomHex: '#1c1221',
    emblemType: 1,
  },
  {
    id: 'solaris-archon',
    name: 'Solaris Archon',
    subtitle: 'Dawn Arbiter',
    cost: 6,
    attack: 5,
    defense: 6,
    preferredRow: EBoardRowKind.Attack,
    isTotemOnly: false,
    accentHex: '#fde047',
    secondaryHex: '#ca8a04',
    bgTopHex: '#4f3a12',
    bgBottomHex: '#1d1624',
    emblemType: 0,
  },
  {
    id: 'mycelial-sage',
    name: 'Mycelial Sage',
    subtitle: 'Spore Weaver',
    cost: 3,
    attack: 2,
    defense: 5,
    preferredRow: EBoardRowKind.Allies,
    isTotemOnly: false,
    accentHex: '#86efac',
    secondaryHex: '#16a34a',
    bgTopHex: '#15402b',
    bgBottomHex: '#111c26',
    emblemType: 2,
  },
];

function drawStylizedEmblem(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
  spec: ISandboxCardSpec,
): void {
  ctx.save();
  ctx.translate(cx, cy);

  // Subtle concentric cel-stepped halo rings (FlatKit toon feel)
  ctx.strokeStyle = spec.accentHex;
  ctx.globalAlpha = 0.28;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.12, 0, Math.PI * 2);
  ctx.stroke();

  ctx.globalAlpha = 0.16;
  ctx.fillStyle = spec.secondaryHex;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.92, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 1;

  // Geometric cel-shaded sigil
  switch (spec.emblemType) {
    case 0: {
      // Astral 8-point compass star + orbital ring
      ctx.strokeStyle = '#f5c451';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.ellipse(0, 0, r * 0.95, r * 0.36, -0.45, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = spec.accentHex;
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        const rad = i % 2 === 0 ? r * 0.84 : r * 0.32;
        const px = Math.cos(a) * rad;
        const py = Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.18, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 1: {
      // Stylized layered FlatKit ember flame
      ctx.fillStyle = spec.secondaryHex;
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.92);
      ctx.bezierCurveTo(r * 0.72, -r * 0.25, r * 0.68, r * 0.65, 0, r * 0.85);
      ctx.bezierCurveTo(-r * 0.68, r * 0.65, -r * 0.72, -r * 0.25, 0, -r * 0.92);
      ctx.fill();

      ctx.fillStyle = '#fde68a';
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.44);
      ctx.bezierCurveTo(r * 0.38, -r * 0.04, r * 0.36, r * 0.5, 0, r * 0.64);
      ctx.bezierCurveTo(-r * 0.36, r * 0.5, -r * 0.38, -r * 0.04, 0, -r * 0.44);
      ctx.fill();
      break;
    }
    case 2: {
      // Radiant heater shield + crest
      ctx.fillStyle = spec.accentHex;
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.85);
      ctx.lineTo(r * 0.68, -r * 0.52);
      ctx.lineTo(r * 0.58, r * 0.25);
      ctx.lineTo(0, r * 0.88);
      ctx.lineTo(-r * 0.58, r * 0.25);
      ctx.lineTo(-r * 0.68, -r * 0.52);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#1b1d36';
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.62);
      ctx.lineTo(r * 0.44, -r * 0.38);
      ctx.lineTo(r * 0.36, r * 0.16);
      ctx.lineTo(0, r * 0.62);
      ctx.lineTo(-r * 0.36, r * 0.16);
      ctx.lineTo(-r * 0.44, -r * 0.38);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#fef3c7';
      ctx.fillRect(-7, -r * 0.48, 14, r * 0.92);
      ctx.fillRect(-r * 0.32, -r * 0.12, r * 0.64, 14);
      break;
    }
    case 3: {
      // Stylized primal crystal leaf triad
      for (let i = -1; i <= 1; i++) {
        ctx.save();
        ctx.rotate(i * 0.58);
        ctx.fillStyle = i === 0 ? spec.accentHex : spec.secondaryHex;
        ctx.beginPath();
        ctx.moveTo(0, -r * 0.88);
        ctx.quadraticCurveTo(r * 0.44, -r * 0.18, 0, r * 0.56);
        ctx.quadraticCurveTo(-r * 0.44, -r * 0.18, 0, -r * 0.88);
        ctx.fill();
        ctx.restore();
      }
      break;
    }
    case 4: {
      // Storm twin bolt emblem
      ctx.fillStyle = spec.accentHex;
      ctx.beginPath();
      ctx.moveTo(r * 0.18, -r * 0.88);
      ctx.lineTo(-r * 0.46, r * 0.06);
      ctx.lineTo(r * 0.04, r * 0.06);
      ctx.lineTo(-r * 0.22, r * 0.88);
      ctx.lineTo(r * 0.48, -r * 0.12);
      ctx.lineTo(-r * 0.02, -r * 0.12);
      ctx.closePath();
      ctx.fill();
      break;
    }
    default: {
      // Runic totem obelisk
      ctx.fillStyle = spec.secondaryHex;
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.92);
      ctx.lineTo(r * 0.36, -r * 0.45);
      ctx.lineTo(r * 0.44, r * 0.84);
      ctx.lineTo(-r * 0.44, r * 0.84);
      ctx.lineTo(-r * 0.36, -r * 0.45);
      ctx.closePath();
      ctx.fill();

      ctx.strokeStyle = '#f5c451';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.55);
      ctx.lineTo(0, r * 0.55);
      ctx.moveTo(-r * 0.2, -r * 0.12);
      ctx.lineTo(0, -r * 0.34);
      ctx.lineTo(r * 0.2, -r * 0.12);
      ctx.stroke();
      break;
    }
  }

  ctx.restore();
}

export function createCardFrontTexture(
  spec: ISandboxCardSpec,
  maxAnisotropy: number,
): THREE.CanvasTexture {
  const w = 512;
  const h = 736;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Base obsidian card slate
  const bg = ctx.createLinearGradient(0, 0, 0, h);
  bg.addColorStop(0, '#191d36');
  bg.addColorStop(1, '#0e1020');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Outer gilded hairline frame
  ctx.strokeStyle = '#f5c451';
  ctx.lineWidth = 8;
  ctx.strokeRect(18, 18, w - 36, h - 36);

  ctx.strokeStyle = spec.accentHex;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 3;
  ctx.strokeRect(30, 30, w - 60, h - 60);
  ctx.globalAlpha = 1;

  // Art window
  const artX = 44;
  const artY = 104;
  const artW = w - 88;
  const artH = 340;
  const artGrad = ctx.createLinearGradient(artX, artY, artX, artY + artH);
  artGrad.addColorStop(0, spec.bgTopHex);
  artGrad.addColorStop(1, spec.bgBottomHex);
  ctx.fillStyle = artGrad;
  ctx.fillRect(artX, artY, artW, artH);

  // Subtle geometric lattice inside art frame
  ctx.strokeStyle = spec.accentHex;
  ctx.globalAlpha = 0.12;
  ctx.lineWidth = 2;
  for (let gx = artX + 40; gx < artX + artW; gx += 54) {
    ctx.beginPath();
    ctx.moveTo(gx, artY);
    ctx.lineTo(gx, artY + artH);
    ctx.stroke();
  }
  for (let gy = artY + 40; gy < artY + artH; gy += 54) {
    ctx.beginPath();
    ctx.moveTo(artX, gy);
    ctx.lineTo(artX + artW, gy);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Hero FlatKit emblem
  drawStylizedEmblem(ctx, w / 2, artY + artH * 0.5, 112, spec);

  // Art border
  ctx.strokeStyle = 'rgba(245, 196, 81, 0.65)';
  ctx.lineWidth = 4;
  ctx.strokeRect(artX, artY, artW, artH);

  // Header bar: Name & Cost crystal
  ctx.fillStyle = '#e8ebf7';
  ctx.font = '700 28px Georgia, serif';
  ctx.textBaseline = 'middle';
  ctx.fillText(spec.name, 46, 68, w - 150);

  // Cost diamond badge (top right)
  ctx.save();
  ctx.translate(w - 68, 66);
  ctx.fillStyle = spec.secondaryHex;
  ctx.strokeStyle = '#f5c451';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(0, -28);
  ctx.lineTo(28, 0);
  ctx.lineTo(0, 28);
  ctx.lineTo(-28, 0);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 26px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(String(spec.cost), 0, 2);
  ctx.restore();

  // Subtitle strip
  ctx.fillStyle = spec.accentHex;
  ctx.font = '600 20px sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(spec.subtitle, 48, artY + artH + 34);

  // Divider hairline
  ctx.fillStyle = 'rgba(167, 139, 250, 0.25)';
  ctx.fillRect(48, artY + artH + 54, w - 96, 2);

  // Flavor / rules text block
  ctx.fillStyle = '#c4cbe3';
  ctx.font = '400 21px sans-serif';
  ctx.fillText('Arc-bound Channeler · Ready on Entry', 48, artY + artH + 92);
  ctx.fillStyle = '#9aa3c4';
  ctx.font = '400 19px sans-serif';
  ctx.fillText('Resonates with active tabletop energy.', 48, artY + artH + 124);

  // Bottom Attack / Defense crest
  ctx.fillStyle = '#151830';
  ctx.strokeStyle = '#f5c451';
  ctx.lineWidth = 3;
  ctx.fillRect(w - 166, h - 104, 122, 54);
  ctx.strokeRect(w - 166, h - 104, 122, 54);

  ctx.fillStyle = '#f5c451';
  ctx.font = '700 28px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(`${spec.attack} / ${spec.defense}`, w - 105, h - 75);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;
  texture.needsUpdate = true;
  return texture;
}

export function createCardBackTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const w = 512;
  const h = 736;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createRadialGradient(w / 2, h / 2, 30, w / 2, h / 2, 420);
  grad.addColorStop(0, '#272356');
  grad.addColorStop(0.6, '#151730');
  grad.addColorStop(1, '#0b0d1b');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Outer brass border + inner arcane frame
  ctx.strokeStyle = '#f5c451';
  ctx.lineWidth = 10;
  ctx.strokeRect(22, 22, w - 44, h - 44);

  ctx.strokeStyle = '#7c5cff';
  ctx.lineWidth = 4;
  ctx.strokeRect(42, 42, w - 84, h - 84);

  // Concentric arcane compass sigil
  ctx.save();
  ctx.translate(w / 2, h / 2);

  ctx.strokeStyle = '#a78bfa';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(0, 0, 146, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = '#f5c451';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(0, 0, 118, 0, Math.PI * 2);
  ctx.stroke();

  // Rotated twin squares (octagram)
  for (let k = 0; k < 2; k++) {
    ctx.save();
    ctx.rotate((k * Math.PI) / 4);
    ctx.strokeStyle = k === 0 ? '#f5c451' : '#7c5cff';
    ctx.lineWidth = 4;
    ctx.strokeRect(-84, -84, 168, 168);
    ctx.restore();
  }

  // Center ORC diamond
  ctx.fillStyle = '#f5c451';
  ctx.beginPath();
  ctx.moveTo(0, -44);
  ctx.lineTo(32, 0);
  ctx.lineTo(0, 44);
  ctx.lineTo(-32, 0);
  ctx.closePath();
  ctx.fill();

  ctx.fillStyle = '#151730';
  ctx.beginPath();
  ctx.moveTo(0, -20);
  ctx.lineTo(14, 0);
  ctx.lineTo(0, 20);
  ctx.lineTo(-14, 0);
  ctx.closePath();
  ctx.fill();

  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = maxAnisotropy;
  texture.needsUpdate = true;
  return texture;
}

/**
 * Generates the dark indigo tabletop mat texture with subtle grid,
 * carved row lanes, and crisp etched labels for Attack / Allies / Totems.
 */
export function createTabletopMatTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const w = 1536;
  const h = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Deep obsidian/indigo studio tabletop gradient
  const grad = ctx.createRadialGradient(w * 0.5, h * 0.48, 80, w * 0.5, h * 0.5, 860);
  grad.addColorStop(0, '#1c203d');
  grad.addColorStop(0.58, '#13162b');
  grad.addColorStop(1, '#0d0f1f');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle architectural tactical grid
  ctx.strokeStyle = 'rgba(167, 139, 250, 0.075)';
  ctx.lineWidth = 1.5;
  const step = 48;
  for (let x = 0; x <= w; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }
  for (let y = 0; y <= h; y += step) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  // Subtle outer arcane inlay border
  ctx.strokeStyle = 'rgba(245, 196, 81, 0.24)';
  ctx.lineWidth = 3;
  ctx.strokeRect(36, 36, w - 72, h - 72);

  // Three horizontal row bands: Attack (top), Allies (middle), Totems (bottom)
  const rows = [
    { label: 'ATTACK ROW', yCenter: 226, tint: 'rgba(124, 92, 255, 0.08)' },
    { label: 'ALLIES ROW', yCenter: 472, tint: 'rgba(167, 139, 250, 0.065)' },
    { label: 'TOTEMS ROW', yCenter: 718, tint: 'rgba(245, 196, 81, 0.06)' },
  ];

  for (const row of rows) {
    ctx.fillStyle = row.tint;
    ctx.fillRect(92, row.yCenter - 96, w - 340, 192);
    ctx.strokeStyle = 'rgba(167, 139, 250, 0.16)';
    ctx.lineWidth = 2;
    ctx.strokeRect(92, row.yCenter - 96, w - 340, 192);

    // Crisp etched row label on left margin of each lane
    ctx.save();
    ctx.translate(122, row.yCenter);
    ctx.rotate(-Math.PI / 2);
    ctx.fillStyle = 'rgba(232, 235, 247, 0.42)';
    ctx.font = '600 18px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(row.label, 0, 0);
    ctx.restore();
  }

  // Deck dock etching on right flank
  ctx.strokeStyle = 'rgba(245, 196, 81, 0.34)';
  ctx.lineWidth = 2;
  ctx.strokeRect(w - 214, 376, 146, 200);
  ctx.fillStyle = 'rgba(245, 196, 81, 0.55)';
  ctx.font = '600 16px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('DECK', w - 141, 600);

  // Graveyard dock etching beside Deck on right flank
  ctx.strokeStyle = 'rgba(139, 110, 255, 0.34)';
  ctx.lineWidth = 2;
  ctx.strokeRect(w - 214, 678, 146, 200);
  ctx.fillStyle = 'rgba(167, 139, 250, 0.55)';
  ctx.font = '600 15px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('GRAVEYARD', w - 141, 902);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = maxAnisotropy;
  tex.needsUpdate = true;
  return tex;
}

export function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 8, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(4, 5, 14, 0.72)');
  grad.addColorStop(0.58, 'rgba(4, 5, 14, 0.34)');
  grad.addColorStop(1, 'rgba(4, 5, 14, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}
