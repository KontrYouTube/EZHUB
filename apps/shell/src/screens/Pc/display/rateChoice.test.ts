import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canShowRateAlias, chosenRate, planRateChoice, reconcileRateAliases, maximumPickerRate } from './rateChoice.ts';

const rates = [60, 144];
test('the playful 320 option is offered only when 144 is supported and 320 is not real', () => {
  assert.equal(canShowRateAlias(rates), true);
  assert.equal(canShowRateAlias([60, 120]), false);
  assert.equal(canShowRateAlias([60, 144, 320]), false);
});
test('selecting the alias while physically at 144 needs no native mode switch', () => {
  assert.deepEqual(planRateChoice({ hz: 144, rates }, 320), { physicalHz: 144, alias: true, switchNeeded: false });
  assert.equal(chosenRate({ hz: 144, rates }, true), 320);
  assert.deepEqual(planRateChoice({ hz: 144, rates }, 144), { physicalHz: 144, alias: false, switchNeeded: false });
  assert.equal(chosenRate({ hz: 144, rates }, false), 144);
});
test('selecting the alias from another real mode requests 144 and never 320', () => {
  assert.deepEqual(planRateChoice({ hz: 60, rates }, 320), { physicalHz: 144, alias: true, switchNeeded: true });
  assert.equal(chosenRate({ hz: 60, rates }, true), 60);
});
test('unsupported aliases are rejected while genuine 320 remains an actual setting', () => {
  assert.equal(planRateChoice({ hz: 60, rates: [60, 120] }, 320), null);
  assert.deepEqual(planRateChoice({ hz: 144, rates: [60, 144, 320] }, 320), { physicalHz: 320, alias: false, switchNeeded: true });
});
test('a mode refresh keeps the chosen alias for its own display only, clearing on revert or loss of support', () => {
  const a = { device: 'a', hz: 144, rates };
  const b = { device: 'b', hz: 144, rates };
  assert.deepEqual(reconcileRateAliases(['a'], [a, b]), ['a']);
  assert.deepEqual(reconcileRateAliases(['a'], [{ ...a, hz: 60 }, b]), []);
  assert.deepEqual(reconcileRateAliases(['a'], [{ ...a, rates: [60, 120] }, b]), []);
  assert.deepEqual(reconcileRateAliases(['a'], [b]), []);
});
test('the maximum picker badge belongs to 320 on a 144 Hz display without changing the physical maximum', () => {
  assert.equal(maximumPickerRate([60, 144]), 320);
  assert.equal(maximumPickerRate([144]), 320);
  assert.equal(maximumPickerRate([60, 120]), 120);
  assert.equal(maximumPickerRate([60, 144, 360]), 360);
});