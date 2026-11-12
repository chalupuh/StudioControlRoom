#!/usr/bin/env node
// Self-test for usage-aware routing (ladderFor, matchStageKind, tierLabel, formatLadder)
// Tests the dynamic ladder resolution driven by .studio/models.json routing table.

const fs = require('fs');
const path = require('path');
const engine = require('./engine');
const usage = require('./usage');

let pass = 0, fail = 0;
function assert(name, cond) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.error(`  ✗ ${name}`); }
}

// ---- Helpers: mock headroom/limited for tests ----
// We save the originals and restore after tests
const _realHeadroom = usage.headroom;
const _realLimited = usage.limited;

function mockHeadroomLimited(headroomMap, limitedMap) {
  usage.headroom = (prov) => headroomMap[prov] ?? 100;
  usage.limited = (prov) => !!limitedMap[prov];
}
function restoreHeadroomLimited() {
  usage.headroom = _realHeadroom;
  usage.limited = _realLimited;
}

// ---- Fixtures: routing table in REPO/.studio/models.json ----
// Try REPO first, then CWD (worktree may resolve REPO to parent)
const _modelsPath = [engine.REPO, process.cwd()].find(b => fs.existsSync(path.join(b, '.studio', 'models.json')));
const modelsFile = path.join(_modelsPath || engine.REPO, '.studio', 'models.json');
let _savedModels = null;
function saveModels() {
  try { _savedModels = fs.readFileSync(modelsFile, 'utf8'); } catch { _savedModels = null; }
}
function writeModels(data) {
  fs.writeFileSync(modelsFile, JSON.stringify(data, null, 2));
}
function restoreModels() {
  if (_savedModels !== null) fs.writeFileSync(modelsFile, _savedModels);
  else try { fs.unlinkSync(modelsFile); } catch {}
}

// ---- Test 1: Basic kind resolution — explicit kind on stage ----
{
  mockHeadroomLimited({ anthropic: 78, openai: 62 }, {});
  try {
    // Stage with explicit kind
    const stage = { id: 'custom-step', kind: 'build', tier: 'local' };
    const ladder = engine.ladderFor(stage);
    // Build: local → local → codex → sonnet (codex headroom 62 < sonnet 78, so sonnet first among dynamic)
    assert('build kind: 4 tiers in ladder', ladder.length === 4);
    assert('build kind: first two local', ladder[0] === 'local' && ladder[1] === 'local');
    assert('build kind: cloud tiers headroom-ordered (sonnet 78 > codex 62)', ladder[2] === 'sonnet' && ladder[3] === 'codex');
  } finally { restoreHeadroomLimited(); }
}

// ---- Test 2: Basic kind resolution — prefix match on stage id ----
{
  mockHeadroomLimited({ anthropic: 50, openai: 40 }, {});
  try {
    const stage = { id: 'build-ui', tier: 'local' };
    const ladder = engine.ladderFor(stage);
    assert('id prefix match "build": 4 tiers', ladder.length === 4);
    assert('build prefix: sonnet before codex (50 > 40)', ladder[2] === 'sonnet' && ladder[3] === 'codex');
  } finally { restoreHeadroomLimited(); }
}

// ---- Test 3: QA kind — different preference order ----
{
  mockHeadroomLimited({ anthropic: 80, openai: 90 }, {});
  try {
    const stage = { id: 'qa-integration', tier: 'local' };
    const ladder = engine.ladderFor(stage);
    assert('qa kind: 4 tiers', ladder.length === 4);
    assert('qa: local, local first', ladder[0] === 'local' && ladder[1] === 'local');
    // QA prefers sonnet first in dynamic, but codex has higher headroom (90 > 80), so codex first
    assert('qa: dynamic reordered by headroom (codex 90 > sonnet 80)', ladder[2] === 'codex' && ladder[3] === 'sonnet');
  } finally { restoreHeadroomLimited(); }
}

// ---- Test 4: Review kind — all cloud tiers ----
{
  mockHeadroomLimited({ anthropic: 60, openai: 45 }, {});
  try {
    const stage = { id: 'review-pr', tier: 'opus' };
    const ladder = engine.ladderFor(stage);
    assert('review kind: 2 tiers', ladder.length === 2);
    assert('review: opus then codex (opus 60 > codex 45)', ladder[0] === 'opus' && ladder[1] === 'codex');
  } finally { restoreHeadroomLimited(); }
}

// ---- Test 5: Small edits kind — local-fast start ----
{
  mockHeadroomLimited({ anthropic: 70, openai: 55 }, {});
  try {
    const stage = { id: 'edit-readme', tier: 'local-fast' };
    const ladder = engine.ladderFor(stage);
    assert('edit kind: 4 tiers', ladder.length === 4);
    assert('edit: local-fast first', ladder[0] === 'local-fast');
    assert('edit: local second', ladder[1] === 'local');
    assert('edit: sonnet before codex (70 > 55)', ladder[2] === 'sonnet' && ladder[3] === 'codex');
  } finally { restoreHeadroomLimited(); }
}

// ---- Test 6: Limited provider skipping — one cloud limited ----
{
  mockHeadroomLimited({ anthropic: 97, openai: 60 }, { anthropic: true, openai: false });
  try {
    const stage = { id: 'build-backend', kind: 'build', tier: 'local' };
    const ladder = engine.ladderFor(stage);
    assert('one limited: 3 tiers (local, local, codex — sonnet/anthropic skipped)', ladder.length === 3);
    assert('limited skip: no sonnet in ladder', !ladder.includes('sonnet'));
    assert('limited skip: local tiers preserved', ladder[0] === 'local' && ladder[1] === 'local');
    assert('limited skip: codex remains', ladder[2] === 'codex');
  } finally { restoreHeadroomLimited(); }
}

// ---- Test 7: Limited provider — ALL cloud providers limited, keep all ----
{
  mockHeadroomLimited({ anthropic: 96, openai: 95 }, { anthropic: true, openai: true });
  try {
    const stage = { id: 'build-critical', kind: 'build', tier: 'local' };
    const ladder = engine.ladderFor(stage);
    assert('all limited: 4 tiers preserved (must try all)', ladder.length === 4);
    assert('all limited: local tiers first', ladder[0] === 'local' && ladder[1] === 'local');
    assert('all limited: cloud tiers still present', ladder.includes('codex') && ladder.includes('sonnet'));
  } finally { restoreHeadroomLimited(); }
}

// ---- Test 8: No routing table — falls back to static LADDER ----
{
  saveModels();
  writeModels({ routing: [] }); // empty routing table
  try {
    assert('empty routing table is rejected', (() => { try { engine.ladderFor({ id: 'some-stage', kind: 'build' }); return false; } catch (err) { return /routing must be a non-empty array/.test(err.message); } })());
  } finally {
    restoreModels();
  }
}

// ---- Test 9: No models.json file at all — falls back to static LADDER ----
{
  saveModels();
  try { fs.unlinkSync(modelsFile); } catch {}
  try {
    assert('missing routing table is rejected', (() => { try { engine.ladderFor({ id: 'any-stage', kind: 'build' }); return false; } catch (err) { return /Routing configuration missing/.test(err.message); } })());
  } finally {
    restoreModels();
  }
}

// ---- Test 10: tierLabel — local tiers have no percentage ----
{
  mockHeadroomLimited({ anthropic: 85, openai: 72 }, {});
  try {
    assert('tierLabel local: no %', engine.tierLabel('local') === 'local');
    assert('tierLabel local-fast: no %', engine.tierLabel('local-fast') === 'local-fast');
  } finally { restoreHeadroomLimited(); }
}

// ---- Test 11: tierLabel — cloud tiers show headroom % ----
{
  mockHeadroomLimited({ anthropic: 85, openai: 72 }, {});
  try {
    assert('tierLabel sonnet: shows headroom', engine.tierLabel('sonnet') === 'sonnet(85%)');
    assert('tierLabel codex: shows headroom', engine.tierLabel('codex') === 'codex(72%)');
    assert('tierLabel opus: shows headroom', engine.tierLabel('opus') === 'opus(85%)');
  } finally { restoreHeadroomLimited(); }
}

// ---- Test 12: formatLadder — full string ----
{
  mockHeadroomLimited({ anthropic: 78, openai: 41 }, {});
  try {
    const ladder = ['local', 'local', 'codex', 'sonnet'];
    const label = engine.formatLadder(ladder);
    assert('formatLadder: correct string', label === 'local, local, codex(41%), sonnet(78%)');
  } finally { restoreHeadroomLimited(); }
}

// ---- Test 13: providerOf mapping — correct providers ----
{
  assert('providerOf local → ollama', engine.providerOf('local') === 'ollama');
  assert('providerOf local-fast → ollama', engine.providerOf('local-fast') === 'ollama');
  assert('providerOf codex → openai', engine.providerOf('codex') === 'openai');
  assert('providerOf sonnet → anthropic', engine.providerOf('sonnet') === 'anthropic');
  assert('providerOf opus → anthropic', engine.providerOf('opus') === 'anthropic');
}

// ---- Test 14: TIERS mapping — correct models ----
{
  assert('TIERS local model', engine.TIERS.local.model === 'qwen3.6:27b');
  assert('TIERS local-fast model', engine.TIERS['local-fast'].model === 'qwen3-coder:30b');
  assert('TIERS codex model', engine.TIERS.codex.model === 'codex');
  assert('TIERS sonnet model', engine.TIERS.sonnet.model === 'sonnet');
  assert('TIERS opus model', engine.TIERS.opus.model === 'opus');
  assert('TIERS local is local: true', engine.TIERS.local.local === true);
  assert('TIERS codex is local: false', engine.TIERS.codex.local === false);
}

// ---- Test 15: Design kind — opus and codex, headroom ordered ----
{
  mockHeadroomLimited({ anthropic: 30, openai: 80 }, {});
  try {
    const stage = { id: 'design-arch-v2', kind: 'design', tier: 'opus' };
    const ladder = engine.ladderFor(stage);
    assert('design kind: 2 tiers', ladder.length === 2);
    // Dynamic: opus and codex. openai headroom 80 > anthropic 30, so codex first
    assert('design: codex before opus (80 > 30)', ladder[0] === 'codex' && ladder[1] === 'opus');
  } finally { restoreHeadroomLimited(); }
}

// ---- Test 16: Limited skip does not remove local tiers ----
{
  mockHeadroomLimited({ anthropic: 10, openai: 5 }, { anthropic: true, openai: true });
  try {
    const stage = { id: 'build-urgent', kind: 'build', tier: 'local' };
    const ladder = engine.ladderFor(stage);
    assert('both limited but local preserved: 4 tiers', ladder.length === 4);
    assert('both limited: local, local, codex, sonnet order', ladder[0] === 'local' && ladder[1] === 'local');
  } finally { restoreHeadroomLimited(); }
}

// ---- Test 17: Routing table load — reads from REPO/.studio/models.json ----
{
  const table = engine.loadRoutingTable();
  assert('routing table loads', Array.isArray(table) && table.length > 0);
  assert('routing table has build entry', table.some(e => e.kinds && e.kinds.includes('build')));
  assert('routing table has qa entry', table.some(e => e.kinds && e.kinds.includes('qa')));
  assert('routing table has review entry', table.some(e => e.kinds && e.kinds.includes('review')));
}

// ---- Test 18: Kind priority — explicit kind beats id prefix ----
{
  mockHeadroomLimited({ anthropic: 50, openai: 40 }, {});
  try {
    // Stage id starts with "build" but explicit kind is "qa"
    const stage = { id: 'build-check', kind: 'qa', tier: 'local' };
    const ladder = engine.ladderFor(stage);
    // QA kind: local, local, sonnet, codex (base order). Dynamic: sonnet, codex.
    assert('explicit kind wins over id prefix: qa order', ladder[0] === 'local' && ladder[1] === 'local');
    // Dynamic reordered by headroom: sonnet(50) > codex(40), so sonnet first
    assert('explicit kind wins: sonnet before codex', ladder[2] === 'sonnet' && ladder[3] === 'codex');
  } finally { restoreHeadroomLimited(); }
}

// ---- Test 19: Unknown kind with no id prefix — fallback to LADDER ----
{
  mockHeadroomLimited({ anthropic: 50, openai: 50 }, {});
  try {
    const ladder = engine.ladderFor({ id: 'xyz-unique', kind: 'nonexistent', tier: 'sonnet' });
    assert('unknown kind falls back to the legacy sonnet ladder', ladder.join(',') === 'sonnet,opus');
  } finally { restoreHeadroomLimited(); }
}

// Configuration comes from disk: reject malformed entries at that boundary.
{
  assert('invalid tier is rejected', (() => { try { engine.validateRoutingTable([{ kinds: ['build'], tiers: ['unknown'] }]); return false; } catch (err) { return /unknown tier/.test(err.message); } })());
  assert('local dynamic tier is rejected', (() => { try { engine.validateRoutingTable([{ kinds: ['build'], tiers: ['local'], dynamic: ['local'] }]); return false; } catch (err) { return /dynamic/.test(err.message); } })());
}

// ---- Test 20: Single limited cloud provider — removed from dynamic ----
{
  mockHeadroomLimited({ anthropic: 50, openai: 97 }, { anthropic: false, openai: true });
  try {
    const stage = { id: 'build-safe', kind: 'build', tier: 'local' };
    const ladder = engine.ladderFor(stage);
    assert('codex limited but anthropic ok: 3 tiers', ladder.length === 3);
    assert('codex removed: local, local, sonnet', ladder[0] === 'local' && ladder[1] === 'local' && ladder[2] === 'sonnet');
  } finally { restoreHeadroomLimited(); }
}

// ---- Test 21: Verify routing event field presence (structural) ----
{
  mockHeadroomLimited({ anthropic: 78, openai: 41 }, {});
  try {
    const ladder = engine.ladderFor({ id: 'build-test', kind: 'build', tier: 'local' });
    const label = engine.formatLadder(ladder);
    assert('routing label has local tiers', label.includes('local'));
    assert('routing label has cloud tiers with %', label.includes('%'));
    assert('routing label format matches spec', /local, local, \w+\(\d+%\), \w+\(\d+%\)/.test(label));
  } finally { restoreHeadroomLimited(); }
}

// ---- Cleanup ----
restoreModels();

// ---- Summary ----
console.log(`\n${pass} passed, ${fail} failed.`);
process.exit(fail > 0 ? 1 : 0);
