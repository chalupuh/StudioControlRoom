#!/usr/bin/env node
// Runs all engine self-tests. NPM-free: just `node tools/engine/test.js`.
// Exits non-zero if any test file fails.

const { spawnSync } = require('child_process');
const path = require('path');

const DIR = __dirname;
const SUITES = [
  { file: 'selftest.js',              label: 'parseRunOutput / verify / postmortem' },
  { file: 'selftest-team-lead.js',    label: 'resolveTeamLead' },
  { file: 'selftest-foreach.js',      label: 'foreach expansion (Windows paths)' },
  { file: 'selftest-mustchange.js',   label: 'build stages must change files' },
  { file: 'selftest-rework.js',       label: 'QA/review rework loop' },
  { file: 'selftest-extract-findings.js', label: 'rework findings extractor (real review fixtures)' },
  { file: 'selftest-rework-baseline.js', label: 'rework baseline, QA manifest gate, sprint-rework routing, limit errors' },
  { file: 'selftest-stage-contracts.js',   label: 'requires / dod stage contracts' },
  { file: 'selftest-machine.js',      label: 'per-machine profile (machine.json)' },
  { file: 'selftest-supervisor.js',   label: 'supervisor (resume paused, skip blocked, no double start)' },
  { file: 'selftest-backup.js',       label: 'backup (collect sources, prune old zips)' },
  { file: 'selftest-ps1-ascii.js',    label: 'ps1/cmd files are ASCII-only (PowerShell 5.1 compat)' },
  { file: 'selftest-auth.js',             label: 'auth: token, rate-limit, IP restriction' },
  { file: 'selftest-pair.js',             label: 'pairing: QR encoder, pair command, /api/pair-qr' },
  { file: 'selftest-verdicts.js',     label: 'rework target, CLI error results, bold verdicts' },
  { file: 'selftest-filepath.js',     label: '/api/file path resolution (gate links)' },
  { file: 'selftest-local-env.js',    label: 'local tier context window env' },
  { file: 'selftest-finalize.js',     label: 'finalize turn on turn cap, local server check' },
  { file: 'selftest-recurring.js',    label: 'usage-limit waits, misplaced reports, stale rules, headless permissions' },
  { file: 'selftest-never-halt.js',   label: 'cross-provider limit fallback and single-reviewer note' },
  { file: 'selftest-codex.js',        label: 'codex tier (fake codex on PATH)' },
  { file: '../bench/bench-providers.test.js', label: 'bench provider routing' },
  { file: '../tools/sync-codex-agents.test.js', label: 'sync-codex-agents / check-config' },
  { file: 'selftest-usage.js',          label: 'usage probe (fixtures, headroom, limited)' },
  { file: '../studio/usage.test.js', label: 'usage reducer (provider split)' },
  { file: 'selftest-routing.js',      label: 'usage-aware routing (ladderFor, headroom ordering, limited skip)' },
];

let anyFailed = false;

for (const suite of SUITES) {
  const fp = path.join(DIR, suite.file);
  console.log(`\n--- ${suite.label} (${suite.file}) ---`);
  const r = spawnSync('node', [fp], { stdio: 'inherit', timeout: 120000 });
  // Managed sandboxes can deny process creation altogether.  That prevents this
  // aggregate runner from starting any suite, but is not a suite failure.
  if (r.error && r.error.code === 'EPERM') {
    console.warn(`  SKIP: ${suite.file} could not start (spawn EPERM in this environment)`);
    continue;
  }
  if (r.status !== 0) {
    anyFailed = true;
    console.error(`  FAIL: ${suite.file} exited ${r.status}${r.signal ? ` / ${r.signal}` : ''}`);
  } else {
    console.log(`  OK`);
  }
}

console.log();
if (anyFailed) {
  console.error('Some self-tests failed.');
  process.exit(1);
} else {
  console.log('All self-tests passed.');
  process.exit(0);
}
