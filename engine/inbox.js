// Inbox summary: pure function that turns an array of raw run objects into one
// summary item per run that needs the owner's attention.
//
// Exports:
//   inboxItems(runs, mergedBranches)  → array of inbox item objects
//   titleFromSlug(slug) → formatted title (e.g. "Lane K: routing")
//   isStale(run, allRuns, now, mergedBranches)

const path = require('path');
const { extractFindings } = require('./engine.js');

const STALE_MS = 24 * 60 * 60 * 1000; // 24 hours

// ---- timestamp normalisation ----
/** Normalise a value that may be an ISO string or epoch ms into epoch ms. */
function ms(v) {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') { const n = Date.parse(v); return Number.isFinite(n) ? n : 0; }
  return 0;
}

// ---- identity key ----
/** Derive a stable identity key from run.vars for staleness grouping.
 *  Prefers vars.backlog (basename without .md), falls back to vars.slug, then run.pipeline. */
function identityKey(run) {
  if (run.vars) {
    if (run.vars.backlog) {
      return path.basename(run.vars.backlog, '.md');
    }
    if (run.vars.slug) return run.vars.slug;
  }
  return run.pipeline || '';
}

/**
 * Format a slug like "lane-k-routing" into "Lane K: routing".
 * Pattern: lane-<letter>-<rest> → "Lane <Letter>: <rest with spaces>"
 * Other names: sentence-cased join on dashes.
 */
function titleFromSlug(slug) {
  if (!slug || typeof slug !== 'string') return 'Untitled';
  // Check for lane-x-pattern
  const m = slug.match(/^lane-([a-z])-(.+)$/i);
  if (m) {
    const letter = m[1].toUpperCase();
    const rest = m[2].replace(/-/g, ' ');
    return `Lane ${letter}: ${rest}`;
  }
  // General: capitalise first char, join on spaces
  const parts = slug.split('-');
  parts[0] = parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
  return parts.join(' ');
}

/**
 * Derive the actions array for a gate run.
 * Gate data is in run.gates[stageId] = { status, title, since, ... }.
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
 * Determine blocker-level severities: blocker, critical, high.
 */
function isBlockerSeverity(sev) {
  if (!sev) return false;
  const s = sev.toLowerCase();
  return s === 'blocker' || s === 'critical' || s === 'high';
}

/**
 * Derive the "why" sentence and actions for a blocked run.
 * Uses run.blockedFindings (persisted by engine on block),
 * falling back to last reworkRecord's findings.
 * Stage name from run.stages[run.cursor].id if available.
 */
function blockedDetails(run) {
  // Stage name: prefer the stage at cursor
  let stageName = '(unknown stage)';
  if (run.stages && run.cursor != null && run.stages[run.cursor]) {
    stageName = run.stages[run.cursor].id;
  }

  // Rework count: prefer reworks object, fallback to reworkRecords length
  const reworkMap = run.reworks || {};
  let maxReworks = 0;
  for (const [sid, cnt] of Object.entries(reworkMap)) {
    if (cnt > maxReworks) { maxReworks = cnt; }
  }
  if (maxReworks === 0 && run.reworkRecords && run.reworkRecords.length > 0) {
    maxReworks = run.reworkRecords.length;
  }
  if (maxReworks === 0) maxReworks = 1;

  // Extract blockers from findings — prefer persisted blockedFindings, fallback to last record
  const blockers = [];
  let findings = run.blockedFindings;
  if (!findings && run.reworkRecords && run.reworkRecords.length > 0) {
    const last = run.reworkRecords[run.reworkRecords.length - 1];
    findings = last.findings || [];
  }
  if (Array.isArray(findings)) {
    for (const f of findings) {
      if (isBlockerSeverity(f.severity) && blockers.length < 2) {
        blockers.push(`${f.id || 'F?'}: ${f.text}`);
      }
    }
  }

  const why = `Stuck after ${maxReworks} fix round${maxReworks > 1 ? 's' : ''} at ${stageName}`
    + (blockers.length > 0 ? ` — remaining: ${blockers.join('; ')}` : '');
  const actions = [{ type: 'auto-fix', label: 'Let Claude take it (Sonnet fixes the remaining findings, then resume)' }];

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
 * @param {Set<string>} [mergedBranches] - set of branch names merged to main (optional)
 * @returns {boolean}
 */
function isStale(run, allRuns, now, mergedBranches) {
  const age = now - ms(run.updated);
  if (age <= STALE_MS) return false;

  // Condition 2a: branch merged to main
  if (mergedBranches && run.vars && run.vars.branch && mergedBranches.has(run.vars.branch)) {
    return true;
  }

  // Condition 2b: newer run on the same identity key
  const key = identityKey(run);
  if (key) {
    for (const other of allRuns) {
      if (other.id === run.id) continue;
      if (identityKey(other) === key && ms(other.created) > ms(run.created)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Main pure function: produce one inbox item per run needing attention.
 *
 * @param {Object[]} runs - array of **raw** run objects (not runSummary)
 * @param {number} [now] - override for determinism (ms timestamp)
 * @param {Set<string>} [mergedBranches] - set of branch names merged to main
 * @returns {Object[]} inbox items sorted most-recent first
 */
function inboxItems(runs, now, mergedBranches) {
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
      const titleKey = run.vars?.backlog ? path.basename(run.vars.backlog, '.md')
        : (run.vars?.slug || run.pipeline || '');
      item = {
        runId: run.id,
        kind: 'gate',
        title: titleFromSlug(titleKey),
        why: `Ready for your approval: ${gateTitle}`,
        recommendation: 'Review and approve',
        since: ms(gateSince),
        stale: false,
        actions: gateActions(run),
      };
    } else if (run.status === 'blocked') {
      const { why, actions } = blockedDetails(run);
      const stale = isStale(run, runs, t, mergedBranches);
      const titleKey = run.vars?.backlog ? path.basename(run.vars.backlog, '.md')
        : (run.vars?.slug || run.pipeline || '');
      item = {
        runId: run.id,
        kind: 'blocked',
        title: titleFromSlug(titleKey),
        why,
        recommendation: stale ? 'Close: superseded' : 'Let Claude take it (Sonnet fixes the remaining findings, then resume)',
        since: ms(run.blockedAt || run.updated || run.created),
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
