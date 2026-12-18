import test from 'node:test';
import assert from 'node:assert/strict';
import { EBoardRowKind, EDragValidity, EVfxEnergyFamily } from './contracts';
import {
  createEmptyEventPayload,
  EGameEventKind,
  ESlotHighlightState,
  evaluateSlotEligibility,
  GameEventBus,
} from './events';

test('GameEventBus emits monotonic seq IDs, notifies subscribers, caps history newest-first, and clears cleanly', () => {
  const bus = new GameEventBus(8);
  const seen: number[] = [];
  const unsub = bus.subscribe((ev) => seen.push(ev.seq));

  for (let i = 1; i <= 10; i++) {
    bus.emit(
      createEmptyEventPayload(
        i % 2 === 0 ? EGameEventKind.CardPlaced : EGameEventKind.CardDrawn,
        `Event ${i}`,
        `Detail ${i}`,
        EVfxEnergyFamily.Arcane,
        i * 100,
      ),
    );
  }

  assert.equal(seen.length, 10);
  assert.equal(seen[0], 1);
  assert.equal(seen[9], 10);
  assert.equal(bus.getHistory().length, 8, 'Ring buffer must cap at maxHistory');
  assert.equal(bus.getHistory()[0].seq, 10, 'Newest event must be at index 0');
  assert.equal(bus.getHistory()[7].seq, 3, 'Oldest retained event must be #3');

  unsub();
  bus.emit(
    createEmptyEventPayload(
      EGameEventKind.SpellImpact,
      'After unsub',
      'Should not fire listener',
      EVfxEnergyFamily.Fire,
      1100,
    ),
  );
  assert.equal(seen.length, 10);

  bus.clear();
  assert.equal(bus.getHistory().length, 0);
});

test('evaluateSlotEligibility enforces occupied, totem-only, synergy row, and open slot rules', () => {
  // Occupied slot hovered -> Invalid + HoverInvalid
  const occ = evaluateSlotEligibility(
    {
      slotOccupied: true,
      slotRow: EBoardRowKind.Attack,
      preferredRow: EBoardRowKind.Attack,
      isTotemOnly: false,
    },
    true,
  );
  assert.equal(occ.validity, EDragValidity.Invalid);
  assert.equal(occ.highlightState, ESlotHighlightState.HoverInvalid);

  // Totem-only card dragged onto Attack row -> Invalid + HoverInvalid when hovered
  const totemErr = evaluateSlotEligibility(
    {
      slotOccupied: false,
      slotRow: EBoardRowKind.Attack,
      preferredRow: EBoardRowKind.Totems,
      isTotemOnly: true,
    },
    true,
  );
  assert.equal(totemErr.validity, EDragValidity.Invalid);
  assert.equal(totemErr.highlightState, ESlotHighlightState.HoverInvalid);

  // Preferred synergy row open -> Valid + SynergyValid
  const syn = evaluateSlotEligibility(
    {
      slotOccupied: false,
      slotRow: EBoardRowKind.Allies,
      preferredRow: EBoardRowKind.Allies,
      isTotemOnly: false,
    },
    false,
  );
  assert.equal(syn.validity, EDragValidity.Valid);
  assert.equal(syn.highlightState, ESlotHighlightState.SynergyValid);

  // Non-preferred open row hovered -> Valid + HoverValid
  const openHov = evaluateSlotEligibility(
    {
      slotOccupied: false,
      slotRow: EBoardRowKind.Attack,
      preferredRow: EBoardRowKind.Allies,
      isTotemOnly: false,
    },
    true,
  );
  assert.equal(openHov.validity, EDragValidity.Valid);
  assert.equal(openHov.highlightState, ESlotHighlightState.HoverValid);
});
