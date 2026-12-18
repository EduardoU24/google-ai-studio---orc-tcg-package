/**
 * Sandbox-only Interactive 3D Tabletop Scene Engine (Waves 1 + 2 + AAA + Wave 3)
 *
 * Mounts WebGLRenderer once inside a ref container, uses RoomEnvironment +
 * 3-point warm/cool studio lighting + horizon-matched indigo fog, respects
 * software WebGL (`isSoftwareGl` + `afterDraw` pacing), and drives all
 * portable ORC motion evaluators, GameEventBus, TargetingArcRig, and
 * TcgVfxRealizer deterministically.
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { hasFlag } from '@openrollclient/flags/core';
import {
  EBoardCardTransferFlags,
  EBoardRowKind,
  ECardCueKind,
  ECardMotionKind,
  ECardPoseFlags,
  ECardStateFlags,
  EDetailTier,
  EDragValidity,
  EEasingPreset,
  ERarityTier,
  ERibbonLateralMode,
  ESpellDeliveryKind,
  ETargetingState,
  ETurnPhase,
  EVfxEnergyFamily,
  type ICameraImpulseState,
  type ICardFlightAnchors,
  type ICardMotionProfile,
  type ICardTransform,
  type ICompiledCueMarker,
  type ICompiledSequenceReport,
  type ISpellCastSpec,
  type ISpellStackLinkSpec,
  type ITimelineCueLogEntry,
  type ITrajectoryDebugSpec,
  type IVector3,
  type IVfxInstance,
} from '../orc-portable/contracts';
import {
  createEmptyEventPayload,
  EDragMode,
  EGameEventKind,
  ESlotHighlightState,
  evaluateSlotEligibility,
  GameEventBus,
  type IGameEvent,
} from '../orc-portable/events';
import {
  computeStaggerDelayMs,
  DEFAULT_CARD_DRAG_CONFIG,
  evaluateBillboardYaw,
  evaluateBuffSwellPose,
  evaluateCardDrag,
  evaluateCardFlightPose,
  evaluateCardHoverPose,
  evaluateCardSpring,
  evaluateDefenderRecoilPose,
  evaluateHandFanPose,
  evaluateScryArcPose,
  evaluateStandeePose,
  resolveFlightDebugTrajectory,
  resolvePlaceSlamBeats,
  retargetCardFlight,
  stepHoverProgress,
} from '../orc-portable/motion/card-poses';
import { OrcCardTweenController } from '../orc-portable/motion/card-sequences';
import {
  computeStackSlotAnchor,
  createDefaultThreeSpellChain,
  DEFAULT_SPELL_STACK_LAYOUT,
  evaluateSpellStackFrame,
} from '../orc-portable/motion/spell-stack';
import { MAX_RIBBON_SAMPLES, writeArcSamplesInPlace } from '../orc-portable/vfx/l3-paths';
import {
  createRibbonKernelMaterial,
  DynamicRibbonBuffer,
} from '../orc-portable/vfx/l4-kernels';
import {
  applyPaletteToMaterial,
  createBoardSlotHighlightMaterial,
  createPhaseDividerMaterial,
} from '../orc-portable/vfx/primitives';
import {
  createDefaultMotionProfiles,
  createDefaultSpellSpecs,
  createDefaultVfxRecipes,
  DEFAULT_HAND_FAN_CONFIG,
  DEFAULT_HOVER_SPRING,
  resolveComposableRecipe,
  resolveEnergyPalette,
  resolveRaritySpec,
  TCG_VFX_PACK,
} from '../orc-portable/vfx/presets';
import { TargetingArcRig } from '../orc-portable/vfx/targeting-arc';
import { TcgVfxRealizer } from '../orc-portable/vfx/tcg-realizer';
import {
  applyCardTransformToRig,
  CARD_HEIGHT,
  CARD_THICKNESS,
  CARD_WIDTH,
  createCardRig,
  createCrystalGhostRig,
  createDeckStackGroup,
  createGraveyardStackGroup,
  createSharedCardResources,
  type ICardRig,
} from './card-mesh';
import {
  createCardBackTexture,
  createCardFrontTexture,
  createContactShadowTexture,
  createTabletopMatTexture,
  SANDBOX_CARD_CATALOG,
} from './card-textures';
import { TrajectoryDebugOverlay } from './trajectory-debug';

export interface IBoardSlot {
  id: string;
  index: number;
  row: EBoardRowKind;
  col: number;
  position: IVector3;
  occupiedCardId: string | null;
  highlightMesh: THREE.Mesh;
  highlightMat: THREE.ShaderMaterial;
  hitMesh: THREE.Mesh;
}

export interface IPerfTelemetry {
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  triangles: number;
  geometries: number;
  textures: number;
  baselineGeometries: number;
  baselineTextures: number;
  vfxCost: number;
  maxBudgetCost: number;
  activeVfxCount: number;
  activeMotes: number;
  maxMotes: number;
  stolenCount: number;
  runtimeAllocations: number;
  leakStatus: 'CLEAN' | 'ACTIVE' | 'LEAK';
  stressTestActive: boolean;
}

export interface IWorkbenchTelemetry {
  activeMotionKind: ECardMotionKind;
  activeMotionLabel: string;
  progress: number;
  elapsedMs: number;
  durationMs: number;
  paused: boolean;
  timescale: number;
  reducedMotion: boolean;
  energyFamily: EVfxEnergyFamily;
  rarityTier: ERarityTier;
  cardStateFlags: number;
  billboardYaw: boolean;
  crystalGhost: boolean;
  detailTier: EDetailTier;
  dragValidity: EDragValidity;
  dragMode: EDragMode;
  vfxCost: number;
  maxBudgetCost: number;
  activeVfxCount: number;
  selectedCardName: string;
  selectedPoseIsStandee: boolean;
  selectedIsFaceDown: boolean;
  turnPhase: ETurnPhase;
  scryActive: boolean;
  graveyardCount: number;
  handCount: number;
  eventCount: number;
  latestEventSummary: string;
  showTrajectoryDebug: boolean;
  trajectoryDebug: ITrajectoryDebugSpec;
  compiledSequence: ICompiledSequenceReport;
  cueMarkers: ICompiledCueMarker[];
  cueLog: ITimelineCueLogEntry[];
  cameraImpulse: ICameraImpulseState;
  perf: IPerfTelemetry;
}

interface ISubCardTrack {
  cardId: string;
  motionKind: ECardMotionKind;
  anchors: ICardFlightAnchors;
  profile: ICardMotionProfile;
  transferFlags: number;
  startPoseFlags: number;
  endPoseFlags: number;
  delayMs: number;
  durationMs: number;
  seed: number;
  hideBeforeStart?: boolean;
  hideOnComplete?: boolean;
}

interface IActiveCardPlayback {
  cardId: string;
  motionKind: ECardMotionKind;
  label: string;
  anchors: ICardFlightAnchors;
  profile: ICardMotionProfile;
  transferFlags: number;
  startPoseFlags: number;
  endPoseFlags: number;
  startGhostMix?: number;
  endGhostMix?: number;
  elapsedMs: number;
  durationMs: number;
  mainDurationMs?: number;
  seed: number;
  completed: boolean;
  slamVfxFired: boolean;
  revealSigilFired: boolean;
  cameraShakeFired: boolean;
  graveyardSettleFired?: boolean;
  hideMainOnComplete?: boolean;
  linkedVfxHandle: string | null;
  defenderCardId: string | null;
  defenderHomePos: IVector3 | null;
  defenderHomeRot: IVector3 | null;
  defenderPoseFlags: number;
  buffTargetCardId: string | null;
  buffHomePos: IVector3 | null;
  buffHomeRot: IVector3 | null;
  buffPoseFlags: number;
  extraTracks?: ISubCardTrack[];
  deckRiffleWindow?: { startMs: number; durationMs: number; vfxFired: boolean };
  /** Reuse forward TweenEngine spec via `playback.reverse()` instead of duplicating a reverse spec. */
  useReverseTween?: boolean;
  /** Marks a Counterspell cast so `spell.counter.shatter` fires at mid-flight interrupt. */
  isCounterSpell?: boolean;
  /** Simultaneous 3-Spell LIFO Chain Stack links. */
  stackLinks?: ISpellStackLinkSpec[];
  /** Resting transforms saved before lifting cards onto the floating Spell Stack. */
  stackSavedTransforms?: Map<string, ICardTransform>;
}

interface IOneShotVfxTracker {
  instance: IVfxInstance;
  effectSlug: string;
}

interface IDragSession {
  mode: EDragMode;
  cardId: string;
  originSlotIndex: number;
  startClientX: number;
  startClientY: number;
  active: boolean;
  lastWorldPos: IVector3;
  velocity: IVector3;
  hoveredSlotIndex: number;
  hoveredTargetCardId: string | null;
  targetingState: ETargetingState;
  savedHandTransform: ICardTransform | null;
  dragPitch: number;
  dragRoll: number;
  dragPitchVel: number;
  dragRollVel: number;
  lastDragMs: number;
}

const DEFAULT_CAMERA_POS = new THREE.Vector3(0, 9.6, 10.6);
const DEFAULT_CAMERA_TARGET = new THREE.Vector3(0, -0.35, 1.55);
const TABLE_Y = 0.0;
const CARD_REST_Y = TABLE_Y + CARD_THICKNESS * 0.5 + 0.022;
const DRAG_PLANE = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.05);

function detectSoftwareWebGL(): boolean {
  const probe = document.createElement('canvas');
  const gl = probe.getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param) ?? '');
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

function makeRestingTransform(
  pos: IVector3,
  poseFlags: number = ECardPoseFlags.PoseFlat,
): ICardTransform {
  return {
    position: { ...pos },
    rotation: { x: 0, y: 0, z: hasFlag(poseFlags, ECardPoseFlags.PoseFaceDown) ? Math.PI : 0 },
    scale: { x: 1, y: 1, z: 1 },
    frontVisible: !hasFlag(poseFlags, ECardPoseFlags.PoseFaceDown),
    dissolveAmount: 0,
    emissiveBoost: 0,
    sheenSweep: 0,
    ghostMix: hasFlag(poseFlags, ECardPoseFlags.CrystalGhost) ? 1 : 0,
    opacity: 1,
    hitFlash: 0,
    fractureAmount: 0,
    mulliganMark: 0,
    poseFlags,
  };
}

export class TabletopWorkbenchEngine {
  private readonly container: HTMLElement;
  private readonly onTelemetry: (t: IWorkbenchTelemetry) => void;
  private readonly isSoftwareGl: boolean;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly envRT: THREE.WebGLRenderTarget;
  private readonly vfxRealizer: TcgVfxRealizer;
  private readonly targetingArc: TargetingArcRig;
  private readonly trajectoryDebug: TrajectoryDebugOverlay;
  private readonly tweenController = new OrcCardTweenController(1337);
  public readonly eventBus = new GameEventBus(80);

  private readonly sharedCardRes: ReturnType<typeof createSharedCardResources>;
  private readonly deckStack: ReturnType<typeof createDeckStackGroup>;
  private readonly graveyardStack: ReturnType<typeof createGraveyardStackGroup>;
  private readonly crystalGhost: ReturnType<typeof createCrystalGhostRig>;
  private phaseDividerMat!: THREE.ShaderMaterial;
  private scryVignetteMat!: THREE.MeshBasicMaterial;
  private scryVignetteMesh!: THREE.Mesh;
  private keyLight: THREE.DirectionalLight | null = null;
  private readonly tableDisposables: Array<{ dispose: () => void }> = [];

  private readonly slots: IBoardSlot[] = [];
  private readonly slotHitMeshes: THREE.Mesh[] = [];
  private readonly cards = new Map<string, ICardRig>();
  private readonly cardTransforms = new Map<string, ICardTransform>();
  private readonly boardCardIds = new Set<string>();
  private readonly handCardIds: string[] = [];
  private readonly libraryCardIds: string[] = [];
  private readonly graveyardCardIds: string[] = [];
  private readonly scryCardIds: string[] = [];

  private readonly hoverSprings = new Map<string, { value: number; velocity: number }>();
  private readonly boardHoverProgress = new Map<string, number>();
  private readonly boardHoverLocalXY = new Map<string, { x: number; y: number }>();
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2(-99, -99);
  private readonly interactables: THREE.Object3D[] = [];

  private hoveredHandIndex = -1;
  private hoveredBoardCardId: string | null = null;
  private hoveredDeck = false;
  private deckHoverAmount = 0;
  private selectedCardId = 'astral-chronomancer';
  private dragValidity: EDragValidity = EDragValidity.None;
  private dragSession: IDragSession | null = null;
  private lastClickCardId: string | null = null;
  private lastClickMs = 0;

  private energyFamily: EVfxEnergyFamily = EVfxEnergyFamily.Arcane;
  private rarityTier: ERarityTier = ERarityTier.Epic;
  private cardStateFlags: number = ECardStateFlags.Ready;
  private turnPhase: ETurnPhase = ETurnPhase.Main;
  private fromTurnPhase: ETurnPhase = ETurnPhase.Main;
  private phaseTransitionProgress = 1.0;
  private billboardYaw = false;
  private crystalGhostEnabled = false;
  private detailTier: EDetailTier = EDetailTier.High;
  private reducedMotion = false;
  private paused = false;
  private timescale = 1.0;
  private showTrajectoryDebug = false;
  private lastTrajectorySpec: ITrajectoryDebugSpec = {
    active: false,
    motionKind: ECardMotionKind.None,
    p0: { x: 0, y: 0, z: 0 },
    p1: { x: 0, y: 0.6, z: 0 },
    p2: { x: 0, y: 0.6, z: 0 },
    p3: { x: 0, y: 0, z: 0 },
    progress: 0,
    easingPreset: EEasingPreset.OutQuint,
    springStiffness: 420,
    springDamping: 24,
    apexHangRatio: 0.12,
    hitStopMs: 60,
  };

  private motionProfiles: Record<number, ICardMotionProfile> = createDefaultMotionProfiles();
  private readonly spellSpecs: ISpellCastSpec[] = createDefaultSpellSpecs();
  private auraIntensity = 1.0;
  private ribbonWidth = 0.24;

  private activePlayback: IActiveCardPlayback | null = null;
  private readonly oneShotVfx = new Map<string, IOneShotVfxTracker>();
  private readonly persistentAuraHandle = 'aura_hero';
  private readonly persistentSelHandle = 'sel_hero';
  private readonly persistentPedestalHandle = 'pedestal_hero';
  private readonly persistentWardHandle = 'ward_hero';
  private readonly persistentSleepHandle = 'sleep_hero';
  private globalClockMs = 0;
  private vfxCounter = 1;

  // Additive-only camera impulse & micro tabletop trauma (never overrides OrbitControls rig)
  private readonly baseCameraFov = 42;
  private readonly appliedCamOffsetPos = new THREE.Vector3();
  private appliedCamFovOffset = 0;
  private appliedCamRollOffset = 0;
  private cameraTrauma = 0;
  private cameraShakeOffsetY = 0;
  private cameraResetActive = false;

  // Pre-allocated 3-Spell LIFO Chain Stack glowing tether ribbons (zero runtime GPU allocations)
  private readonly stackTethers: Array<{
    mesh: THREE.Mesh;
    buffer: DynamicRibbonBuffer;
    mat: ReturnType<typeof createRibbonKernelMaterial>;
  }> = [];
  private readonly stackRibbonPos = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
  private readonly stackRibbonTan = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
  private readonly stackRibbonNorm = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
  private readonly stackRibbonBin = new Float32Array((MAX_RIBBON_SAMPLES + 1) * 3);
  private readonly stackRibbonAlong = new Float32Array(MAX_RIBBON_SAMPLES + 1);

  private frameId = 0;
  private lastPerfMs = performance.now();
  private lastTelemetryEmitMs = 0;
  private smoothedFrameMs = 16.67;
  private lastDrawCalls = 0;
  private lastTriangles = 0;
  private baselineGeometries = -1;
  private baselineTextures = -1;
  private disposed = false;

  private readonly handleResizeBound: () => void;
  private readonly handlePointerMoveBound: (e: PointerEvent) => void;
  private readonly handlePointerDownBound: (e: PointerEvent) => void;
  private readonly handlePointerUpBound: (e: PointerEvent) => void;
  private readonly handleContextLostBound: (e: Event) => void;

  constructor(container: HTMLElement, onTelemetry: (t: IWorkbenchTelemetry) => void) {
    this.container = container;
    this.onTelemetry = onTelemetry;
    this.isSoftwareGl = detectSoftwareWebGL();

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0c0e1c);
    this.scene.fog = new THREE.FogExp2(0x0c0e1c, 0.028);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.envRT = pmrem.fromScene(roomEnv, 0.04);
    this.scene.environment = this.envRT.texture;
    roomEnv.dispose();
    pmrem.dispose();

    this.camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 80);
    this.camera.position.copy(DEFAULT_CAMERA_POS);
    this.camera.lookAt(DEFAULT_CAMERA_TARGET);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.copy(DEFAULT_CAMERA_TARGET);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.07;
    this.controls.minDistance = 5.5;
    this.controls.maxDistance = 16.5;
    this.controls.minPolarAngle = 0.25;
    this.controls.maxPolarAngle = Math.PI * 0.44;
    this.controls.addEventListener('start', () => {
      this.cameraResetActive = false;
    });
    this.controls.update();

    this.setupLighting();
    this.buildTabletopGeometry();

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    const backTex = createCardBackTexture(maxAniso);
    const shadowTex = createContactShadowTexture();
    this.sharedCardRes = createSharedCardResources(backTex, shadowTex);

    this.deckStack = createDeckStackGroup(
      backTex,
      new THREE.Vector3(4.55, TABLE_Y, -0.35),
      this.energyFamily,
    );
    this.scene.add(this.deckStack.group);

    this.graveyardStack = createGraveyardStackGroup(
      new THREE.Vector3(4.55, TABLE_Y, 1.85),
      EVfxEnergyFamily.Necrotic,
    );
    this.scene.add(this.graveyardStack.group);

    this.crystalGhost = createCrystalGhostRig(this.energyFamily);
    this.scene.add(this.crystalGhost.mesh);

    this.targetingArc = new TargetingArcRig(this.scene, this.energyFamily);
    this.trajectoryDebug = new TrajectoryDebugOverlay(this.scene);

    this.vfxRealizer = new TcgVfxRealizer(this.scene, createDefaultVfxRecipes());
    this.vfxRealizer.setEnergyFamily(this.energyFamily);
    this.vfxRealizer.setRarityTier(this.rarityTier);
    this.vfxRealizer.setDetailTier(this.detailTier);

    // Pre-allocate 3 glowing tether ribbons for the LIFO Spell Chain Stack (zero runtime GPU allocs)
    for (let i = 0; i < 3; i++) {
      const buffer = new DynamicRibbonBuffer(28);
      const mat = createRibbonKernelMaterial(this.energyFamily, ERibbonLateralMode.Billboard, true);
      const mesh = new THREE.Mesh(buffer.geometry, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 16;
      this.scene.add(mesh);
      this.stackTethers.push({ mesh, buffer, mat });
    }

    // Bind TcgVfxRealizer directly as CueRouter's VFX sink + subscribe for subtle tactile hooks
    this.tweenController.bindVfxSink(this.vfxRealizer, () => this.globalClockMs);
    this.tweenController.onCue((_cueId, payload) => {
      if (!this.reducedMotion) {
        if (payload.cueKind === ECardCueKind.CardSlamImpact) {
          this.cameraTrauma = Math.min(
            1,
            this.cameraTrauma + resolveRaritySpec(payload.rarityTier).cameraTrauma * 0.45,
          );
        } else if (
          payload.cueKind === ECardCueKind.CardAttackHitstop ||
          payload.cueKind === ECardCueKind.CardShatter ||
          payload.cueKind === ECardCueKind.SpellCounterShatter
        ) {
          this.cameraTrauma = Math.min(1, this.cameraTrauma + 0.28);
        }
      }
      if (payload.cueKind === ECardCueKind.CardGraveyardLand && this.activePlayback) {
        this.activePlayback.graveyardSettleFired = true;
      }
    });

    this.initCardsAndBoard(maxAniso);
    this.spawnPersistentHeroVfx();

    this.prewarmGpuBaseline();

    this.handleResizeBound = this.handleResize.bind(this);
    this.handlePointerMoveBound = this.handlePointerMove.bind(this);
    this.handlePointerDownBound = this.handlePointerDown.bind(this);
    this.handlePointerUpBound = this.handlePointerUp.bind(this);
    this.handleContextLostBound = (e: Event) => {
      e.preventDefault();
    };
    window.addEventListener('resize', this.handleResizeBound);
    this.renderer.domElement.addEventListener('pointermove', this.handlePointerMoveBound);
    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDownBound);
    window.addEventListener('pointerup', this.handlePointerUpBound);
    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLostBound);

    this.emitEvent(
      EGameEventKind.BoardReset,
      this.selectedCardId,
      'Workbench ready — drag Hand cards to Board or Board cards to Target',
    );
    this.emitTelemetry(true);
    this.startLoop();
  }

  // -------------------------------------------------------------------------
  // Event Bus Helpers
  // -------------------------------------------------------------------------

  private emitEvent(
    kind: EGameEventKind,
    cardId: string,
    detail: string,
    slotIndex = -1,
    targetCardId = '',
  ): void {
    const slot = slotIndex >= 0 && slotIndex < this.slots.length ? this.slots[slotIndex] : null;
    this.eventBus.emit(
      createEmptyEventPayload(
        kind,
        EGameEventKind[kind] ?? 'Event',
        detail,
        this.energyFamily,
        this.globalClockMs,
        {
          cardId,
          targetCardId,
          slotId: slot ? slot.id : '',
          row: slot ? slot.row : EBoardRowKind.Allies,
          position: slot ? slot.position : { x: 0, y: 0, z: 0 },
        },
      ),
    );
  }

  public getEventHistory(): readonly IGameEvent[] {
    return this.eventBus.getHistory();
  }

  public clearEvents(): void {
    this.eventBus.clear();
    this.emitTelemetry(true);
  }

  // -------------------------------------------------------------------------
  // GPU Pool Pre-Warm & Memory Baseline Capture (Zero Mid-Match Upload Hitch)
  // -------------------------------------------------------------------------

  private prewarmGpuBaseline(): void {
    const savedVisibility: Array<{
      obj: THREE.Object3D;
      visible: boolean;
      frustumCulled: boolean;
      sx: number;
      sy: number;
      sz: number;
    }> = [];
    const savedDrawRanges: Array<{
      geo: THREE.BufferGeometry;
      start: number;
      count: number;
    }> = [];

    this.scene.traverse((obj) => {
      if (!obj.visible) {
        savedVisibility.push({
          obj,
          visible: obj.visible,
          frustumCulled: obj.frustumCulled,
          sx: obj.scale.x,
          sy: obj.scale.y,
          sz: obj.scale.z,
        });
        obj.visible = true;
        obj.frustumCulled = false;
        obj.scale.setScalar(0.0001);
      } else if (obj instanceof THREE.Mesh && obj.frustumCulled) {
        savedVisibility.push({
          obj,
          visible: obj.visible,
          frustumCulled: obj.frustumCulled,
          sx: obj.scale.x,
          sy: obj.scale.y,
          sz: obj.scale.z,
        });
        obj.frustumCulled = false;
      }

      if (obj instanceof THREE.Mesh) {
        const geo = obj.geometry;
        if (geo && geo.drawRange.count === 0) {
          savedDrawRanges.push({
            geo,
            start: geo.drawRange.start,
            count: geo.drawRange.count,
          });
          geo.setDrawRange(0, 6);
        }
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (let m = 0; m < mats.length; m++) {
          const mat = mats[m] as THREE.ShaderMaterial & { map?: THREE.Texture | null };
          if (mat.map) this.renderer.initTexture(mat.map);
          if (mat.uniforms?.uFrontTex?.value) {
            this.renderer.initTexture(mat.uniforms.uFrontTex.value as THREE.Texture);
          }
          if (mat.uniforms?.uBackTex?.value) {
            this.renderer.initTexture(mat.uniforms.uBackTex.value as THREE.Texture);
          }
        }
      }
    });

    this.vfxRealizer.flushMotes();
    this.renderer.render(this.scene, this.camera);

    for (let i = 0; i < savedDrawRanges.length; i++) {
      const dr = savedDrawRanges[i];
      dr.geo.setDrawRange(dr.start, dr.count);
    }
    for (let i = 0; i < savedVisibility.length; i++) {
      const sv = savedVisibility[i];
      sv.obj.visible = sv.visible;
      sv.obj.frustumCulled = sv.frustumCulled;
      sv.obj.scale.set(sv.sx, sv.sy, sv.sz);
    }

    this.renderer.render(this.scene, this.camera);
    this.baselineGeometries = this.renderer.info.memory.geometries;
    this.baselineTextures = this.renderer.info.memory.textures;
    this.lastDrawCalls = this.renderer.info.render.calls;
    this.lastTriangles = this.renderer.info.render.triangles;
  }

  // -------------------------------------------------------------------------
  // Scene Construction (Tabletop, 3 Rows, Interactive Highlight Shaders)
  // -------------------------------------------------------------------------

  private setupLighting(): void {
    const hemi = new THREE.HemisphereLight(0x8fa6ff, 0x161428, 0.95);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff1d6, 2.05);
    key.position.set(5.5, 11.5, 6.2);
    if (!this.isSoftwareGl) {
      key.castShadow = true;
      key.shadow.mapSize.set(1024, 1024);
      key.shadow.camera.near = 2;
      key.shadow.camera.far = 26;
      const d = 8.5;
      key.shadow.camera.left = -d;
      key.shadow.camera.right = d;
      key.shadow.camera.top = d;
      key.shadow.camera.bottom = -d;
      key.shadow.bias = -0.0005;
      key.shadow.normalBias = 0.02;
    }
    this.keyLight = key;
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x8b6eff, 1.05);
    rim.position.set(-6.0, 5.5, -7.5);
    this.scene.add(rim);
  }

  private buildTabletopGeometry(): void {
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    const matTex = createTabletopMatTexture(maxAniso);

    const floorGeo = new THREE.PlaneGeometry(46, 46);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      color: 0x060711,
      roughness: 0.96,
      metalness: 0.02,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.position.y = -0.26;
    floor.receiveShadow = true;
    this.scene.add(floor);
    this.tableDisposables.push(floorGeo, floorMat);

    const slabW = 12.2;
    const slabD = 8.1;
    const slabGeo = new THREE.BoxGeometry(slabW, 0.24, slabD);
    const slabSideMat = new THREE.MeshStandardMaterial({
      color: 0x121528,
      roughness: 0.68,
      metalness: 0.22,
    });
    const slabTopMat = new THREE.MeshStandardMaterial({
      map: matTex,
      color: 0xffffff,
      roughness: 0.78,
      metalness: 0.1,
    });
    const slab = new THREE.Mesh(slabGeo, [
      slabSideMat,
      slabSideMat,
      slabTopMat,
      slabSideMat,
      slabSideMat,
      slabSideMat,
    ]);
    slab.position.set(0, -0.12, -0.35);
    slab.receiveShadow = true;
    this.scene.add(slab);
    this.tableDisposables.push(slabGeo, slabSideMat, slabTopMat, matTex);

    const railMat = new THREE.MeshStandardMaterial({
      color: 0x191d36,
      roughness: 0.55,
      metalness: 0.35,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xdcb14d,
      roughness: 0.28,
      metalness: 0.84,
    });
    const railHGeo = new THREE.BoxGeometry(slabW + 0.44, 0.32, 0.22);
    const railVGeo = new THREE.BoxGeometry(0.22, 0.32, slabD + 0.44);
    const inlayHGeo = new THREE.BoxGeometry(slabW + 0.16, 0.03, 0.045);
    const inlayVGeo = new THREE.BoxGeometry(0.045, 0.03, slabD + 0.16);

    for (const sz of [-1, 1]) {
      const r = new THREE.Mesh(railHGeo, railMat);
      r.position.set(0, -0.08, -0.35 + sz * (slabD * 0.5 + 0.11));
      this.scene.add(r);
      const inlay = new THREE.Mesh(inlayHGeo, brassMat);
      inlay.position.set(0, 0.085, -0.35 + sz * (slabD * 0.5 + 0.11));
      this.scene.add(inlay);
    }
    for (const sx of [-1, 1]) {
      const r = new THREE.Mesh(railVGeo, railMat);
      r.position.set(sx * (slabW * 0.5 + 0.11), -0.08, -0.35);
      this.scene.add(r);
      const inlay = new THREE.Mesh(inlayVGeo, brassMat);
      inlay.position.set(sx * (slabW * 0.5 + 0.11), 0.085, -0.35);
      this.scene.add(inlay);
    }
    this.tableDisposables.push(railMat, brassMat, railHGeo, railVGeo, inlayHGeo, inlayVGeo);

    const rowZ: Record<EBoardRowKind, number> = {
      [EBoardRowKind.Attack]: -2.42,
      [EBoardRowKind.Allies]: -0.46,
      [EBoardRowKind.Totems]: 1.5,
    };
    const colXs = [-3.15, -1.35, 0.45, 2.25];

    const slotPlateGeo = new THREE.PlaneGeometry(CARD_WIDTH + 0.16, CARD_HEIGHT + 0.16);
    slotPlateGeo.rotateX(-Math.PI / 2);
    const slotHighlightGeo = new THREE.PlaneGeometry(CARD_WIDTH + 0.28, CARD_HEIGHT + 0.28);
    slotHighlightGeo.rotateX(-Math.PI / 2);
    const slotHitGeo = new THREE.PlaneGeometry(CARD_WIDTH + 0.34, CARD_HEIGHT + 0.34);
    slotHitGeo.rotateX(-Math.PI / 2);
    const slotPlateMat = new THREE.MeshStandardMaterial({
      color: 0x161a34,
      roughness: 0.72,
      metalness: 0.18,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    });
    const slotHitMat = new THREE.MeshBasicMaterial({ visible: false });
    this.tableDisposables.push(slotPlateGeo, slotHighlightGeo, slotHitGeo, slotPlateMat, slotHitMat);

    const rowOrder = [EBoardRowKind.Attack, EBoardRowKind.Allies, EBoardRowKind.Totems];
    let slotIdx = 0;
    for (const row of rowOrder) {
      for (let col = 0; col < colXs.length; col++) {
        const pos: IVector3 = { x: colXs[col], y: TABLE_Y, z: rowZ[row] };
        const slotId = `slot_${row}_${col}`;

        const plate = new THREE.Mesh(slotPlateGeo, slotPlateMat);
        plate.position.set(pos.x, TABLE_Y + 0.008, pos.z);
        plate.receiveShadow = true;
        this.scene.add(plate);

        const highlightMat = createBoardSlotHighlightMaterial(this.energyFamily);
        const highlightMesh = new THREE.Mesh(slotHighlightGeo, highlightMat);
        highlightMesh.position.set(pos.x, TABLE_Y + 0.017, pos.z);
        highlightMesh.renderOrder = 10;
        this.scene.add(highlightMesh);
        this.tableDisposables.push(highlightMat);

        const hitMesh = new THREE.Mesh(slotHitGeo, slotHitMat);
        hitMesh.position.set(pos.x, TABLE_Y + 0.02, pos.z);
        hitMesh.userData.slotIndex = slotIdx;
        this.scene.add(hitMesh);
        this.slotHitMeshes.push(hitMesh);

        this.slots.push({
          id: slotId,
          index: slotIdx,
          row,
          col,
          position: pos,
          occupiedCardId: null,
          highlightMesh,
          highlightMat,
          hitMesh,
        });
        slotIdx++;
      }
    }

    // Wave 4: Subtle non-raycasted 3D Phase Divider Rune Strip (between Attack & Allies rows)
    const dividerGeo = new THREE.PlaneGeometry(8.2, 0.38);
    dividerGeo.rotateX(-Math.PI / 2);
    this.phaseDividerMat = createPhaseDividerMaterial();
    const dividerMesh = new THREE.Mesh(dividerGeo, this.phaseDividerMat);
    dividerMesh.position.set(-0.45, TABLE_Y + 0.019, -1.44);
    dividerMesh.renderOrder = 11;
    this.scene.add(dividerMesh);
    this.tableDisposables.push(dividerGeo, this.phaseDividerMat);

    // Wave 4: Soft non-raycasted background dimmer plane activated during Scry / Peek inspection
    const vigGeo = new THREE.PlaneGeometry(24, 18);
    vigGeo.rotateX(-Math.PI / 2);
    this.scryVignetteMat = new THREE.MeshBasicMaterial({
      color: 0x050612,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.scryVignetteMesh = new THREE.Mesh(vigGeo, this.scryVignetteMat);
    this.scryVignetteMesh.position.set(0, 1.85, 0.5);
    this.scryVignetteMesh.renderOrder = 19;
    this.scryVignetteMesh.visible = false;
    this.scene.add(this.scryVignetteMesh);
    this.tableDisposables.push(vigGeo, this.scryVignetteMat);
  }

  private initCardsAndBoard(maxAniso: number): void {
    for (const spec of SANDBOX_CARD_CATALOG) {
      const frontTex = createCardFrontTexture(spec, maxAniso);
      const rig = createCardRig(spec, frontTex, this.sharedCardRes, this.energyFamily);
      this.cards.set(spec.id, rig);
      this.scene.add(rig.root);
      this.scene.add(rig.shadowMesh);
      this.interactables.push(rig.coreMesh, rig.frontMesh, rig.backMesh);
      this.hoverSprings.set(spec.id, { value: 0, velocity: 0 });
      this.boardHoverProgress.set(spec.id, 0);
      this.boardHoverLocalXY.set(spec.id, { x: 0, y: 0 });
    }

    this.resetBoardLayout();
  }

  private makeHiddenLibraryTransform(): ICardTransform {
    const tf = makeRestingTransform(
      {
        x: this.deckStack.group.position.x,
        y: this.deckStack.topY,
        z: this.deckStack.group.position.z,
      },
      ECardPoseFlags.PoseFaceDown,
    );
    tf.opacity = 0;
    return tf;
  }

  private syncGraveyardPileVisuals(): void {
    this.graveyardStack.setPileCount(this.graveyardCardIds.length, this.globalClockMs * 0.001, 0);
    for (let i = 0; i < this.graveyardCardIds.length; i++) {
      const id = this.graveyardCardIds[i];
      const isActiveCard =
        this.activePlayback &&
        !this.activePlayback.completed &&
        (this.activePlayback.cardId === id ||
          this.activePlayback.extraTracks?.some((t) => t.cardId === id));
      if (isActiveCard) continue;
      const isTop = i === this.graveyardCardIds.length - 1;
      const tf = makeRestingTransform(
        {
          x: this.graveyardStack.position.x,
          y: this.graveyardStack.getLandingY(this.graveyardCardIds.length),
          z: this.graveyardStack.position.z,
        },
        ECardPoseFlags.PoseFlat,
      );
      tf.scale = { x: 0.88, y: 0.88, z: 0.88 };
      tf.opacity = isTop ? 1 : 0;
      this.cardTransforms.set(id, tf);
      this.applyRigVisuals(id, tf);
    }
  }

  private clearActiveScryToDeck(): void {
    if (this.scryCardIds.length === 0) return;
    while (this.scryCardIds.length > 0) {
      const id = this.scryCardIds.pop()!;
      this.libraryCardIds.unshift(id);
      const tf = this.makeHiddenLibraryTransform();
      this.cardTransforms.set(id, tf);
      this.applyRigVisuals(id, tf);
    }
  }

  public resetBoardLayout(): void {
    this.finalizeActivePlayback();
    for (const handle of Array.from(this.oneShotVfx.keys())) {
      this.vfxRealizer.despawn(handle, 0);
      this.oneShotVfx.delete(handle);
    }
    this.dragSession = null;
    this.controls.enabled = true;
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;
    this.crystalGhostEnabled = false;
    this.targetingArc.hide();
    this.deckStack.setRiffleProgress(0, this.reducedMotion);
    this.boardCardIds.clear();
    this.handCardIds.length = 0;
    this.libraryCardIds.length = 0;
    this.graveyardCardIds.length = 0;
    this.scryCardIds.length = 0;
    this.scryVignetteMat.opacity = 0;
    this.scryVignetteMesh.visible = false;
    this.graveyardStack.setPileCount(0, this.globalClockMs * 0.001, 0);

    for (const s of this.slots) {
      s.occupiedCardId = null;
      s.highlightMat.uniforms.uState.value = ESlotHighlightState.Idle;
      s.highlightMat.uniforms.uHoverPulse.value = 0;
    }

    const placements: Array<{ cardId: string; slotIndex: number; poseFlags: number }> = [
      { cardId: 'solaris-vanguard', slotIndex: 2, poseFlags: ECardPoseFlags.PoseFlat },
      { cardId: 'astral-chronomancer', slotIndex: 5, poseFlags: ECardPoseFlags.PoseFlat },
      { cardId: 'obsidian-obelisk', slotIndex: 10, poseFlags: ECardPoseFlags.PoseFlat },
    ];

    for (const p of placements) {
      const slot = this.slots[p.slotIndex];
      slot.occupiedCardId = p.cardId;
      this.boardCardIds.add(p.cardId);
      const tf = makeRestingTransform(
        { x: slot.position.x, y: CARD_REST_Y, z: slot.position.z },
        p.poseFlags,
      );
      this.cardTransforms.set(p.cardId, tf);
      this.applyRigVisuals(p.cardId, tf);
    }

    this.handCardIds.push('ember-wyrmling', 'verdant-oracle', 'storm-archon');
    for (const spec of SANDBOX_CARD_CATALOG) {
      if (!this.boardCardIds.has(spec.id) && !this.handCardIds.includes(spec.id)) {
        this.libraryCardIds.push(spec.id);
        const hiddenTf = this.makeHiddenLibraryTransform();
        this.cardTransforms.set(spec.id, hiddenTf);
        this.applyRigVisuals(spec.id, hiddenTf);
      }
    }

    this.selectedCardId = 'astral-chronomancer';
    this.syncHandFanImmediate();
    this.syncPersistentHeroVfx();
    this.emitTelemetry(true);
  }

  private getHandAnchor(): IVector3 {
    return { x: -0.35, y: 1.05, z: 3.45 };
  }

  private applyRigVisuals(cardId: string, tf: ICardTransform): void {
    const rig = this.cards.get(cardId);
    if (!rig) return;
    const isHero = cardId === this.selectedCardId;
    applyCardTransformToRig(rig, tf, TABLE_Y, this.energyFamily, {
      timeSec: this.globalClockMs * 0.001,
      rarityTier: isHero ? this.rarityTier : ERarityTier.Rare,
      stateFlags: isHero ? this.cardStateFlags : ECardStateFlags.None,
    });
  }

  private isCardDrivenByPlayback(cardId: string): boolean {
    const pb = this.activePlayback;
    if (!pb || pb.completed) return false;
    if (pb.cardId === cardId || pb.defenderCardId === cardId || pb.buffTargetCardId === cardId) {
      return true;
    }
    if (pb.extraTracks) {
      for (const t of pb.extraTracks) {
        if (t.cardId === cardId) return true;
      }
    }
    if (pb.stackLinks) {
      for (const link of pb.stackLinks) {
        if (link.cardId === cardId) return true;
      }
    }
    return false;
  }

  private syncHandFanImmediate(): void {
    const anchor = this.getHandAnchor();
    for (let i = 0; i < this.handCardIds.length; i++) {
      const cardId = this.handCardIds[i];
      if (
        this.activePlayback &&
        (this.activePlayback.cardId === cardId ||
          this.activePlayback.extraTracks?.some((t) => t.cardId === cardId) ||
          this.activePlayback.stackLinks?.some((l) => l.cardId === cardId))
      ) {
        continue;
      }
      if (this.dragSession && this.dragSession.active && this.dragSession.cardId === cardId) {
        continue;
      }
      const spring = this.hoverSprings.get(cardId);
      const hoverVal = spring ? spring.value : 0;
      const tf = evaluateHandFanPose(
        i,
        this.handCardIds.length,
        this.hoveredHandIndex,
        hoverVal,
        anchor,
        DEFAULT_HAND_FAN_CONFIG,
      );
      this.cardTransforms.set(cardId, tf);
      this.applyRigVisuals(cardId, tf);
    }
  }

  private spawnPersistentHeroVfx(): void {
    const heroTf = this.cardTransforms.get(this.selectedCardId);
    const pos = heroTf ? heroTf.position : { x: -1.35, y: TABLE_Y, z: -0.46 };

    const makeInst = (handle: string, slug: string, opacity: number): IVfxInstance => ({
      handle,
      slug,
      pack: TCG_VFX_PACK,
      style: { scale: 1.0, tint: { r: 1, g: 1, b: 1, a: 1 }, speed: 1.0, opacity },
      startedAt: 0,
      elapsedMs: 0,
      durationMs: 0,
      position: { x: pos.x, y: TABLE_Y, z: pos.z },
      progress: 1,
    });

    this.vfxRealizer.spawn(makeInst(this.persistentAuraHandle, 'tcg.card.aura', 0.95), 'tcg.card.aura');
    this.vfxRealizer.spawn(makeInst(this.persistentSelHandle, 'tcg.card.selection', 0.92), 'tcg.card.selection');
    this.vfxRealizer.spawn(makeInst(this.persistentPedestalHandle, 'tcg.standee.pedestal', 0), 'tcg.standee.pedestal');
    this.vfxRealizer.spawn(makeInst(this.persistentWardHandle, 'tcg.state.ward', 0), 'tcg.state.ward');
    this.vfxRealizer.spawn(makeInst(this.persistentSleepHandle, 'tcg.state.sleep', 0), 'tcg.state.sleep');
  }

  private syncPersistentHeroVfx(): void {
    const heroTf = this.cardTransforms.get(this.selectedCardId);
    if (!heroTf) return;
    const isDissolved = heroTf.dissolveAmount > 0.6;
    const isOnBoard = this.boardCardIds.has(this.selectedCardId);
    const baseOpacity = isOnBoard && !isDissolved ? 0.95 : 0.0;
    const pos = { x: heroTf.position.x, y: TABLE_Y, z: heroTf.position.z };

    const isStandee = hasFlag(heroTf.poseFlags, ECardPoseFlags.PoseStandee);
    const isWarded = hasFlag(this.cardStateFlags, ECardStateFlags.Warded);
    const isAsleep = hasFlag(this.cardStateFlags, ECardStateFlags.SummoningSickness);

    const updateOne = (handle: string, slug: string, opacity: number) => {
      this.vfxRealizer.update({
        handle,
        slug,
        pack: TCG_VFX_PACK,
        style: { scale: 1.0, tint: { r: 1, g: 1, b: 1, a: 1 }, speed: 1.0, opacity },
        startedAt: 0,
        elapsedMs: this.globalClockMs,
        durationMs: 0,
        position: pos,
        progress: 1,
      });
    };

    updateOne(this.persistentAuraHandle, 'tcg.card.aura', baseOpacity);
    updateOne(this.persistentSelHandle, 'tcg.card.selection', baseOpacity * 0.92);
    updateOne(this.persistentPedestalHandle, 'tcg.standee.pedestal', isStandee ? baseOpacity : 0);
    updateOne(this.persistentWardHandle, 'tcg.state.ward', isWarded ? baseOpacity : 0);
    updateOne(this.persistentSleepHandle, 'tcg.state.sleep', isAsleep ? baseOpacity : 0);
  }

  private finalizeActivePlayback(preserveVfxHandle?: string | null): void {
    const prev = this.activePlayback;
    if (!prev) return;
    if (prev.stackLinks && prev.stackSavedTransforms) {
      // Restore floating stack cards back to their resting board/hand transforms cleanly
      for (const [id, savedTf] of prev.stackSavedTransforms.entries()) {
        this.cardTransforms.set(id, savedTf);
        this.applyRigVisuals(id, savedTf);
      }
      for (let i = 0; i < this.stackTethers.length; i++) {
        this.stackTethers[i].mesh.visible = false;
      }
    } else if (!prev.completed) {
      // ORC Event Law: interrupted animations MUST land at exact target transform
      prev.slamVfxFired = true;
      prev.revealSigilFired = true;
      prev.cameraShakeFired = true;
      prev.graveyardSettleFired = true;
      if (prev.deckRiffleWindow) prev.deckRiffleWindow.vfxFired = true;
      prev.elapsedMs = prev.durationMs;
      this.evaluateActivePlayback();
    }
    this.deckStack.setRiffleProgress(0, this.reducedMotion);
    // Cleanly despawn any previous one-shot & cue-driven VFX on interruption so cost() stays bounded
    this.vfxRealizer.clearCueOneShots();
    for (const handle of Array.from(this.oneShotVfx.keys())) {
      if (preserveVfxHandle && handle === preserveVfxHandle) continue;
      this.vfxRealizer.despawn(handle, 0);
      this.oneShotVfx.delete(handle);
    }
    this.activePlayback = null;
    this.syncGraveyardPileVisuals();
  }

  private ensureSelectedOnBoard(): { cardId: string; slot: IBoardSlot } {
    this.finalizeActivePlayback();
    let cardId = this.selectedCardId;
    let slot = this.slots.find((s) => s.occupiedCardId === cardId);
    if (!slot) {
      slot = this.slots.find((s) => s.occupiedCardId !== null);
      if (slot && slot.occupiedCardId) {
        cardId = slot.occupiedCardId;
        this.selectedCardId = cardId;
      } else {
        this.resetBoardLayout();
        cardId = this.selectedCardId;
        slot = this.slots.find((s) => s.occupiedCardId === cardId)!;
      }
    }
    const tf = this.cardTransforms.get(cardId);
    if (tf && tf.dissolveAmount > 0.1) {
      tf.dissolveAmount = 0;
      this.applyRigVisuals(cardId, tf);
    }
    return { cardId, slot };
  }

  private findTargetSlotForCard(sourceCardId: string): IBoardSlot {
    return (
      this.slots.find((s) => s.occupiedCardId !== null && s.occupiedCardId !== sourceCardId) ??
      this.slots[2]
    );
  }

  // -------------------------------------------------------------------------
  // Wave 1, Wave 2, AAA Rarity/States & Wave 3 Triggers (All 100% Seekable)
  // -------------------------------------------------------------------------

  public triggerDraw(): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;

    let cardId = this.handCardIds[this.handCardIds.length - 1];
    if (!cardId) {
      this.resetBoardLayout();
      cardId = this.handCardIds[this.handCardIds.length - 1];
    }

    const handIdx = this.handCardIds.indexOf(cardId);
    const endHandPose = evaluateHandFanPose(
      handIdx,
      this.handCardIds.length,
      -1,
      0,
      this.getHandAnchor(),
      DEFAULT_HAND_FAN_CONFIG,
    );

    const profile = { ...this.motionProfiles[ECardMotionKind.DrawReveal] };
    const deckOrigin: IVector3 = {
      x: this.deckStack.group.position.x,
      y: this.deckStack.topY,
      z: this.deckStack.group.position.z,
    };

    const anchors: ICardFlightAnchors = {
      startPos: deckOrigin,
      startRot: { x: 0, y: 0, z: Math.PI },
      startScale: { x: 1, y: 1, z: 1 },
      inspectPos: { x: 0.15, y: 2.55, z: 1.65 },
      inspectRot: { x: 0.62, y: 0, z: 0 },
      inspectScale: { x: 1.45, y: 1.45, z: 1.45 },
      endPos: endHandPose.position,
      endRot: endHandPose.rotation,
      endScale: endHandPose.scale,
    };

    const sparkHandle = `draw_spark_${this.vfxCounter++}`;
    this.spawnOneShotVfx(sparkHandle, 'tcg.draw.spark', deckOrigin, 650);
    const cardName = this.cards.get(cardId)?.spec.name ?? cardId;
    this.emitEvent(EGameEventKind.CardDrawn, cardId, `Drew ${cardName} from Deck`);

    this.startPlayback({
      cardId,
      motionKind: ECardMotionKind.DrawReveal,
      label: 'Draw Reveal Arc',
      anchors,
      profile,
      transferFlags: EBoardCardTransferFlags.ToHand,
      startPoseFlags: ECardPoseFlags.PoseFaceDown,
      endPoseFlags: ECardPoseFlags.PoseBillboard,
      elapsedMs: 0,
      durationMs: profile.durationMs,
      seed: 101 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      linkedVfxHandle: sparkHandle,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
    });
  }

  public triggerDragGhost(validity: EDragValidity): void {
    this.dragValidity = validity;
    const targetSlot =
      validity === EDragValidity.Valid
        ? this.slots.find((s) => s.occupiedCardId === null) ?? this.slots[1]
        : this.slots.find((s) => s.occupiedCardId !== null) ?? this.slots[5];

    this.crystalGhost.setValidity(validity);
    this.crystalGhost.setEnergyFamily(this.energyFamily);
    this.crystalGhost.mesh.position.set(targetSlot.position.x, TABLE_Y + 0.18, targetSlot.position.z);
    this.crystalGhost.mesh.visible = true;
    this.emitEvent(
      EGameEventKind.SlotHovered,
      this.selectedCardId,
      validity === EDragValidity.Valid
        ? `Valid slot ghost preview at ${targetSlot.id}`
        : `Invalid slot ghost preview at ${targetSlot.id}`,
      targetSlot.index,
    );
    this.emitTelemetry(true);
  }

  public triggerPlaceSlam(explicitCardId?: string, explicitSlot?: IBoardSlot): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;

    let cardId = explicitCardId ?? this.handCardIds[0];
    let targetSlot = explicitSlot ?? this.slots.find((s) => s.occupiedCardId === null);

    if (!cardId || !targetSlot) {
      this.resetBoardLayout();
      cardId = this.handCardIds[0];
      targetSlot = this.slots.find((s) => s.occupiedCardId === null) ?? this.slots[1];
    }

    const startTf =
      this.cardTransforms.get(cardId) ??
      makeRestingTransform(this.getHandAnchor(), ECardPoseFlags.PoseBillboard);

    // ORC Event Law: mutate zone membership IMMEDIATELY
    const handIdx = this.handCardIds.indexOf(cardId);
    if (handIdx >= 0) this.handCardIds.splice(handIdx, 1);
    for (const s of this.slots) {
      if (s.occupiedCardId === cardId) s.occupiedCardId = null;
    }
    targetSlot.occupiedCardId = cardId;
    this.boardCardIds.add(cardId);
    this.selectedCardId = cardId;

    const profile = { ...this.motionProfiles[ECardMotionKind.PlaceSlam] };
    const slamBeats = resolvePlaceSlamBeats(profile, this.rarityTier);
    const endPos: IVector3 = { x: targetSlot.position.x, y: CARD_REST_Y, z: targetSlot.position.z };

    let anchors: ICardFlightAnchors = {
      startPos: { ...startTf.position },
      startRot: { ...startTf.rotation },
      startScale: { ...startTf.scale },
      inspectPos: endPos,
      inspectRot: { x: 0, y: 0, z: 0 },
      inspectScale: { x: 1, y: 1, z: 1 },
      endPos,
      endRot: { x: 0, y: 0, z: 0 },
      endScale: { x: 1, y: 1, z: 1 },
    };

    // Interruptible C1 mid-flight handoff if this card is already in flight
    if (this.activePlayback && !this.activePlayback.completed && this.activePlayback.cardId === cardId) {
      const prevVel: IVector3 = {
        x: (this.activePlayback.anchors.endPos.x - this.activePlayback.anchors.startPos.x) * 1.6,
        y: 0.6,
        z: (this.activePlayback.anchors.endPos.z - this.activePlayback.anchors.startPos.z) * 1.6,
      };
      anchors = retargetCardFlight(startTf, anchors, prevVel).anchors;
    }

    const cardName = this.cards.get(cardId)?.spec.name ?? cardId;
    const raritySpec = resolveRaritySpec(this.rarityTier);
    this.emitEvent(
      EGameEventKind.CardPlaced,
      cardId,
      `Summoned ${cardName} (${raritySpec.name}) onto ${targetSlot.id}`,
      targetSlot.index,
    );

    this.startPlayback({
      cardId,
      motionKind: ECardMotionKind.PlaceSlam,
      label: `Place Slam (${raritySpec.name})`,
      anchors,
      profile,
      transferFlags: EBoardCardTransferFlags.ToBoard,
      startPoseFlags: ECardPoseFlags.PoseBillboard,
      endPoseFlags: ECardPoseFlags.PoseFlat,
      elapsedMs: 0,
      durationMs: slamBeats.effectiveDurationMs,
      seed: 202 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      linkedVfxHandle: null,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
    });
  }

  public triggerFlipReveal(forceToFaceDown?: boolean): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;

    const { cardId, slot } = this.ensureSelectedOnBoard();
    const curTf = this.cardTransforms.get(cardId)!;
    const currentlyFaceDown = hasFlag(curTf.poseFlags, ECardPoseFlags.PoseFaceDown);
    const targetFaceDown = forceToFaceDown !== undefined ? forceToFaceDown : !currentlyFaceDown;
    const startFaceDown =
      forceToFaceDown !== undefined ? !forceToFaceDown : currentlyFaceDown;

    const profile = { ...this.motionProfiles[ECardMotionKind.FlipReveal] };
    const restPos: IVector3 = { x: slot.position.x, y: CARD_REST_Y, z: slot.position.z };

    const anchors: ICardFlightAnchors = {
      startPos: restPos,
      startRot: { x: 0, y: 0, z: startFaceDown ? Math.PI : 0 },
      startScale: { x: 1, y: 1, z: 1 },
      inspectPos: restPos,
      inspectRot: { x: 0, y: 0, z: 0 },
      inspectScale: { x: 1, y: 1, z: 1 },
      endPos: restPos,
      endRot: { x: 0, y: 0, z: targetFaceDown ? Math.PI : 0 },
      endScale: { x: 1, y: 1, z: 1 },
    };

    const cardName = this.cards.get(cardId)?.spec.name ?? cardId;
    this.emitEvent(
      EGameEventKind.CardFlipped,
      cardId,
      targetFaceDown ? `Hid ${cardName} Face-Down` : `Revealed ${cardName} Face-Up (90° gate)`,
      slot.index,
    );

    this.startPlayback({
      cardId,
      motionKind: ECardMotionKind.FlipReveal,
      label: targetFaceDown ? 'Flip Face-Down (Hide)' : 'Flip Reveal (Face-Up)',
      anchors,
      profile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags:
        (startFaceDown ? ECardPoseFlags.PoseFaceDown : ECardPoseFlags.PoseFlat) |
        (this.crystalGhostEnabled ? ECardPoseFlags.CrystalGhost : 0),
      endPoseFlags:
        (targetFaceDown ? ECardPoseFlags.PoseFaceDown : ECardPoseFlags.PoseFlat) |
        (this.crystalGhostEnabled ? ECardPoseFlags.CrystalGhost : 0),
      elapsedMs: 0,
      durationMs: profile.durationMs,
      seed: 303 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      linkedVfxHandle: null,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
      useReverseTween: targetFaceDown,
    });
  }

  public triggerStandeeToggle(forceToStandee?: boolean): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;

    const { cardId, slot } = this.ensureSelectedOnBoard();
    const curTf = this.cardTransforms.get(cardId)!;
    const isStandee = hasFlag(curTf.poseFlags, ECardPoseFlags.PoseStandee);
    const toStandee = forceToStandee !== undefined ? forceToStandee : !isStandee;
    const endEval = evaluateStandeePose(1, toStandee, true, CARD_HEIGHT, this.billboardYaw);

    const profile = { ...this.motionProfiles[ECardMotionKind.StandeeTransition] };
    const flatPos: IVector3 = { x: slot.position.x, y: CARD_REST_Y, z: slot.position.z };
    const endPos: IVector3 = {
      x: slot.position.x,
      y: CARD_REST_Y + endEval.offsetY,
      z: slot.position.z + endEval.offsetZ,
    };

    const billboardYawRad =
      toStandee && this.billboardYaw
        ? evaluateBillboardYaw(endPos, {
            x: this.camera.position.x,
            y: this.camera.position.y,
            z: this.camera.position.z,
          })
        : 0;

    const anchors: ICardFlightAnchors = {
      startPos: flatPos,
      startRot: { x: isStandee ? Math.PI * 0.5 : 0, y: 0, z: 0 },
      startScale: { x: 1, y: 1, z: 1 },
      inspectPos: endPos,
      inspectRot: { x: endEval.rotationX, y: billboardYawRad, z: 0 },
      inspectScale: { x: 1, y: 1, z: 1 },
      endPos,
      endRot: { x: endEval.rotationX, y: billboardYawRad, z: 0 },
      endScale: { x: 1, y: 1, z: 1 },
    };

    const ghostFlag = this.crystalGhostEnabled ? ECardPoseFlags.CrystalGhost : 0;
    const cardName = this.cards.get(cardId)?.spec.name ?? cardId;
    this.emitEvent(
      EGameEventKind.PoseChanged,
      cardId,
      toStandee
        ? `Raised ${cardName} to Standee${this.billboardYaw ? ' + Billboard Yaw' : ''}`
        : `Laid ${cardName} Flat on tabletop`,
      slot.index,
    );

    this.startPlayback({
      cardId,
      motionKind: ECardMotionKind.StandeeTransition,
      label: toStandee ? 'Pose: Standee (90°)' : 'Pose: Flat (0°)',
      anchors,
      profile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: (isStandee ? ECardPoseFlags.PoseStandee : ECardPoseFlags.PoseFlat) | ghostFlag,
      endPoseFlags: endEval.poseFlags | ghostFlag,
      elapsedMs: 0,
      durationMs: profile.durationMs,
      seed: 404 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      linkedVfxHandle: null,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
      useReverseTween: !toStandee,
    });
  }

  public setBillboardYaw(enabled: boolean): void {
    this.billboardYaw = enabled;
    const { cardId } = this.ensureSelectedOnBoard();
    const tf = this.cardTransforms.get(cardId);
    if (tf && hasFlag(tf.poseFlags, ECardPoseFlags.PoseStandee)) {
      if (enabled) {
        tf.poseFlags |= ECardPoseFlags.PoseBillboard;
      } else {
        tf.poseFlags &= ~ECardPoseFlags.PoseBillboard;
        tf.rotation.y = 0;
        this.applyRigVisuals(cardId, tf);
      }
    }
    this.emitTelemetry(true);
  }

  public toggleCrystalGhost(enabled?: boolean): void {
    const next = enabled !== undefined ? enabled : !this.crystalGhostEnabled;
    const prev = this.crystalGhostEnabled;
    this.crystalGhostEnabled = next;

    const { cardId } = this.ensureSelectedOnBoard();
    const curTf = this.cardTransforms.get(cardId)!;
    const profile = { ...this.motionProfiles[ECardMotionKind.GhostTransition] };

    const endFlags = next
      ? curTf.poseFlags | ECardPoseFlags.CrystalGhost
      : curTf.poseFlags & ~ECardPoseFlags.CrystalGhost;

    const anchors: ICardFlightAnchors = {
      startPos: { ...curTf.position },
      startRot: { ...curTf.rotation },
      startScale: { ...curTf.scale },
      inspectPos: { ...curTf.position },
      inspectRot: { ...curTf.rotation },
      inspectScale: { ...curTf.scale },
      endPos: { ...curTf.position },
      endRot: { ...curTf.rotation },
      endScale: { ...curTf.scale },
    };

    const cardName = this.cards.get(cardId)?.spec.name ?? cardId;
    this.emitEvent(
      EGameEventKind.PoseChanged,
      cardId,
      next ? `Activated CrystalGhost stealth on ${cardName}` : `Cleared CrystalGhost on ${cardName}`,
    );

    this.startPlayback({
      cardId,
      motionKind: ECardMotionKind.GhostTransition,
      label: next ? 'CrystalGhost Enter' : 'CrystalGhost Exit',
      anchors,
      profile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: curTf.poseFlags,
      endPoseFlags: endFlags,
      startGhostMix: prev ? 1 : 0,
      endGhostMix: next ? 1 : 0,
      elapsedMs: 0,
      durationMs: profile.durationMs,
      seed: 455 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      linkedVfxHandle: null,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
    });
  }

  public setRarityTier(rarity: ERarityTier): void {
    this.rarityTier = rarity;
    this.vfxRealizer.setRarityTier(rarity);
    const tf = this.cardTransforms.get(this.selectedCardId);
    if (tf) this.applyRigVisuals(this.selectedCardId, tf);
    const spec = resolveRaritySpec(rarity);
    this.emitEvent(
      EGameEventKind.PoseChanged,
      this.selectedCardId,
      `Set Rarity Tier → ${spec.name}`,
    );
    this.emitTelemetry(true);
  }

  public toggleCardStateFlag(flag: ECardStateFlags): void {
    const wasTapped = hasFlag(this.cardStateFlags, ECardStateFlags.Tapped);
    const isSet = hasFlag(this.cardStateFlags, flag);
    if (isSet) {
      this.cardStateFlags &= ~flag;
    } else {
      this.cardStateFlags |= flag;
      // Mutually tidy Ready vs Tapped when toggled directly
      if (flag === ECardStateFlags.Tapped) this.cardStateFlags &= ~ECardStateFlags.Ready;
      if (flag === ECardStateFlags.Ready) this.cardStateFlags &= ~ECardStateFlags.Tapped;
    }
    const isNowTapped = hasFlag(this.cardStateFlags, ECardStateFlags.Tapped);
    if (wasTapped !== isNowTapped) {
      this.triggerTapToggle(isNowTapped);
      return;
    }
    const tf = this.cardTransforms.get(this.selectedCardId);
    if (tf) this.applyRigVisuals(this.selectedCardId, tf);
    this.syncPersistentHeroVfx();
    this.emitEvent(
      EGameEventKind.PoseChanged,
      this.selectedCardId,
      `Updated Card State bitmask (0x${this.cardStateFlags.toString(16)})`,
    );
    this.emitTelemetry(true);
  }

  /**
   * Beat F — Tap / Exhaust (~260ms):
   * Micro tabletop hop (+0.12 Y) + crisp OutBack(1.25) 0° <-> -90° Y-rotation.
   */
  public triggerTapToggle(forceTapped?: boolean): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;

    const { cardId, slot } = this.ensureSelectedOnBoard();
    const curTf = this.cardTransforms.get(cardId)!;
    const currentlyTapped =
      hasFlag(this.cardStateFlags, ECardStateFlags.Tapped) || Math.abs(curTf.rotation.y) > 0.4;
    const targetTapped = forceTapped !== undefined ? forceTapped : !currentlyTapped;

    if (targetTapped) {
      this.cardStateFlags = (this.cardStateFlags | ECardStateFlags.Tapped) & ~ECardStateFlags.Ready;
    } else {
      this.cardStateFlags = (this.cardStateFlags & ~ECardStateFlags.Tapped) | ECardStateFlags.Ready;
    }

    const profile = { ...this.motionProfiles[ECardMotionKind.TapExhaust] };
    const isStandee = hasFlag(curTf.poseFlags, ECardPoseFlags.PoseStandee);
    const baseRotX = isStandee ? Math.PI * 0.5 : 0;
    const restPos: IVector3 = { x: slot.position.x, y: curTf.position.y, z: slot.position.z };
    const startYaw = targetTapped ? 0 : -Math.PI * 0.5;
    const endYaw = targetTapped ? -Math.PI * 0.5 : 0;

    const anchors: ICardFlightAnchors = {
      startPos: restPos,
      startRot: { x: baseRotX, y: startYaw, z: curTf.rotation.z },
      startScale: { x: 1, y: 1, z: 1 },
      inspectPos: restPos,
      inspectRot: { x: baseRotX, y: (startYaw + endYaw) * 0.5, z: curTf.rotation.z },
      inspectScale: { x: 1, y: 1, z: 1 },
      endPos: restPos,
      endRot: { x: baseRotX, y: endYaw, z: curTf.rotation.z },
      endScale: { x: 1, y: 1, z: 1 },
    };

    this.syncPersistentHeroVfx();
    const cardName = this.cards.get(cardId)?.spec.name ?? cardId;
    this.emitEvent(
      EGameEventKind.PoseChanged,
      cardId,
      targetTapped ? `Tapped / Exhausted ${cardName} (-90°)` : `Untapped ${cardName} (0°)`,
      slot.index,
    );

    this.startPlayback({
      cardId,
      motionKind: ECardMotionKind.TapExhaust,
      label: targetTapped ? 'Tap / Exhaust (-90°)' : 'Untap Hop (0°)',
      anchors,
      profile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: curTf.poseFlags,
      endPoseFlags: curTf.poseFlags,
      elapsedMs: 0,
      durationMs: profile.durationMs,
      seed: 333 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      linkedVfxHandle: null,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
    });
  }

  public setTrajectoryDebugVisible(visible: boolean): void {
    this.showTrajectoryDebug = visible;
    this.trajectoryDebug.setVisible(visible);
    if (visible) {
      this.trajectoryDebug.update(this.lastTrajectorySpec);
    }
    this.emitTelemetry(true);
  }

  /**
   * Wave 3 — Combat Attack Declare → Lunge → Clash → Hit-Stop → Defender Recoil Flash → Return
   */
  public triggerAttackClash(explicitAttackerId?: string, explicitTargetSlot?: IBoardSlot): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;

    this.finalizeActivePlayback();
    const ensured = explicitAttackerId
      ? {
          cardId: explicitAttackerId,
          slot: this.slots.find((s) => s.occupiedCardId === explicitAttackerId) ?? this.ensureSelectedOnBoard().slot,
        }
      : this.ensureSelectedOnBoard();

    const { cardId, slot } = ensured;
    const curTf = this.cardTransforms.get(cardId)!;
    const targetSlot = explicitTargetSlot ?? this.findTargetSlotForCard(cardId);
    const defenderId = targetSlot.occupiedCardId !== cardId ? targetSlot.occupiedCardId : null;
    const defenderTf = defenderId ? this.cardTransforms.get(defenderId) ?? null : null;

    const profile = { ...this.motionProfiles[ECardMotionKind.AttackLunge] };
    const homePos: IVector3 = { x: slot.position.x, y: curTf.position.y, z: slot.position.z };
    const targetPos: IVector3 = { x: targetSlot.position.x, y: CARD_REST_Y + 0.14, z: targetSlot.position.z };

    const clashHandle = `combat_clash_${this.vfxCounter++}`;
    this.vfxRealizer.setRibbonAnchors(
      clashHandle,
      { x: homePos.x, y: homePos.y + 0.25, z: homePos.z },
      targetPos,
      0.65,
      0.1,
    );
    this.spawnOneShotVfx(clashHandle, 'tcg.combat.clash', homePos, profile.durationMs);

    const anchors: ICardFlightAnchors = {
      startPos: homePos,
      startRot: { ...curTf.rotation },
      startScale: { x: 1, y: 1, z: 1 },
      inspectPos: targetPos,
      inspectRot: { ...curTf.rotation },
      inspectScale: { x: 1, y: 1, z: 1 },
      endPos: homePos,
      endRot: { ...curTf.rotation },
      endScale: { x: 1, y: 1, z: 1 },
    };

    const atkName = this.cards.get(cardId)?.spec.name ?? cardId;
    const defName = defenderId ? this.cards.get(defenderId)?.spec.name ?? defenderId : targetSlot.id;
    this.emitEvent(
      EGameEventKind.AttackDeclared,
      cardId,
      `${atkName} attacked ${defName} (55ms Hit-Stop Clash)`,
      targetSlot.index,
      defenderId ?? '',
    );

    this.startPlayback({
      cardId,
      motionKind: ECardMotionKind.AttackLunge,
      label: 'Combat Attack Clash (Hit-Stop)',
      anchors,
      profile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: curTf.poseFlags,
      endPoseFlags: curTf.poseFlags,
      elapsedMs: 0,
      durationMs: profile.durationMs,
      seed: 505 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      linkedVfxHandle: clashHandle,
      defenderCardId: defenderId,
      defenderHomePos: defenderTf ? { ...defenderTf.position } : null,
      defenderHomeRot: defenderTf ? { ...defenderTf.rotation } : null,
      defenderPoseFlags: defenderTf ? defenderTf.poseFlags : ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
    });
  }

  /**
   * Wave 3 — Five-Axis Composed Spell Cast (Arcane Bolt / Fireball / Lightning Bolt /
   * Multi-Missile x3 / Buff-Heal Spiral / Counter-Fizzle). 100% deterministic & seekable!
   */
  public triggerSpellCast(spellSlug: string, explicitTargetSlot?: IBoardSlot): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;

    const spec = this.spellSpecs.find((s) => s.slug === spellSlug) ?? this.spellSpecs[0];
    const { cardId, slot } = this.ensureSelectedOnBoard();
    const curTf = this.cardTransforms.get(cardId)!;
    const targetSlot =
      spec.deliveryKind === ESpellDeliveryKind.BuffSpiral
        ? explicitTargetSlot ?? slot
        : explicitTargetSlot ?? this.findTargetSlotForCard(cardId);

    const originPos: IVector3 = { x: slot.position.x, y: CARD_REST_Y + 0.25, z: slot.position.z };
    const targetPos: IVector3 = {
      x: targetSlot.position.x,
      y: CARD_REST_Y + 0.16,
      z: targetSlot.position.z,
    };

    const handle = `spell_${spec.slug}_${this.vfxCounter++}`;
    let defenderId: string | null = null;
    let defenderTf: ICardTransform | null = null;
    let buffTargetId: string | null = null;
    let buffTf: ICardTransform | null = null;

    if (spec.deliveryKind === ESpellDeliveryKind.CounterFizzle) {
      this.vfxRealizer.setRibbonAnchors(handle, originPos, targetPos, spec.arcLift, 0.22);
      this.spawnOneShotVfx(handle, 'tcg.spell.counter', originPos, spec.durationMs);
      this.emitEvent(
        EGameEventKind.SpellImpact,
        cardId,
        `Spell Countered / Fizzled mid-flight!`,
        targetSlot.index,
      );
    } else if (spec.deliveryKind === ESpellDeliveryKind.BuffSpiral) {
      buffTargetId = targetSlot.occupiedCardId ?? cardId;
      buffTf = this.cardTransforms.get(buffTargetId) ?? null;
      this.spawnOneShotVfx(
        handle,
        'tcg.spell.buff',
        { x: targetSlot.position.x, y: TABLE_Y, z: targetSlot.position.z },
        spec.durationMs,
      );
      const tName = this.cards.get(buffTargetId)?.spec.name ?? buffTargetId;
      this.emitEvent(
        EGameEventKind.BuffApplied,
        cardId,
        `Cast ${spec.name} onto ${tName} (Helix + Power Swell)`,
        targetSlot.index,
        buffTargetId,
      );
    } else {
      defenderId = targetSlot.occupiedCardId !== cardId ? targetSlot.occupiedCardId : null;
      defenderTf = defenderId ? this.cardTransforms.get(defenderId) ?? null : null;
      this.vfxRealizer.setSpellConfig(handle, spec, originPos, targetPos, 8000 + this.vfxCounter);
      this.spawnOneShotVfx(handle, 'tcg.spell.cast', originPos, spec.durationMs);
      const tName = defenderId ? this.cards.get(defenderId)?.spec.name ?? defenderId : targetSlot.id;
      this.emitEvent(
        EGameEventKind.SpellImpact,
        cardId,
        `Cast ${spec.name} → ${tName}`,
        targetSlot.index,
        defenderId ?? '',
      );
    }

    // Subtle caster lift during Stage 1 origin beat (0..0.20)
    const casterProfile: ICardMotionProfile = {
      ...this.motionProfiles[ECardMotionKind.GhostTransition],
      durationMs: spec.durationMs,
      arcLift: 0.24,
    };

    const anchors: ICardFlightAnchors = {
      startPos: { ...curTf.position },
      startRot: { ...curTf.rotation },
      startScale: { ...curTf.scale },
      inspectPos: { ...curTf.position },
      inspectRot: { ...curTf.rotation },
      inspectScale: { ...curTf.scale },
      endPos: { ...curTf.position },
      endRot: { ...curTf.rotation },
      endScale: { ...curTf.scale },
    };

    this.startPlayback({
      cardId,
      motionKind: ECardMotionKind.SpellCast,
      label: `Spell: ${spec.name}`,
      anchors,
      profile: casterProfile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: curTf.poseFlags,
      endPoseFlags: curTf.poseFlags,
      startGhostMix: curTf.ghostMix,
      endGhostMix: curTf.ghostMix,
      elapsedMs: 0,
      durationMs: spec.durationMs,
      seed: 808 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      linkedVfxHandle: handle,
      defenderCardId: defenderId,
      defenderHomePos: defenderTf ? { ...defenderTf.position } : null,
      defenderHomeRot: defenderTf ? { ...defenderTf.rotation } : null,
      defenderPoseFlags: defenderTf ? defenderTf.poseFlags : ECardPoseFlags.PoseFlat,
      buffTargetCardId: buffTargetId,
      buffHomePos: buffTf ? { ...buffTf.position } : null,
      buffHomeRot: buffTf ? { ...buffTf.rotation } : null,
      buffPoseFlags: buffTf ? buffTf.poseFlags : ECardPoseFlags.PoseFlat,
      isCounterSpell: spec.deliveryKind === ESpellDeliveryKind.CounterFizzle,
    });
  }

  /**
   * AAA TCG 3-Spell LIFO Chain / Stack Resolution Demo:
   * Stacks *Fireball -> Buff Ward -> Counterspell* in a staggered arcing energy stack above
   * center board with glowing target tether ribbons, then resolves strictly top-to-bottom (LIFO).
   */
  public triggerSpellChainStack(): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;
    this.finalizeActivePlayback();

    const { cardId: allyHeroId, slot: allySlot } = this.ensureSelectedOnBoard();
    const enemySlot = this.findTargetSlotForCard(allyHeroId);

    const enemyPos: IVector3 = {
      x: enemySlot.position.x,
      y: CARD_REST_Y + 0.14,
      z: enemySlot.position.z,
    };
    const allyPos: IVector3 = {
      x: allySlot.position.x,
      y: CARD_REST_Y + 0.14,
      z: allySlot.position.z,
    };

    const links = createDefaultThreeSpellChain(enemyPos, allyPos);
    // Ensure each stack link points to an existing distinct card rig in this scene
    const allCardIds = Array.from(this.cards.keys());
    const used = new Set<string>();
    for (let i = 0; i < links.length; i++) {
      if (!this.cards.has(links[i].cardId) || used.has(links[i].cardId)) {
        const fallback = allCardIds.find((id) => !used.has(id) && id !== allyHeroId) ?? allCardIds[i % allCardIds.length];
        links[i].cardId = fallback;
      }
      used.add(links[i].cardId);
    }

    const savedTransforms = new Map<string, ICardTransform>();
    for (let i = 0; i < links.length; i++) {
      const id = links[i].cardId;
      const cur = this.cardTransforms.get(id);
      if (cur) {
        savedTransforms.set(id, {
          ...cur,
          position: { ...cur.position },
          rotation: { ...cur.rotation },
          scale: { ...cur.scale },
        });
      }
    }

    const profile: ICardMotionProfile = {
      ...this.motionProfiles[ECardMotionKind.SpellChainStack],
    };

    this.emitEvent(
      EGameEventKind.SpellImpact,
      links[2].cardId,
      '3-Spell Chain Stack (LIFO): Counterspell → Buff Ward → Fireball',
      enemySlot.index,
      allyHeroId,
    );

    const anchors: ICardFlightAnchors = {
      startPos: { ...DEFAULT_SPELL_STACK_LAYOUT.centerPos },
      startRot: { x: 0, y: 0, z: 0 },
      startScale: { x: 1, y: 1, z: 1 },
      inspectPos: { ...DEFAULT_SPELL_STACK_LAYOUT.centerPos },
      inspectRot: { x: 0, y: 0, z: 0 },
      inspectScale: { x: 1, y: 1, z: 1 },
      endPos: { ...DEFAULT_SPELL_STACK_LAYOUT.graveyardPos },
      endRot: { x: 0, y: 0, z: 0 },
      endScale: { x: 1, y: 1, z: 1 },
    };

    this.startPlayback({
      cardId: links[2].cardId,
      motionKind: ECardMotionKind.SpellChainStack,
      label: '3-Spell Chain Stack (LIFO)',
      anchors,
      profile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: ECardPoseFlags.PoseBillboard,
      endPoseFlags: ECardPoseFlags.PoseFlat,
      elapsedMs: 0,
      durationMs: profile.durationMs,
      seed: 950 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      linkedVfxHandle: null,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
      stackLinks: links,
      stackSavedTransforms: savedTransforms,
    });
  }

  /**
   * Layer 5 Pure-Data Composable Recipe Trigger (e.g. Poison Cloud AoE,
   * Radiant Resurrection Pillar) — executes strictly from `l5-recipes.ts` data
   * through TcgVfxRealizer's L1–L4 composable kernel runner.
   */
  public triggerComposableRecipe(recipeSlug: string, explicitTargetSlot?: IBoardSlot): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;

    const recipe = resolveComposableRecipe(recipeSlug);
    if (!recipe) return;

    const { cardId, slot } = this.ensureSelectedOnBoard();
    const curTf = this.cardTransforms.get(cardId)!;
    const isSelfTargeted = recipe.slug === 'tcg.spell.radiant_resurrection';
    const targetSlot = isSelfTargeted
      ? explicitTargetSlot ?? slot
      : explicitTargetSlot ?? this.findTargetSlotForCard(cardId);

    const originPos: IVector3 = { x: slot.position.x, y: TABLE_Y + 0.06, z: slot.position.z };
    const targetPos: IVector3 = {
      x: targetSlot.position.x,
      y: TABLE_Y + 0.04,
      z: targetSlot.position.z,
    };

    const handle = `l5_${recipe.slug}_${this.vfxCounter++}`;
    this.vfxRealizer.setRecipeAnchors(handle, originPos, targetPos, 9200 + this.vfxCounter);
    this.spawnOneShotVfx(handle, recipe.slug, targetPos, recipe.durationMs);

    const defenderId = !isSelfTargeted && targetSlot.occupiedCardId !== cardId
      ? targetSlot.occupiedCardId
      : null;
    const defenderTf = defenderId ? this.cardTransforms.get(defenderId) ?? null : null;
    const buffTargetId = isSelfTargeted ? targetSlot.occupiedCardId ?? cardId : null;
    const buffTf = buffTargetId ? this.cardTransforms.get(buffTargetId) ?? null : null;

    this.emitEvent(
      isSelfTargeted ? EGameEventKind.BuffApplied : EGameEventKind.SpellImpact,
      cardId,
      `L5 Recipe: ${recipe.name} (${recipe.stages.length} stages)`,
      targetSlot.index,
      (isSelfTargeted ? buffTargetId : defenderId) ?? '',
    );

    const casterProfile: ICardMotionProfile = {
      ...this.motionProfiles[ECardMotionKind.GhostTransition],
      durationMs: recipe.durationMs,
      arcLift: 0.22,
    };

    const anchors: ICardFlightAnchors = {
      startPos: { ...curTf.position },
      startRot: { ...curTf.rotation },
      startScale: { ...curTf.scale },
      inspectPos: { ...curTf.position },
      inspectRot: { ...curTf.rotation },
      inspectScale: { ...curTf.scale },
      endPos: { ...curTf.position },
      endRot: { ...curTf.rotation },
      endScale: { ...curTf.scale },
    };

    this.startPlayback({
      cardId,
      motionKind: ECardMotionKind.GhostTransition,
      label: `L5: ${recipe.name}`,
      anchors,
      profile: casterProfile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: curTf.poseFlags,
      endPoseFlags: curTf.poseFlags,
      startGhostMix: curTf.ghostMix,
      endGhostMix: curTf.ghostMix,
      elapsedMs: 0,
      durationMs: recipe.durationMs,
      seed: 909 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      linkedVfxHandle: handle,
      defenderCardId: defenderId,
      defenderHomePos: defenderTf ? { ...defenderTf.position } : null,
      defenderHomeRot: defenderTf ? { ...defenderTf.rotation } : null,
      defenderPoseFlags: defenderTf ? defenderTf.poseFlags : ECardPoseFlags.PoseFlat,
      buffTargetCardId: buffTargetId,
      buffHomePos: buffTf ? { ...buffTf.position } : null,
      buffHomeRot: buffTf ? { ...buffTf.rotation } : null,
      buffPoseFlags: buffTf ? buffTf.poseFlags : ECardPoseFlags.PoseFlat,
    });
  }

  public triggerAttackSpellTrail(): void {
    this.triggerAttackClash();
  }

  public triggerBuffAuraPulse(): void {
    this.triggerSpellCast('spell.buff_heal');
  }

  public triggerReturnToHand(): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;

    const { cardId, slot } = this.ensureSelectedOnBoard();
    const curTf = this.cardTransforms.get(cardId)!;

    slot.occupiedCardId = null;
    this.boardCardIds.delete(cardId);
    this.handCardIds.push(cardId);

    const newIdx = this.handCardIds.indexOf(cardId);
    const endHandPose = evaluateHandFanPose(
      newIdx,
      this.handCardIds.length,
      -1,
      0,
      this.getHandAnchor(),
      DEFAULT_HAND_FAN_CONFIG,
    );

    const profile = { ...this.motionProfiles[ECardMotionKind.ReturnToHand] };
    let anchors: ICardFlightAnchors = {
      startPos: { ...curTf.position },
      startRot: { ...curTf.rotation },
      startScale: { ...curTf.scale },
      inspectPos: endHandPose.position,
      inspectRot: endHandPose.rotation,
      inspectScale: endHandPose.scale,
      endPos: endHandPose.position,
      endRot: endHandPose.rotation,
      endScale: endHandPose.scale,
    };

    // Interruptible C1 mid-flight handoff when bouncing a card mid-animation
    if (this.activePlayback && !this.activePlayback.completed && this.activePlayback.cardId === cardId) {
      const estVel: IVector3 = {
        x: (this.activePlayback.anchors.endPos.x - this.activePlayback.anchors.startPos.x) * 1.4,
        y: 0.75,
        z: (this.activePlayback.anchors.endPos.z - this.activePlayback.anchors.startPos.z) * 1.4,
      };
      anchors = retargetCardFlight(curTf, anchors, estVel).anchors;
    }

    const remaining = this.slots.find((s) => s.occupiedCardId !== null);
    if (remaining && remaining.occupiedCardId) {
      this.selectedCardId = remaining.occupiedCardId;
    }

    // Wave 4: Upward breezy wind/arcane swirl ring at the vacated board slot
    const swirlHandle = `bounce_swirl_${this.vfxCounter++}`;
    this.spawnOneShotVfx(
      swirlHandle,
      'tcg.bounce.swirl',
      { x: slot.position.x, y: TABLE_Y, z: slot.position.z },
      620,
    );

    const cardName = this.cards.get(cardId)?.spec.name ?? cardId;
    this.emitEvent(EGameEventKind.CardReturned, cardId, `Bounced ${cardName} to Hand (Reversed Placement)`, slot.index);

    this.startPlayback({
      cardId,
      motionKind: ECardMotionKind.ReturnToHand,
      label: 'Bounce to Hand (Reversed)',
      anchors,
      profile,
      transferFlags: EBoardCardTransferFlags.ToHand,
      startPoseFlags: curTf.poseFlags,
      endPoseFlags: ECardPoseFlags.PoseBillboard,
      elapsedMs: 0,
      durationMs: profile.durationMs,
      seed: 606 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      linkedVfxHandle: swirlHandle,
      useReverseTween: true,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
    });
  }

  public triggerBanishDissolve(): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;

    const { cardId, slot } = this.ensureSelectedOnBoard();
    const curTf = this.cardTransforms.get(cardId)!;
    const profile = { ...this.motionProfiles[ECardMotionKind.BanishDissolve] };

    const banishHandle = `banish_${this.vfxCounter++}`;
    this.spawnOneShotVfx(
      banishHandle,
      'tcg.card.banish',
      { x: slot.position.x, y: TABLE_Y, z: slot.position.z },
      profile.durationMs,
    );

    const restPos: IVector3 = { x: slot.position.x, y: CARD_REST_Y, z: slot.position.z };
    const anchors: ICardFlightAnchors = {
      startPos: { ...curTf.position },
      startRot: { ...curTf.rotation },
      startScale: { ...curTf.scale },
      inspectPos: restPos,
      inspectRot: { x: 0, y: 0, z: 0 },
      inspectScale: { x: 1, y: 1, z: 1 },
      endPos: { x: slot.position.x, y: CARD_REST_Y + profile.arcLift, z: slot.position.z },
      endRot: { x: 0.1, y: 0.08, z: 0 },
      endScale: { x: 1.03, y: 1.03, z: 1.03 },
    };

    const cardName = this.cards.get(cardId)?.spec.name ?? cardId;
    this.emitEvent(
      EGameEventKind.CardBanished,
      cardId,
      `Exiled ${cardName} with seeded fBM + Worley Burn Dissolve`,
      slot.index,
    );

    this.startPlayback({
      cardId,
      motionKind: ECardMotionKind.BanishDissolve,
      label: 'Banish / Exile Dissolve',
      anchors,
      profile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: curTf.poseFlags,
      endPoseFlags: curTf.poseFlags,
      elapsedMs: 0,
      durationMs: this.reducedMotion ? 180 : profile.durationMs,
      seed: 707 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      linkedVfxHandle: banishHandle,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
    });
  }

  // -------------------------------------------------------------------------
  // Wave 4 — Card Exit, Library Manipulation & Turn/Phase Choreographies
  // -------------------------------------------------------------------------

  private pullNextLibraryCard(): string {
    if (this.libraryCardIds.length === 0) {
      // Recycle oldest graveyard cards back into library so demo never starves
      while (this.graveyardCardIds.length > 1) {
        const recycled = this.graveyardCardIds.shift()!;
        this.libraryCardIds.push(recycled);
        const hiddenTf = this.makeHiddenLibraryTransform();
        this.cardTransforms.set(recycled, hiddenTf);
        this.applyRigVisuals(recycled, hiddenTf);
      }
      this.syncGraveyardPileVisuals();
    }
    if (this.libraryCardIds.length === 0) {
      this.resetBoardLayout();
    }
    return this.libraryCardIds.shift()!;
  }

  /**
   * Wave 4.1 — Board Destruction -> Graveyard:
   * 0.00..0.25 Shatter/Fracture Hold (Voronoi crack glow + jitter) ->
   * 0.25..0.70 Tumbling arc shrinking to Graveyard footprint ->
   * 0.70..1.00 Face-up Graveyard Settle + spectral ring.
   */
  public triggerDestroyToGraveyard(): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;
    this.clearActiveScryToDeck();

    const { cardId, slot } = this.ensureSelectedOnBoard();
    const curTf = this.cardTransforms.get(cardId)!;

    // ORC Event Law: mutate zone membership immediately
    slot.occupiedCardId = null;
    this.boardCardIds.delete(cardId);
    this.graveyardCardIds.push(cardId);
    this.syncGraveyardPileVisuals();

    const remaining = this.slots.find((s) => s.occupiedCardId !== null);
    if (remaining && remaining.occupiedCardId) {
      this.selectedCardId = remaining.occupiedCardId;
    }

    const profile = { ...this.motionProfiles[ECardMotionKind.DestroyToGraveyard] };
    const gyPos: IVector3 = {
      x: this.graveyardStack.position.x,
      y: this.graveyardStack.getLandingY(this.graveyardCardIds.length),
      z: this.graveyardStack.position.z,
    };

    const anchors: ICardFlightAnchors = {
      startPos: { ...curTf.position },
      startRot: { ...curTf.rotation },
      startScale: { ...curTf.scale },
      inspectPos: gyPos,
      inspectRot: { x: 0, y: 0, z: 0 },
      inspectScale: { x: 0.88, y: 0.88, z: 0.88 },
      endPos: gyPos,
      endRot: { x: 0, y: 0, z: 0 },
      endScale: { x: 0.88, y: 0.88, z: 0.88 },
    };

    const cardName = this.cards.get(cardId)?.spec.name ?? cardId;
    this.emitEvent(
      EGameEventKind.CardDestroyed,
      cardId,
      `Destroyed ${cardName} → Graveyard (Voronoi Fracture + Tumble)`,
      slot.index,
    );

    this.startPlayback({
      cardId,
      motionKind: ECardMotionKind.DestroyToGraveyard,
      label: 'Destroy → Graveyard',
      anchors,
      profile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: curTf.poseFlags,
      endPoseFlags: ECardPoseFlags.PoseFlat,
      elapsedMs: 0,
      durationMs: profile.durationMs,
      seed: 1011 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      graveyardSettleFired: false,
      linkedVfxHandle: null,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
    });
  }

  /**
   * Wave 4.2 — Hand Discard (~420ms diagonal flick from Hand -> Graveyard + ember/indigo ribbon).
   */
  public triggerDiscardFromHand(): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;
    this.clearActiveScryToDeck();
    this.finalizeActivePlayback();

    if (this.handCardIds.length === 0) {
      const drawn = this.pullNextLibraryCard();
      this.handCardIds.push(drawn);
      this.syncHandFanImmediate();
    }

    const cardId = this.handCardIds.pop()!;
    const startTf =
      this.cardTransforms.get(cardId) ??
      makeRestingTransform(this.getHandAnchor(), ECardPoseFlags.PoseBillboard);

    this.graveyardCardIds.push(cardId);
    this.syncGraveyardPileVisuals();

    const profile = { ...this.motionProfiles[ECardMotionKind.DiscardToGraveyard] };
    const gyPos: IVector3 = {
      x: this.graveyardStack.position.x,
      y: this.graveyardStack.getLandingY(this.graveyardCardIds.length),
      z: this.graveyardStack.position.z,
    };

    const trailHandle = `discard_trail_${this.vfxCounter++}`;
    this.vfxRealizer.setRibbonAnchors(
      trailHandle,
      { x: startTf.position.x, y: startTf.position.y + 0.12, z: startTf.position.z },
      { x: gyPos.x, y: gyPos.y + 0.12, z: gyPos.z },
      0.85,
      -0.35,
    );
    this.spawnOneShotVfx(trailHandle, 'tcg.discard.trail', startTf.position, profile.durationMs + 140);

    const cardName = this.cards.get(cardId)?.spec.name ?? cardId;
    this.emitEvent(
      EGameEventKind.CardDiscarded,
      cardId,
      `Discarded ${cardName} from Hand → Graveyard`,
    );

    this.startPlayback({
      cardId,
      motionKind: ECardMotionKind.DiscardToGraveyard,
      label: 'Discard from Hand',
      anchors: {
        startPos: { ...startTf.position },
        startRot: { ...startTf.rotation },
        startScale: { ...startTf.scale },
        inspectPos: gyPos,
        inspectRot: { x: 0, y: 0, z: 0 },
        inspectScale: { x: 0.88, y: 0.88, z: 0.88 },
        endPos: gyPos,
        endRot: { x: 0, y: 0, z: 0 },
        endScale: { x: 0.88, y: 0.88, z: 0.88 },
      },
      profile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: ECardPoseFlags.PoseBillboard,
      endPoseFlags: ECardPoseFlags.PoseFlat,
      elapsedMs: 0,
      durationMs: profile.durationMs,
      seed: 1022 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      graveyardSettleFired: false,
      linkedVfxHandle: trailHandle,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
    });
  }

  /**
   * Wave 4.3 — Deck Mill (~520ms tight flip-over arc Deck -> Graveyard, face-up at apex <= PI/2).
   */
  public triggerMillTopCard(): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;
    this.clearActiveScryToDeck();
    this.finalizeActivePlayback();

    const cardId = this.pullNextLibraryCard();
    this.graveyardCardIds.push(cardId);
    this.syncGraveyardPileVisuals();

    const deckOrigin: IVector3 = {
      x: this.deckStack.group.position.x,
      y: this.deckStack.topY,
      z: this.deckStack.group.position.z,
    };
    const gyPos: IVector3 = {
      x: this.graveyardStack.position.x,
      y: this.graveyardStack.getLandingY(this.graveyardCardIds.length),
      z: this.graveyardStack.position.z,
    };
    const profile = { ...this.motionProfiles[ECardMotionKind.MillToGraveyard] };

    const cardName = this.cards.get(cardId)?.spec.name ?? cardId;
    this.emitEvent(
      EGameEventKind.CardMilled,
      cardId,
      `Milled ${cardName} from Deck → Graveyard (Apex Flip Reveal)`,
    );

    this.startPlayback({
      cardId,
      motionKind: ECardMotionKind.MillToGraveyard,
      label: 'Mill Top Card',
      anchors: {
        startPos: deckOrigin,
        startRot: { x: 0, y: 0, z: Math.PI },
        startScale: { x: 0.96, y: 0.96, z: 0.96 },
        inspectPos: gyPos,
        inspectRot: { x: 0, y: 0, z: 0 },
        inspectScale: { x: 0.88, y: 0.88, z: 0.88 },
        endPos: gyPos,
        endRot: { x: 0, y: 0, z: 0 },
        endScale: { x: 0.88, y: 0.88, z: 0.88 },
      },
      profile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: ECardPoseFlags.PoseFaceDown,
      endPoseFlags: ECardPoseFlags.PoseFlat,
      elapsedMs: 0,
      durationMs: profile.durationMs,
      seed: 1033 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      graveyardSettleFired: false,
      linkedVfxHandle: null,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
    });
  }

  /**
   * Wave 4.4 — Deal Opening Hand (x5): Staggered 24ms (capped 144ms) draw from Deck -> 5-card Hand Fan.
   */
  public triggerDealOpeningHand(): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;
    this.clearActiveScryToDeck();
    this.finalizeActivePlayback();

    // Return existing hand cards to library first so we always deal a crisp 5-card opening hand
    while (this.handCardIds.length > 0) {
      const id = this.handCardIds.pop()!;
      this.libraryCardIds.push(id);
      const hidden = this.makeHiddenLibraryTransform();
      this.cardTransforms.set(id, hidden);
      this.applyRigVisuals(id, hidden);
    }

    const dealCount = 5;
    const dealtIds: string[] = [];
    for (let i = 0; i < dealCount; i++) {
      dealtIds.push(this.pullNextLibraryCard());
    }
    this.handCardIds.push(...dealtIds);

    const deckOrigin: IVector3 = {
      x: this.deckStack.group.position.x,
      y: this.deckStack.topY,
      z: this.deckStack.group.position.z,
    };
    const handAnchor = this.getHandAnchor();
    const baseProfile: ICardMotionProfile = {
      ...this.motionProfiles[ECardMotionKind.DrawReveal],
      durationMs: 780,
      revealEnterRatio: 0.34,
      revealHoldRatio: 0.14,
      arcLift: 1.25,
    };

    const buildAnchors = (idx: number): ICardFlightAnchors => {
      const endPose = evaluateHandFanPose(idx, dealCount, -1, 0, handAnchor, DEFAULT_HAND_FAN_CONFIG);
      return {
        startPos: deckOrigin,
        startRot: { x: 0, y: 0, z: Math.PI },
        startScale: { x: 0.92, y: 0.92, z: 0.92 },
        inspectPos: { x: (idx - 2) * 0.72, y: 2.25, z: 1.95 },
        inspectRot: { x: 0.56, y: 0, z: (idx - 2) * -0.04 },
        inspectScale: { x: 1.06, y: 1.06, z: 1.06 },
        endPos: endPose.position,
        endRot: endPose.rotation,
        endScale: endPose.scale,
      };
    };

    const extraTracks: ISubCardTrack[] = [];
    let totalDurationMs = baseProfile.durationMs;
    for (let i = 1; i < dealCount; i++) {
      const delayMs = computeStaggerDelayMs(i, 24, 144);
      totalDurationMs = Math.max(totalDurationMs, delayMs + baseProfile.durationMs);
      extraTracks.push({
        cardId: dealtIds[i],
        motionKind: ECardMotionKind.DrawReveal,
        anchors: buildAnchors(i),
        profile: baseProfile,
        transferFlags: EBoardCardTransferFlags.ToHand,
        startPoseFlags: ECardPoseFlags.PoseFaceDown,
        endPoseFlags: ECardPoseFlags.PoseBillboard,
        delayMs,
        durationMs: baseProfile.durationMs,
        seed: 1040 + i + this.vfxCounter,
        hideBeforeStart: true,
      });
    }

    const sparkHandle = `deal_spark_${this.vfxCounter++}`;
    this.spawnOneShotVfx(sparkHandle, 'tcg.draw.spark', deckOrigin, totalDurationMs);
    this.emitEvent(
      EGameEventKind.CardDrawn,
      dealtIds[0],
      `Dealt Opening Hand (×5) with 24ms stagger`,
    );

    this.startPlayback({
      cardId: dealtIds[0],
      motionKind: ECardMotionKind.DrawReveal,
      label: 'Deal Opening Hand (×5)',
      anchors: buildAnchors(0),
      profile: baseProfile,
      transferFlags: EBoardCardTransferFlags.ToHand,
      startPoseFlags: ECardPoseFlags.PoseFaceDown,
      endPoseFlags: ECardPoseFlags.PoseBillboard,
      elapsedMs: 0,
      durationMs: totalDurationMs,
      mainDurationMs: baseProfile.durationMs,
      seed: 1040 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      linkedVfxHandle: sparkHandle,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
      extraTracks,
    });
  }

  /**
   * Wave 4.5 — Mulligan (x2):
   * 1) 2 Hand cards mark amber ("Return") & sweep back into Deck (~420ms)
   * 2) Physical Deck Riffle / Shuffle Pulse (~440ms) + tcg.deck.shuffle
   * 3) 2 replacement cards deal cleanly into vacated Hand slots (~680ms)
   * All scrubbable deterministically on one 0..1 timeline!
   */
  public triggerMulligan(): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;
    this.clearActiveScryToDeck();
    this.finalizeActivePlayback();

    while (this.handCardIds.length < 2) {
      this.handCardIds.push(this.pullNextLibraryCard());
    }
    this.syncHandFanImmediate();

    const handCount = this.handCardIds.length;
    const returnIndices = [0, Math.min(1, handCount - 1)];
    const returnIds = returnIndices.map((idx) => this.handCardIds[idx]);
    const startTransforms = returnIds.map(
      (id) =>
        this.cardTransforms.get(id) ??
        makeRestingTransform(this.getHandAnchor(), ECardPoseFlags.PoseBillboard),
    );

    // Pull 2 replacement cards from library BEFORE putting returned cards at bottom
    const repIds = [this.pullNextLibraryCard(), this.pullNextLibraryCard()];
    this.handCardIds[returnIndices[0]] = repIds[0];
    this.handCardIds[returnIndices[1]] = repIds[1];
    this.libraryCardIds.push(...returnIds);

    const deckOrigin: IVector3 = {
      x: this.deckStack.group.position.x,
      y: this.deckStack.topY,
      z: this.deckStack.group.position.z,
    };
    const handAnchor = this.getHandAnchor();

    const returnProfile = { ...this.motionProfiles[ECardMotionKind.MulliganReturn] };
    const drawProfile: ICardMotionProfile = {
      ...this.motionProfiles[ECardMotionKind.DrawReveal],
      durationMs: 680,
      revealEnterRatio: 0.34,
      revealHoldRatio: 0.12,
      arcLift: 1.2,
    };

    const riffleStartMs = returnProfile.durationMs + 20;
    const riffleDurationMs = 440;
    const repStartMs = riffleStartMs + riffleDurationMs - 40;
    const totalDurationMs = repStartMs + 24 + drawProfile.durationMs;

    const makeReturnAnchors = (startTf: ICardTransform): ICardFlightAnchors => ({
      startPos: { ...startTf.position },
      startRot: { ...startTf.rotation },
      startScale: { ...startTf.scale },
      inspectPos: deckOrigin,
      inspectRot: { x: 0, y: 0, z: Math.PI },
      inspectScale: { x: 0.94, y: 0.94, z: 0.94 },
      endPos: deckOrigin,
      endRot: { x: 0, y: 0, z: Math.PI },
      endScale: { x: 0.94, y: 0.94, z: 0.94 },
    });

    const makeRepAnchors = (slotIdx: number): ICardFlightAnchors => {
      const endPose = evaluateHandFanPose(slotIdx, handCount, -1, 0, handAnchor, DEFAULT_HAND_FAN_CONFIG);
      return {
        startPos: deckOrigin,
        startRot: { x: 0, y: 0, z: Math.PI },
        startScale: { x: 0.94, y: 0.94, z: 0.94 },
        inspectPos: { x: (slotIdx - 0.5) * 1.1, y: 2.35, z: 1.8 },
        inspectRot: { x: 0.58, y: 0, z: 0 },
        inspectScale: { x: 1.08, y: 1.08, z: 1.08 },
        endPos: endPose.position,
        endRot: endPose.rotation,
        endScale: endPose.scale,
      };
    };

    const extraTracks: ISubCardTrack[] = [
      {
        cardId: returnIds[1],
        motionKind: ECardMotionKind.MulliganReturn,
        anchors: makeReturnAnchors(startTransforms[1]),
        profile: returnProfile,
        transferFlags: EBoardCardTransferFlags.None,
        startPoseFlags: ECardPoseFlags.PoseBillboard,
        endPoseFlags: ECardPoseFlags.PoseFaceDown,
        delayMs: 24,
        durationMs: returnProfile.durationMs,
        seed: 1051 + this.vfxCounter,
        hideOnComplete: true,
      },
      {
        cardId: repIds[0],
        motionKind: ECardMotionKind.DrawReveal,
        anchors: makeRepAnchors(returnIndices[0]),
        profile: drawProfile,
        transferFlags: EBoardCardTransferFlags.ToHand,
        startPoseFlags: ECardPoseFlags.PoseFaceDown,
        endPoseFlags: ECardPoseFlags.PoseBillboard,
        delayMs: repStartMs,
        durationMs: drawProfile.durationMs,
        seed: 1052 + this.vfxCounter,
        hideBeforeStart: true,
      },
      {
        cardId: repIds[1],
        motionKind: ECardMotionKind.DrawReveal,
        anchors: makeRepAnchors(returnIndices[1]),
        profile: drawProfile,
        transferFlags: EBoardCardTransferFlags.ToHand,
        startPoseFlags: ECardPoseFlags.PoseFaceDown,
        endPoseFlags: ECardPoseFlags.PoseBillboard,
        delayMs: repStartMs + 24,
        durationMs: drawProfile.durationMs,
        seed: 1053 + this.vfxCounter,
        hideBeforeStart: true,
      },
    ];

    this.emitEvent(
      EGameEventKind.MulliganSwapped,
      repIds[0],
      `Mulliganed 2 cards → Deck Riffle → Dealt 2 replacements`,
    );

    this.startPlayback({
      cardId: returnIds[0],
      motionKind: ECardMotionKind.MulliganReturn,
      label: 'Mulligan (×2 + Riffle)',
      anchors: makeReturnAnchors(startTransforms[0]),
      profile: returnProfile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: ECardPoseFlags.PoseBillboard,
      endPoseFlags: ECardPoseFlags.PoseFaceDown,
      elapsedMs: 0,
      durationMs: totalDurationMs,
      mainDurationMs: returnProfile.durationMs,
      seed: 1050 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      hideMainOnComplete: true,
      linkedVfxHandle: null,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
      extraTracks,
      deckRiffleWindow: { startMs: riffleStartMs, durationMs: riffleDurationMs, vfxFired: false },
    });
  }

  /**
   * Wave 4.6 — Scry / Peek (x2): Lifts top 2 Library cards into curved camera-facing
   * mid-screen Inspection Arc with soft background dim, ready for Keep Top or Send Bottom.
   */
  public triggerScryPeek(): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;
    this.clearActiveScryToDeck();
    this.finalizeActivePlayback();

    const scryIds = [this.pullNextLibraryCard(), this.pullNextLibraryCard()];
    this.scryCardIds.push(...scryIds);

    const deckOrigin: IVector3 = {
      x: this.deckStack.group.position.x,
      y: this.deckStack.topY,
      z: this.deckStack.group.position.z,
    };
    const scryCenter: IVector3 = { x: -0.25, y: 2.75, z: 1.55 };
    const profile = { ...this.motionProfiles[ECardMotionKind.ScryPeek] };

    const makeScryAnchors = (idx: number): ICardFlightAnchors => {
      const target = evaluateScryArcPose(idx, scryIds.length, scryCenter);
      return {
        startPos: deckOrigin,
        startRot: { x: 0, y: 0, z: Math.PI },
        startScale: { x: 0.94, y: 0.94, z: 0.94 },
        inspectPos: target.position,
        inspectRot: target.rotation,
        inspectScale: target.scale,
        endPos: target.position,
        endRot: target.rotation,
        endScale: target.scale,
      };
    };

    const extraTracks: ISubCardTrack[] = [
      {
        cardId: scryIds[1],
        motionKind: ECardMotionKind.ScryPeek,
        anchors: makeScryAnchors(1),
        profile,
        transferFlags: EBoardCardTransferFlags.None,
        startPoseFlags: ECardPoseFlags.PoseFaceDown,
        endPoseFlags: ECardPoseFlags.PoseBillboard,
        delayMs: 24,
        durationMs: profile.durationMs,
        seed: 1061 + this.vfxCounter,
        hideBeforeStart: true,
      },
    ];

    const names = scryIds.map((id) => this.cards.get(id)?.spec.name ?? id).join(' & ');
    this.emitEvent(
      EGameEventKind.ScryResolved,
      scryIds[0],
      `Scry (×2) inspecting ${names} — choose Keep Top or Send Bottom`,
    );

    this.startPlayback({
      cardId: scryIds[0],
      motionKind: ECardMotionKind.ScryPeek,
      label: 'Scry / Peek (×2)',
      anchors: makeScryAnchors(0),
      profile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: ECardPoseFlags.PoseFaceDown,
      endPoseFlags: ECardPoseFlags.PoseBillboard,
      elapsedMs: 0,
      durationMs: profile.durationMs + 24,
      mainDurationMs: profile.durationMs,
      seed: 1060 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      linkedVfxHandle: null,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
      extraTracks,
    });
  }

  /**
   * Wave 4.6b — Resolves active Scry cards either back to Deck top or underneath Deck bottom.
   */
  public resolveScryChoice(sendToBottom: boolean): void {
    if (this.scryCardIds.length === 0) return;
    this.finalizeActivePlayback();

    const activeIds = [...this.scryCardIds];
    this.scryCardIds.length = 0;

    if (sendToBottom) {
      this.libraryCardIds.push(...activeIds);
    } else {
      this.libraryCardIds.unshift(...activeIds);
    }

    const deckTarget: IVector3 = {
      x: this.deckStack.group.position.x,
      y: sendToBottom ? this.deckStack.bottomY : this.deckStack.topY,
      z: this.deckStack.group.position.z,
    };

    const motionKind = sendToBottom ? ECardMotionKind.ScryToBottom : ECardMotionKind.MulliganReturn;
    const profile = { ...this.motionProfiles[motionKind] };

    const makeResolveAnchors = (id: string): ICardFlightAnchors => {
      const cur = this.cardTransforms.get(id) ?? makeRestingTransform({ x: 0, y: 2.75, z: 1.55 });
      return {
        startPos: { ...cur.position },
        startRot: { ...cur.rotation },
        startScale: { ...cur.scale },
        inspectPos: deckTarget,
        inspectRot: { x: 0, y: 0, z: Math.PI },
        inspectScale: { x: 0.94, y: 0.94, z: 0.94 },
        endPos: deckTarget,
        endRot: { x: 0, y: 0, z: Math.PI },
        endScale: { x: 0.94, y: 0.94, z: 0.94 },
      };
    };

    const extraTracks: ISubCardTrack[] = activeIds.slice(1).map((id, idx) => ({
      cardId: id,
      motionKind,
      anchors: makeResolveAnchors(id),
      profile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: ECardPoseFlags.PoseBillboard,
      endPoseFlags: ECardPoseFlags.PoseFaceDown,
      delayMs: computeStaggerDelayMs(idx + 1, 24, 144),
      durationMs: profile.durationMs,
      seed: 1066 + idx + this.vfxCounter,
      hideOnComplete: true,
    }));

    this.emitEvent(
      EGameEventKind.ScryResolved,
      activeIds[0],
      sendToBottom
        ? 'Scry resolved → Sent 2 cards underneath Deck bottom'
        : 'Scry resolved → Kept 2 cards on top of Deck',
    );

    this.startPlayback({
      cardId: activeIds[0],
      motionKind,
      label: sendToBottom ? 'Scry → Send to Bottom' : 'Scry → Keep on Top',
      anchors: makeResolveAnchors(activeIds[0]),
      profile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: ECardPoseFlags.PoseBillboard,
      endPoseFlags: ECardPoseFlags.PoseFaceDown,
      elapsedMs: 0,
      durationMs: profile.durationMs + extraTracks.length * 24,
      mainDurationMs: profile.durationMs,
      seed: 1065 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      hideMainOnComplete: true,
      linkedVfxHandle: null,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
      extraTracks,
    });
  }

  /**
   * Wave 4.7 — Tutor Card: Deck emits tcg.tutor.pillar; tutored card rises vertically out of
   * Deck -> ~500ms Hero mid-screen Reveal pause with sheen & halo -> arcs cleanly into Hand.
   */
  public triggerTutorCard(): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;
    this.clearActiveScryToDeck();
    this.finalizeActivePlayback();

    const cardId = this.pullNextLibraryCard();
    if (this.handCardIds.length >= 6) {
      const overflow = this.handCardIds.shift()!;
      this.libraryCardIds.push(overflow);
      const hidden = this.makeHiddenLibraryTransform();
      this.cardTransforms.set(overflow, hidden);
      this.applyRigVisuals(overflow, hidden);
    }
    this.handCardIds.push(cardId);
    const handIdx = this.handCardIds.length - 1;
    const endHandPose = evaluateHandFanPose(
      handIdx,
      this.handCardIds.length,
      -1,
      0,
      this.getHandAnchor(),
      DEFAULT_HAND_FAN_CONFIG,
    );

    const deckOrigin: IVector3 = {
      x: this.deckStack.group.position.x,
      y: this.deckStack.topY,
      z: this.deckStack.group.position.z,
    };
    const profile = { ...this.motionProfiles[ECardMotionKind.TutorReveal] };

    const pillarHandle = `tutor_pillar_${this.vfxCounter++}`;
    this.spawnOneShotVfx(
      pillarHandle,
      'tcg.tutor.pillar',
      { x: deckOrigin.x, y: TABLE_Y, z: deckOrigin.z },
      profile.durationMs,
    );

    const cardName = this.cards.get(cardId)?.spec.name ?? cardId;
    this.emitEvent(
      EGameEventKind.CardTutored,
      cardId,
      `Tutored ${cardName} from Library (Light Pillar + Hero Reveal)`,
    );

    this.startPlayback({
      cardId,
      motionKind: ECardMotionKind.TutorReveal,
      label: 'Tutor Card (Hero Reveal)',
      anchors: {
        startPos: deckOrigin,
        startRot: { x: 0, y: 0, z: Math.PI },
        startScale: { x: 0.94, y: 0.94, z: 0.94 },
        inspectPos: { x: -0.15, y: 2.85, z: 1.55 },
        inspectRot: { x: 0.68, y: 0, z: 0 },
        inspectScale: { x: 1.32, y: 1.32, z: 1.32 },
        endPos: endHandPose.position,
        endRot: endHandPose.rotation,
        endScale: endHandPose.scale,
      },
      profile,
      transferFlags: EBoardCardTransferFlags.ToHand,
      startPoseFlags: ECardPoseFlags.PoseFaceDown,
      endPoseFlags: ECardPoseFlags.PoseBillboard,
      elapsedMs: 0,
      durationMs: profile.durationMs,
      seed: 1070 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      linkedVfxHandle: pillarHandle,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
    });
  }

  /**
   * Wave 4.8 — Turn Start / Untap Wave:
   * Radial tabletop sweep (tcg.turn.untap) untapping all friendly board cards simultaneously
   * with 24ms left-to-right stagger + gold/violet rim glint.
   */
  public triggerTurnStartUntap(): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;
    this.clearActiveScryToDeck();
    this.finalizeActivePlayback();

    const occupiedSlots = this.slots
      .filter((s) => s.occupiedCardId !== null)
      .sort((a, b) => a.col - b.col || a.row - b.row);

    if (occupiedSlots.length === 0) {
      this.resetBoardLayout();
      return this.triggerTurnStartUntap();
    }

    // Ensure Ready state on completion (clears Tapped cant cleanly)
    this.cardStateFlags = (this.cardStateFlags & ~ECardStateFlags.Tapped) | ECardStateFlags.Ready;

    const profile = { ...this.motionProfiles[ECardMotionKind.UntapWave] };
    const waveHandle = `turn_untap_${this.vfxCounter++}`;
    this.spawnOneShotVfx(
      waveHandle,
      'tcg.turn.untap',
      { x: -0.45, y: TABLE_Y, z: -0.46 },
      Math.max(760, profile.durationMs + 220),
    );

    const buildUntapAnchors = (slot: IBoardSlot): ICardFlightAnchors => {
      const cardId = slot.occupiedCardId!;
      const cur = this.cardTransforms.get(cardId);
      const isStandee = cur ? hasFlag(cur.poseFlags, ECardPoseFlags.PoseStandee) : false;
      const restPos: IVector3 = cur
        ? { ...cur.position }
        : { x: slot.position.x, y: CARD_REST_Y, z: slot.position.z };
      const baseRotX = isStandee ? Math.PI * 0.5 : 0;
      const startYaw = cur && cur.rotation.y < -0.1 ? cur.rotation.y : -Math.PI * 0.5;
      return {
        startPos: restPos,
        startRot: { x: baseRotX, y: startYaw, z: 0 },
        startScale: { x: 1, y: 1, z: 1 },
        inspectPos: restPos,
        inspectRot: { x: baseRotX, y: 0, z: 0 },
        inspectScale: { x: 1, y: 1, z: 1 },
        endPos: restPos,
        endRot: { x: baseRotX, y: 0, z: 0 },
        endScale: { x: 1, y: 1, z: 1 },
      };
    };

    const firstSlot = occupiedSlots[0];
    const firstId = firstSlot.occupiedCardId!;
    const firstPose = this.cardTransforms.get(firstId)?.poseFlags ?? ECardPoseFlags.PoseFlat;

    const extraTracks: ISubCardTrack[] = [];
    let totalDurationMs = profile.durationMs;
    for (let i = 1; i < occupiedSlots.length; i++) {
      const slot = occupiedSlots[i];
      const cid = slot.occupiedCardId!;
      const delayMs = computeStaggerDelayMs(i, 24, 144);
      totalDurationMs = Math.max(totalDurationMs, delayMs + profile.durationMs);
      const pFlags = this.cardTransforms.get(cid)?.poseFlags ?? ECardPoseFlags.PoseFlat;
      extraTracks.push({
        cardId: cid,
        motionKind: ECardMotionKind.UntapWave,
        anchors: buildUntapAnchors(slot),
        profile,
        transferFlags: EBoardCardTransferFlags.None,
        startPoseFlags: pFlags,
        endPoseFlags: pFlags,
        delayMs,
        durationMs: profile.durationMs,
        seed: 1080 + i + this.vfxCounter,
      });
    }

    this.emitEvent(
      EGameEventKind.TurnUntapped,
      firstId,
      `Turn Start Untap Wave — untapped ${occupiedSlots.length} board cards (24ms L→R stagger)`,
    );

    this.startPlayback({
      cardId: firstId,
      motionKind: ECardMotionKind.UntapWave,
      label: 'Turn Start / Untap Wave',
      anchors: buildUntapAnchors(firstSlot),
      profile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: firstPose,
      endPoseFlags: firstPose,
      elapsedMs: 0,
      durationMs: totalDurationMs,
      mainDurationMs: profile.durationMs,
      seed: 1080 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      linkedVfxHandle: waveHandle,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
      extraTracks,
    });
  }

  /**
   * Wave 4.9 — Turn Phase Divider Strip Transition (Main / Combat / End).
   */
  public setTurnPhase(phase: ETurnPhase): void {
    if (this.turnPhase === phase) {
      this.phaseTransitionProgress = this.reducedMotion ? 1.0 : 0.0;
    } else {
      this.fromTurnPhase = this.turnPhase;
      this.turnPhase = phase;
      this.phaseTransitionProgress = this.reducedMotion ? 1.0 : 0.0;
    }
    this.phaseDividerMat.uniforms.uFromPhase.value = this.fromTurnPhase;
    this.phaseDividerMat.uniforms.uToPhase.value = this.turnPhase;
    this.phaseDividerMat.uniforms.uTransition.value = this.phaseTransitionProgress;

    const phaseName =
      phase === ETurnPhase.Combat ? 'Combat' : phase === ETurnPhase.End ? 'End' : 'Main';
    this.emitEvent(
      EGameEventKind.PhaseChanged,
      this.selectedCardId,
      `Phase Divider transitioned → ${phaseName} Phase`,
    );
    this.emitTelemetry(true);
  }

  // -------------------------------------------------------------------------
  // Playback, Seeking, Energy Family, Budget Tier & Tuning API
  // -------------------------------------------------------------------------

  private startPlayback(pb: IActiveCardPlayback): void {
    if (
      pb.motionKind !== ECardMotionKind.ScryPeek &&
      pb.motionKind !== ECardMotionKind.ScryToBottom &&
      this.scryCardIds.length > 0
    ) {
      this.clearActiveScryToDeck();
    }
    this.finalizeActivePlayback(pb.linkedVfxHandle);

    this.activePlayback = pb;
    const cuePos: IVector3 =
      pb.motionKind === ECardMotionKind.PlaceSlam || pb.motionKind === ECardMotionKind.FlipReveal
        ? { x: pb.anchors.endPos.x, y: TABLE_Y, z: pb.anchors.endPos.z }
        : { x: pb.anchors.startPos.x, y: pb.anchors.startPos.y, z: pb.anchors.startPos.z };
    const cueTargetPos: IVector3 =
      pb.motionKind === ECardMotionKind.AttackLunge
        ? { x: pb.anchors.inspectPos.x, y: pb.anchors.inspectPos.y, z: pb.anchors.inspectPos.z }
        : pb.motionKind === ECardMotionKind.DestroyToGraveyard ||
            pb.motionKind === ECardMotionKind.DiscardToGraveyard ||
            pb.motionKind === ECardMotionKind.MillToGraveyard
          ? {
              x: this.graveyardStack.position.x,
              y: TABLE_Y,
              z: this.graveyardStack.position.z,
            }
          : { x: pb.anchors.endPos.x, y: pb.anchors.endPos.y, z: pb.anchors.endPos.z };

    const stackLookup = pb.stackLinks
      ? (stackIdx: number) => {
          const link = pb.stackLinks?.[stackIdx];
          if (!link) return null;
          const anchor = computeStackSlotAnchor(stackIdx, pb.stackLinks!.length, DEFAULT_SPELL_STACK_LAYOUT);
          const targetPos =
            link.counterTargetStackIndex >= 0 && link.counterTargetStackIndex < pb.stackLinks!.length
              ? computeStackSlotAnchor(
                  link.counterTargetStackIndex,
                  pb.stackLinks!.length,
                  DEFAULT_SPELL_STACK_LAYOUT,
                ).position
              : link.targetPosition;
          const vfxEffectSlug =
            link.spellSlug === 'spell.buff_heal'
              ? 'tcg.spell.buff'
              : link.isCounter
                ? 'tcg.spell.counter'
                : 'tcg.spell.cast';
          return {
            position: anchor.position,
            targetPosition: targetPos,
            energyFamily: link.energyFamily,
            vfxEffectSlug,
          };
        }
      : undefined;

    this.tweenController.startSequence({
      subject: pb.cardId,
      motionKind: pb.motionKind,
      profile: pb.profile,
      rarityTier: this.rarityTier,
      energyFamily: this.energyFamily,
      reverse: pb.useReverseTween,
      seed: pb.seed,
      startPaused: this.paused,
      position: cuePos,
      targetPosition: cueTargetPos,
      isCounterSpell: pb.isCounterSpell,
      stackLinks: pb.stackLinks,
      stackLookup,
    });

    const allowReducedCrossfade =
      pb.motionKind === ECardMotionKind.FlipReveal ||
      pb.motionKind === ECardMotionKind.BanishDissolve ||
      pb.motionKind === ECardMotionKind.SpellChainStack;
    if (this.reducedMotion && !allowReducedCrossfade) {
      this.seekProgress(1.0);
    } else {
      this.evaluateActivePlayback();
    }
    this.emitTelemetry(true);
  }

  private spawnOneShotVfx(
    handle: string,
    effectSlug: string,
    position: IVector3,
    durationMs: number,
  ): void {
    const inst: IVfxInstance = {
      handle,
      slug: effectSlug,
      pack: TCG_VFX_PACK,
      style: { scale: 1.0, tint: { r: 1, g: 1, b: 1, a: 1 }, speed: 1.0, opacity: 1.0 },
      startedAt: this.globalClockMs,
      elapsedMs: 0,
      durationMs,
      position: { ...position },
      progress: 0,
    };
    this.vfxRealizer.spawn(inst, effectSlug);
    this.oneShotVfx.set(handle, { instance: inst, effectSlug });
  }

  public setEnergyFamily(family: EVfxEnergyFamily): void {
    this.energyFamily = family;
    this.vfxRealizer.setEnergyFamily(family);
    this.crystalGhost.setEnergyFamily(family);
    this.deckStack.setEnergyFamily(family);
    this.graveyardStack.setEnergyFamily(family);
    this.targetingArc.setEnergyFamily(family);

    const palette = resolveEnergyPalette(family);
    for (const s of this.slots) {
      applyPaletteToMaterial(s.highlightMat, palette);
    }
    for (const [id, tf] of this.cardTransforms.entries()) {
      this.applyRigVisuals(id, tf);
    }
    this.syncPersistentHeroVfx();
    this.emitTelemetry(true);
  }

  public setDetailTier(tier: EDetailTier): void {
    this.detailTier = tier;
    this.vfxRealizer.setDetailTier(tier);
    const enableShadows = !this.isSoftwareGl && tier === EDetailTier.High;
    this.renderer.shadowMap.enabled = enableShadows;
    if (this.keyLight) {
      this.keyLight.castShadow = enableShadows;
    }
    this.emitTelemetry(true);
  }

  /**
   * Sandbox Stress Bench — "12-Card Board Wipe":
   * Simultaneously fires 3 AoE impacts, 6 lightning/spell ribbons, 8 board card
   * destructions to Graveyard, and 4 library draws into Hand using pre-allocated
   * pools (zero runtime GPU allocations, proving budget stealing + leak hygiene).
   */
  public triggerBoardWipeStressTest(): void {
    this.dragValidity = EDragValidity.None;
    this.crystalGhost.mesh.visible = false;
    this.targetingArc.hide();
    this.clearActiveScryToDeck();
    this.finalizeActivePlayback();

    for (const handle of Array.from(this.oneShotVfx.keys())) {
      this.vfxRealizer.despawn(handle, 0);
      this.oneShotVfx.delete(handle);
    }

    // Reset zones deterministically across all 12 pre-allocated cards
    this.boardCardIds.clear();
    this.handCardIds.length = 0;
    this.libraryCardIds.length = 0;
    this.graveyardCardIds.length = 0;
    for (const s of this.slots) {
      s.occupiedCardId = null;
      s.highlightMat.uniforms.uState.value = ESlotHighlightState.Idle;
    }

    const allCardIds = SANDBOX_CARD_CATALOG.map((c) => c.id);
    const boardIds = allCardIds.slice(0, 8);
    const drawIds = allCardIds.slice(8, 12);
    const boardSlotIndices = [0, 1, 2, 3, 4, 5, 6, 7];

    // Place 8 cards onto Attack + Allies rows as board wipe victims
    const victimStartPos: IVector3[] = [];
    for (let i = 0; i < boardIds.length; i++) {
      const cardId = boardIds[i];
      const slot = this.slots[boardSlotIndices[i]];
      const startPos: IVector3 = { x: slot.position.x, y: CARD_REST_Y, z: slot.position.z };
      victimStartPos.push(startPos);
      const tf = makeRestingTransform(startPos, ECardPoseFlags.PoseFlat);
      this.cardTransforms.set(cardId, tf);
      this.applyRigVisuals(cardId, tf);
      // ORC Event Law: mutate zone membership immediately -> Graveyard
      this.graveyardCardIds.push(cardId);
    }

    // Prepare 4 draws from Library -> Hand
    for (let i = 0; i < drawIds.length; i++) {
      const cardId = drawIds[i];
      const hiddenTf = this.makeHiddenLibraryTransform();
      this.cardTransforms.set(cardId, hiddenTf);
      this.applyRigVisuals(cardId, hiddenTf);
      this.handCardIds.push(cardId);
    }
    this.selectedCardId = drawIds[0] ?? boardIds[0];

    // 1) 3 Simultaneous AoE Impacts (Poison Cloud + Fireball Blast + Center Shockwave)
    const poisonHandle = `stress_poison_${this.vfxCounter++}`;
    this.vfxRealizer.setRecipeAnchors(
      poisonHandle,
      { x: -2.25, y: TABLE_Y, z: -1.44 },
      { x: -2.25, y: TABLE_Y, z: -1.44 },
      4001 + this.vfxCounter,
    );
    this.spawnOneShotVfx(
      poisonHandle,
      'tcg.spell.poison_cloud',
      { x: -2.25, y: TABLE_Y, z: -1.44 },
      1350,
    );

    const fireballSpec =
      this.spellSpecs.find((s) => s.slug === 'spell.fireball') ?? this.spellSpecs[0];
    const fireballHandle = `stress_fireball_${this.vfxCounter++}`;
    this.vfxRealizer.setSpellConfig(
      fireballHandle,
      fireballSpec,
      { x: 0.45, y: CARD_REST_Y + 0.35, z: 1.5 },
      { x: 0.45, y: CARD_REST_Y + 0.14, z: -1.44 },
      4100 + this.vfxCounter,
    );
    this.spawnOneShotVfx(
      fireballHandle,
      'tcg.spell.cast',
      { x: 0.45, y: CARD_REST_Y + 0.35, z: 1.5 },
      1150,
    );

    const shockHandle = `stress_aoe_shock_${this.vfxCounter++}`;
    this.spawnOneShotVfx(
      shockHandle,
      'tcg.landing.shockwave',
      { x: -0.45, y: TABLE_Y, z: -0.95 },
      920,
    );

    // 2) 6 Simultaneous Lightning & Spell Ribbons across board pairs
    const lightningSpec =
      this.spellSpecs.find((s) => s.slug === 'spell.lightning_bolt') ?? this.spellSpecs[0];
    const lightningPairs: Array<[number, number]> = [
      [0, 5],
      [2, 7],
      [3, 4],
    ];
    for (let i = 0; i < lightningPairs.length; i++) {
      const [aIdx, bIdx] = lightningPairs[i];
      const a = victimStartPos[aIdx];
      const b = victimStartPos[bIdx];
      const h = `stress_bolt_${i}_${this.vfxCounter++}`;
      this.vfxRealizer.setSpellConfig(
        h,
        lightningSpec,
        { x: a.x, y: a.y + 0.22, z: a.z },
        { x: b.x, y: b.y + 0.18, z: b.z },
        4200 + i * 37 + this.vfxCounter,
      );
      this.spawnOneShotVfx(h, 'tcg.spell.cast', a, 1050);
    }

    const ribbonPairs: Array<[number, number]> = [
      [4, 1],
      [6, 2],
      [7, 0],
    ];
    for (let i = 0; i < ribbonPairs.length; i++) {
      const [aIdx, bIdx] = ribbonPairs[i];
      const a = victimStartPos[aIdx];
      const b = victimStartPos[bIdx];
      const h = `stress_ribbon_${i}_${this.vfxCounter++}`;
      this.vfxRealizer.setRibbonAnchors(
        h,
        { x: a.x, y: a.y + 0.24, z: a.z },
        { x: b.x, y: b.y + 0.2, z: b.z },
        1.25 + i * 0.18,
        (i - 1) * 0.45,
      );
      this.spawnOneShotVfx(h, 'tcg.spell.ribbon', a, 1100);
    }

    // 3) 8 Simultaneous Board Destructions -> Graveyard + 4 Simultaneous Deck -> Hand Draws
    const destroyProfile = { ...this.motionProfiles[ECardMotionKind.DestroyToGraveyard] };
    const drawProfile = { ...this.motionProfiles[ECardMotionKind.DrawReveal] };
    const deckStart: IVector3 = {
      x: this.deckStack.group.position.x,
      y: this.deckStack.topY + 0.04,
      z: this.deckStack.group.position.z,
    };
    const handAnchor = this.getHandAnchor();

    const makeGyPos = (stackDepth: number): IVector3 => ({
      x: this.graveyardStack.position.x,
      y: this.graveyardStack.getLandingY(stackDepth),
      z: this.graveyardStack.position.z,
    });

    const primaryGyPos = makeGyPos(1);
    const primaryAnchors: ICardFlightAnchors = {
      startPos: { ...victimStartPos[0] },
      startRot: { x: 0, y: 0, z: 0 },
      startScale: { x: 1, y: 1, z: 1 },
      inspectPos: primaryGyPos,
      inspectRot: { x: 0, y: 0, z: 0 },
      inspectScale: { x: 0.88, y: 0.88, z: 0.88 },
      endPos: primaryGyPos,
      endRot: { x: 0, y: 0, z: 0 },
      endScale: { x: 0.88, y: 0.88, z: 0.88 },
    };

    const extraTracks: ISubCardTrack[] = [];

    // Remaining 7 board card destructions
    for (let i = 1; i < boardIds.length; i++) {
      const gyPos = makeGyPos(i + 1);
      extraTracks.push({
        cardId: boardIds[i],
        motionKind: ECardMotionKind.DestroyToGraveyard,
        anchors: {
          startPos: { ...victimStartPos[i] },
          startRot: { x: 0, y: 0, z: 0 },
          startScale: { x: 1, y: 1, z: 1 },
          inspectPos: gyPos,
          inspectRot: { x: 0, y: 0, z: 0 },
          inspectScale: { x: 0.88, y: 0.88, z: 0.88 },
          endPos: gyPos,
          endRot: { x: 0, y: 0, z: 0 },
          endScale: { x: 0.88, y: 0.88, z: 0.88 },
        },
        profile: destroyProfile,
        transferFlags: EBoardCardTransferFlags.None,
        startPoseFlags: ECardPoseFlags.PoseFlat,
        endPoseFlags: ECardPoseFlags.PoseFlat,
        delayMs: i * 35,
        durationMs: 880,
        seed: 5100 + i * 29,
      });
    }

    // 4 simultaneous draws from Deck -> Hand
    for (let i = 0; i < drawIds.length; i++) {
      const fanTarget = evaluateHandFanPose(
        i,
        drawIds.length,
        -1,
        0,
        handAnchor,
        DEFAULT_HAND_FAN_CONFIG,
      );
      const inspectPos: IVector3 = {
        x: (i - 1.5) * 1.15,
        y: 2.35,
        z: 1.55,
      };
      extraTracks.push({
        cardId: drawIds[i],
        motionKind: ECardMotionKind.DrawReveal,
        anchors: {
          startPos: { ...deckStart },
          startRot: { x: 0, y: Math.PI, z: 0 },
          startScale: { x: 0.92, y: 0.92, z: 0.92 },
          inspectPos,
          inspectRot: { x: -0.62, y: 0, z: 0 },
          inspectScale: { x: 1.06, y: 1.06, z: 1.06 },
          endPos: { ...fanTarget.position },
          endRot: { ...fanTarget.rotation },
          endScale: { ...fanTarget.scale },
        },
        profile: { ...drawProfile, durationMs: 1020 },
        transferFlags: EBoardCardTransferFlags.ToHand,
        startPoseFlags: ECardPoseFlags.PoseFaceDown,
        endPoseFlags: ECardPoseFlags.PoseBillboard,
        delayMs: 140 + i * 95,
        durationMs: 1020,
        seed: 5300 + i * 41,
        hideBeforeStart: true,
      });

      const drawSparkHandle = `stress_draw_spark_${i}_${this.vfxCounter++}`;
      this.spawnOneShotVfx(drawSparkHandle, 'tcg.draw.spark', deckStart, 720 + i * 95);
    }

    if (!this.reducedMotion) {
      this.cameraTrauma = Math.min(1, this.cameraTrauma + 0.62);
    }

    this.emitEvent(
      EGameEventKind.SpellImpact,
      boardIds[0],
      'Stress Test: 12-Card Board Wipe (3 AoE + 6 Ribbons + 8 Destroys + 4 Draws)',
    );

    this.startPlayback({
      cardId: boardIds[0],
      motionKind: ECardMotionKind.DestroyToGraveyard,
      label: 'Stress Test: 12-Card Board Wipe',
      anchors: primaryAnchors,
      profile: destroyProfile,
      transferFlags: EBoardCardTransferFlags.None,
      startPoseFlags: ECardPoseFlags.PoseFlat,
      endPoseFlags: ECardPoseFlags.PoseFlat,
      elapsedMs: 0,
      durationMs: 1620,
      mainDurationMs: 880,
      seed: 5001 + this.vfxCounter,
      completed: false,
      slamVfxFired: false,
      revealSigilFired: false,
      cameraShakeFired: false,
      graveyardSettleFired: false,
      linkedVfxHandle: poisonHandle,
      defenderCardId: null,
      defenderHomePos: null,
      defenderHomeRot: null,
      defenderPoseFlags: ECardPoseFlags.PoseFlat,
      buffTargetCardId: null,
      buffHomePos: null,
      buffHomeRot: null,
      buffPoseFlags: ECardPoseFlags.PoseFlat,
      extraTracks,
    });
  }

  public setReducedMotion(enabled: boolean): void {
    this.reducedMotion = enabled;
    this.tweenController.setReducedMotion(enabled);
    if (
      enabled &&
      this.activePlayback &&
      this.activePlayback.motionKind !== ECardMotionKind.FlipReveal &&
      this.activePlayback.motionKind !== ECardMotionKind.BanishDissolve &&
      this.activePlayback.motionKind !== ECardMotionKind.SpellChainStack
    ) {
      this.seekProgress(1.0);
    } else if (this.activePlayback?.motionKind === ECardMotionKind.SpellChainStack) {
      this.evaluateActivePlayback();
    }
    this.emitTelemetry(true);
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.tweenController.pause();
    } else {
      this.tweenController.resume();
    }
    this.emitTelemetry(true);
  }

  public setTimescale(scale: number): void {
    this.timescale = Math.max(0.1, Math.min(2.0, scale));
    this.emitTelemetry(true);
  }

  public seekProgress(progress01: number): void {
    const p = Math.max(0, Math.min(1, progress01));
    if (!this.activePlayback) {
      this.triggerDraw();
    }
    if (this.activePlayback) {
      // Drive the ORC TweenEngine playback directly via playback.seek(ms)
      this.tweenController.seekProgress(p, this.paused);
      this.activePlayback.elapsedMs = p * this.activePlayback.durationMs;
      this.activePlayback.completed = p >= 1;

      if (this.activePlayback.linkedVfxHandle) {
        const tracker = this.oneShotVfx.get(this.activePlayback.linkedVfxHandle);
        if (tracker) {
          tracker.instance.progress = p;
          tracker.instance.elapsedMs = p * tracker.instance.durationMs;
          this.vfxRealizer.update(tracker.instance);
        }
      }

      this.evaluateActivePlayback();
      this.emitTelemetry(true);
    }
  }

  public stepFrame(deltaProgress = 0.05): void {
    this.paused = true;
    const cur = this.activePlayback
      ? this.activePlayback.elapsedMs / Math.max(1, this.activePlayback.durationMs)
      : 0;
    const next = cur >= 0.999 ? 0 : Math.min(1, cur + deltaProgress);
    this.seekProgress(next);
  }

  public updateMotionProfiles(
    profiles: Record<number, ICardMotionProfile>,
    auraIntensity: number,
    ribbonWidth: number,
  ): void {
    this.motionProfiles = profiles;
    this.auraIntensity = auraIntensity;
    this.ribbonWidth = ribbonWidth;
    this.vfxRealizer.setTuningParams(auraIntensity, ribbonWidth);
  }

  public resetCamera(): void {
    this.cameraResetActive = true;
  }

  private evaluateActivePlayback(): void {
    const pb = this.activePlayback;
    if (!pb) return;

    const progress = Math.max(0, Math.min(1, pb.elapsedMs / Math.max(1, pb.durationMs)));

    // 3-Spell LIFO Chain / Stack Choreography (floating Z-layered stack + glowing tether ribbons)
    if (pb.motionKind === ECardMotionKind.SpellChainStack && pb.stackLinks) {
      const frame = evaluateSpellStackFrame(
        progress,
        pb.stackLinks,
        this.reducedMotion,
        DEFAULT_SPELL_STACK_LAYOUT,
      );
      const timeSec = this.globalClockMs * 0.001;
      for (let i = 0; i < frame.items.length; i++) {
        const item = frame.items[i];
        this.cardTransforms.set(item.cardId, item.transform);
        this.applyRigVisuals(item.cardId, item.transform);

        const tether = this.stackTethers[i];
        if (tether) {
          const visible = item.tetherOpacity > 0.02;
          tether.mesh.visible = visible;
          if (visible) {
            const segs = 24;
            const arcLift = item.index === 2 ? 0.55 : 0.72 + item.index * 0.14;
            const lateral = (item.index - 1) * 0.34;
            const sampleCount = writeArcSamplesInPlace(
              item.tetherStart,
              item.tetherEnd,
              arcLift,
              lateral,
              segs,
              this.stackRibbonPos,
              this.stackRibbonTan,
              this.stackRibbonNorm,
              this.stackRibbonBin,
              this.stackRibbonAlong,
            );
            const halfWidth = 0.075 + item.focusMix * 0.055;
            tether.buffer.writeFromFlatArrays(
              this.stackRibbonPos,
              this.stackRibbonTan,
              this.stackRibbonBin,
              this.stackRibbonAlong,
              sampleCount,
              halfWidth,
              ERibbonLateralMode.Billboard,
              true,
            );
            applyPaletteToMaterial(tether.mat, resolveEnergyPalette(item.energyFamily));
            tether.mat.uniforms.uTime.value = timeSec;
            tether.mat.uniforms.uElapsedMs.value = this.globalClockMs;
            tether.mat.uniforms.uViewportHeight.value = Math.max(1, this.container.clientHeight);
            tether.mat.uniforms.uOpacity.value = item.tetherOpacity;
            // Full continuous span from floating spell card to target (attackDecay stays at 1.0)
            tether.mat.uniforms.uProgress.value = 0.45 + item.tetherProgress * 0.12;
            tether.mat.uniforms.uIntensity.value =
              (0.95 + item.focusMix * 0.65) * this.auraIntensity;
          }
        }
      }
      for (let i = frame.items.length; i < this.stackTethers.length; i++) {
        this.stackTethers[i].mesh.visible = false;
      }

      if (progress >= 1 && !pb.completed) {
        pb.completed = true;
        this.syncGraveyardPileVisuals();
      }
      return;
    }

    // Ensure stack tethers stay hidden for non-stack sequences
    for (let i = 0; i < this.stackTethers.length; i++) {
      this.stackTethers[i].mesh.visible = false;
    }

    const mainDur = pb.mainDurationMs ?? pb.durationMs;
    const mainProgress = Math.max(0, Math.min(1, pb.elapsedMs / Math.max(1, mainDur)));
    const tf = evaluateCardFlightPose(
      {
        progress: mainProgress,
        elapsedMs: Math.min(pb.elapsedMs, mainDur),
        durationMs: mainDur,
        seed: pb.seed,
        reducedMotion: this.reducedMotion,
        transferFlags: pb.transferFlags,
        startPoseFlags: pb.startPoseFlags,
        endPoseFlags: pb.endPoseFlags,
        startGhostMix: pb.startGhostMix,
        endGhostMix: pb.endGhostMix,
        rarityTier: this.rarityTier,
      },
      pb.anchors,
      pb.profile,
    );
    if (pb.hideMainOnComplete && mainProgress >= 1) {
      tf.opacity = 0;
    }

    this.cardTransforms.set(pb.cardId, tf);
    this.applyRigVisuals(pb.cardId, tf);

    // Update live 3D Curve & Trajectory Debug Overlay spec
    this.lastTrajectorySpec = resolveFlightDebugTrajectory(
      pb.anchors,
      pb.profile,
      mainProgress,
    );
    this.trajectoryDebug.update(this.lastTrajectorySpec);

    // Evaluate any parallel or staggered multi-card Wave 4 choreography sub-tracks
    if (pb.extraTracks) {
      for (const track of pb.extraTracks) {
        const localElapsed = pb.elapsedMs - track.delayMs;
        if (localElapsed <= 0) {
          if (track.hideBeforeStart) {
            const hidden = this.makeHiddenLibraryTransform();
            this.cardTransforms.set(track.cardId, hidden);
            this.applyRigVisuals(track.cardId, hidden);
          } else {
            const preTf = evaluateCardFlightPose(
              {
                progress: 0,
                elapsedMs: 0,
                durationMs: track.durationMs,
                seed: track.seed,
                reducedMotion: this.reducedMotion,
                transferFlags: track.transferFlags,
                startPoseFlags: track.startPoseFlags,
                endPoseFlags: track.endPoseFlags,
              },
              track.anchors,
              track.profile,
            );
            this.cardTransforms.set(track.cardId, preTf);
            this.applyRigVisuals(track.cardId, preTf);
          }
          continue;
        }
        const tp = Math.max(0, Math.min(1, localElapsed / Math.max(1, track.durationMs)));
        const subTf = evaluateCardFlightPose(
          {
            progress: tp,
            elapsedMs: Math.min(localElapsed, track.durationMs),
            durationMs: track.durationMs,
            seed: track.seed,
            reducedMotion: this.reducedMotion,
            transferFlags: track.transferFlags,
            startPoseFlags: track.startPoseFlags,
            endPoseFlags: track.endPoseFlags,
          },
          track.anchors,
          track.profile,
        );
        if (track.hideOnComplete && tp >= 1) {
          subTf.opacity = 0;
        }
        this.cardTransforms.set(track.cardId, subTf);
        this.applyRigVisuals(track.cardId, subTf);
      }
    }

    // Physical Deck Riffle / Shuffle Pulse window (Mulligan)
    if (pb.deckRiffleWindow) {
      const rw = pb.deckRiffleWindow;
      const riffleLocal = (pb.elapsedMs - rw.startMs) / Math.max(1, rw.durationMs);
      if (riffleLocal > 0 && riffleLocal < 1) {
        this.deckStack.setRiffleProgress(riffleLocal, this.reducedMotion);
        if (!rw.vfxFired) {
          rw.vfxFired = true;
          const shufHandle = `deck_shuffle_${this.vfxCounter++}`;
          this.spawnOneShotVfx(
            shufHandle,
            'tcg.deck.shuffle',
            {
              x: this.deckStack.group.position.x,
              y: TABLE_Y,
              z: this.deckStack.group.position.z,
            },
            rw.durationMs + 120,
          );
        }
      } else {
        this.deckStack.setRiffleProgress(0, this.reducedMotion);
      }
    } else {
      this.deckStack.setRiffleProgress(0, this.reducedMotion);
    }

    // Note: Slam impact shockwave, Mythic apex charge pillar, FlipReveal sigil,
    // Destroy/Banish/Graveyard VFX are now dispatched deterministically by
    // TweenEngine `TWEEN_STEP_KIND_CUE` beats via `CueRouter` -> `TcgVfxRealizer.handleTimelineCue`.

    // Wave 3 Defender Recoil Flash (seekable during AttackLunge or offensive SpellCast)
    if (pb.defenderCardId && pb.defenderHomePos && pb.defenderHomeRot) {
      const recoilProgress =
        pb.motionKind === ECardMotionKind.AttackLunge
          ? progress
          : Math.max(0, (progress - 0.60) / 0.40) * 0.52 + (progress >= 0.60 ? 0.48 : 0);
      const attackDir: IVector3 = {
        x: pb.defenderHomePos.x - pb.anchors.startPos.x,
        y: 0,
        z: pb.defenderHomePos.z - pb.anchors.startPos.z,
      };
      const defTf = evaluateDefenderRecoilPose(
        recoilProgress,
        pb.defenderHomePos,
        pb.defenderHomeRot,
        attackDir,
        this.reducedMotion,
        pb.defenderPoseFlags,
      );
      this.cardTransforms.set(pb.defenderCardId, defTf);
      this.applyRigVisuals(pb.defenderCardId, defTf);
    }

    // Wave 3 Buff / Heal Target Power Swell (1.0 -> 1.12 -> 1.0)
    if (pb.buffTargetCardId && pb.buffHomePos && pb.buffHomeRot) {
      const swellTf = evaluateBuffSwellPose(
        progress,
        pb.buffHomePos,
        pb.buffHomeRot,
        this.reducedMotion,
        pb.buffPoseFlags,
      );
      this.cardTransforms.set(pb.buffTargetCardId, swellTf);
      this.applyRigVisuals(pb.buffTargetCardId, swellTf);
    }

    if (progress >= 1 && !pb.completed) {
      pb.completed = true;
      this.syncGraveyardPileVisuals();
    }
  }

  // -------------------------------------------------------------------------
  // Render Loop (Software-WebGL Safe with afterDraw Pacing)
  // -------------------------------------------------------------------------

  private startLoop(): void {
    const tick = () => {
      if (this.disposed) return;

      const now = performance.now();
      const rawDtMs = Math.min(64, Math.max(0, now - this.lastPerfMs));
      this.lastPerfMs = now;
      const dtMs = this.paused ? 0 : rawDtMs * this.timescale;
      const dtSec = dtMs * 0.001;

      this.stepSimulation(dtMs, dtSec, rawDtMs * 0.001);
      this.vfxRealizer.flushMotes();
      this.renderer.render(this.scene, this.camera);

      // Update live rolling perf metrics & capture initial GPU memory baseline once
      if (rawDtMs > 0.5) {
        this.smoothedFrameMs = this.smoothedFrameMs * 0.86 + rawDtMs * 0.14;
      }
      this.lastDrawCalls = this.renderer.info.render.calls;
      this.lastTriangles = this.renderer.info.render.triangles;
      if (this.baselineGeometries < 0) {
        this.baselineGeometries = this.renderer.info.memory.geometries;
        this.baselineTextures = this.renderer.info.memory.textures;
      }

      if (this.isSoftwareGl) {
        this.afterDraw(tick);
      } else {
        this.frameId = requestAnimationFrame(tick);
      }
    };

    if (this.isSoftwareGl) {
      this.frameId = window.setTimeout(tick, 16);
    } else {
      this.frameId = requestAnimationFrame(tick);
    }
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private stepSimulation(dtMs: number, _dtSec: number, unpausedDtSec: number): void {
    this.globalClockMs += dtMs;
    const timeSec = this.globalClockMs * 0.001;

    // Undo previous frame's additive camera impulse & micro-shake before OrbitControls updates
    if (
      this.appliedCamOffsetPos.x !== 0 ||
      this.appliedCamOffsetPos.y !== 0 ||
      this.appliedCamOffsetPos.z !== 0
    ) {
      this.camera.position.sub(this.appliedCamOffsetPos);
      this.appliedCamOffsetPos.set(0, 0, 0);
    }
    if (this.appliedCamRollOffset !== 0) {
      this.camera.rotation.z -= this.appliedCamRollOffset;
      this.appliedCamRollOffset = 0;
    }
    if (this.cameraShakeOffsetY !== 0) {
      this.camera.position.y -= this.cameraShakeOffsetY;
      this.cameraShakeOffsetY = 0;
    }

    if (this.cameraResetActive) {
      const k = 1 - Math.exp(-7 * unpausedDtSec);
      this.camera.position.lerp(DEFAULT_CAMERA_POS, k);
      this.controls.target.lerp(DEFAULT_CAMERA_TARGET, k);
      if (
        this.camera.position.distanceTo(DEFAULT_CAMERA_POS) < 0.02 &&
        this.controls.target.distanceTo(DEFAULT_CAMERA_TARGET) < 0.02
      ) {
        this.camera.position.copy(DEFAULT_CAMERA_POS);
        this.controls.target.copy(DEFAULT_CAMERA_TARGET);
        this.cameraResetActive = false;
      }
    }
    this.controls.update();

    // Apply additive-only `camera-impulse` micro-drama from TweenEngine (automatically zeroed under reducedMotion)
    const camImp = this.tweenController.getCameraImpulse();
    if (!this.reducedMotion) {
      if (
        Math.abs(camImp.posOffset.x) > 0.0001 ||
        Math.abs(camImp.posOffset.y) > 0.0001 ||
        Math.abs(camImp.posOffset.z) > 0.0001
      ) {
        this.appliedCamOffsetPos.set(
          camImp.posOffset.x,
          camImp.posOffset.y,
          camImp.posOffset.z,
        );
        this.camera.position.add(this.appliedCamOffsetPos);
      }
      if (Math.abs(camImp.rollOffset) > 0.00005) {
        this.appliedCamRollOffset = camImp.rollOffset;
        this.camera.rotation.z += this.appliedCamRollOffset;
      }
    }
    const targetFovOffset = this.reducedMotion ? 0 : camImp.fovOffset;
    if (Math.abs(targetFovOffset - this.appliedCamFovOffset) > 0.001) {
      this.appliedCamFovOffset = targetFovOffset;
      this.camera.fov = this.baseCameraFov + targetFovOffset;
      this.camera.updateProjectionMatrix();
    }

    // Subtle damped 1–2mm tabletop micro-thump on Slam / Combat Clash (blends TweenEngine 'vfx' Shake drive + trauma)
    const tweenVfxShakeY = this.tweenController.getSnapshot().vfx.cameraShake.y * 0.42;
    if ((this.cameraTrauma > 0.005 || Math.abs(tweenVfxShakeY) > 0.0005) && !this.reducedMotion) {
      this.cameraTrauma = Math.max(0, this.cameraTrauma - unpausedDtSec * 3.8);
      this.cameraShakeOffsetY =
        Math.sin(timeSec * 52.0) * this.cameraTrauma * this.cameraTrauma * 0.14 + tweenVfxShakeY;
      this.camera.position.y += this.cameraShakeOffsetY;
    }

    // Deck hover peek & Graveyard spectral rim tick
    const deckTarget = this.hoveredDeck ? 1 : 0;
    this.deckHoverAmount += (deckTarget - this.deckHoverAmount) * Math.min(1, unpausedDtSec * 12);
    this.deckStack.setHoverAmount(this.deckHoverAmount, timeSec);
    const gyPulse = this.activePlayback && !this.activePlayback.completed && this.activePlayback.graveyardSettleFired ? 0.9 : 0;
    this.graveyardStack.setPileCount(this.graveyardCardIds.length, timeSec, gyPulse);

    // Update Hand-Fan hover springs smoothly
    for (let i = 0; i < this.handCardIds.length; i++) {
      const cardId = this.handCardIds[i];
      const spring = this.hoverSprings.get(cardId);
      if (!spring) continue;
      const target = i === this.hoveredHandIndex ? 1 : 0;
      const next = this.reducedMotion
        ? { value: target, velocity: 0 }
        : evaluateCardSpring(spring, target, DEFAULT_HOVER_SPRING, Math.max(unpausedDtSec, 0.008));
      spring.value = next.value;
      spring.velocity = next.velocity;
    }
    this.syncHandFanImmediate();

    // Update Board card hover micro-parallax + Billboard Yaw tracking + Attack target shudder
    const unpausedDtMs = unpausedDtSec * 1000;
    for (const cardId of this.boardCardIds) {
      if (this.isCardDrivenByPlayback(cardId)) continue;

      const baseTf = this.cardTransforms.get(cardId);
      if (!baseTf) continue;

      const isHovered = this.hoveredBoardCardId === cardId && !this.dragSession?.active;
      const prevH = this.boardHoverProgress.get(cardId) ?? 0;
      const nextH = stepHoverProgress(prevH, isHovered, unpausedDtMs, this.reducedMotion);
      this.boardHoverProgress.set(cardId, nextH);

      const localXY = this.boardHoverLocalXY.get(cardId) ?? { x: 0, y: 0 };
      const hoverPose = evaluateCardHoverPose(nextH, localXY, this.reducedMotion, isHovered);

      const isStandee = hasFlag(baseTf.poseFlags, ECardPoseFlags.PoseStandee);
      let yaw = baseTf.rotation.y;
      if (isStandee && this.billboardYaw) {
        yaw = evaluateBillboardYaw(baseTf.position, {
          x: this.camera.position.x,
          y: this.camera.position.y,
          z: this.camera.position.z,
        });
      }

      // Subtle shudder when locked as a Valid Attack Target by TargetingArcRig
      let shudderX = 0;
      if (
        this.dragSession?.active &&
        this.dragSession.targetingState === ETargetingState.ValidAttack &&
        this.dragSession.hoveredTargetCardId === cardId &&
        !this.reducedMotion
      ) {
        shudderX = Math.sin(timeSec * 44.0) * 0.032;
      }

      const displayTf: ICardTransform = {
        ...baseTf,
        position: {
          x: baseTf.position.x + shudderX,
          y: baseTf.position.y + (isStandee ? 0 : hoverPose.liftY),
          z: baseTf.position.z,
        },
        rotation: {
          x: baseTf.rotation.x + (isStandee ? 0 : hoverPose.tiltX),
          y: yaw,
          z: baseTf.rotation.z + (isStandee ? 0 : hoverPose.tiltZ),
        },
        scale: {
          x: baseTf.scale.x * hoverPose.scale,
          y: baseTf.scale.y * hoverPose.scale,
          z: baseTf.scale.z * hoverPose.scale,
        },
        emissiveBoost: Math.max(baseTf.emissiveBoost, hoverPose.rimHighlight * 0.45),
        sheenSweep: Math.max(baseTf.sheenSweep, hoverPose.sheenSweep),
      };
      this.applyRigVisuals(cardId, displayTf);
    }

    // Advance active card motion playback via @openrollclient/tweens TweenEngine
    if (this.activePlayback && !this.paused && !this.activePlayback.completed) {
      const tweenSnap = this.tweenController.tick(dtMs);
      if (this.activePlayback.extraTracks && this.activePlayback.extraTracks.length > 0) {
        this.activePlayback.elapsedMs = Math.min(
          this.activePlayback.durationMs,
          this.activePlayback.elapsedMs + dtMs,
        );
      } else {
        this.activePlayback.elapsedMs =
          tweenSnap.scrubberProgress01 * this.activePlayback.durationMs;
      }
      this.evaluateActivePlayback();
    }

    // Advance one-shot VFX deterministically
    const finishedVfx: string[] = [];
    for (const [handle, tracker] of this.oneShotVfx.entries()) {
      if (!this.paused) {
        tracker.instance.elapsedMs += dtMs;
        tracker.instance.progress = Math.min(
          1,
          tracker.instance.elapsedMs / Math.max(1, tracker.instance.durationMs),
        );
      }
      this.vfxRealizer.update(tracker.instance);
      if (tracker.instance.progress >= 1 && !this.paused) {
        const isLinked =
          this.activePlayback &&
          !this.activePlayback.completed &&
          this.activePlayback.linkedVfxHandle === handle;
        if (!isLinked) {
          finishedVfx.push(handle);
        }
      }
    }
    for (const h of finishedVfx) {
      this.vfxRealizer.despawn(h, 160);
      this.oneShotVfx.delete(h);
    }
    this.vfxRealizer.stepFadeOuts(dtMs);

    // Update persistent hero VFX, slot highlights, crystal ghost, and targeting arc
    this.syncPersistentHeroVfx();

    for (const s of this.slots) {
      s.highlightMat.uniforms.uTime.value = timeSec;
    }

    if (this.crystalGhost.mesh.visible) {
      this.crystalGhost.material.uniforms.uTime.value = timeSec;
      this.crystalGhost.mesh.position.y =
        TABLE_Y + 0.16 + (this.reducedMotion ? 0 : Math.sin(timeSec * 3.8) * 0.035);
    }

    this.targetingArc.tick(timeSec);

    // Wave 4: Advance Phase Divider strip 0..1 wave transition & time
    if (this.phaseTransitionProgress < 1) {
      this.phaseTransitionProgress = Math.min(1, this.phaseTransitionProgress + unpausedDtSec * 3.0);
      this.phaseDividerMat.uniforms.uTransition.value = this.phaseTransitionProgress;
    }
    this.phaseDividerMat.uniforms.uTime.value = timeSec;

    // Wave 4: Soft Scry background dimmer fade
    const targetScryDim = this.scryCardIds.length > 0 ? 0.48 : 0.0;
    const nextDim =
      this.scryVignetteMat.opacity +
      (targetScryDim - this.scryVignetteMat.opacity) * Math.min(1, unpausedDtSec * 10);
    this.scryVignetteMat.opacity = Math.abs(nextDim - targetScryDim) < 0.005 ? targetScryDim : nextDim;
    this.scryVignetteMesh.visible = this.scryVignetteMat.opacity > 0.005;

    if (performance.now() - this.lastTelemetryEmitMs > 120) {
      this.emitTelemetry(false);
    }
  }

  // -------------------------------------------------------------------------
  // Interactive Pointer Dragging (Hand->Board, Board->Target, Hover, Deck)
  // -------------------------------------------------------------------------

  private updatePointerNdc(e: PointerEvent): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNdc.x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    this.pointerNdc.y = -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
  }

  private raycastTablePlane(): IVector3 | null {
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hit = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(DRAG_PLANE, hit)) return null;
    return { x: hit.x, y: TABLE_Y, z: hit.z };
  }

  private raycastSlotIndex(): number {
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObjects(this.slotHitMeshes, false);
    if (hits.length > 0 && typeof hits[0].object.userData.slotIndex === 'number') {
      return hits[0].object.userData.slotIndex as number;
    }
    return -1;
  }

  private updateBoardSlotHighlightsForDrag(session: IDragSession | null): void {
    if (!session || !session.active) {
      for (const s of this.slots) {
        s.highlightMat.uniforms.uState.value = ESlotHighlightState.Idle;
      }
      return;
    }

    const draggedRig = this.cards.get(session.cardId);
    const preferredRow = draggedRig ? draggedRig.spec.preferredRow : EBoardRowKind.Allies;
    const isTotemOnly = draggedRig ? draggedRig.spec.isTotemOnly : false;

    for (const s of this.slots) {
      if (session.mode === EDragMode.HandToBoard) {
        const isHovered = s.index === session.hoveredSlotIndex;
        const evalRes = evaluateSlotEligibility(
          {
            slotOccupied: s.occupiedCardId !== null,
            slotRow: s.row,
            preferredRow,
            isTotemOnly,
          },
          isHovered,
        );
        s.highlightMat.uniforms.uState.value = evalRes.highlightState;
      } else if (session.mode === EDragMode.BoardMoveOrTarget) {
        if (s.index === session.originSlotIndex) {
          s.highlightMat.uniforms.uState.value = ESlotHighlightState.Idle;
        } else if (s.index === session.hoveredSlotIndex) {
          if (s.occupiedCardId !== null) {
            s.highlightMat.uniforms.uState.value = ESlotHighlightState.TargetLocked;
          } else {
            s.highlightMat.uniforms.uState.value = ESlotHighlightState.HoverValid;
          }
        } else if (s.occupiedCardId !== null) {
          s.highlightMat.uniforms.uState.value = ESlotHighlightState.SynergyValid;
        } else {
          s.highlightMat.uniforms.uState.value = ESlotHighlightState.Eligible;
        }
      }
    }
  }

  private handlePointerMove(e: PointerEvent): void {
    this.updatePointerNdc(e);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    // 1) Active Drag Session
    if (this.dragSession) {
      const distPx = Math.hypot(
        e.clientX - this.dragSession.startClientX,
        e.clientY - this.dragSession.startClientY,
      );
      if (!this.dragSession.active && distPx > 6) {
        this.dragSession.active = true;
        this.controls.enabled = false;
        this.emitEvent(
          EGameEventKind.DragStarted,
          this.dragSession.cardId,
          this.dragSession.mode === EDragMode.HandToBoard
            ? `Dragging ${this.cards.get(this.dragSession.cardId)?.spec.name ?? ''} from Hand`
            : `Aiming from ${this.cards.get(this.dragSession.cardId)?.spec.name ?? ''}`,
          this.dragSession.originSlotIndex,
        );
      }

      if (this.dragSession.active) {
        const worldPt = this.raycastTablePlane();
        const slotIdx = this.raycastSlotIndex();
        this.dragSession.hoveredSlotIndex = slotIdx;

        if (worldPt) {
          this.dragSession.velocity = {
            x: (worldPt.x - this.dragSession.lastWorldPos.x) * 14,
            y: 0,
            z: (worldPt.z - this.dragSession.lastWorldPos.z) * 14,
          };
          this.dragSession.lastWorldPos = worldPt;

          if (this.dragSession.mode === EDragMode.HandToBoard) {
            const nowMs = performance.now();
            const dtSec = Math.max(0.004, Math.min(0.05, (nowMs - this.dragSession.lastDragMs) / 1000));
            this.dragSession.lastDragMs = nowMs;

            let validSlotPos: IVector3 | null = null;
            let hasValidSlot = false;
            if (slotIdx >= 0) {
              const slot = this.slots[slotIdx];
              const rig = this.cards.get(this.dragSession.cardId);
              const evalRes = evaluateSlotEligibility(
                {
                  slotOccupied: slot.occupiedCardId !== null,
                  slotRow: slot.row,
                  preferredRow: rig?.spec.preferredRow ?? EBoardRowKind.Allies,
                  isTotemOnly: rig?.spec.isTotemOnly ?? false,
                },
                true,
              );
              this.dragValidity = evalRes.validity;
              hasValidSlot = evalRes.validity === EDragValidity.Valid;
              if (hasValidSlot) {
                validSlotPos = slot.position;
              }
              this.crystalGhost.setValidity(this.dragValidity);
              this.crystalGhost.mesh.position.set(slot.position.x, TABLE_Y + 0.16, slot.position.z);
              this.crystalGhost.mesh.visible = true;
            } else {
              this.dragValidity = EDragValidity.None;
              this.crystalGhost.mesh.visible = false;
            }

            // Damped-spring velocity banking (±18°) + 25% magnetic slot pull & height dip
            const dragRes = evaluateCardDrag(
              {
                cursorPos: worldPt,
                velocity: this.dragSession.velocity,
                validSlotPos,
                hasValidSlot,
                reducedMotion: this.reducedMotion,
                currentPitch: this.dragSession.dragPitch,
                currentRoll: this.dragSession.dragRoll,
                pitchVelocity: this.dragSession.dragPitchVel,
                rollVelocity: this.dragSession.dragRollVel,
                dtSec,
              },
              DEFAULT_CARD_DRAG_CONFIG,
            );
            this.dragSession.dragPitch = dragRes.pitch;
            this.dragSession.dragRoll = dragRes.roll;
            this.dragSession.dragPitchVel = dragRes.pitchVelocity;
            this.dragSession.dragRollVel = dragRes.rollVelocity;

            this.cardTransforms.set(this.dragSession.cardId, dragRes.transform);
            this.applyRigVisuals(this.dragSession.cardId, dragRes.transform);
          } else if (this.dragSession.mode === EDragMode.BoardMoveOrTarget) {
            const originSlot = this.slots[this.dragSession.originSlotIndex];
            const originPos: IVector3 = {
              x: originSlot.position.x,
              y: CARD_REST_Y + 0.25,
              z: originSlot.position.z,
            };

            let targetPt: IVector3 = { x: worldPt.x, y: TABLE_Y + 0.08, z: worldPt.z };
            let targetState = ETargetingState.Neutral;
            this.dragSession.hoveredTargetCardId = null;

            if (slotIdx >= 0) {
              const slot = this.slots[slotIdx];
              targetPt = { x: slot.position.x, y: TABLE_Y + 0.08, z: slot.position.z };
              if (slotIdx === this.dragSession.originSlotIndex) {
                targetState = ETargetingState.Invalid;
              } else if (slot.occupiedCardId) {
                this.dragSession.hoveredTargetCardId = slot.occupiedCardId;
                targetState =
                  slot.row === EBoardRowKind.Totems
                    ? ETargetingState.ValidBuff
                    : ETargetingState.ValidAttack;
              } else {
                targetState = ETargetingState.ValidBuff;
              }
            }
            this.dragSession.targetingState = targetState;
            this.targetingArc.show(originPos, targetPt, targetState, this.globalClockMs);
          }
        }

        this.updateBoardSlotHighlightsForDrag(this.dragSession);
        this.renderer.domElement.style.cursor = 'grabbing';
        return;
      }
    }

    // 2) Hover inspection when not dragging
    const deckHits = this.raycaster.intersectObject(this.deckStack.hitMesh, false);
    this.hoveredDeck = deckHits.length > 0;

    const hits = this.raycaster.intersectObjects(this.interactables, false);
    if (hits.length > 0) {
      const hit = hits[0];
      const cardId = hit.object.userData.cardId as string | undefined;
      if (cardId) {
        const handIdx = this.handCardIds.indexOf(cardId);
        if (handIdx >= 0) {
          this.hoveredHandIndex = handIdx;
          this.hoveredBoardCardId = null;
        } else if (this.boardCardIds.has(cardId)) {
          this.hoveredHandIndex = -1;
          this.hoveredBoardCardId = cardId;
          const tf = this.cardTransforms.get(cardId);
          if (tf) {
            const lx = Math.max(-1, Math.min(1, (hit.point.x - tf.position.x) / (CARD_WIDTH * 0.5)));
            const ly = Math.max(-1, Math.min(1, (hit.point.z - tf.position.z) / (CARD_HEIGHT * 0.5)));
            this.boardHoverLocalXY.set(cardId, { x: lx, y: ly });
          }
        }
        this.renderer.domElement.style.cursor = 'grab';
        return;
      }
    }

    this.hoveredHandIndex = -1;
    this.hoveredBoardCardId = null;
    this.renderer.domElement.style.cursor = this.hoveredDeck ? 'pointer' : 'default';
  }

  private handlePointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    this.updatePointerNdc(e);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    // 1) Click Deck Stack -> Draw Reveal Arc
    const deckHits = this.raycaster.intersectObject(this.deckStack.hitMesh, false);
    if (deckHits.length > 0) {
      this.triggerDraw();
      return;
    }

    // 2) Click/Drag Hand or Board Card
    const hits = this.raycaster.intersectObjects(this.interactables, false);
    if (hits.length === 0) return;
    const cardId = hits[0].object.userData.cardId as string | undefined;
    if (!cardId) return;

    const worldPt = this.raycastTablePlane() ?? { x: 0, y: TABLE_Y, z: 0 };

    if (this.handCardIds.includes(cardId)) {
      this.controls.enabled = false;
      this.dragSession = {
        mode: EDragMode.HandToBoard,
        cardId,
        originSlotIndex: -1,
        startClientX: e.clientX,
        startClientY: e.clientY,
        active: false,
        lastWorldPos: worldPt,
        velocity: { x: 0, y: 0, z: 0 },
        hoveredSlotIndex: -1,
        hoveredTargetCardId: null,
        targetingState: ETargetingState.Neutral,
        savedHandTransform: this.cardTransforms.get(cardId) ?? null,
        dragPitch: 0,
        dragRoll: 0,
        dragPitchVel: 0,
        dragRollVel: 0,
        lastDragMs: performance.now(),
      };
      return;
    }

    if (this.boardCardIds.has(cardId)) {
      this.selectedCardId = cardId;
      this.syncPersistentHeroVfx();

      // Shift+Click -> Flip Reveal
      if (e.shiftKey) {
        this.triggerFlipReveal();
        return;
      }

      // Double-click -> Standee toggle
      const now = performance.now();
      if (this.lastClickCardId === cardId && now - this.lastClickMs < 360) {
        this.lastClickCardId = null;
        this.triggerStandeeToggle();
        return;
      }
      this.lastClickCardId = cardId;
      this.lastClickMs = now;

      // Begin Board-to-Board targeting / reposition drag
      const slot = this.slots.find((s) => s.occupiedCardId === cardId);
      if (slot) {
        this.controls.enabled = false;
        this.dragSession = {
          mode: EDragMode.BoardMoveOrTarget,
          cardId,
          originSlotIndex: slot.index,
          startClientX: e.clientX,
          startClientY: e.clientY,
          active: false,
          lastWorldPos: worldPt,
          velocity: { x: 0, y: 0, z: 0 },
          hoveredSlotIndex: -1,
          hoveredTargetCardId: null,
          targetingState: ETargetingState.Neutral,
          savedHandTransform: null,
          dragPitch: 0,
          dragRoll: 0,
          dragPitchVel: 0,
          dragRollVel: 0,
          lastDragMs: performance.now(),
        };
      }
      this.emitTelemetry(true);
    }
  }

  private handlePointerUp(): void {
    const session = this.dragSession;
    this.dragSession = null;
    this.controls.enabled = true;
    this.targetingArc.hide();
    this.crystalGhost.mesh.visible = false;
    this.dragValidity = EDragValidity.None;
    this.updateBoardSlotHighlightsForDrag(null);
    this.renderer.domElement.style.cursor = 'default';

    if (!session || !session.active) return;

    if (session.mode === EDragMode.HandToBoard) {
      const slot = session.hoveredSlotIndex >= 0 ? this.slots[session.hoveredSlotIndex] : null;
      const rig = this.cards.get(session.cardId);
      if (slot) {
        const evalRes = evaluateSlotEligibility(
          {
            slotOccupied: slot.occupiedCardId !== null,
            slotRow: slot.row,
            preferredRow: rig?.spec.preferredRow ?? EBoardRowKind.Allies,
            isTotemOnly: rig?.spec.isTotemOnly ?? false,
          },
          true,
        );
        if (evalRes.validity === EDragValidity.Valid) {
          this.triggerPlaceSlam(session.cardId, slot);
          return;
        }
      }

      // Invalid drop -> Crisp Rejection Rattle back to Hand Fan!
      const handIdx = Math.max(0, this.handCardIds.indexOf(session.cardId));
      const endHandPose = evaluateHandFanPose(
        handIdx,
        this.handCardIds.length,
        -1,
        0,
        this.getHandAnchor(),
        DEFAULT_HAND_FAN_CONFIG,
      );
      const curTf = this.cardTransforms.get(session.cardId) ?? endHandPose;
      const profile = { ...this.motionProfiles[ECardMotionKind.RejectionRattle] };
      const cardName = rig?.spec.name ?? session.cardId;
      this.emitEvent(
        EGameEventKind.PlacementRejected,
        session.cardId,
        `Rejected ${cardName} drop — returned to Hand`,
        session.hoveredSlotIndex,
      );

      this.startPlayback({
        cardId: session.cardId,
        motionKind: ECardMotionKind.RejectionRattle,
        label: 'Invalid Drop Rejection',
        anchors: {
          startPos: { ...curTf.position },
          startRot: { ...curTf.rotation },
          startScale: { ...curTf.scale },
          inspectPos: endHandPose.position,
          inspectRot: endHandPose.rotation,
          inspectScale: endHandPose.scale,
          endPos: endHandPose.position,
          endRot: endHandPose.rotation,
          endScale: endHandPose.scale,
        },
        profile,
        transferFlags: EBoardCardTransferFlags.ToHand,
        startPoseFlags: ECardPoseFlags.PoseBillboard,
        endPoseFlags: ECardPoseFlags.PoseBillboard,
        elapsedMs: 0,
        durationMs: profile.durationMs,
        seed: 919 + this.vfxCounter,
        completed: false,
        slamVfxFired: false,
        revealSigilFired: false,
        cameraShakeFired: false,
        linkedVfxHandle: null,
        defenderCardId: null,
        defenderHomePos: null,
        defenderHomeRot: null,
        defenderPoseFlags: ECardPoseFlags.PoseFlat,
        buffTargetCardId: null,
        buffHomePos: null,
        buffHomeRot: null,
        buffPoseFlags: ECardPoseFlags.PoseFlat,
      });
      return;
    }

    if (session.mode === EDragMode.BoardMoveOrTarget && session.hoveredSlotIndex >= 0) {
      const targetSlot = this.slots[session.hoveredSlotIndex];
      if (targetSlot.index === session.originSlotIndex) return;

      if (targetSlot.occupiedCardId) {
        if (session.targetingState === ETargetingState.ValidBuff) {
          this.triggerSpellCast('spell.buff_heal', targetSlot);
        } else {
          this.triggerAttackClash(session.cardId, targetSlot);
        }
      } else {
        // Reposition smoothly to open board slot via PlaceSlam
        this.triggerPlaceSlam(session.cardId, targetSlot);
      }
    }
  }

  private handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  private emitTelemetry(force: boolean): void {
    const now = performance.now();
    if (!force && now - this.lastTelemetryEmitMs < 110) return;
    this.lastTelemetryEmitMs = now;

    const pb = this.activePlayback;
    const progress = pb ? Math.max(0, Math.min(1, pb.elapsedMs / Math.max(1, pb.durationMs))) : 1;
    const selectedRig = this.cards.get(this.selectedCardId);
    const selectedTf = this.cardTransforms.get(this.selectedCardId);
    const history = this.eventBus.getHistory();
    const latest = history.length > 0 ? history[0].detail : '';

    const budget = this.vfxRealizer.getBudgetStats();
    const curGeos = this.renderer.info.memory.geometries;
    const curTexs = this.renderer.info.memory.textures;
    const baseGeos = this.baselineGeometries >= 0 ? this.baselineGeometries : curGeos;
    const baseTexs = this.baselineTextures >= 0 ? this.baselineTextures : curTexs;
    const geoDelta = curGeos - baseGeos;
    const texDelta = curTexs - baseTexs;
    const isTransientActive =
      this.oneShotVfx.size > 0 || (pb !== null && !pb.completed);
    const leakStatus: 'CLEAN' | 'ACTIVE' | 'LEAK' =
      geoDelta <= 0 && texDelta <= 0
        ? 'CLEAN'
        : isTransientActive
          ? 'ACTIVE'
          : 'LEAK';
    const fps = Math.max(1, Math.min(240, Math.round(1000 / Math.max(1, this.smoothedFrameMs))));

    this.onTelemetry({
      activeMotionKind: pb ? pb.motionKind : ECardMotionKind.None,
      activeMotionLabel: pb ? pb.label : 'Idle Tabletop',
      progress,
      elapsedMs: pb ? pb.elapsedMs : 0,
      durationMs: pb ? pb.durationMs : 0,
      paused: this.paused,
      timescale: this.timescale,
      reducedMotion: this.reducedMotion,
      energyFamily: this.energyFamily,
      rarityTier: this.rarityTier,
      cardStateFlags: this.cardStateFlags,
      billboardYaw: this.billboardYaw,
      crystalGhost: this.crystalGhostEnabled,
      detailTier: this.detailTier,
      dragValidity: this.dragValidity,
      dragMode: this.dragSession?.active ? this.dragSession.mode : EDragMode.None,
      vfxCost: budget.cost,
      maxBudgetCost: budget.maxBudgetCost,
      activeVfxCount: budget.activeCount,
      selectedCardName: selectedRig ? selectedRig.spec.name : 'None',
      selectedPoseIsStandee: selectedTf
        ? hasFlag(selectedTf.poseFlags, ECardPoseFlags.PoseStandee)
        : false,
      selectedIsFaceDown: selectedTf
        ? hasFlag(selectedTf.poseFlags, ECardPoseFlags.PoseFaceDown)
        : false,
      turnPhase: this.turnPhase,
      scryActive: this.scryCardIds.length > 0,
      graveyardCount: this.graveyardCardIds.length,
      handCount: this.handCardIds.length,
      eventCount: history.length,
      latestEventSummary: latest,
      showTrajectoryDebug: this.showTrajectoryDebug,
      trajectoryDebug: this.lastTrajectorySpec,
      compiledSequence: this.tweenController.getReport(),
      cueMarkers: this.tweenController.cueRouter.getMarkers(),
      cueLog: this.tweenController.cueRouter.getLog(),
      cameraImpulse: this.tweenController.getCameraImpulse(),
      perf: {
        fps,
        frameTimeMs: Number(this.smoothedFrameMs.toFixed(1)),
        drawCalls: this.lastDrawCalls,
        triangles: this.lastTriangles,
        geometries: curGeos,
        textures: curTexs,
        baselineGeometries: baseGeos,
        baselineTextures: baseTexs,
        vfxCost: budget.cost,
        maxBudgetCost: budget.maxBudgetCost,
        activeVfxCount: budget.activeCount,
        activeMotes: budget.activeMotes,
        maxMotes: budget.maxMotes,
        stolenCount: budget.stolenCount,
        runtimeAllocations: budget.runtimeAllocations,
        leakStatus,
        stressTestActive:
          pb !== null && !pb.completed && pb.label.includes('12-Card Board Wipe'),
      },
    });
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.isSoftwareGl) {
      window.clearTimeout(this.frameId);
    } else {
      cancelAnimationFrame(this.frameId);
    }

    window.removeEventListener('resize', this.handleResizeBound);
    this.renderer.domElement.removeEventListener('pointermove', this.handlePointerMoveBound);
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDownBound);
    window.removeEventListener('pointerup', this.handlePointerUpBound);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLostBound);

    this.tweenController.dispose();
    this.vfxRealizer.dispose();
    this.targetingArc.dispose();
    this.trajectoryDebug.dispose();
    this.crystalGhost.dispose();
    this.deckStack.dispose();
    this.graveyardStack.dispose();
    for (const tether of this.stackTethers) {
      this.scene.remove(tether.mesh);
      tether.buffer.dispose();
      tether.mat.dispose();
    }
    this.stackTethers.length = 0;
    for (const rig of this.cards.values()) {
      rig.dispose();
    }
    this.cards.clear();
    this.sharedCardRes.dispose();
    for (const d of this.tableDisposables) {
      d.dispose();
    }
    this.tableDisposables.length = 0;

    this.envRT.dispose();
    this.controls.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
