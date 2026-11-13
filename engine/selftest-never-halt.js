#!/usr/bin/env node
// Sprint 3k Task 3: a cloud limit must fail over immediately; only both limits wait.
const fs = require('fs'), os = require('os'), path = require('path');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-never-halt-'));
process.env.STUDIO_HOME = home;
const usage = require('./usage');
const engine = require('./engine');
fs.mkdirSync(path.join(home, '.studio', 'runs'), { recursive: true });
engine.hooks.localReady = () => true;

let failed = 0;
const check = (ok, name) => { console.log(`  ${ok ? '✓' : '✗'} ${name}`); if (!ok) failed++; };
const run = (id, expect = []) => ({ id, pipeline: 'test', vars: { home, workdir: home }, stages: [{ id: 'review', type: 'agent', agent: 'code-reviewer', tier: 'opus', task: 'review', expect, mustChange: false }], cursor: 0, gates: {}, history: [], status: 'running' });
const original = { limited: usage.limited, markLimited: usage.markLimited, headroom: usage.headroom, agent: engine.hooks.runAgent, sleep: engine.hooks.sleep };
const limited = {};
usage.limited = (provider) => !!limited[provider];
usage.markLimited = (provider) => { limited[provider] = true; return Date.now() + 60000; };
// Make the fallback route independent of live provider usage: the routing table
// sorts dynamic cloud tiers by this value, highest first.
usage.headroom = (provider) => (provider === 'anthropic' ? 100 : 0);

try {
  const calls = [];
  engine.hooks.sleep = () => { throw new Error('single-provider limit must not wait'); };
  engine.hooks.runAgent = (stage, tier) => {
    calls.push(tier);
    return tier === 'opus' ? { tier, model: tier, secs: 0, result: 'usage limit', usageLimit: true } : { tier, model: tier, secs: 0, result: 'done' };
  };
  const one = run('one');
  check(engine.ladderFor(one.stages[0])[0] === 'opus', 'test setup routes the limited provider first');
  engine.advance(one);
  check(one.status === 'done' && calls.join(',') === 'opus,codex', 'single provider limit immediately uses the other provider');

  limited.anthropic = false; limited.openai = true;
  let waits = 0, tries = 0;
  engine.hooks.sleep = () => { waits++; limited.anthropic = false; limited.openai = false; };
  engine.hooks.runAgent = (stage, tier) => (++tries === 1 ? { tier, model: tier, secs: 0, result: 'usage limit', usageLimit: true } : { tier, model: tier, secs: 0, result: 'done' });
  const both = run('both'); engine.advance(both);
  check(both.status === 'done' && waits === 1, 'both limited waits and then retries');

  limited.anthropic = true; limited.openai = false;
  const report = path.join(home, 'review.md');
  engine.hooks.runAgent = (stage, tier) => { fs.writeFileSync(report, 'findings\n\nAPPROVE\n'); return { tier, model: tier, secs: 0, result: 'done' }; };
  const review = run('review', [report]); engine.advance(review);
  check(/single reviewer \(anthropic limited\)\nAPPROVE/.test(fs.readFileSync(report, 'utf8')), 'single-reviewer note is recorded before the verdict');
} finally {
  usage.limited = original.limited; usage.markLimited = original.markLimited; usage.headroom = original.headroom;
  engine.hooks.runAgent = original.agent; engine.hooks.sleep = original.sleep;
}

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
