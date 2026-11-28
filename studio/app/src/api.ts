// ============================================================================
// Control Room v2 · API CONTRACT (shared by server + UI). Change only by agreement.
// Server: .studio/studio.js (port 4777). UI: this Vite app, built to .studio/app-dist.
// ============================================================================

export type Status = 'idle' | 'working' | 'done' | 'blocked' | 'paused';
export type Team = 'owner' | 'eng' | 'rd' | 'creative';

/** One line of .studio/events.jsonl. `type` decides which other fields exist. */
export interface StudioEvent {
  ts: number;
  type: 'start' | 'done' | 'progress' | 'tool' | 'checkpoint' | 'paused' | 'resumed' | 'resumed-agent' | 'gate' | 'usage' | 'handoff';
  agent: string;            // agent id, e.g. 'mobile-dev', 'manager', 'owner'
  task?: string; message?: string; next?: string;
  pct?: number; status?: Status;
  tool?: string; detail?: string;
  run?: string;             // engine run id (gate events)
  // usage events (engine): one per stage attempt
  tier?: 'local' | 'local-fast' | 'codex' | 'sonnet' | 'opus'; model?: string; cloud?: boolean;
  provider?: 'ollama' | 'anthropic' | 'openai'; limited?: boolean;
  tokensIn?: number; tokensOut?: number; secs?: number;
}

/** .studio/roster.json: the cast. Portrait paths are served from /portraits/<file>. */
export interface Character {
  name: string; title: string; team: Team; color: string;   // hex accent
  bio: string; quote?: string; portrait?: string;            // e.g. '/portraits/kaito.png'
  parent?: string;                                            // agent id of the manager it reports to
}
export interface Roster { agents: Record<string, Character>; }

export interface Control {
  state: 'running' | 'paused';                               // global switch
  teams?: Partial<Record<Exclude<Team, 'owner'>, 'running' | 'paused'>>; // per-team switches
  since: number; by?: string;
}
export interface Checkpoint { agent: string; ts: number; text: string; }
export interface ModelInfo { brain?: string; local?: { name: string; role?: string; kind: string; ref: string; installed: boolean }[]; }

/** Engine run (.studio/runs/<id>.json), trimmed for the UI. */
export interface RunSummary {
  id: string; pipeline: string; status: 'running' | 'waiting-gate' | 'blocked' | 'paused' | 'done' | 'stopped';
  vars: Record<string, string>; created: string; updated: string;
  stages: { id: string; type: string; agent?: string; tier?: string; state: 'pending' | 'current' | 'done' }[];
  gate?: { id: string; title: string; show: string[]; since: string };   // present when waiting
  blockedReason?: string;
  attempts: { stage: string; agent?: string; tier?: string; ok: boolean; secs?: number; problems?: string[]; at: string }[];
}

export type Provider = 'ollama' | 'anthropic' | 'openai';
/** runs = completed attempts; attempts = runs + rate-limited attempts; limited = attempts that hit a limit. */
export interface ProviderUsage { runs: number; tokens: number; attempts: number; limited: number; }

export interface Usage {
  budget: { dailyCloudTokens: number };                      // .studio/budget.json
  today: { cloudTokens: number; localTokens: number; cloudCalls: number; localCalls: number };
  byAgent: Record<string, { cloudTokens: number; localTokens: number; calls: number; secs: number }>;
  byProvider: Partial<Record<Provider, ProviderUsage>>;      // events without a provider are inferred from tier/cloud
  byDay: { day: string; cloudTokens: number; localTokens: number }[];   // last 14 days
}

export interface Gpu {
  gpus: { name: string; memUsedMB: number; memTotalMB: number; utilPct: number; tempC: number }[];
  ollama: { name: string; vramMB: number; until?: string }[];  // models loaded right now
  comfy: { up: boolean; queueRunning: number; queuePending: number };
}

/** Inbox item produced by the backend's inboxItems() — merged with RunSummary in the UI. */
export interface InboxItem {
  runId: string;
  /** `decision` is reserved by the binding contract; this sprint emits gate or blocked. */
  kind: 'gate' | 'blocked' | 'decision';
  title: string;
  why: string;
  recommendation: string;
  since: number;
  stale: boolean;
  actions: { type: string; label: string }[];
}

/** GET /api/state: one snapshot of everything. */
export interface StudioState {
  events: StudioEvent[];            // last 500
  control: Control;
  checkpoints: Checkpoint[];
  models: Record<string, ModelInfo>;
  roster: Roster;
  runs: RunSummary[];               // newest first
}

// ---- Endpoints ----
// GET  /api/state                 -> StudioState
// GET  /api/stream                (SSE) data: {"kind":"event","event":StudioEvent} | {"kind":"refresh"}
//                                 'refresh' = control/runs/checkpoints/roster changed -> refetch /api/state
// GET  /api/usage                 -> Usage
// GET  /api/gpu                   -> Gpu            (poll every 3 s while visible)
// POST /api/control               {action:'pause'|'resume', team?:'eng'|'rd'|'creative'} -> Control
// POST /api/gates/:runId          {decision:'approve'|'reject', note?:string} -> {ok:true} (engine continues in background)
// POST /api/runs/:runId/resume    -> {ok:true}
// GET  /api/inbox                 -> {items: InboxItem[]}
// POST /api/runs/:runId/close     {note?:string} -> {ok:true}
// POST /api/runs/:runId/hand-to-claude -> {ok:true} (records one manager handoff)
// GET  /api/file?path=<repo-relative .md>  -> text/plain (only docs/**, .studio/checkpoints/** ; for gate review)
// GET  /portraits/<file>          -> image
// POST /api/shutdown             -> {ok, message}  one-shot Game mode (agents checkpoint, Ollama + ComfyUI + server stop)
// GET  /v1                        -> legacy dashboard.html

async function postJson<T>(url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json().catch(() => ({} as { error?: string }));
  if (!response.ok) throw new Error(result.error || response.statusText);
  return result as T;
}

export const api = {
  state: (): Promise<StudioState> => fetch('/api/state').then((r) => r.json()),
  usage: (): Promise<Usage> => fetch('/api/usage').then((r) => r.json()),
  gpu: (): Promise<Gpu> => fetch('/api/gpu').then((r) => r.json()),
  file: (p: string): Promise<string> => fetch('/api/file?path=' + encodeURIComponent(p)).then((r) => r.text()),
  control: (action: 'pause' | 'resume', team?: string): Promise<Control> => postJson('/api/control', { action, team }),
  gate: (runId: string, decision: 'approve' | 'reject', note = '') =>
    postJson('/api/gates/' + encodeURIComponent(runId), { decision, note }),
  shutdown: (): Promise<{ ok: boolean; message: string }> => postJson('/api/shutdown', {}),
  resume: (runId: string) => postJson('/api/runs/' + encodeURIComponent(runId) + '/resume', {}),
  inbox: (): Promise<{ items: InboxItem[] }> => fetch('/api/inbox').then((r) => r.json()),
  close: (runId: string, note = '') =>
    postJson('/api/runs/' + encodeURIComponent(runId) + '/close', { note }),
  /** Creates a manager hand-off note; it deliberately does not start a model run. */
  handToClaude: (runId: string) =>
    postJson('/api/runs/' + encodeURIComponent(runId) + '/hand-to-claude', {}),
};
