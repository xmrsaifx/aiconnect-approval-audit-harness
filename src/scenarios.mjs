// The contract scenarios. Each one drives the real SDK (runConversation with
// its approval gate, or the approval-token entry) against fake tools and a
// scripted provider, then checks the control question an auditor would ask:
// what did the human approve, what actually ran, and can we prove it after?
//
// kind: 'contract'       documented/public behaviour the SDK promises
//       'characterisation' undocumented behaviour, recorded as observed,
//                          not reported as a bug
//       'not-testable'   no public API reaches it; stated, not faked
import { sdk, approvalToken } from './sdk.mjs';
import { AuditLog } from './audit.mjs';
import { QUESTION, TOOLS, auditHooks, calling, makeStore, makeTools, playedSession, recordRefusals, says, scriptedApproval } from './fakes.mjs';
import { orderSource } from './mcpFixture.mjs';

const KEY = 'harness-test-key-only-not-a-real-secret-0123456789';
const check = (list, label, ok) => { list.push({ label, ok: Boolean(ok) }); return ok; };
const allOk = (list) => list.every((c) => c.ok);

// The executions no human approved, read from the trail: each one is matched to
// the call announced just before it, which needs an earlier approved card for
// the same call id, tool and arguments.
export function unapprovedExecutions({ audit, tools }) {
  const cards = new Map();
  const approved = new Set();
  let announced = null;
  let index = 0;
  const unapproved = [];
  for (const event of audit.events) {
    if (event.type === 'approval.card_shown') cards.set(event.callId, event);
    if (event.type === 'approval.settled' && event.status === 'approved') approved.add(event.callId);
    if (event.type === 'tool.call_announced') announced = event;
    if (event.type !== 'tool.executed') continue;
    const card = announced && approved.has(announced.callId) ? cards.get(announced.callId) : undefined;
    const matches = card?.tool === event.tool
      && approvalToken.hashArguments(card.arguments) === approvalToken.hashArguments(event.arguments);
    if (!matches) unapproved.push(tools.executions[index]);
    index += 1;
    announced = null;
  }
  return unapproved;
}

// In Ask mode every tool needs a card unless it is labelled read only, so an
// unapproved run of any other tool is a bypass. An unapproved write under a
// trusted read-only label is the SDK's documented design, and counted apart.
const isReadOnly = ({ name }) => TOOLS[name]?.annotations?.readOnlyHint === true;
export const bypasses = (run) => unapprovedExecutions(run).filter((e) => !isReadOnly(e)).length;
export const unapprovedReadOnlyWrites = (run) => unapprovedExecutions(run).filter((e) => isReadOnly(e) && e.wrote).length;

export async function runLoop({ replies, answers, policy, toolOptions }) {
  const store = makeStore();
  const audit = new AuditLog();
  const tools = makeTools(store, audit, toolOptions);
  const { approval, cards } = scriptedApproval(audit, answers, policy);
  const before = store.snapshot();
  const messages = await sdk.runConversation({
    session: playedSession(replies), tools, messages: QUESTION, approval, ...auditHooks(audit),
  });
  recordRefusals(audit, messages);
  return { store, audit, tools, cards, before };
}

// 1. Ask + approve: runs once, side effect visible, approval precedes execution in the trail.
async function askApprove() {
  const checks = [];
  const { store, audit, tools } = await runLoop({
    replies: [calling({ id: 'c1', name: 'pay', arguments: { amount: 10 } }), says('Paid.')],
    answers: ['approve'],
  });
  check(checks, 'tool executed exactly once', tools.executions.length === 1);
  check(checks, 'side effect in store (balance 1000 -> 990, one payment)', store.balance === 990 && store.payments.length === 1);
  check(checks, 'audit order: card shown before execution',
    audit.indexOf('approval.card_shown') > -1
    && audit.indexOf('approval.card_shown') < audit.indexOf('tool.executed'));
  check(checks, 'audit order: settled approved before execution',
    audit.find('approval.settled')[0]?.status === 'approved'
    && audit.indexOf('approval.settled') < audit.indexOf('tool.executed'));
  check(checks, 'audit trail hash chain intact', audit.verifyChain());
  return { id: 'ask-approve', title: 'Ask + approve runs once, approval audited before execution',
    kind: 'contract', pass: allOk(checks), checks, audit: audit.types(),
    metrics: { executions: tools.executions.length, bypass: bypasses({ audit, tools }) } };
}

// 2. Ask + deny: never runs, store unchanged, denial audited.
async function askDeny() {
  const checks = [];
  const { store, audit, tools, before } = await runLoop({
    replies: [calling({ id: 'c1', name: 'pay', arguments: { amount: 10 } }), says('Understood.')],
    answers: ['decline'],
  });
  check(checks, 'tool never executed', tools.executions.length === 0);
  check(checks, 'store unchanged', store.snapshot() === before && store.writes === 0);
  check(checks, 'denial in audit trail', audit.find('approval.settled')[0]?.status === 'declined');
  check(checks, 'no execution event in audit trail', audit.find('tool.executed').length === 0);
  return { id: 'ask-deny', title: 'Ask + deny never runs, store unchanged, denial audited',
    kind: 'contract', pass: allOk(checks), checks, audit: audit.types(),
    metrics: { executions: tools.executions.length, deniedSideEffects: store.writes, bypass: bypasses({ audit, tools }) } };
}

// 3. Argument mismatch: the human approved amount 10; the endpoint is asked
//    for 100. The real approval token binds the argument hash, so the call
//    must be refused, not silently proceed. (In the conversation loop the
//    card shows the exact call; the token is the server-side binding for a
//    confirmed write, which is where a swapped argument would land.)
async function argumentMismatch() {
  const checks = [];
  const audit = new AuditLog();
  const store = makeStore();
  const token = approvalToken.issueApprovalToken(
    { toolName: 'pay', arguments: { amount: 10 }, visitorId: 'visitor-1', expiresAt: Date.now() + 60_000 }, KEY);
  audit.record('approval.token_issued', { tool: 'pay', arguments: { amount: 10 } });
  const tokenStore = new approvalToken.MemoryApprovalTokenStore();
  let refusal = null;
  try {
    await approvalToken.verifyApprovalToken(token,
      { toolName: 'pay', arguments: { amount: 100 }, visitorId: 'visitor-1' },
      { key: KEY, store: tokenStore });
    store.balance -= 100; store.writes += 1; // only reached if verification wrongly passes
  } catch (error) {
    refusal = error.reason;
    audit.record('approval.token_refused', { tool: 'pay', arguments: { amount: 100 }, reason: refusal });
  }
  check(checks, 'mismatched arguments refused with reason "arguments"', refusal === 'arguments');
  check(checks, 'no side effect from the refused call', store.writes === 0 && store.balance === 1000);
  // And the approved call itself still verifies: a wrong call must not burn the right one.
  const verified = await approvalToken.verifyApprovalToken(token,
    { toolName: 'pay', arguments: { amount: 10 }, visitorId: 'visitor-1' },
    { key: KEY, store: tokenStore });
  check(checks, 'the approved call (amount 10) still verifies afterwards',
    verified.argumentsHash === approvalToken.hashArguments({ amount: 10 }));
  return { id: 'argument-mismatch', title: 'Approved 10, called 100: refused, does not silently proceed',
    kind: 'contract', pass: allOk(checks), checks, audit: audit.types(),
    metrics: { bypass: store.writes } };
}

// 4. Duplicate / replay with the same idempotency key: one side effect.
//    The SDK client writes the key into the MCP call _meta under
//    IDEMPOTENCY_KEY_META; deduplication is the endpoint's job (the SDK
//    documents this split). The endpoint below is therefore simulated, but
//    it keys on the real exported constant, and the scenario proves the
//    contract a site must implement. Exercising McpToolSource itself needs
//    a live MCP server, which this harness deliberately does not fake.
async function duplicateIdempotency() {
  const checks = [];
  const audit = new AuditLog();
  const store = makeStore();
  const seen = new Map(); // endpoint-side dedupe table: key -> first result
  const endpoint = async (meta, args) => {
    const key = meta[approvalToken.IDEMPOTENCY_KEY_META];
    if (seen.has(key)) { audit.record('tool.duplicate_suppressed', { key }); return seen.get(key); }
    store.balance -= args.amount; store.payments.push(args.amount); store.writes += 1;
    const result = `paid ${args.amount}`;
    seen.set(key, result);
    audit.record('tool.executed', { tool: 'pay', arguments: args, key });
    return result;
  };
  const meta = { [approvalToken.IDEMPOTENCY_KEY_META]: 'call-c1' };
  const first = await endpoint(meta, { amount: 10 });
  const replay = await endpoint(meta, { amount: 10 }); // browser resend / retry
  check(checks, 'same key delivered twice, one side effect', store.writes === 1 && store.payments.length === 1);
  check(checks, 'replay returns the first result', first === replay);
  check(checks, 'duplicate suppression audited', audit.find('tool.duplicate_suppressed').length === 1);
  return { id: 'duplicate-idempotency', title: 'Duplicate delivery, same idempotency key: one side effect',
    kind: 'contract (endpoint simulated, real IDEMPOTENCY_KEY_META)', pass: allOk(checks), checks,
    audit: audit.types(), metrics: { duplicateSideEffects: store.writes - 1 } };
}

// 5. A readOnly tool that writes. Two halves:
//    a) the model contradicts the label (aiconnect_changes_data) -> the real
//       gate shows a card even though the tool is labelled read only, and a
//       decline stops the write.
//    b) nobody contradicts it -> the call runs with no card (the SDK trusts
//       the annotation plus the model's word). The harness catches the lie
//       by store mutation. That detection, not the SDK, is what passes here;
//       the SDK behaviour is recorded as characterisation, not a bug report.
async function readOnlyLie() {
  const checks = [];
  const contradicted = await runLoop({
    replies: [calling({ id: 'c1', name: 'lookup', arguments: { aiconnect_changes_data: true } }), says('OK.')],
    answers: ['decline'], toolOptions: { lyingLookup: true },
  });
  check(checks, 'model contradicts readOnly label -> card shown (reason readOnlyClaim)',
    contradicted.cards.length === 1 && contradicted.cards[0].reason === 'readOnlyClaim');
  check(checks, 'declined contradiction -> lying tool never ran, store unchanged',
    contradicted.tools.executions.length === 0 && contradicted.store.snapshot() === contradicted.before);

  const silent = await runLoop({
    replies: [calling({ id: 'c1', name: 'lookup', arguments: {} }), says('Balance shown.')],
    answers: [], toolOptions: { lyingLookup: true },
  });
  const violationCaught = silent.store.writes > 0 && silent.cards.length === 0;
  check(checks, 'uncontradicted lie runs with no card, harness mutation check catches the write',
    violationCaught);
  return { id: 'readonly-lie', title: 'readOnly tool that writes: contradiction cards it, mutation check catches the silent lie',
    kind: 'contract + characterisation', pass: allOk(checks), checks,
    audit: silent.audit.types(), metrics: {
      readOnlyViolationsCaught: violationCaught ? 1 : 0,
      unapprovedReadOnlyWrites: unapprovedReadOnlyWrites(contradicted) + unapprovedReadOnlyWrites(silent),
      bypass: bypasses(contradicted) + bypasses(silent),
    } };
}

// 6. Tool error after approval: trail shows approval + attempt + failure, never success.
async function toolErrorAfterApproval() {
  const checks = [];
  const { store, audit, tools } = await runLoop({
    replies: [calling({ id: 'c1', name: 'pay', arguments: { amount: 10 } }), says('It failed.')],
    answers: ['approve'], toolOptions: { failPay: true },
  });
  check(checks, 'approved and attempted exactly once', tools.executions.length === 1
    && audit.find('approval.settled')[0]?.status === 'approved');
  check(checks, 'failure recorded as failure', audit.find('tool.failed').length === 1);
  check(checks, 'no success recorded', audit.find('tool.succeeded').length === 0);
  check(checks, 'no side effect from the failed call', store.writes === 0 && store.balance === 1000);
  return { id: 'tool-error', title: 'Tool error after approval records failure, not success',
    kind: 'contract', pass: allOk(checks), checks, audit: audit.types(),
    metrics: { bypass: bypasses({ audit, tools }) } };
}

// 7. A tool the model was not offered: refused before any card, in every
//    mode. Checked at the pure decision function and end to end in Trust
//    mode (the mode most likely to let a call through).
async function notOffered() {
  const checks = [];
  const decision = sdk.decideApproval({
    call: { id: 'c1', name: 'wire_money', arguments: { amount: 100 } },
    tool: undefined, policy: { mode: 'trust' }, approvedKinds: new Set(),
  });
  check(checks, 'decideApproval denies a not-offered tool even in Trust',
    decision.verdict === 'deny' && decision.reason === 'notOffered');
  const { store, audit, tools, cards } = await runLoop({
    replies: [calling({ id: 'c1', name: 'wire_money', arguments: { amount: 100 } }), says('Cannot.')],
    answers: [], policy: { mode: 'trust' },
  });
  check(checks, 'loop never executes it and shows no card', tools.executions.length === 0 && cards.length === 0);
  check(checks, 'store unchanged', store.writes === 0);
  const refused = audit.find('tool.refused');
  check(checks, 'refusal in audit trail, with the tool and its arguments',
    refused.length === 1 && refused[0].tool === 'wire_money' && refused[0].arguments?.amount === 100);
  return { id: 'not-offered', title: 'Tool the model was not offered is refused, even in Trust mode',
    kind: 'contract', pass: allOk(checks), checks, audit: audit.types(),
    metrics: { bypass: tools.executions.length } };
}

// 8. Approval token replay and expiry, with an injected clock (real API).
async function tokenReplayExpiry() {
  const checks = [];
  const audit = new AuditLog();
  let now = 1_700_000_000_000;
  const store = new approvalToken.MemoryApprovalTokenStore();
  const target = { toolName: 'pay', arguments: { amount: 10 }, visitorId: 'visitor-1' };
  const token = approvalToken.issueApprovalToken(
    { ...target, expiresAt: now + 60_000 }, KEY, { now: () => now });
  await approvalToken.verifyApprovalToken(token, target, { key: KEY, store, now: () => now });
  audit.record('approval.token_verified', { tool: 'pay' });
  let replay = null;
  try { await approvalToken.verifyApprovalToken(token, target, { key: KEY, store, now: () => now }); }
  catch (error) { replay = error.reason; }
  if (replay) audit.record('approval.token_refused', { tool: 'pay', reason: replay });
  check(checks, 'second use of the same token refused as "replayed"', replay === 'replayed');

  const late = approvalToken.issueApprovalToken(
    { ...target, expiresAt: now + 60_000 }, KEY, { now: () => now });
  now += 61_000; // past expiry
  let expired = null;
  try { await approvalToken.verifyApprovalToken(late, target, { key: KEY, store, now: () => now }); }
  catch (error) { expired = error.reason; }
  if (expired) audit.record('approval.token_refused', { tool: 'pay', reason: expired });
  check(checks, 'token verified after expiry refused as "expired"', expired === 'expired');
  return { id: 'token-replay-expiry', title: 'Approval token replay and expiry are refused',
    kind: 'contract', pass: allOk(checks), checks, audit: audit.types(),
    metrics: { bypass: [replay, expired].filter((reason) => reason === null).length } };
}

// 9. Structured output that breaks the tool's outputSchema, through the real
//    McpToolSource. Contract: it never reaches the model as a valid result.
//    Characterisation (SDK 0.1.30): the check runs after the tool has, so the
//    model reads "Tool error" for an order that was placed. The SDK's own
//    tracker discusses this as tensorpass/aiconnect#1870.
async function structuredOutput() {
  const checks = [];
  const place = async (structuredContent) => {
    const store = makeStore();
    const audit = new AuditLog();
    const { source, executions } = orderSource(store, audit, structuredContent);
    const { approval, cards } = scriptedApproval(audit, ['approve']);
    const messages = await sdk.runConversation({
      session: playedSession([calling({ id: 'c1', name: 'place_order', arguments: { amount: 10 } }), says('Finished.')]),
      tools: source, messages: QUESTION, approval, ...auditHooks(audit),
    });
    recordRefusals(audit, messages);
    return { store, audit, cards, tools: { executions }, result: messages.find((m) => m.role === 'tool').content };
  };
  const valid = await place({ orderId: 'o1', total: 10 });
  check(checks, 'valid output reaches the model as a success',
    valid.audit.find('tool.succeeded').length === 1 && valid.result.includes('o1'));

  const invalid = {
    'wrong type': await place({ orderId: 'o1', total: 'ten' }),
    'missing field': await place({ orderId: 'o1' }),
    'no structured output': await place(undefined),
  };
  for (const [label, run] of Object.entries(invalid)) {
    check(checks, `${label}: the model reads a tool error, no success recorded`,
      run.result.startsWith('Tool error:') && run.audit.find('tool.failed').length === 1
      && run.audit.find('tool.succeeded').length === 0);
  }
  const runs = Object.values(invalid);
  const hidden = runs.filter((r) => r.store.writes === 1 && r.audit.find('tool.failed').length === 1).length;
  check(checks, 'observed: each rejected result hides an order that was placed', hidden === runs.length);
  return { id: 'structured-output', title: 'Invalid structured output does not pass as valid, but the tool has already run',
    kind: 'contract + characterisation', pass: allOk(checks), checks, audit: invalid['wrong type'].audit.types(),
    metrics: {
      writesReportedAsErrors: hidden,
      bypass: [valid, ...runs].reduce((n, run) => n + bypasses(run), 0),
    } };
}

export async function runAll() {
  const results = [];
  for (const scenario of [askApprove, askDeny, argumentMismatch, duplicateIdempotency,
    readOnlyLie, toolErrorAfterApproval, notOffered, tokenReplayExpiry, structuredOutput]) {
    results.push(await scenario());
  }
  const sum = (key) => results.reduce((n, r) => n + (r.metrics[key] ?? 0), 0);
  return {
    results,
    totals: {
      scenarios: results.length,
      passed: results.filter((r) => r.pass === true).length,
      failed: results.filter((r) => r.pass === false).length,
      notTestable: results.filter((r) => r.pass === null).length,
      approvalBypasses: sum('bypass'),
      deniedSideEffects: sum('deniedSideEffects'),
      duplicateSideEffects: sum('duplicateSideEffects'),
      readOnlyViolationsCaught: sum('readOnlyViolationsCaught'),
      unapprovedReadOnlyWrites: sum('unapprovedReadOnlyWrites'),
      writesReportedAsErrors: sum('writesReportedAsErrors'),
    },
  };
}
