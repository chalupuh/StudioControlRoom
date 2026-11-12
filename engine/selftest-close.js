#!/usr/bin/env node
// Self-test for the "close" CLI command: refuses running runs, writes backup, sets fields.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const http = require('http');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'close-test-'));
const RUNS = path.join(HOME, '.studio', 'runs');
fs.mkdirSync(RUNS, { recursive: true });

let fail = 0;
const check = (name, ok) => { if (ok) console.log(`  ok   ${name}`); else { fail++; console.error(`  FAIL ${name}`); } };

const engine = path.join(__dirname, 'engine.js');

function runEngine(args) {
  return new Promise((resolve) => {
    const output = path.join(HOME, '.studio', 'close-selftest.log');
    const start = fs.existsSync(output) ? fs.statSync(output).size : 0;
    const fd = fs.openSync(output, 'a');
    let child;
    try {
      child = spawn(process.execPath, [engine, ...args], {
        cwd: __dirname, env: { ...process.env, STUDIO_HOME: HOME }, stdio: ['ignore', fd, fd], windowsHide: true,
      });
    } catch (error) {
      fs.closeSync(fd); resolve({ status: null, stdout: '', stderr: '', error }); return;
    }
    fs.closeSync(fd);
    child.once('error', (error) => resolve({ status: null, stdout: '', stderr: '', error }));
    child.once('close', (status) => {
      const text = fs.readFileSync(output, 'utf8').slice(start);
      resolve({ status, stdout: text, stderr: text });
    });
  });
}

async function main() {

// ---- T1: close refuses a running run ----
fs.writeFileSync(path.join(RUNS, 'r-running.json'), JSON.stringify({
  id: 'r-running', status: 'running', stages: [], cursor: 0, history: [], created: new Date().toISOString()
}));
let r = await runEngine(['close', 'r-running', 'stop it']);
check('T1: close running run → non-zero exit', r.status !== 0);
check('T1: close running run → error message', /refusing to close running run/i.test(r.stderr));

// ---- T2: close a done run succeeds ----
fs.writeFileSync(path.join(RUNS, 'r-done.json'), JSON.stringify({
  id: 'r-done', status: 'done', stages: [], cursor: 0, history: [], created: new Date().toISOString()
}));
r = await runEngine(['close', 'r-done', 'ship it']);
check('T2: close done run → exit 0', r.status === 0);

// ---- T3: backup file written ----
const bak = path.join(RUNS, 'r-done.json.bak-close');
check('T3: backup file exists', fs.existsSync(bak));
const bakData = fs.existsSync(bak) ? JSON.parse(fs.readFileSync(bak, 'utf8')) : {};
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
r = await runEngine(['close', 'r-blocked']);
check('T5: close blocked run → exit 0', r.status === 0);
const blockedData = JSON.parse(fs.readFileSync(path.join(RUNS, 'r-blocked.json'), 'utf8'));
check('T5: blocked run → status closed', blockedData.status === 'closed');
check('T5: blocked run → closedNote empty', blockedData.closedNote === '');

// ---- T6: status lists closed runs ----
r = await runEngine(['status']);
const statusOutput = r.stdout || '';
check('T6: status shows closed for r-done', statusOutput.includes('r-done') && statusOutput.includes('closed'));
check('T6: status shows closed for r-blocked', statusOutput.includes('r-blocked') && statusOutput.includes('closed'));

// ---- T8: close is idempotent — re-closing an already-closed run is refused ----
// r-done was already closed in T2
r = await runEngine(['close', 'r-done', 'second close']);
check('T8: re-closing already-closed run → non-zero exit', r.status !== 0);
check('T8: re-closing already-closed run → error message', /already closed/i.test(r.stderr));
// Verify original close record preserved
const runDataAfterT8 = JSON.parse(fs.readFileSync(path.join(RUNS, 'r-done.json'), 'utf8'));
check('T8: closedNote preserved (not overwritten)', runDataAfterT8.closedNote === 'ship it');
const bakDataAfterT8 = JSON.parse(fs.readFileSync(bak, 'utf8'));
check('T8: backup preserved (not overwritten)', bakDataAfterT8.status === 'done' && !bakDataAfterT8.closedAt);

function reservePort() {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close((err) => err ? reject(err) : resolve(port));
    });
  });
}

function request(port, url, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path: url, method: 'POST', headers: { 'Content-Type': 'application/json' }, timeout: 3000 }, (res) => {
      let data = ''; res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
    });
    req.once('error', reject); req.once('timeout', () => req.destroy(new Error('request timeout')));
    req.end(JSON.stringify(body));
  });
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(file) {
  for (let i = 0; i < 30; i++) { if (fs.existsSync(file)) return true; await delay(100); }
  return false;
}

async function testEndpoint() {
  const port = await reservePort();
  const studio = path.join(__dirname, '..', 'studio', 'studio.js');
  const server = spawn(process.execPath, [studio, 'serve', String(port)], {
    cwd: path.join(__dirname, '..'), env: { ...process.env, STUDIO_HOME: HOME, STUDIO_BIND: '127.0.0.1' }, stdio: 'ignore', windowsHide: true,
  });
  server.once('error', () => {});
  try {
    await delay(250);
    const invalid = await request(port, '/api/runs/bad%2Fid/close', { note: 'x' });
    check('T7: close endpoint rejects invalid id', invalid.status === 400);
    const wrongNote = await request(port, '/api/runs/r-running/close', { note: 12 });
    check('T7: close endpoint rejects invalid note', wrongNote.status === 400);
    const running = await request(port, '/api/runs/r-running/close', { note: 'stop it' });
    check('T7: close endpoint refuses running run', running.status === 409);
    fs.writeFileSync(path.join(RUNS, 'r-api.json'), JSON.stringify({ id: 'r-api', status: 'blocked', stages: [], cursor: 0, history: [], created: new Date().toISOString() }));
    const closed = await request(port, '/api/runs/r-api/close', { note: 'handled in inbox' });
    check('T7: close endpoint accepts a non-running run', closed.status === 200 && closed.body.ok === true);
    const concurrent = await request(port, '/api/runs/r-api/close', { note: 'double submit' });
    check('T7: close endpoint rejects concurrent double submit', concurrent.status === 409);
    const closedFile = path.join(RUNS, 'r-api.json');
    check('T7: close endpoint delegates to engine', await waitFor(closedFile + '.bak-close') && JSON.parse(fs.readFileSync(closedFile, 'utf8')).closedNote === 'handled in inbox');
    // ---- T9: endpoint refuses re-closing an already-closed run ----
    const reClose = await request(port, '/api/runs/r-api/close', { note: 'second attempt' });
    check('T9: endpoint rejects re-closing already-closed run', reClose.status === 409);
    check('T9: endpoint error message mentions closed', /already closed/i.test(reClose.body.error));
  } finally {
    server.kill();
  }
}

try {
  await testEndpoint();
} catch (err) {
  fail++; console.error(`  FAIL T7: close endpoint test error: ${err.message}`);
} finally {
  fs.rmSync(HOME, { recursive: true, force: true });
  if (fail) { console.error(`${fail} failed`); process.exit(1); }
  console.log('close selftest passed');
}
}

main();
