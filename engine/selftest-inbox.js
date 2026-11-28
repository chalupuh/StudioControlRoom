#!/usr/bin/env node
// Inbox summary tests: inboxItems(runs), titleFromSlug, staleness, exclusions.
const { inboxItems, titleFromSlug, isStale, STALE_MS } = require('./inbox.js');
let fails = 0;
const check = (ok, name) => { console.log(`  ${ok ? '✓' : '✗'} ${name}`); if (!ok) fails++; };

const NOW = Date.now();

// Helper: minimal run fixture
const run = (overrides) => ({
  id: 'r-001',
  pipeline: 'default',
  vars: { slug: 'lane-k-routing', date: '2024-01-01', soft: {}, home: '.' },
  stages: [],
  cursor: null,
  gates: {},
  history: [],
  status: 'waiting-gate',
  created: new Date(NOW - 3600000).toISOString(), // production run shape
  updated: new Date(NOW - 3600000).toISOString(),
  blockedReason: null,
  reworks: {},
  reworkRecords: [],
  ...overrides,
});

// ── titleFromSlug ──
{
  check(titleFromSlug('lane-k-routing') === 'Lane K: routing', 'titleFromSlug formats lane slug');
  check(titleFromSlug('my-app-auth') === 'My app auth', 'titleFromSlug capitalises first word');
  check(titleFromSlug(null) === 'Untitled', 'titleFromSlug null → Untitled');
  check(titleFromSlug('') === 'Untitled', 'titleFromSlug empty → Untitled');
  check(titleFromSlug('single') === 'Single', 'titleFromSlug single word');
}

// ── gate run ──
{
  const gateRun = run({
    status: 'waiting-gate',
    gates: {
      'qa-review': { status: 'waiting', title: 'Security audit', since: NOW - 7200000 },
    },
  });
  const items = inboxItems([gateRun], NOW);
  check(items.length === 1, 'gate run produces one inbox item');
  check(items[0].kind === 'gate', 'kind is "gate"');
  check(items[0].title === 'Lane K: routing', 'title derived from slug');
  check(items[0].why === 'Ready for your approval: Security audit', 'why contains gate title');
  check(items[0].recommendation === 'Review and approve', 'gate recommendation');
  check(items[0].actions.length === 1, 'gate has one action');
  check(items[0].actions[0].type === 'approve', 'gate action type');
}

// ── fresh blocked run ──
{
  const blockedRun = run({
    id: 'r-002',
    status: 'blocked',
    created: NOW - 5400000, // 1.5 h ago
    blockedReason: 'QA failed',
    reworks: { 'qa-review': 3 },
    reworkRecords: [
      { round: 1, report: '' },
      { round: 2, report: '' },
      { round: 3, report: '### B-1. Database connection leaks\n`db.js:12` — connection not closed' },
    ],
  });
  const items = inboxItems([blockedRun], NOW);
  check(items.length === 1, 'blocked run produces one inbox item');
  check(items[0].kind === 'blocked', 'kind is "blocked"');
  check(items[0].stale === false, 'fresh blocked run is not stale');
  check(items[0].recommendation === 'Let Claude take it (Sonnet fixes the remaining findings, then resume)', 'blocked recommendation');
  check(items[0].why.includes('Stuck after 3 fix rounds'), 'why mentions 3 fix rounds');
  check(items[0].why.includes('qa-review'), 'why mentions stage name');
}

// ── stale blocked run (>24 h + newer run on same backlog) ──
{
  const oldBlocked = run({
    id: 'r-003',
    status: 'blocked',
    created: NOW - STALE_MS - 3600000, // 25 h ago
    blockedReason: 'QA failed',
    reworks: { 'qa-review': 2 },
    reworkRecords: [],
  });
  const newerRun = run({
    id: 'r-004',
    status: 'running',
    created: NOW - 1800000, // 30 min ago
  });
  const items = inboxItems([oldBlocked, newerRun], NOW);
  const staleItem = items.find((i) => i.runId === 'r-003');
  check(staleItem !== undefined, 'stale run is in inbox');
  check(staleItem.stale === true, 'old blocked run is flagged stale');
  check(staleItem.recommendation === 'Close: superseded', 'stale run recommendation');
  check(!items.find((i) => i.runId === 'r-004'), 'running run is excluded');
}

// ── done run excluded ──
{
  const doneRun = run({ id: 'r-005', status: 'done' });
  check(inboxItems([doneRun], NOW).length === 0, 'done run excluded from inbox');
}

// ── closed run excluded ──
{
  const closedRun = run({ id: 'r-006', status: 'closed' });
  check(inboxItems([closedRun], NOW).length === 0, 'closed run excluded from inbox');
}

// ── running / paused / stopped excluded ──
{
  const allExcluded = [
    { id: 'r-007', status: 'running' },
    { id: 'r-008', status: 'paused' },
    { id: 'r-009', status: 'stopped' },
  ];
  check(inboxItems(allExcluded.map((o) => run(o)), NOW).length === 0, 'running/paused/stopped excluded');
}

// ── empty / null input ──
{
  check(inboxItems([]).length === 0, 'empty array → no items');
  check(inboxItems(null).length === 0, 'null → no items');
  check(inboxItems(undefined).length === 0, 'undefined → no items');
}

// ── sort order (most recent first) ──
{
  const older = run({ id: 'r-010', status: 'waiting-gate', created: NOW - 86400000,
    gates: { qa: { status: 'waiting', title: 'Old gate', since: NOW - 86400000 } } });
  const newer = run({ id: 'r-011', status: 'waiting-gate', created: NOW - 3600000,
    gates: { qa: { status: 'waiting', title: 'New gate', since: NOW - 3600000 } } });
  const items = inboxItems([older, newer], NOW);
  check(items[0].runId === 'r-011', 'most recent item first');
  check(items[1].runId === 'r-010', 'older item second');
}

// ── mixed run types ──
{
  const mixed = [
    run({ id: 'r-10', status: 'done' }),
    run({ id: 'r-11', status: 'waiting-gate', gates: { qa: { status: 'waiting', title: 'Sign-off', since: NOW } } }),
    run({ id: 'r-12', status: 'blocked', created: NOW - 5400000, reworks: { build: 1 }, reworkRecords: [] }),
    run({ id: 'r-13', status: 'closed' }),
  ];
  const items = inboxItems(mixed, NOW);
  check(items.length === 2, 'mixed: only gate and blocked included');
  check(items[0].runId === 'r-11', 'mixed: gate item first (more recent)');
  check(items[1].runId === 'r-12', 'mixed: blocked item second');
}

if (fails) { console.error(`\n${fails} inbox test(s) failed`); process.exit(1); }
console.log('\nInbox self-tests passed');
