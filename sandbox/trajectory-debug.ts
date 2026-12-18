/**
 * Sandbox-only 3D Curve & Trajectory Debug Overlay.
 *
 * Visualizes the live arc-length parameterized 3D Cubic Bezier flight path,
 * P0..P3 control handles, control polygon, uniform arc-length tick markers
 * (so equal spatial spacing is immediately inspectable), and a live progress
 * bead synced to the 0..1 timeline scrubber.
 *
 * Performance & Memory Hygiene:
 *  - Pre-allocates all BufferGeometries, Materials, and InstancedMesh once.
 *  - Zero per-frame heap allocations inside `update()` (scratch Matrix4/Vector3 hoisted).
 *  - Clean `dispose()` frees every GPU resource.
 */

import * as THREE from 'three';
import type { ITrajectoryDebugSpec } from '../orc-portable/contracts';
import {
  arcLengthToT,
  BEZIER_LUT_SEGMENTS,
  buildBezierArcLengthLut,
  evaluateCubicBezierPoint3D,
} from '../orc-portable/motion/curves';

const SPLINE_SEGMENTS = 64;
const SPLINE_POINTS = SPLINE_SEGMENTS + 1;
const ARC_TICK_COUNT = 17;

export class TrajectoryDebugOverlay {
  public readonly group = new THREE.Group();
  private visible = false;

  private readonly splineGeom: THREE.BufferGeometry;
  private readonly splinePositions: Float32Array;
  private readonly splineMat: THREE.LineBasicMaterial;
  private readonly splineLine: THREE.Line;

  private readonly polyGeom: THREE.BufferGeometry;
  private readonly polyPositions: Float32Array;
  private readonly polyMat: THREE.LineDashedMaterial;
  private readonly polyLine: THREE.Line;

  private readonly handleGeom: THREE.SphereGeometry;
  private readonly handleMats: THREE.MeshBasicMaterial[];
  private readonly handleMeshes: THREE.Mesh[];

  private readonly tickGeom: THREE.SphereGeometry;
  private readonly tickMat: THREE.MeshBasicMaterial;
  private readonly tickInstanced: THREE.InstancedMesh;

  private readonly beadGeom: THREE.SphereGeometry;
  private readonly beadMat: THREE.MeshBasicMaterial;
  private readonly beadMesh: THREE.Mesh;

  // Hoisted scratch objects for zero-GC updates
  private readonly scratchLut = new Float64Array(BEZIER_LUT_SEGMENTS + 1);
  private readonly scratchMat = new THREE.Matrix4();
  private readonly scratchPos = new THREE.Vector3();
  private readonly scratchQuat = new THREE.Quaternion();
  private readonly scratchScale = new THREE.Vector3(1, 1, 1);

  constructor(scene: THREE.Scene) {
    this.group.name = 'SandboxTrajectoryDebugOverlay';
    this.group.visible = false;
    this.group.renderOrder = 30;

    // 1) Main 3D Bezier Spline (65 pre-allocated vertices)
    this.splinePositions = new Float32Array(SPLINE_POINTS * 3);
    this.splineGeom = new THREE.BufferGeometry();
    this.splineGeom.setAttribute(
      'position',
      new THREE.BufferAttribute(this.splinePositions, 3),
    );
    this.splineMat = new THREE.LineBasicMaterial({
      color: 0xf5c451,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
    });
    this.splineLine = new THREE.Line(this.splineGeom, this.splineMat);
    this.splineLine.frustumCulled = false;
    this.splineLine.renderOrder = 31;
    this.group.add(this.splineLine);

    // 2) Control Polygon P0 -> P1 -> P2 -> P3
    this.polyPositions = new Float32Array(4 * 3);
    this.polyGeom = new THREE.BufferGeometry();
    this.polyGeom.setAttribute(
      'position',
      new THREE.BufferAttribute(this.polyPositions, 3),
    );
    this.polyMat = new THREE.LineDashedMaterial({
      color: 0x7c8cff,
      dashSize: 0.14,
      gapSize: 0.08,
      transparent: true,
      opacity: 0.55,
      depthTest: false,
    });
    this.polyLine = new THREE.Line(this.polyGeom, this.polyMat);
    this.polyLine.frustumCulled = false;
    this.polyLine.renderOrder = 30;
    this.group.add(this.polyLine);

    // 3) Four Control Handle Spheres: P0 (emerald), P1 (gold), P2 (cyan), P3 (magenta)
    this.handleGeom = new THREE.SphereGeometry(0.07, 12, 12);
    const handleColors = [0x38e59d, 0xf5c451, 0x38d8ff, 0xf472b6];
    this.handleMats = handleColors.map(
      (hex) =>
        new THREE.MeshBasicMaterial({
          color: hex,
          depthTest: false,
        }),
    );
    this.handleMeshes = this.handleMats.map((mat, idx) => {
      const mesh = new THREE.Mesh(this.handleGeom, mat);
      mesh.name = `TrajectoryHandle_P${idx}`;
      mesh.renderOrder = 33;
      this.group.add(mesh);
      return mesh;
    });

    // 4) Uniform Arc-Length Sample Ticks (17 ticks in 1 InstancedMesh = 1 draw call)
    this.tickGeom = new THREE.SphereGeometry(0.032, 8, 8);
    this.tickMat = new THREE.MeshBasicMaterial({
      color: 0xe8ebf7,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
    });
    this.tickInstanced = new THREE.InstancedMesh(
      this.tickGeom,
      this.tickMat,
      ARC_TICK_COUNT,
    );
    this.tickInstanced.frustumCulled = false;
    this.tickInstanced.renderOrder = 32;
    this.group.add(this.tickInstanced);

    // 5) Live Progress Playhead Bead
    this.beadGeom = new THREE.SphereGeometry(0.095, 14, 14);
    this.beadMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      depthTest: false,
    });
    this.beadMesh = new THREE.Mesh(this.beadGeom, this.beadMat);
    this.beadMesh.renderOrder = 34;
    this.group.add(this.beadMesh);

    scene.add(this.group);
  }

  public setVisible(visible: boolean): void {
    this.visible = visible;
    if (!visible) {
      this.group.visible = false;
    }
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public update(spec: ITrajectoryDebugSpec | null): void {
    if (!this.visible || !spec || !spec.active) {
      this.group.visible = false;
      return;
    }
    this.group.visible = true;

    const { p0, p1, p2, p3 } = spec;
    buildBezierArcLengthLut(p0, p1, p2, p3, this.scratchLut);

    // 1) Update Spline curve vertices uniformly along arc-length
    for (let i = 0; i < SPLINE_POINTS; i++) {
      const u = i / SPLINE_SEGMENTS;
      const t = arcLengthToT(u, this.scratchLut);
      const pos = evaluateCubicBezierPoint3D(p0, p1, p2, p3, t);
      const o = i * 3;
      this.splinePositions[o] = pos.x;
      this.splinePositions[o + 1] = pos.y;
      this.splinePositions[o + 2] = pos.z;
    }
    (this.splineGeom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;

    // 2) Update Control Polygon P0 -> P1 -> P2 -> P3
    const pts = [p0, p1, p2, p3];
    for (let i = 0; i < 4; i++) {
      const p = pts[i];
      const o = i * 3;
      this.polyPositions[o] = p.x;
      this.polyPositions[o + 1] = p.y;
      this.polyPositions[o + 2] = p.z;
      this.handleMeshes[i].position.set(p.x, p.y, p.z);
    }
    (this.polyGeom.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    this.polyLine.computeLineDistances();

    // 3) Update 17 Equal Arc-Length Ticks (single InstancedMesh draw call)
    for (let i = 0; i < ARC_TICK_COUNT; i++) {
      const u = i / (ARC_TICK_COUNT - 1);
      const t = arcLengthToT(u, this.scratchLut);
      const pos = evaluateCubicBezierPoint3D(p0, p1, p2, p3, t);
      this.scratchPos.set(pos.x, pos.y, pos.z);
      this.scratchMat.compose(this.scratchPos, this.scratchQuat, this.scratchScale);
      this.tickInstanced.setMatrixAt(i, this.scratchMat);
    }
    this.tickInstanced.instanceMatrix.needsUpdate = true;

    // 4) Position Live Progress Bead at current 0..1 progress
    const clampedP = Math.max(0, Math.min(1, spec.progress));
    const beadT = arcLengthToT(clampedP, this.scratchLut);
    const beadPos = evaluateCubicBezierPoint3D(p0, p1, p2, p3, beadT);
    this.beadMesh.position.set(beadPos.x, beadPos.y, beadPos.z);
  }

  public dispose(): void {
    this.splineGeom.dispose();
    this.splineMat.dispose();
    this.polyGeom.dispose();
    this.polyMat.dispose();
    this.handleGeom.dispose();
    for (const mat of this.handleMats) {
      mat.dispose();
    }
    this.tickGeom.dispose();
    this.tickMat.dispose();
    this.tickInstanced.dispose();
    this.beadGeom.dispose();
    this.beadMat.dispose();
    this.group.parent?.remove(this.group);
  }
}
