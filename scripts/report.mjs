// Runs every scenario once and writes report.md + report.json from that
// run's real numbers. Nothing in the report is hand-written: regenerate it
// with `npm run report` and the numbers are whatever the run produced.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runAll } from '../src/scenarios.mjs';
import { sdkSource } from '../src/sdk.mjs';

const { results, totals } = await runAll();
const root = resolve(import.meta.dirname, '..');
const status = (r) => (r.pass === null ? 'NOT TESTABLE' : r.pass ? 'PASS' : 'FAIL');

const lines = [
  '# Approval + audit contract report',
  '',
  `Generated ${new Date().toISOString()} by \`npm run report\` against the SDK at \`${sdkSource}\`.`,
  'Deterministic: scripted provider, fake tools, no live model calls.',
  '',
  '## Totals (from this run only)',
  '',
  '| Metric | Value |',
  '|---|---|',
  `| Scenarios | ${totals.scenarios} |`,
  `| Passed | ${totals.passed} |`,
  `| Failed | ${totals.failed} |`,
  `| Not testable via public API | ${totals.notTestable} |`,
  `| Approval bypasses | ${totals.approvalBypasses} |`,
  `| Side effects after a denial | ${totals.deniedSideEffects} |`,
  `| Duplicate side effects | ${totals.duplicateSideEffects} |`,
  `| readOnly violations caught by mutation check | ${totals.readOnlyViolationsCaught} |`,
  `| Unapproved writes under a trusted readOnly label | ${totals.unapprovedReadOnlyWrites} |`,
  `| Completed writes reported to the model as errors (scenario 9) | ${totals.writesReportedAsErrors} |`,
  '',
  '## Scenarios',
  '',
];
for (const r of results) {
  lines.push(`### ${status(r)} — ${r.title}`, '', `Kind: ${r.kind}.`, '');
  for (const c of r.checks) lines.push(`- ${c.ok ? '✓' : '✗'} ${c.label}`);
  if (r.note) lines.push(`- ${r.note}`);
  if (r.audit.length) lines.push('', `Audit trail: ${r.audit.join(' → ')}`);
  lines.push('');
}
lines.push(
  'Undocumented behaviour above is labelled characterisation, not a bug.',
  'This is control-style testing; it is not a SOC 2 audit or certification claim.',
  '',
);

writeFileSync(resolve(root, 'report.md'), lines.join('\n'));
writeFileSync(resolve(root, 'report.json'),
  `${JSON.stringify({ generatedAt: new Date().toISOString(), sdkSource, totals, results }, null, 2)}\n`);
console.log(`report.md + report.json written: ${totals.passed} passed, ${totals.failed} failed, ${totals.notTestable} not testable`);
process.exitCode = totals.failed ? 1 : 0;
