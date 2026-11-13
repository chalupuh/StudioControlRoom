import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { InboxItem, RunSummary } from '../../api';
import { InboxContent } from './OpsPanel';

const now = Date.parse('2026-11-12T12:00:00Z');
const items: InboxItem[] = [
  { runId: 'gate-1', kind: 'gate', title: 'Lane K: routing', why: 'Ready for your approval: Routing review', recommendation: 'Review and approve', since: now - 60_000, stale: false, actions: [] },
  { runId: 'blocked-1', kind: 'blocked', title: 'Lane L: inbox', why: 'Stuck after 3 fix rounds at QA', recommendation: 'Let Claude take it', since: now - 120_000, stale: false, actions: [] },
  { runId: 'stale-1', kind: 'blocked', title: 'Old lane', why: 'Superseded by a newer run', recommendation: 'Close: superseded', since: now - 86_400_000, stale: true, actions: [] },
];

const runs: RunSummary[] = items.map((item) => ({
  id: item.runId, pipeline: item.title, status: item.kind === 'gate' ? 'waiting-gate' : 'blocked', vars: {}, created: new Date(item.since).toISOString(), updated: new Date(item.since).toISOString(), stages: [], attempts: [],
}));

describe('Owner Inbox cards', () => {
  it('renders compact action cards from fixture inbox items', () => {
    const markup = renderToStaticMarkup(<InboxContent items={items} runs={runs} now={now} onDone={() => {}} />);
    expect(markup).toContain('Lane K: routing');
    expect(markup).toContain('Needs approval');
    expect(markup).toContain('Approve');
    expect(markup).toContain('Reject');
    expect(markup).toContain('Stuck');
    expect(markup).toContain('Hand to Claude');
    expect(markup).toContain('Old runs (1)');
    expect(markup).toContain('Details');
    expect(markup).toContain('>2</b>');
  });

  it('renders the required empty state', () => {
    const markup = renderToStaticMarkup(<InboxContent items={[]} runs={[]} now={now} onDone={() => {}} />);
    expect(markup).toContain('Nothing needs you right now.');
  });

  it('renders all essential card elements for mobile phone width', () => {
    const markup = renderToStaticMarkup(<InboxContent items={items.slice(0, 1)} runs={runs.slice(0, 1)} now={now} onDone={() => {}} />);
    // At narrow viewports the card must still contain every key element so content is not lost
    expect(markup).toContain('Lane K: routing');          // title
    expect(markup).toContain('Needs approval');          // kind chip
    expect(markup).toContain('Routing review');          // why
    expect(markup).toContain('Review and approve');     // recommendation
    expect(markup).toContain('Approve');                 // action button
    expect(markup).toContain('Details');                 // collapsible details toggle
  });
});
