// Pure helpers for the ops view.
import type { RunSummary, Provider, ProviderUsage } from '../../api';

/** Threshold for stale detection: 24 hours. */
export const STALE_MS = 24 * 60 * 60 * 1000;

export function fmtDuration(ms: number): string {
  if (!isFinite(ms) || ms < 0) return '–';
  const s = Math.floor(ms / 1000);
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm ' + (s % 60) + 's';
  const h = Math.floor(m / 60);
  if (h < 48) return h + 'h ' + (m % 60) + 'm';
  return Math.floor(h / 24) + 'd ' + (h % 24) + 'h';
}

export function fmtTokens(n: number): string {
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k';
  return String(Math.round(n));
}

export const PROVIDER_LABEL: Record<string, string> = { ollama: 'Ollama (local)', anthropic: 'Anthropic (Claude)', openai: 'OpenAI (Codex)' };

/** Rows for the provider table: known providers first in fixed order, empty ones dropped. */
export function providerRows(by: Partial<Record<Provider, ProviderUsage>> | undefined) {
  const order: Provider[] = ['ollama', 'anthropic', 'openai'];
  return order.filter((p) => by && by[p]).map((p) => ({ id: p, label: PROVIDER_LABEL[p], ...by![p]! }));
}

export const isCloudTier = (t?: string) => t === 'opus' || t === 'sonnet' || t === 'codex';

/** Budget gauge level: ok < 80%, warn >= 80%, over >= 100%. */
export function budgetLevel(used: number, budget: number): 'ok' | 'warn' | 'over' {
  if (!budget || budget <= 0) return 'ok';
  const r = used / budget;
  return r >= 1 ? 'over' : r >= 0.8 ? 'warn' : 'ok';
}

/** An attempt is an escalation when its tier differs from the stage's planned tier. */
export function isEscalation(run: RunSummary, a: RunSummary['attempts'][number]): boolean {
  const st = run.stages.find((s) => s.id === a.stage);
  return !!(st && st.tier && a.tier && st.tier !== a.tier);
}

export const needsOwner = (r: RunSummary) => r.status === 'waiting-gate' || r.status === 'blocked';

/**
 * Check whether a blocked / gate run is stale (older than STALE_MS)
 * and a newer run exists on the same pipeline slug.
 */
export function isStale(run: RunSummary, allRuns: RunSummary[], now: number): boolean {
  if (run.status !== 'waiting-gate' && run.status !== 'blocked') return false;
  const age = now - Date.parse(run.updated);
  if (age <= STALE_MS) return false;
  const slug = run.vars?.slug;
  if (!slug) return false;
  return allRuns.some(
    (other) =>
      other.id !== run.id &&
      other.vars?.slug === slug &&
      Date.parse(other.created) > Date.parse(run.created),
  );
}

/** Classify a run's inbox kind: 'gate', 'blocked', or 'stale'. */
export function inboxKind(run: RunSummary, allRuns: RunSummary[], now: number): 'gate' | 'blocked' | 'stale' {
  if (isStale(run, allRuns, now)) return 'stale';
  if (run.status === 'waiting-gate') return 'gate';
  return 'blocked';
}

/** Derive a one-sentence "why" for the card from the run's state. */
export function inboxWhy(run: RunSummary): string {
  if (run.status === 'waiting-gate' && run.gate) {
    return `Ready for your review: ${run.gate.title}`;
  }
  if (run.status === 'blocked') {
    const failed = run.attempts.filter((a) => !a.ok && a.problems?.length);
    const reason = run.blockedReason ?? 'No reason recorded.';
    if (failed.length > 0) {
      return `Blocked after ${failed.length} failed attempt${failed.length === 1 ? '' : 's'} — ${reason}`;
    }
    return `Blocked: ${reason}`;
  }
  return 'Needs attention';
}

/** Derive a recommendation sentence for the card. */
export function inboxRecommendation(run: RunSummary): string {
  if (run.status === 'waiting-gate') return 'Review the output, then approve or reject.';
  if (run.status === 'blocked') return 'Hand off to Claude for investigation, or close if no longer needed.';
  return '';
}
