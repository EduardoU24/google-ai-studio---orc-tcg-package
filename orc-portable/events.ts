/**
 * OpenRollClient (ORC) — Portable Headless TCG Game Event Bus
 *
 * Pure TypeScript, zero DOM/React dependencies.
 * Follows ORC Event Law: core state mutates immediately and emits
 * serializable numeric-enum events that presentation & VFX subscribe to.
 */

import {
  EBoardRowKind,
  ECardPoseFlags,
  EDragValidity,
  EVfxEnergyFamily,
  type IVector3,
} from './contracts';

export enum EGameEventKind {
  None = 0,
  DeckHovered = 1,
  CardDrawn = 2,
  CardHovered = 3,
  CardSelected = 4,
  DragStarted = 5,
  SlotHovered = 6,
  CardPlaced = 7,
  CardMoved = 8,
  PlacementRejected = 9,
  TargetLocked = 10,
  AttackDeclared = 11,
  SpellImpact = 12,
  CardFlipped = 13,
  PoseChanged = 14,
  BuffApplied = 15,
  CardReturned = 16,
  CardBanished = 17,
  EnergyChanged = 18,
  BoardReset = 19,
  CardDestroyed = 20,
  CardDiscarded = 21,
  CardMilled = 22,
  MulliganSwapped = 23,
  ScryResolved = 24,
  CardTutored = 25,
  TurnUntapped = 26,
  PhaseChanged = 27,
}

export enum ESlotHighlightState {
  Idle = 0,
  Eligible = 1,
  HoverValid = 2,
  HoverInvalid = 3,
  SynergyValid = 4,
  TargetLocked = 5,
}

export enum EDragMode {
  None = 0,
  HandToBoard = 1,
  BoardMoveOrTarget = 2,
}

export interface IGameEvent {
  seq: number;
  timestampMs: number;
  kind: EGameEventKind;
  label: string;
  cardId: string;
  targetCardId: string;
  slotId: string;
  row: EBoardRowKind;
  validity: EDragValidity;
  energyFamily: EVfxEnergyFamily;
  poseFlags: number;
  position: IVector3;
  detail: string;
}

export type GameEventListener = (event: IGameEvent) => void;

export interface ISlotEligibilityInput {
  slotOccupied: boolean;
  slotRow: EBoardRowKind;
  preferredRow: EBoardRowKind;
  isTotemOnly: boolean;
}

export interface ISlotEligibilityResult {
  validity: EDragValidity;
  highlightState: ESlotHighlightState;
  reason: string;
}

/**
 * Pure headless board-slot legality evaluator.
 * - Occupied slot -> Invalid
 * - Totem-only card in Attack row -> Invalid
 * - Open slot matching card's preferred row -> Valid + Synergy highlight
 * - Any other open compatible slot -> Valid
 */
export function evaluateSlotEligibility(
  input: ISlotEligibilityInput,
  isHovered: boolean,
): ISlotEligibilityResult {
  if (input.slotOccupied) {
    return {
      validity: EDragValidity.Invalid,
      highlightState: isHovered ? ESlotHighlightState.HoverInvalid : ESlotHighlightState.Idle,
      reason: 'Slot occupied',
    };
  }

  if (input.isTotemOnly && input.slotRow === EBoardRowKind.Attack) {
    return {
      validity: EDragValidity.Invalid,
      highlightState: isHovered ? ESlotHighlightState.HoverInvalid : ESlotHighlightState.Idle,
      reason: 'Totems cannot enter Attack row',
    };
  }

  const isSynergy = input.slotRow === input.preferredRow;
  if (isHovered) {
    return {
      validity: EDragValidity.Valid,
      highlightState: isSynergy
        ? ESlotHighlightState.SynergyValid
        : ESlotHighlightState.HoverValid,
      reason: isSynergy ? 'Synergy row match' : 'Valid placement',
    };
  }

  return {
    validity: EDragValidity.Valid,
    highlightState: isSynergy ? ESlotHighlightState.SynergyValid : ESlotHighlightState.Eligible,
    reason: isSynergy ? 'Synergy row' : 'Open slot',
  };
}

export class GameEventBus {
  private readonly listeners = new Set<GameEventListener>();
  private readonly history: IGameEvent[] = [];
  private readonly maxHistory: number;
  private seq = 0;

  constructor(maxHistory = 60) {
    this.maxHistory = Math.max(8, maxHistory);
  }

  public subscribe(listener: GameEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public emit(
    partial: Omit<IGameEvent, 'seq'> & { timestampMs?: number },
  ): IGameEvent {
    const event: IGameEvent = {
      seq: ++this.seq,
      timestampMs: partial.timestampMs ?? 0,
      kind: partial.kind,
      label: partial.label,
      cardId: partial.cardId,
      targetCardId: partial.targetCardId,
      slotId: partial.slotId,
      row: partial.row,
      validity: partial.validity,
      energyFamily: partial.energyFamily,
      poseFlags: partial.poseFlags,
      position: {
        x: partial.position.x,
        y: partial.position.y,
        z: partial.position.z,
      },
      detail: partial.detail,
    };

    this.history.unshift(event);
    if (this.history.length > this.maxHistory) {
      this.history.length = this.maxHistory;
    }

    for (const listener of this.listeners) {
      listener(event);
    }

    return event;
  }

  public getHistory(): readonly IGameEvent[] {
    return this.history;
  }

  public clear(): void {
    this.history.length = 0;
  }
}

export function createEmptyEventPayload(
  kind: EGameEventKind,
  label: string,
  detail: string,
  energyFamily: EVfxEnergyFamily,
  timestampMs: number,
  overrides?: Partial<Omit<IGameEvent, 'seq' | 'kind' | 'label' | 'detail' | 'energyFamily' | 'timestampMs'>>,
): Omit<IGameEvent, 'seq'> {
  return {
    timestampMs,
    kind,
    label,
    detail,
    energyFamily,
    cardId: overrides?.cardId ?? '',
    targetCardId: overrides?.targetCardId ?? '',
    slotId: overrides?.slotId ?? '',
    row: overrides?.row ?? EBoardRowKind.Allies,
    validity: overrides?.validity ?? EDragValidity.None,
    poseFlags: overrides?.poseFlags ?? ECardPoseFlags.None,
    position: overrides?.position ?? { x: 0, y: 0, z: 0 },
  };
}
