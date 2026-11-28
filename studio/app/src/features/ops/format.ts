// Pure helpers for the ops view.
import type { ProviderPlan, RoutingRule, RunSummary, Provider, ProviderUsage, StudioEvent } from '../../api';
import { providerOf, type Provider as DisplayProvider } from '../../store';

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

export interface ProviderSplit { provider: DisplayProvider; runs: number; tokens: number; }
export interface ProviderDay extends ProviderSplit { day: string; }

const PROVIDERS: DisplayProvider[] = ['local', 'claude', 'chatgpt'];
const DAY_MS = 24 * 60 * 60 * 1000;
const dayKey = (timestamp: number) => new Date(timestamp).toLocaleDateString('en-CA');

/** Provider usage from stage usage events. A usage event represents one completed attempt. */
export function providerSplit(events: StudioEvent[], since: number, until = Date.now()): ProviderSplit[] {
  const totals = new Map<DisplayProvider, ProviderSplit>(PROVIDERS.map((provider) => [provider, { provider, runs: 0, tokens: 0 }]));
  for (const event of events) {
    if (event.type !== 'usage' || event.ts < since || event.ts > until) continue;
    const provider = event.provider === 'openai' ? 'chatgpt' : event.provider === 'anthropic' ? 'claude' : providerOf(event.model, event.tier, event.cloud);
    const total = totals.get(provider)!;
    total.runs += 1;
    total.tokens += (event.tokensIn ?? 0) + (event.tokensOut ?? 0);
  }
  return PROVIDERS.map((provider) => totals.get(provider)!);
}

/** Fixed 14-day local-calendar buckets, including empty provider/day combinations. */
export function providerDayBuckets(events: StudioEvent[], now = Date.now(), days = 14): ProviderDay[] {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - days + 1);
  const buckets = new Map<string, ProviderDay>();
  for (let index = 0; index < days; index++) {
    const date = new Date(start);
    date.setDate(start.getDate() + index);
    for (const provider of PROVIDERS) buckets.set(`${dayKey(date.getTime())}-${provider}`, { day: dayKey(date.getTime()), provider, runs: 0, tokens: 0 });
  }
  for (const event of events) {
    if (event.type !== 'usage' || event.ts < start.getTime() || event.ts > now) continue;
    const provider = event.provider === 'openai' ? 'chatgpt' : event.provider === 'anthropic' ? 'claude' : providerOf(event.model, event.tier, event.cloud);
    const bucket = buckets.get(`${dayKey(event.ts)}-${provider}`);
    if (bucket) { bucket.runs += 1; bucket.tokens += (event.tokensIn ?? 0) + (event.tokensOut ?? 0); }
  }
  return [...buckets.values()];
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

export function planLevel(pct: number): 'ok' | 'warn' | 'over' {
  return pct >= 95 ? 'over' : pct >= 80 ? 'warn' : 'ok';
}

export function routingRows(rules: RoutingRule[] | undefined, plans: Partial<Record<'anthropic' | 'openai', ProviderPlan>> | undefined) {
  const providerForTier = (tier: string) => tier === 'codex' ? 'openai' : ['sonnet', 'opus', 'haiku'].includes(tier) ? 'anthropic' : null;
  const headroom = (tier: string) => {
    const provider = providerForTier(tier);
    return provider ? plans?.[provider]?.headroom ?? 100 : null;
  };
  return (rules || []).map((rule) => {
    const dynamic = new Set(rule.dynamic);
    const cloudProviders = rule.tiers.map(providerForTier).filter((provider): provider is 'anthropic' | 'openai' => provider !== null);
    const everyCloudLimited = cloudProviders.length > 0 && cloudProviders.every((provider) => plans?.[provider]?.limited);
    const allowed = (tier: string) => {
      const provider = providerForTier(tier);
      return provider === null || everyCloudLimited || !plans?.[provider]?.limited;
    };
    const fixed = rule.tiers.filter((tier) => !dynamic.has(tier) && allowed(tier));
    const cloud = rule.tiers.filter((tier) => dynamic.has(tier) && allowed(tier)).sort((a, b) => (headroom(b) ?? 0) - (headroom(a) ?? 0));
    return { label: rule.kinds.join(' / '), tiers: [...fixed, ...cloud].map((tier) => ({ tier, headroom: headroom(tier) })) };
  });
}
