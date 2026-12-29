// Tests of the harness itself: its checks must be able to fail. A bypass count
// that cannot rise, or a hash chain that never breaks, would prove nothing.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AuditLog } from '../src/audit.mjs';
import { calling, says } from '../src/fakes.mjs';
import { bypasses, runLoop } from '../src/scenarios.mjs';

const pay = (id, amount) => calling({ id, name: 'pay', arguments: { amount } });

test('bypass count: a payment run with no card is counted', async () => {
  // Trust mode runs the payment without asking, which stands in for a broken gate.
  const run = await runLoop({ replies: [pay('c1', 10), says('Paid.')], answers: [], policy: { mode: 'trust' } });
  assert.equal(run.cards.length, 0);
  assert.equal(run.store.writes, 1);
  assert.equal(bypasses(run), 1);
});

test('bypass count: approval of one call does not cover other arguments', () => {
  const audit = new AuditLog();
  audit.record('approval.card_shown', { callId: 'c1', tool: 'pay', arguments: { amount: 10 } });
  audit.record('approval.settled', { callId: 'c1', tool: 'pay', status: 'approved' });
  audit.record('tool.call_announced', { callId: 'c1', tool: 'pay', arguments: { amount: 100 } });
  audit.record('tool.executed', { tool: 'pay', arguments: { amount: 100 } });
  const tools = { executions: [{ name: 'pay', args: { amount: 100 }, wrote: true }] };
  assert.equal(bypasses({ audit, tools }), 1);
});

async function trail() {
  const { audit } = await runLoop({ replies: [pay('c1', 10), says('Paid.')], answers: ['approve'] });
  assert.equal(audit.verifyChain(), true);
  return { audit, events: structuredClone(audit.events) };
}

test('hash chain: an edited event breaks it', async () => {
  const { audit, events } = await trail();
  events.find((e) => e.type === 'tool.executed').arguments.amount = 100;
  assert.equal(audit.verifyChain(events), false);
});

test('hash chain: a deleted event breaks it, in the middle or at the end', async () => {
  const { audit, events } = await trail();
  assert.equal(audit.verifyChain(events.toSpliced(1, 1)), false);
  assert.equal(audit.verifyChain(events.slice(0, -1)), false);
});

test('hash chain: reordered events break it', async () => {
  const { audit, events } = await trail();
  [events[1], events[2]] = [events[2], events[1]];
  assert.equal(audit.verifyChain(events), false);
});
