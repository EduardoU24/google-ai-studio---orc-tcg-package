/**
 * OpenRollClient (ORC) — Portable TCG Animation & VFX Contracts
 *
 * Strictly framework-agnostic TypeScript contracts.
 * Conventions:
 *  - Numeric enums (E*) and bitmask flags (E*Flags) — zero string unions.
 *  - Named coordinate & color structs (IVector3, IVfxColor) — zero tuples.
 *  - Serializable plain-data specs — zero closures inside specs.
 */

export interface IVector3 {
  x: number;
  y: number;
  z: number;
}

export interface IVfxColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

export enum EBoardCardTransferFlags {
  None = 0,
  ToHand = 1 << 10,
  ToBoard = 1 << 11,
}

export enum ECardPoseFlags {
  None = 0,
  PoseFlat = 1 << 0,
  PoseStandee = 1 << 1,
  PoseBillboard = 1 << 2,
  PoseFaceDown = 1 << 3,
  CrystalGhost = 1 << 4, // Invisible / ethereal owner treatment
}

export enum EVfxEnergyFamily {
  Arcane = 1 << 0,
  Divine = 1 << 1,
  Primal = 1 << 2,
  Fire = 1 << 3,
  Cold = 1 << 4,
  Lightning = 1 << 5,
  Acid = 1 << 6,
  Necrotic = 1 << 7,
  Radiant = 1 << 8,
  Force = 1 << 9,
  Poison = 1 << 10,
}

export interface IVfxStyle {
  scale: number;
  tint: IVfxColor;
  speed: number;
  opacity: number;
}

export interface IVfxInstance {
  handle: string;
  slug: string;
  pack: string;
  style: IVfxStyle;
  startedAt: number;
  elapsedMs: number;
  durationMs: number;
  position: IVector3;
  /** Travel progress 0..1; 1 for non-travelling instances. */
  progress: number;
}

export interface IVfxRealizer {
  readonly pack: string;
  spawn(instance: IVfxInstance, effect: string): void;
  /** Position, progress, style are already resolved by caller. Realizer applies, never decides gameplay. */
  update(instance: IVfxInstance): void;
  despawn(handle: string, fadeOutMs: number): void;
  cost(): number;
  dispose(): void;
}

// ---------------------------------------------------------------------------
// Extended Portable Motion, Rarity, State & VFX Data Contracts
// ---------------------------------------------------------------------------

export enum ERarityTier {
  Common = 0,
  Rare = 1,
  Epic = 2,
  Mythic = 3,
}

export enum ECardStateFlags {
  None = 0,
  Ready = 1 << 0,
  Tapped = 1 << 1,
  SummoningSickness = 1 << 2,
  Warded = 1 << 3,
  Taunt = 1 << 4,
  Lethal = 1 << 5,
}

export enum ECardMotionKind {
  None = 0,
  DrawReveal = 1,
  PlaceSlam = 2,
  FlipReveal = 3,
  StandeeTransition = 4,
  AttackLunge = 5,
  ReturnToHand = 6,
  BanishDissolve = 7,
  DragGhost = 8,
  GhostTransition = 9,
  RejectionRattle = 10,
  DestroyToGraveyard = 11,
  DiscardToGraveyard = 12,
  MillToGraveyard = 13,
  MulliganReturn = 14,
  ScryPeek = 15,
  ScryToBottom = 16,
  TutorReveal = 17,
  UntapWave = 18,
  TapExhaust = 19,
  SpellCast = 20,
  SpellChainStack = 21,
}

export enum EEasingPreset {
  OutCubic = 0,
  InQuad = 1,
  OutQuint = 2,
  InExpo = 3,
  OutBack = 4,
  InOutCubic = 5,
}

export enum ETurnPhase {
  Main = 0,
  Combat = 1,
  End = 2,
}

export enum EBoardRowKind {
  Attack = 0,
  Allies = 1,
  Totems = 2,
}

export enum EDetailTier {
  Low = 0,
  Medium = 1,
  High = 2,
}

export enum EDragValidity {
  None = 0,
  Valid = 1,
  Invalid = 2,
}

export enum ETargetingState {
  Neutral = 0,
  ValidAttack = 1,
  ValidBuff = 2,
  Invalid = 3,
}

export enum ESpellDeliveryKind {
  ArcBolt = 0,
  LightningBeam = 1,
  MultiMissile = 2,
  BuffSpiral = 3,
  CounterFizzle = 4,
}

export enum ESpellAreaShape {
  Point = 0,
  Circle = 1,
  Cone = 2,
  Line = 3,
  Square = 4,
}

export enum EEffectStageSlot {
  Windup = 0,
  Travel = 1,
  Impact = 2,
  Linger = 3,
}

export enum EKernelKind {
  Ribbon = 0,
  DecalRing = 1,
  Shell = 2,
  MoteSwarm = 3,
}

export enum ERibbonLateralMode {
  Frame = 0,
  Billboard = 1,
}

export enum ERibbonPathMode {
  Arc = 0,
  Line = 1,
  Catenary = 2,
  Helix = 3,
}

export enum EDecalStyle {
  Shockwave = 0,
  AreaShape = 1,
  Swirl = 2,
  TurnWave = 3,
  CardAura = 4,
  Selection = 5,
  Pedestal = 6,
  CounterHex = 7,
  ImpactSlash = 8,
}

export enum EShellShapeKind {
  Dome = 0,
  Sphere = 1,
  Pillar = 2,
  WardHex = 3,
}

export enum EMotePatternKind {
  Burst = 0,
  LoopOrbit = 1,
  RisingCloud = 2,
  ShatterShards = 3,
}

export enum EStageAnchorKind {
  Origin = 0,
  Target = 1,
  Midpoint = 2,
  OriginToTarget = 3,
  WorldCenter = 4,
}

export interface IPathSamplePoint {
  position: IVector3;
  tangent: IVector3;
  normal: IVector3;
  binormal: IVector3;
  /** Normalized arc-length progress in 0..1. */
  arc: number;
}

export interface IPathSamples {
  points: IVector3[];
  tangents: IVector3[];
  normals: IVector3[];
  binormals: IVector3[];
  along: number[];
  samples: IPathSamplePoint[];
}

export interface IEffectStageSpec {
  id: string;
  slot: EEffectStageSlot;
  kernel: EKernelKind;
  anchor: EStageAnchorKind;
  /** Normalized 0..1 stage window within the recipe duration. */
  start01: number;
  end01: number;
  /** Optional energy family override; 0 means inherit active/recipe family. */
  familyOverride: number;
  /** Uniform scale multiplier (or target radius for DecalRing/Shell). */
  scaleStart: number;
  scaleEnd: number;
  /** Vertical offset above anchor plane. */
  offsetY: number;
  /** Intensity scalar for emissive ramp. */
  intensity: number;
  /** Rotation speed in rad/stage-progress. */
  spinRad: number;
  /** Optional DecalRing params */
  decalStyle: EDecalStyle;
  areaShape: ESpellAreaShape;
  innerRadius: number;
  outerRadius: number;
  /** Optional Ribbon params */
  lateralMode: ERibbonLateralMode;
  pathMode: ERibbonPathMode;
  ribbonWidth: number;
  arcLift: number;
  lateralSwing: number;
  boltJitter: number;
  boltHz: number;
  helixTurns: number;
  helixPhase: number;
  /** Optional Shell params */
  shellShape: EShellShapeKind;
  /** Optional MoteSwarm params */
  motePattern: EMotePatternKind;
  moteCount: number;
  moteSpread: number;
  moteSize: number;
}

export interface IEffectRecipeSpec {
  slug: string;
  name: string;
  pack: string;
  effectKind: EVfxEffectKind;
  cost: number;
  priority: number;
  durationMs: number;
  defaultFamily: EVfxEnergyFamily;
  /** If true, always uses defaultFamily unless explicitly overridden by tint; if false, dynamically swaps with active workbench family. */
  lockDefaultFamily: boolean;
  stages: IEffectStageSpec[];
}

export enum EVfxEffectKind {
  None = 0,
  LandingShockwave = 1,
  LandingMotes = 2,
  CardAura = 3,
  SelectionRing = 4,
  SpellRibbon = 5,
  BuffPulse = 6,
  BanishDissolve = 7,
  DrawSpark = 8,
  RevealSigil = 9,
  StandeePedestal = 10,
  MythicPillar = 11,
  WardDome = 12,
  SleepMotes = 13,
  CombatClash = 14,
  SpellCast = 15,
  CounterFizzle = 16,
  BuffSpiral = 17,
  GraveyardSettle = 18,
  DiscardTrail = 19,
  BounceSwirl = 20,
  DeckShuffle = 21,
  TutorPillar = 22,
  TurnUntapWave = 23,
  RecipeDriven = 24,
}

export enum EVfxStageFlags {
  None = 0,
  ShockwaveRing = 1 << 0,
  RuneMotes = 1 << 1,
  PersistentAura = 1 << 2,
  SelectionBracket = 1 << 3,
  ArcRibbon = 1 << 4,
  DissolveBurst = 1 << 5,
  ConditionShell = 1 << 6,
  LightPillar = 1 << 7,
  PedestalRing = 1 << 8,
}

export interface IVector2 {
  x: number;
  y: number;
}

export interface ICardTransform {
  position: IVector3;
  /** Euler XYZ in radians. */
  rotation: IVector3;
  scale: IVector3;
  /** Strictly derived from face-down pose & flip angle: never leaks front art when false. */
  frontVisible: boolean;
  /** 0 = opaque, 1 = fully dissolved. */
  dissolveAmount: number;
  /** 0..1 emissive pulse scalar for slam/reveal/buff accents. */
  emissiveBoost: number;
  /** 0..1 diagonal specular sheen sweep across card face (used by Flip Reveal & Hover). */
  sheenSweep: number;
  /** 0..1 CrystalGhost shader blend (scrubbable stealth transition). */
  ghostMix: number;
  /** 0..1 opacity multiplier (used for reducedMotion crossfade). */
  opacity: number;
  /** 0..1 additive white-hot impact flash for defender recoil. */
  hitFlash: number;
  /** 0..1 Voronoi hairline fracture & desaturated shatter hold intensity (DestroyToGraveyard). */
  fractureAmount: number;
  /** 0..1 amber Return rim highlight intensity (Mulligan). */
  mulliganMark: number;
  poseFlags: number;
}

export interface ICardFlightAnchors {
  startPos: IVector3;
  startRot: IVector3;
  startScale: IVector3;
  /** Optional mid-screen inspection anchor (used by DrawReveal & AttackLunge target). */
  inspectPos: IVector3;
  inspectRot: IVector3;
  inspectScale: IVector3;
  endPos: IVector3;
  endRot: IVector3;
  endScale: IVector3;
  /** Optional incoming velocity/tangent handle seeded by retargetCardFlight for C1 mid-flight handoff. */
  entryTangent?: IVector3;
}

export interface ICardFlightFrame {
  /** Normalized seekable progress in 0..1. */
  progress: number;
  elapsedMs: number;
  durationMs: number;
  seed: number;
  reducedMotion: boolean;
  transferFlags: number;
  startPoseFlags: number;
  endPoseFlags: number;
  /** Optional ghost mix bounds for GhostTransition (0..1). */
  startGhostMix?: number;
  endGhostMix?: number;
  /** Optional rarity tier for Epic/Mythic PlaceSlam apex hang-time escalation (+120ms). */
  rarityTier?: ERarityTier;
}

export interface ICardMotionProfile {
  kind: ECardMotionKind;
  durationMs: number;
  arcLift: number;
  lateralSwing: number;
  /** 0..1 ratio of DrawReveal allocated to ascent to mid-air inspect beat. */
  revealEnterRatio: number;
  /** 0..1 ratio of DrawReveal allocated to inspection pause before tucking into hand. */
  revealHoldRatio: number;
  inspectTiltX: number;
  inspectTiltZ: number;
  /** Bank angle multiplier derived from flight curve tangent. */
  bankFactor: number;
  /** Impact settle bounce amplitude on PlaceSlam / FlipReveal. */
  slamBounce: number;
  /** Brief apex hang-time ratio (e.g. ~0.12 on PlaceSlam). */
  apexHangRatio: number;
  /** Hit-stop freeze duration in ms at combat clash impact (~60ms on AttackLunge). */
  hitStopMs: number;
  /** Spring stiffness & damping for secondary settle / hover. */
  springStiffness: number;
  springDamping: number;
}

export interface IKeyframePoint {
  time01: number;
  value: number;
  inTangent: number;
  outTangent: number;
}

export interface ICubicBezier3D {
  p0: IVector3;
  p1: IVector3;
  p2: IVector3;
  p3: IVector3;
}

export interface IBezierSample3D {
  position: IVector3;
  tangent: IVector3;
  prevTangent: IVector3;
  t: number;
  arcLength01: number;
  totalLength: number;
}

export interface IAerodynamicBankResult {
  pitch: number;
  roll: number;
}

export interface IShakeOffset {
  x: number;
  y: number;
  z: number;
}

export interface ICardDragConfig {
  dragHeight: number;
  validSlotHeight: number;
  magneticPull: number;
  validPitchRad: number;
  maxTiltRad: number;
  pitchGain: number;
  rollGain: number;
  springStiffness: number;
  springDamping: number;
}

export interface ICardDragInput {
  cursorPos: IVector3;
  velocity: IVector3;
  validSlotPos: IVector3 | null;
  hasValidSlot: boolean;
  reducedMotion: boolean;
  currentPitch: number;
  currentRoll: number;
  pitchVelocity: number;
  rollVelocity: number;
  dtSec: number;
}

export interface ICardDragResult {
  transform: ICardTransform;
  pitch: number;
  roll: number;
  pitchVelocity: number;
  rollVelocity: number;
}

export interface IRetargetFlightResult {
  anchors: ICardFlightAnchors;
  p0: IVector3;
  p1: IVector3;
  tangent: IVector3;
}

export interface ITrajectoryDebugSpec {
  active: boolean;
  motionKind: ECardMotionKind;
  p0: IVector3;
  p1: IVector3;
  p2: IVector3;
  p3: IVector3;
  progress: number;
  easingPreset: EEasingPreset;
  springStiffness: number;
  springDamping: number;
  apexHangRatio: number;
  hitStopMs: number;
}

export interface ICompiledSequenceReport {
  specId: string;
  compiledDurationMs: number;
  stepCount: number;
  deterministic: boolean;
  isReversing: boolean;
  cueCount: number;
  issueCount: number;
}

export enum ECardCueKind {
  Unknown = 0,
  CardPeel = 1,
  CardFlipMidpoint = 2,
  CardRevealSheen = 3,
  CardHandTuck = 4,
  CardLift = 5,
  CardApexCharge = 6,
  CardSlamImpact = 7,
  CardAttackWindup = 8,
  CardAttackLunge = 9,
  CardAttackHitstop = 10,
  CardAttackReturn = 11,
  SpellCastCircle = 12,
  SpellTravelLaunch = 13,
  SpellImpactBurst = 14,
  SpellCounterShatter = 15,
  CardShatter = 16,
  CardBanishIgnite = 17,
  CardGraveyardLand = 18,
  ChainStackPush = 19,
  ChainLinkFocus = 20,
  ChainLinkResolve = 21,
  ChainLinkDissolve = 22,
}

export enum ESpellStackLinkState {
  Waiting = 0,
  Focusing = 1,
  Resolving = 2,
  Dissolving = 3,
  Resolved = 4,
}

export interface ICameraImpulseState {
  /** Additive-only position offset (world units); never overwrites authoritative camera rig. */
  posOffset: IVector3;
  /** Additive-only FOV delta in degrees (e.g., -1.2 deg punch-in at Mythic apex). */
  fovOffset: number;
  /** Additive-only roll delta in radians. */
  rollOffset: number;
}

export interface ITimelineCuePayload {
  cueId: string;
  cueKind: ECardCueKind;
  /** Pass-local cue timestamp in ms. */
  atMs: number;
  /** Normalized 0..1 position on the compiled timeline. */
  time01: number;
  /** TweenEngine ETweenCuePhase numeric code (0 LiveForward, 1 Scrubbing, 2 CatchUp, 3 Reversing). */
  phase: number;
  subject: string;
  rarityTier: ERarityTier;
  energyFamily: EVfxEnergyFamily;
  /** Scaled intensity (e.g., boosted by ERarityTier on card.apex.charge). */
  intensity: number;
  /** Optional VFX recipe/effect slug to spawn on TcgVfxRealizer (empty string if none). */
  vfxEffectSlug: string;
  /** Semantic audio slot for orc.audio binding on port. */
  audioSlot: string;
  /** Semantic haptic slot for orc.haptics binding on port. */
  hapticSlot: string;
  position: IVector3;
  targetPosition: IVector3;
  /** Optional spell stack index (-1 when not part of a chain). */
  stackIndex: number;
}

export interface ICompiledCueMarker {
  cueId: string;
  cueKind: ECardCueKind;
  atMs: number;
  time01: number;
  fired: boolean;
  audioSlot: string;
  vfxEffectSlug: string;
}

export interface ITimelineCueLogEntry {
  seq: number;
  cueId: string;
  cueKind: ECardCueKind;
  atMs: number;
  time01: number;
  phase: number;
  audioSlot: string;
  vfxEffectSlug: string;
  intensity: number;
}

export interface IVfxCueSink {
  handleTimelineCue(payload: ITimelineCuePayload, clockMs: number): string | null;
}

export interface ISpellStackLinkSpec {
  index: number;
  cardId: string;
  spellSlug: string;
  label: string;
  energyFamily: EVfxEnergyFamily;
  isCounter: boolean;
  targetPosition: IVector3;
  /** Stack index targeted by Counterspell (-1 if targeting a board slot/card). */
  counterTargetStackIndex: number;
}

export interface ISpellStackItemPose {
  index: number;
  cardId: string;
  spellSlug: string;
  label: string;
  energyFamily: EVfxEnergyFamily;
  state: ESpellStackLinkState;
  transform: ICardTransform;
  /** 0..1 glow / focus intensity for the currently resolving LIFO link. */
  focusMix: number;
  /** 0..1 tether ribbon visibility & pulse linking this card to its target. */
  tetherOpacity: number;
  tetherProgress: number;
  tetherStart: IVector3;
  tetherEnd: IVector3;
}

export interface ISpellStackFrameResult {
  progress: number;
  activeStackIndex: number;
  items: ISpellStackItemPose[];
}

export interface ISpringParams {
  stiffness: number;
  damping: number;
  mass: number;
  precision: number;
}

export interface ISpringState {
  value: number;
  velocity: number;
}

export interface IHandFanConfig {
  arcRadius: number;
  maxSpreadAngle: number;
  cardSpacingX: number;
  depthStepZ: number;
  hoverLiftY: number;
  hoverForwardZ: number;
  hoverScale: number;
  neighborPush: number;
  baseTiltX: number;
}

export interface IEnergyPaletteSpec {
  family: EVfxEnergyFamily;
  name: string;
  core: IVfxColor;
  mid: IVfxColor;
  edge: IVfxColor;
  swatchHex: string;
}

export interface IRarityEntranceSpec {
  rarity: ERarityTier;
  name: string;
  rimColor: IVfxColor;
  rimHex: string;
  foilIntensity: number;
  slamScaleBoost: number;
  ringCount: number;
  moteMultiplier: number;
  hasApexFlare: boolean;
  hasLightPillar: boolean;
  cameraTrauma: number;
}

export interface IVfxRecipeSpec {
  slug: string;
  effectKind: EVfxEffectKind;
  pack: string;
  cost: number;
  priority: number;
  durationMs: number;
  defaultFamily: EVfxEnergyFamily;
  stageFlags: number;
  ringMaxScale: number;
  moteCount: number;
  ribbonWidth: number;
  auraIntensity: number;
  dissolveEdgeWidth: number;
}

export interface ISpellCastSpec {
  slug: string;
  name: string;
  deliveryKind: ESpellDeliveryKind;
  areaShape: ESpellAreaShape;
  defaultFamily: EVfxEnergyFamily;
  cost: number;
  durationMs: number;
  missileCount: number;
  arcLift: number;
  ribbonWidth: number;
  jitterAmp: number;
  lingerMs: number;
}

export interface IWorkbenchPresetSnapshot {
  schemaVersion: number;
  energyFamily: EVfxEnergyFamily;
  rarityTier: ERarityTier;
  cardStateFlags: number;
  billboardYaw: boolean;
  crystalGhost: boolean;
  detailTier: EDetailTier;
  reducedMotion: boolean;
  timescale: number;
  motionProfiles: Record<number, ICardMotionProfile>;
  raritySpecs: Record<ERarityTier, IRarityEntranceSpec>;
  spellSpecs: ISpellCastSpec[];
  vfxRecipes: IVfxRecipeSpec[];
}
