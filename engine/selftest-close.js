#!/usr/bin/env node
// Self-test for the "close" CLI command: refuses running runs, writes backup, sets fields.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'close-test-'));
const RUNS = path.join(HOME, '.studio', 'runs');
fs.mkdirSync(RUNS, { recursive: true });

let fail = 0;
const check = (name, ok) => { if (ok) console.log(`  ok   ${name}`); else { fail++; console.error(`  FAIL ${name}`); } };

const engine = path.join(__dirname, 'engine.js');

// ---- T1: close refuses a running run ----
fs.writeFileSync(path.join(RUNS, 'r-running.json'), JSON.stringify({
  id: 'r-running', status: 'running', stages: [], cursor: 0, history: [], created: new Date().toISOString()
}));
let r = spawnSync('node', [engine, 'close', 'r-running', 'stop it'], {
  cwd: __dirname, env: { ...process.env, STUDIO_HOME: HOME }, encoding: 'utf8', timeout: 15000
});
check('T1: close running run → non-zero exit', r.status !== 0);
check('T1: close running run → error message', /refusing to close running run/i.test(r.stderr));

// ---- T2: close a done run succeeds ----
fs.writeFileSync(path.join(RUNS, 'r-done.json'), JSON.stringify({
  id: 'r-done', status: 'done', stages: [], cursor: 0, history: [], created: new Date().toISOString()
}));
r = spawnSync('node', [engine, 'close', 'r-done', 'ship it'], {
  cwd: __dirname, env: { ...process.env, STUDIO_HOME: HOME }, encoding: 'utf8', timeout: 15000
});
check('T2: close done run → exit 0', r.status === 0);

// ---- T3: backup file written ----
const bak = path.join(RUNS, 'r-done.json.bak-close');
check('T3: backup file exists', fs.existsSync(bak));
const bakData = JSON.parse(fs.readFileSync(bak, 'utf8'));
check('T3: backup preserves original status', bakData.status === 'done' && !bakData.closedAt);

// ---- T4: run fields set correctly ----
const runData = JSON.parse(fs.readFileSync(path.join(RUNS, 'r-done.json'), 'utf8'));
check('T4: status → closed', runData.status === 'closed');
check('T4: closedNote set', runData.closedNote === 'ship it');
check('T4: closedAt set', typeof runData.closedAt === 'string' && runData.closedAt.length > 0);

// ---- T5: close a blocked run (non-running, non-done) succeeds ----
fs.writeFileSync(path.join(RUNS, 'r-blocked.json'), JSON.stringify({
  id: 'r-blocked', status: 'blocked', stages: [], cursor: 0, history: [], created: new Date().toISOString()
}));
r = spawnSync('node', [engine, 'close', 'r-blocked'], {
  cwd: __dirname, env: { ...process.env, STUDIO_HOME: HOME }, encoding: 'utf8', timeout: 15000
});
check('T5: close blocked run → exit 0', r.status === 0);
const blockedData = JSON.parse(fs.readFileSync(path.join(RUNS, 'r-blocked.json'), 'utf8'));
check('T5: blocked run → status closed', blockedData.status === 'closed');
check('T5: blocked run → closedNote empty', blockedData.closedNote === '');

// ---- T6: status lists closed runs ----
r = spawnSync('node', [engine, 'status'], {
  cwd: __dirname, env: { ...process.env, STUDIO_HOME: HOME }, encoding: 'utf8', timeout: 15000
});
check('T6: status shows closed for r-done', r.stdout.includes('r-done') && r.stdout.includes('closed'));
check('T6: status shows closed for r-blocked', r.stdout.includes('r-blocked') && r.stdout.includes('closed'));

// Cleanup
fs.rmSync(HOME, { recursive: true, force: true });
if (fail) { console.error(`${fail} failed`); process.exit(1); }
console.log('close selftest passed');
