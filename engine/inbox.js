// Inbox summary: pure function that turns an array of run objects into one
// summary item per run that needs the owner's attention.
//
// Exports:
//   inboxItems(runs)  → array of inbox item objects
//   titleFromSlug(slug) → formatted title (used by tests and server)

const { extractFindings } = require('./engine.js');

const STALE_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Format a slug like "lane-k-routing" into "Lane K: routing".
 * First segment is capitalised as-is; remaining segments are joined.
 */
function titleFromSlug(slug) {
  if (!slug || typeof slug !== 'string') return 'Untitled';
  const parts = slug.split('-');
  // Capitalise first word (e.g. "lane" → "Lane")
  parts[0] = parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
  return parts.join(' ');
}

/**
 * Derive the actions array for a gate run.
 * Gate data is in run.gates[stageId] = { status, title, since, ... }.
 * We return "Review and approve: <title>" for the first waiting gate.
 */
function gateActions(run) {
  for (const [, gate] of Object.entries(run.gates || {})) {
    if (gate && gate.status === 'waiting') {
      return [{ type: 'approve', label: `Review and approve: ${gate.title}` }];
    }
  }
  return [];
}

/**
 * Derive the "why" sentence and actions for a blocked run.
 *
 * Looks at run.reworks for stage names and counts,
 * then tries to pull top 1-2 blocker IDs/titles from the last review report
 * stored in the most recent reworkRecord (if parseable).
 */
function blockedDetails(run) {
  // Rework count per stage: prefer reworks object, fallback to reworkRecords length
  const reworkMap = run.reworks || {};
  let stageName = '(unknown stage)';
  let maxReworks = 0;
  for (const [sid, cnt] of Object.entries(reworkMap)) {
    if (cnt > maxReworks) {
      maxReworks = cnt;
      stageName = sid;
    }
  }
  if (maxReworks === 0 && run.reworkRecords && run.reworkRecords.length > 0) {
    maxReworks = run.reworkRecords.length;
    stageName = run.reworkRecords[0].target || stageName;
  }
  if (maxReworks === 0) maxReworks = 1;

  // Try to extract blockers from the last rework record's report
  const blockers = [];
  const last = run.reworkRecords && run.reworkRecords.length > 0
    ? run.reworkRecords[run.reworkRecords.length - 1]
    : null;
  if (last && last.report) {
    try {
      const findings = extractFindings(last.report);
      for (const f of findings) {
        if (f.severity === 'blocker' && blockers.length < 2) {
          blockers.push(`${f.id}: ${f.text}`);
        }
      }
    } catch { /* malformed report — skip */ }
  }

  const why = `Stuck after ${maxReworks} fix round${maxReworks > 1 ? 's' : ''} at ${stageName}`
    + (blockers.length > 0 ? ` — remaining: ${blockers.join('; ')}` : '');
  const actions = [{ type: 'auto-fix', label: 'Let Claude take it' }];

  return { why, actions };
}

/**
 * Check whether a blocked run is stale:
 *   1. It has been blocked for > 24 h, AND
 *   2. Either its branch was merged to main, or there is a newer run on the same backlog.
 *
 * @param {Object} run - the blocked run to check
 * @param {Object[]} allRuns - every run (for cross-referencing)
 * @param {number} now - current timestamp in ms
 * @returns {boolean}
 */
function isStale(run, allRuns, now) {
  const age = now - run.created;
  if (age <= STALE_MS) return false;

  // Condition 2a: branch merged to main (approximated by checking for
  // a gate/flag on the run — the engine marks merged branches via
  // run.vars.__merged or a 'merged' status in the pipeline output).
  // Since we don't have a git client here, we approximate: if there's a
  // newer run on the same backlog slug, the old one is likely superseded.
  const slug = run.vars && run.vars.slug;
  if (slug) {
    for (const other of allRuns) {
      if (other.id === run.id) continue;
      if (other.vars && other.vars.slug === slug && other.created > run.created) {
        return true;
      }
    }
  }
  // Condition 2b: branch merged (if the run was created before a known
  // merge point — we approximate by checking created timestamp vs a
  // configurable threshold. For now: only the newer-run check applies.)
  return false;
}

/**
 * Main pure function: produce one inbox item per run needing attention.
 *
 * @param {Object[]} runs - array of run objects (from runSummary or raw)
 * @param {number} [now] - override for determinism (ms timestamp)
 * @returns {Object[]} inbox items sorted most-recent first
 */
function inboxItems(runs, now) {
  if (!Array.isArray(runs)) return [];
  const t = now != null ? now : Date.now();

  const items = [];
  for (const run of runs) {
    if (!run || !run.id) continue;

    let item;
    if (run.status === 'waiting-gate') {
      // Find the first waiting gate
      let gateTitle = '(unknown gate)';
      let gateSince = run.created;
      for (const [, gate] of Object.entries(run.gates || {})) {
        if (gate && gate.status === 'waiting') {
          gateTitle = gate.title || gateTitle;
          gateSince = gate.since || gateSince;
          break;
        }
      }
      item = {
        runId: run.id,
        kind: 'gate',
        title: titleFromSlug(run.vars && run.vars.slug),
        why: `Ready for your approval: ${gateTitle}`,
        recommendation: 'Review and approve',
        since: gateSince,
        actions: gateActions(run),
      };
    } else if (run.status === 'blocked') {
      const { why, actions } = blockedDetails(run);
      const stale = isStale(run, runs, t);
      item = {
        runId: run.id,
        kind: 'blocked',
        title: titleFromSlug(run.vars && run.vars.slug),
        why,
        recommendation: stale ? 'Close: superseded' : 'Let Claude take it',
        since: run.blockedAt || run.updated || run.created,
        stale,
        actions,
      };
    } else {
      // done, closed, running, paused, stopped → not in inbox
      continue;
    }
    items.push(item);
  }

  // Sort most recent first
  items.sort((a, b) => b.since - a.since);
  return items;
}

module.exports = { inboxItems, titleFromSlug, isStale, blockedDetails, gateActions, STALE_MS };
