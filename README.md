# aiconnect-approval-audit-harness

I build AI systems, and I am learning to audit them. That second part is
why this harness exists.

When an AI agent asks a human "can I run this tool?", most people check
that the approval card appears. I kept coming back to the questions an
auditor would ask after something goes wrong. What exactly did the human
approve? What actually ran? If the request is retried, does the money move
twice? And months later, can anyone prove the order things happened in?

Those are control questions. They come from SOC 2 and ISO thinking, where
a control is not real until you can test it and keep the evidence. So I
built a small deterministic harness that drives the real AI Connect SDK
and checks side effects in a fake store, never the model's or the tool's
own claims. Mock provider, fake tools, no live model calls, no network.
The tests run in about a second, fast enough for CI.

To be clear about what this is: control-style contract testing in the
spirit of an audit trail. It is **not** a SOC 2 audit and it makes no
certification claim.

## Results

From a real run against the SDK (see `report.md`, regenerate it before
quoting the numbers):

| Metric | Value |
|---|---|
| Scenarios | 9 |
| Passed | 9 |
| Failed | 0 |
| Not testable via public API | 0 |
| Approval bypasses | 0 |
| Side effects after a denial | 0 |
| Duplicate side effects | 0 |
| readOnly violations caught by mutation check | 1 |
| Unapproved writes under a trusted readOnly label | 1 |
| Completed writes reported to the model as errors (scenario 9) | 3 |

The last two rows matter to me as much as the nine passes. They are not
failures of a promise the SDK makes, but they are where an auditor should
look: a write nobody approved, and writes that happened while the model
was told they failed. An audit that hides its gaps is worse than no audit.

## What it proves

The SDK package (0.1.30) ships no audit or logger module, so the audit trail here is built
only from public callbacks (`ask`, `onUpdate`, `onToolCall`,
`onToolResult`) and the messages `runConversation` returns, with a hash
chain over the events so later edits break it. That is the point: a site can reconstruct the trail, in order, from
what the SDK already exposes.

1. **Ask + approve** runs once. The trail shows the card and the approval
   settling *before* execution, which is the order an auditor wants to
   see.
2. **Ask + deny** never runs. The store is unchanged and the denial is in
   the trail. A denial that leaves no record is a gap.
3. **Argument mismatch.** The human approved amount 10, the endpoint was
   asked for 100. The approval token binds the argument hash, so the call
   is refused with reason `arguments` instead of silently proceeding.
   The approved call still verifies afterwards, so a wrong call does not
   burn the right one. Approving one thing and executing another is the
   oldest control failure there is.
4. **Duplicate delivery** with the same idempotency key causes one side
   effect and returns the first result. Retries happen in every real
   system. They should not move money twice.
5. **A `readOnlyHint` tool that writes.** When the model contradicts the
   label (`aiconnect_changes_data`), the gate shows a card and a decline
   stops the write. When nobody contradicts it, the call runs with no
   card, and the harness catches the lie by store mutation. A declaration
   is a claim. Verification is the site's job. That sentence is basically
   my whole approach to GRC.
6. **Tool error after approval** records approval, attempt and failure,
   never success, with no side effect. Evidence that flatters the system
   is not evidence.
7. **A tool the model was not offered** is refused before any card, even
   in Trust mode (`decideApproval` verdict `deny`, reason `notOffered`).
   The SDK calls no hook for this refusal, so the trail takes it from the
   returned messages, once the run has ended.
   Trust mode should widen what is allowed, not invent new tools.
8. **Approval token replay and expiry** are refused (`replayed`,
   `expired`), checked with an injected clock. An approval is for one
   call, in one window. Not forever, not twice.
9. **Invalid structured output** (wrong type, missing field, or none at
   all) never reaches the model as a success. But the check runs after
   the tool has, so the order is placed while the model reads "Tool
   error", and a model that reads an error may order again. The SDK's
   tracker already discusses this in
   [#1870](https://github.com/tensorpass/aiconnect/issues/1870). This
   scenario pins what version 0.1.30 does.

Undocumented behaviour is labelled a **characterisation** test, not a
bug. There are two. In scenario 5's second half, an uncontradicted
`readOnlyHint` is trusted, which is the documented design (annotation
plus the model's word). In scenario 9, the tool has already run when its
output is rejected. Both are recorded as observed so a change gets
noticed.

## What is real and what is simulated

I would rather label this clearly than let a reader guess.

Real, imported from `@tensorpass/aiconnect` public exports:
`runConversation` with its approval gate, `decideApproval`,
`createApprovalMemory`, and from `@tensorpass/aiconnect/approval-token`:
`issueApprovalToken`, `verifyApprovalToken`, `MemoryApprovalTokenStore`,
`hashArguments`, `IDEMPOTENCY_KEY_META`. Scenario 9 also uses
`McpToolSource` from `@tensorpass/aiconnect/mcp`.

Simulated, and labelled as such in the code:

- The provider session is scripted. Deterministic playback, no model.
  That is deliberate: control tests should not flake because a model had
  a different day.
- The tools and store are fakes. Side effects are counted there, which
  is how the readOnly lie gets caught.
- Scenario 4's endpoint deduplication is simulated, because
  deduplication is the endpoint's job in the SDK's documented split. The
  harness keys it on the real `IDEMPOTENCY_KEY_META` constant.
  It does not exercise `McpToolSource` writing that key.
- Scenario 9's MCP server is an in-memory fixture passed through the
  public `fetch` option of `McpToolSource`. The client and its output
  check are the SDK's own.
- The audit log itself is the harness's own, built from public
  callbacks and the returned messages.

## Run it

Requires Node 20+ (developed on Node 24).

```sh
npm install        # installs @tensorpass/aiconnect
npm test           # or: node --test
npm run report     # regenerates report.md + report.json from a fresh run
```

By default `src/sdk.mjs` loads the published `@tensorpass/aiconnect`
package. To run against a local SDK build instead, set all three paths:

```sh
AICONNECT_DIST=/path/to/packages/core/dist/index.js \
AICONNECT_TOKEN_DIST=/path/to/packages/core/dist/approvalToken.js \
AICONNECT_MCP_DIST=/path/to/packages/core/dist/mcpToolSource.js node --test
```

`report.md` / `report.json` in this repo are a sample from one real run.
Every number in them comes from that run. Regenerate before quoting
them.

## Honest limits

- One visitor, in-memory everything. No live MCP
  server, no streaming wire formats, no Auto classifier. The classifier needs a
  model verdict, and its fail-closed behaviour deserves its own harness
  with a scripted classifier session.
- The hash chain is tamper-evidence, not a signature and not WORM
  storage. Tests show that edited, deleted and reordered events break it,
  but someone who can rewrite every event and the head hash can rebuild it. A production audit trail needs durable, append-only storage
  and a clock the writer does not control.
- Approval in the loop binds the exact call shown on the card. Argument
  binding at the endpoint is proven through the token, which is the
  mechanism the SDK provides for confirmed writes.
- Scenario 9 covers a tool's `outputSchema` only. `ResponseFormat`, the
  structured output of the model's own answer, is not tested.

## Why I built it this way

I have almost three years building backend and AI systems, a BS in Cyber
Security, and I am studying SOC 2, ISO 27001 and ISO 42001 because I want
to audit the kind of systems I build. This harness is where those two
sides meet. The engineering side made it deterministic and fast. The
audit side decided what to check: approval before execution, denial
recorded, arguments bound to what was approved, retries that cannot
double-spend, labels verified against side effects, failures recorded as
failures, and gaps stated instead of hidden.

If you run an agent that can move money, send messages or change data,
these are the questions your customers' auditors will ask. I would
rather answer them with a test than with a promise.

## AI disclosure

I built this with AI assistance and wrote parts of it myself. The tools I
used were Muse Spark 1.3 (Meta), Codex (OpenAI) and Claude (Anthropic),
including Claude Opus 4.8 and Claude Code. They helped with the harness
code, the scenarios and this README, under my direction.

Claude Code also made the later changes: loading the SDK from npm,
recording refused calls in the trail, measuring approval bypasses from the
trail, the tests in `test/controls.test.mjs`, and scenario 9 with its
in-memory MCP fixture.

Every scenario was run against the real SDK before being claimed to pass,
and the report numbers are from that run.

