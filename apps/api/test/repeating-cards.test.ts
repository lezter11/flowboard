import assert from 'node:assert/strict';
import test from 'node:test';
import { nextDue, resetChecks } from '../src/services/repeating-cards.ts';

test('monthly repeats recover the original day after short months', () => {
  assert.equal(nextDue('2028-01-31','2028-01-31','monthly',31),'2028-02-29');
  assert.equal(nextDue('2028-02-29','2028-02-29','monthly',31),'2028-03-31');
  assert.equal(nextDue('2026-01-31','2026-02-28','monthly',31),'2026-03-31');
});

test('downtime skips missed days and keeps the weekly weekday', () => {
  assert.equal(nextDue('2026-01-01','2026-12-31','daily',1),'2027-01-01');
  assert.equal(nextDue('2026-01-01','2026-01-20','weekly',1),'2026-01-22');
});

test('only real checklist marks reset', () => {
  assert.equal(resetChecks('Note [x]\r\n- [X] send\n  * [x] check\n```\n- [x] sample\n```'),
    'Note [x]\r\n- [ ] send\n  * [ ] check\n```\n- [x] sample\n```');
});

test('repeat schedules stop at the end of the supported calendar', () => {
  for (const frequency of ['daily','weekly','monthly'] as const) {
    assert.equal(nextDue('9999-12-31','9999-12-31',frequency,31), null);
  }
});
