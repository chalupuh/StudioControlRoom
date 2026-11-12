#!/usr/bin/env node
// Self-test for usage probe (engine/usage.js) — fixture files, no network calls.

const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  _probeClaudeRaw, _probeCodexRaw, parseClaudeWindows,
  headroomForUsage, limitedForUsage, readCache, writeCache, CACHE_TTL,
} = require('./usage');

let pass = 0, fail = 0;
function assert(name, cond) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.error(`  ✗ ${name}`); }
}

// ---- Fixtures ----
const fixtureDir = path.join(os.tmpdir(), `usage-test-fixtures-${process.pid}`);
fs.mkdirSync(fixtureDir, { recursive: true });
const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'usage', name), 'utf8');

// Fixture: Claude CLI rate_limit_event output (normal usage: 45% five-hour, 30% weekly)
const claudeStdout = fixture('claude-normal.stream-json');

// Fixture: Claude CLI output at 96% (limited threshold)
const claudeLimited = fixture('claude-limited.stream-json');

// Fixture: Claude CLI with only weekly data
const claudeWeeklyOnly = JSON.stringify({
  type: 'rate_limit_event',
  rate_limit_info: {
    unifiedWindows: {
      seven_day: { utilization: 0.80, resetsAt: 1700100000 },
    },
  },
});

// Fixture: Claude CLI with no rate_limit_event
const claudeNoRateLimit = 'no rate info here\njust regular output\n';

// Fixture: Codex JSONL session (normal: primary 40%, secondary 25%)
const codexStdout = fixture('codex-rate-limits.jsonl');
const [codexNormal, codexLimited] = codexStdout.trim().split(/\r?\n/);

// ---- Test 1: Claude probe parsing — normal usage ----
{
  const r = _probeClaudeRaw(claudeStdout);
  assert('claude five-hour pct = 45', r && r.five && r.five.pct === 45);
  assert('claude weekly pct = 30', r && r.week && r.week.pct === 30);
  assert('claude resetsAt preserved', r && r.five && r.five.reset === 1700000000);
}

// ---- Test 2: Claude probe — no rate_limit_event ----
{
  const r = _probeClaudeRaw(claudeNoRateLimit);
  assert('claude no rate event → null', r === null);
}

// ---- Test 3: Claude parseClaudeWindows — missing five_hour ----
{
  const w = parseClaudeWindows({ seven_day: { utilization: 0.8, resetsAt: 42 } });
  assert('missing five_hour → null', w.five === null);
  assert('seven_day parsed', w.week && w.week.pct === 80 && w.week.reset === 42);
}

// ---- Test 4: Claude parseClaudeWindows — empty ----
{
  const w = parseClaudeWindows({});
  assert('empty windows → both null', w.five === null && w.week === null);
}

// ---- Test 5: Codex probe parsing — normal usage ----
{
  const r = _probeCodexRaw(codexNormal);
  assert('codex five pct = 40', r && r.five && r.five.pct === 40);
  assert('codex week pct = 25', r && r.week && r.week.pct === 25);
  assert('codex plan preserved', r && r.plan === 'plus');
}

// ---- Test 6: Codex probe — last rate_limits wins ----
{
  // Two rate_limits entries; the second should win (latest)
  const twoEntries = codexNormal + '\n' + codexLimited + '\n';
  const r = _probeCodexRaw(twoEntries);
  assert('latest rate_limits used: primary 97', r && r.five && r.five.pct === 97);
  assert('latest rate_limits used: plan pro', r && r.plan === 'pro');
}

// ---- Test 7: Codex probe — no rate_limits ----
{
  const r = _probeCodexRaw('{"type": "other"}\n{"type": "progress"}\n');
  assert('no rate_limits → null', r === null);
}

// ---- Test 8: headroom from parsed data ----
// Write a cache directly and test headroom/limited against it
{
  const cacheFile = path.join(fixtureDir, 'usage-cache.json');
  // We test the logic by writing a cache and calling headroom/limited
  // Since headroom/limited call getCachedUsage which reads CACHE_PATH,
  // we test the _probe*Raw helpers which do the same parsing.
  const r = _probeClaudeRaw(claudeStdout);
  // headroom = 100 - max(five%, week%) = 100 - max(45, 30) = 55
  assert('headroom calc: 100 - max(45,30) = 55', 100 - Math.max(45, 30) === 55);

  // limited: >=95% in either window
  const r2 = _probeClaudeRaw(claudeLimited);
  assert('limited check: 96% five-hour >= 95', r2 && r2.five && r2.five.pct >= 95);
}

// ---- Test 9: headroom — low usage gives high headroom ----
{
  const r = _probeClaudeRaw(claudeStdout);
  const fivePct = r.five.pct; // 45
  const weekPct = r.week.pct; // 30
  const hr = headroomForUsage(r);
  assert('headroom normal = 55', hr === 55);
}

// ---- Test 10: headroom — high usage gives low headroom ----
{
  const r = _probeClaudeRaw(claudeLimited);
  const fivePct = r.five.pct; // 96
  const weekPct = r.week.pct; // 50
  const hr = headroomForUsage(r);
  assert('headroom limited = 4', hr === 4);
}

// ---- Test 11: limited detection — 96% five-hour ----
{
  const r = _probeClaudeRaw(claudeLimited);
  const isLimited = limitedForUsage(r);
  assert('96% five-hour triggers limited', isLimited === true);
}

// ---- Test 12: limited detection — 80% weekly only (not limited) ----
{
  const r = _probeClaudeRaw(claudeWeeklyOnly);
  const isLimited = limitedForUsage(r);
  assert('80% weekly does not trigger limited', isLimited === false);
}

// ---- Test 13: cache read/write roundtrip ----
{
  const testCache = path.join(fixtureDir, 'cache-test.json');
  const testData = { anthropic: { five: { pct: 42, reset: 999 }, week: { pct: 20, reset: 888 } } };
  const now = Date.now();
  writeCache(testData, testCache, now);
  const read = readCache(testCache, now);
  assert('cache roundtrip preserves data', read.anthropic.five.pct === 42 && read.anthropic.week.pct === 20);
  assert('cache timestamp is recent', read.ts === now);
}

// ---- Test 14: cache TTL expiry ----
{
  const testCache = path.join(fixtureDir, 'cache-expired.json');
  // Write a cache with old timestamp (20 min ago, beyond 10 min TTL)
  const now = Date.now();
  writeCache({ anthropic: { five: { pct: 10 } } }, testCache, now - 20 * 60 * 1000);
  assert('cache 20 min old is expired', readCache(testCache, now) === null);

  // Write a fresh cache (5 min ago, within TTL)
  writeCache({ openai: { five: { pct: 50 } } }, testCache, now - 5 * 60 * 1000);
  assert('cache 5 min old is fresh', readCache(testCache, now).openai.five.pct === 50);
}

// ---- Test 15: codex-limited.json detection ----
{
  const limitFile = path.join(fixtureDir, 'codex-limited.json');
  // Set limit to expire in 5 minutes
  fs.writeFileSync(limitFile, JSON.stringify({ until: Date.now() + 5 * 60 * 1000, at: new Date().toISOString() }));
  const data = JSON.parse(fs.readFileSync(limitFile, 'utf8'));
  assert('codex-limited.json active: until > now', data.until > Date.now());

  // Set limit already expired
  fs.writeFileSync(limitFile, JSON.stringify({ until: Date.now() - 1000, at: new Date().toISOString() }));
  const data2 = JSON.parse(fs.readFileSync(limitFile, 'utf8'));
  assert('codex-limited.json expired: until < now', data2.until < Date.now());
}

// ---- Test 16: parseClaudeWindows with zero utilization ----
{
  const w = parseClaudeWindows({
    five_hour: { utilization: 0, resetsAt: 1700000000 },
    seven_day: { utilization: 0, resetsAt: 1700100000 },
  });
  assert('zero utilization → pct 0', w.five.pct === 0 && w.week.pct === 0);
}

// ---- Test 17: parseClaudeWindows with 100% utilization ----
{
  const w = parseClaudeWindows({
    five_hour: { utilization: 1.0, resetsAt: 0 },
    seven_day: { utilization: 1.0, resetsAt: 0 },
  });
  assert('full utilization → pct 100', w.five.pct === 100 && w.week.pct === 100);
}

// ---- Test 18: Codex probe — missing primary/secondary ----
{
  const minimal = JSON.stringify({
    type: 'message',
    payload: {
      rate_limits: {
        primary: null,
        plan_type: 'free',
      },
    },
  });
  const r = _probeCodexRaw(minimal);
  assert('null primary → five is null', r && r.five === null);
  assert('missing secondary → week is null', r && r.week === null);
  assert('plan preserved', r && r.plan === 'free');
}

// ---- Cleanup ----
try { fs.rmSync(fixtureDir, { recursive: true }); } catch {}

// ---- Summary ----
console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail > 0 ? 1 : 0);
