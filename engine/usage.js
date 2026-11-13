#!/usr/bin/env node
// Usage probe: reads current 5-hour and weekly utilisation for Claude and Codex,
// cached for 10 min in .studio/usage-cache.json. Exposes headroom(provider) and limited(provider).
//
// Providers: 'anthropic' (Claude), 'openai' (Codex)
// headroom = 100 - max(5h%, weekly%) — how much budget remains before hitting thresholds
// limited = true when >=95% of either window used, or a recent usage-limit error occurred

const fs = require('fs');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');
const engine = require('./engine');
const CODEX_LIMIT_RE = /rate[\s_-]*limit|usage[\s_-]*limit|limit reached|quota|too many requests|\b429\b|billing|insufficient_quota/i;

// ---- Cache ----
const CACHE_PATH = path.join(engine.REPO, '.studio', 'usage-cache.json');
const CACHE_TTL = 10 * 60 * 1000; // 10 minutes

function REPO_DIR() {
  return engine.REPO;
}

function readCache(cachePath = CACHE_PATH, now = Date.now()) {
  try {
    const raw = fs.readFileSync(cachePath, 'utf8');
    const c = JSON.parse(raw);
    if (now - c.ts < CACHE_TTL) return c;
  } catch {}
  return null;
}

function writeCache(data, cachePath = CACHE_PATH, now = Date.now()) {
  const entry = { ts: now, ...data };
  try { fs.mkdirSync(path.dirname(cachePath), { recursive: true }); fs.writeFileSync(cachePath, JSON.stringify(entry)); } catch {}
}

// ---- Claude CLI lookup ----
function findClaudeExe() {
  if (process.env.CLAUDE_EXE) return process.env.CLAUDE_EXE;
  const base = path.join(process.env.LOCALAPPDATA || '', 'Claude-Data');
  const found = [];
  const walk = (d, depth) => { if (depth > 5) return; let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, depth + 1); else if (e.name === 'claude.exe') found.push(p); } };
  walk(base, 0);
  found.sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
  return found.length ? found.pop() : null;
}
// Runs `claude -p "reply ok" --model haiku --output-format stream-json --verbose`
// and extracts rate_limit_info.unifiedWindows from the rate_limit_event line.
function probeClaude() {
  try {
    const exe = findClaudeExe();
    if (!exe) throw new Error('claude.exe not found');
    const out = execFileSync(exe, [
      '-p', 'reply ok', '--model', 'haiku',
      '--output-format', 'stream-json', '--verbose'
    ], { encoding: 'utf8', timeout: 120000, cwd: process.env.USERPROFILE });
    for (const line of out.split(/\r?\n/)) {
      if (!line.includes('rate_limit_event')) continue;
      const parsed = JSON.parse(line);
      const w = parsed.rate_limit_info?.unifiedWindows || {};
      return parseClaudeWindows(w);
    }
  } catch { /* probe failed — caller will use cache or return null */ }
  return null;
}

function parseClaudeWindows(w) {
  const five = w.five_hour ? { pct: Math.round(w.five_hour.utilization * 100), reset: w.five_hour.resetsAt } : null;
  const week = w.seven_day ? { pct: Math.round(w.seven_day.utilization * 100), reset: w.seven_day.resetsAt } : null;
  return { five, week };
}

// ---- Codex probe ----
// Reads latest rate_limits from ~/.codex/sessions/**/*.jsonl
function probeCodex() {
  try {
    const s = newestCodexSession();
    if (!s) return null;
    const lines = fs.readFileSync(s.p, 'utf8').split(/\r?\n/).filter(l => l.includes('"rate_limits"'));
    if (!lines.length) return null;
    const rl = JSON.parse(lines[lines.length - 1]).payload.rate_limits;
    const w = x => x ? { pct: Math.round(x.used_percent), reset: x.resets_at } : null;
    return { five: w(rl.primary), week: w(rl.secondary), plan: rl.plan_type };
  } catch { /* probe failed — caller will use cache or return null */ }
  return null;
}

function newestCodexSession() {
  const root = path.join(process.env.USERPROFILE || '', '.codex', 'sessions');
  let best = null;
  const walk = d => {
    let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) { const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.jsonl')) { const m = fs.statSync(p).mtimeMs; if (!best || m > best.m) best = { p, m }; }
    }
  };
  walk(root);
  return best;
}

// ---- Public API ----

// getCachedUsage(provider) → { five: {pct, reset}, week: {pct, reset} } | null
// provider: 'anthropic' | 'openai'
// Reads cache first; if expired/missing, probes the provider.
function getCachedUsage(provider) {
  const cached = readCache();
  if (cached && cached[provider]) return cached[provider];
  let fresh = null;
  if (provider === 'anthropic') fresh = probeClaude();
  else if (provider === 'openai') fresh = probeCodex();
  if (fresh) {
    // Merge with existing cache (both providers may be needed in one call)
    const existing = readCache() || { ts: Date.now() };
    const merged = { ts: existing.ts, ...existing, [provider]: fresh };
    writeCache(merged);
  }
  return fresh || (cached && cached[provider]) || null;
}

// headroom(provider) → number 0-100, how much budget is left (100 - max of two windows)
// Returns 100 if no data available (assume fresh budget).
function headroom(provider) {
  return headroomForUsage(getCachedUsage(provider));
}

function headroomForUsage(u) {
  if (!u) return 100;
  const fivePct = u.five ? u.five.pct : 0;
  const weekPct = u.week ? u.week.pct : 0;
  return Math.max(0, 100 - Math.max(fivePct, weekPct));
}

// limited(provider) → boolean
// True when >=95% of either window is used, or a recent usage-limit error file exists.
function limited(provider) {
  if (limitedForUsage(getCachedUsage(provider))) return true;
  // Runtime limit markers are written by the engine when a provider rejects an
  // attempt.  They bridge the gap until the next usage probe observes the reset.
  try {
    const limits = JSON.parse(fs.readFileSync(path.join(REPO_DIR(), '.studio', 'provider-limits.json'), 'utf8'));
    if (Number(limits[provider]?.until) > Date.now()) return true;
  } catch {}
  // Check recent usage-limit error markers
  if (provider === 'anthropic') {
    // Anthropic usage limits are tracked by the engine's isUsageLimit pattern — no file cache.
    // But we can check the codex-limited file for openai provider.
  }
  if (provider === 'openai') {
    // Check CODEX_LIMIT_FILE from engine (shared state)
    try {
      const lf = path.join(REPO_DIR(), '.studio', 'codex-limited.json');
      const u = Number(JSON.parse(fs.readFileSync(lf, 'utf8')).until);
      if (u > Date.now()) return true;
    } catch {}
  }
  return false;
}

function resetTimestamp(usage) {
  const resets = [usage?.five?.reset, usage?.week?.reset]
    .map((value) => typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : Date.parse(value))
    .filter((value) => Number.isFinite(value) && value > Date.now());
  return resets.length ? Math.min(...resets) : 0;
}

// Mark a provider unavailable until the reset advertised by its last probe.
// The fallback is deliberately bounded: CLIs do not always include reset data.
function markLimited(provider, fallbackMs = 60 * 60 * 1000) {
  if (!['anthropic', 'openai'].includes(provider)) return 0;
  const until = resetTimestamp(getCachedUsage(provider)) || Date.now() + fallbackMs;
  const file = path.join(REPO_DIR(), '.studio', 'provider-limits.json');
  try {
    let limits = {};
    try { limits = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    limits[provider] = { until, at: new Date().toISOString() };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(limits));
  } catch {}
  return until;
}

function limitedForUsage(u) {
  return !!(u && ((u.five && u.five.pct >= 95) || (u.week && u.week.pct >= 95)));
}

// ---- Test helpers (exported for unit tests, internal for runtime) ----
// _probeClaudeRaw(cliOutput) → parsed windows from CLI stdout string
function _probeClaudeRaw(cliOutput) {
  for (const line of cliOutput.split(/\r?\n/)) {
    if (!line.includes('rate_limit_event')) continue;
    let parsed; try { parsed = JSON.parse(line); } catch { continue; }
    const w = parsed.rate_limit_info?.unifiedWindows || {};
    return parseClaudeWindows(w);
  }
  return null;
}

// _probeCodexRaw(jsonlContent) → parsed windows from JSONL content string
function _probeCodexRaw(jsonlContent) {
  const lines = jsonlContent.split(/\r?\n/).filter(l => l.includes('"rate_limits"'));
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const rl = JSON.parse(lines[i]).payload.rate_limits;
      const w = x => x ? { pct: Math.round(x.used_percent), reset: x.resets_at } : null;
      return { five: w(rl.primary), week: w(rl.secondary), plan: rl.plan_type };
    } catch {}
  }
  return null;
}

// _setNow(fn) → temporarily override Date.now for cache TTL tests
let _realNow = Date.now;
function _setNow(fn) { _realNow = fn; }
function _resetNow() { _realNow = Date.now; }
Object.defineProperty(globalThis, '_usageNow', { get: () => _realNow });

module.exports = {
  probeClaude, probeCodex, getCachedUsage, headroom, limited,
  markLimited, resetTimestamp,
  _probeClaudeRaw, _probeCodexRaw, readCache, writeCache, headroomForUsage, limitedForUsage,
  CACHE_PATH, CACHE_TTL, parseClaudeWindows,
};
