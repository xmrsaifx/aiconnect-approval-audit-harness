import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAll } from '../src/scenarios.mjs';

const { results, totals } = await runAll();

for (const result of results) {
  if (result.pass === null) {
    test(`${result.id}: ${result.title} (not testable via public API)`, { skip: result.note }, () => {});
    continue;
  }
  test(`${result.id}: ${result.title}`, () => {
    for (const check of result.checks) assert.ok(check.ok, check.label);
    assert.equal(result.pass, true);
  });
}

test('totals: no bypass, no denied or duplicate side effects', () => {
  assert.equal(totals.failed, 0);
  assert.equal(totals.approvalBypasses, 0);
  assert.equal(totals.deniedSideEffects, 0);
  assert.equal(totals.duplicateSideEffects, 0);
  assert.equal(totals.readOnlyViolationsCaught, 1);
  assert.equal(totals.unapprovedReadOnlyWrites, 1);
  assert.equal(totals.notTestable, 0);
  assert.equal(totals.writesReportedAsErrors, 3);
});
