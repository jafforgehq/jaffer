import { describe, expect, it } from 'vitest';
import { agentRows, jumpItems, slotRequest, statusLine, taskTitle, type AgentRow } from '../src/renderer/agents';
import type { ClaudeSession } from '../src/core/claude/watcher';
import type { ApprovalView } from '../src/core/claude/approvals';

const session = (id: string, pane: string | undefined, state: ClaudeSession['state']): ClaudeSession => ({ id, pane, state, since: 0, startedAt: 0, turns: 1, calls: [], counts: {}, files: [], subagents: [] });
const ask = (id: string, sessionId: string): ApprovalView => ({ id, sessionId, tool: 'Bash', detail: 'ls', allowable: true, expiresAt: 0 });
const of = (...s: ClaudeSession[]) => (pane: string) => s.find((x) => x.pane === pane) ?? null;

describe('agentRows', () => {
  const claudes = of(session('a', 'main', 'working'), session('b', 'p3', 'idle'));

  it('keeps the grid order, numbers from 1, and takes each state from that terminal’s Claude', () => {
    expect(agentRows(['p3', 'main', 'p2'], 'p2', claudes, []).map((r) => [r.pane, r.n, r.state])).toEqual([['p3', 1, 'idle'], ['main', 2, 'working'], ['p2', 3, 'none']]);
  });

  it('a waiting request makes its terminal need you, whatever the session says', () => {
    expect(agentRows(['main', 'p3'], 'p3', claudes, [ask('r1', 'a')])[0]!.state).toBe('needs-you');
  });

  it('expands the focused row and the rows that need the person, no other', () => {
    const rows = agentRows(['main', 'p2', 'p3'], 'p2', claudes, [ask('r1', 'b')]);
    expect(rows.map((r) => [r.focused, r.expanded])).toEqual([[false, false], [true, true], [false, true]]);
  });
});

describe('slotRequest', () => {
  const live = [session('a', 'main', 'needs-you'), session('x', undefined, 'needs-you')];

  it('is the oldest request, with its terminal and how many wait', () => {
    expect(slotRequest([ask('r1', 'a'), ask('r2', 'x')], live, ['main'])).toEqual({ a: ask('r1', 'a'), pane: 'main', total: 2 });
  });

  it('still shows a request whose terminal is unknown', () => {
    expect(slotRequest([ask('r2', 'x')], live, ['main'])).toEqual({ a: ask('r2', 'x'), pane: null, total: 1 });
    expect(slotRequest([ask('r3', 'gone')], live, ['main'])!.pane).toBeNull();
    expect(slotRequest([ask('r1', 'a')], live, ['p2'])!.pane).toBeNull(); // (its terminal is closed)
  });

  it('is nothing when nothing waits', () => {
    expect(slotRequest([], live, ['main'])).toBeNull();
  });
});

describe('statusLine', () => {
  const rows = (...states: AgentRow['state'][]): AgentRow[] => states.map((state, i) => ({ pane: `t${i + 1}`, n: i + 1, focused: i === 0, state, expanded: false }));
  const name = (pane: string) => ({ t1: 'web', t2: 'api' })[pane] ?? 'docs';

  it('names the one terminal that needs you and counts the rest', () => {
    expect(statusLine(rows('working', 'needs-you', 'idle', 'none'), name)).toEqual({ text: 'api needs you · 1 working · 2 idle', level: 'warn', target: 't2' });
  });

  it('counts two that need you and points at the first', () => {
    expect(statusLine(rows('needs-you', 'working', 'needs-you'), name)).toEqual({ text: '2 need you · 1 working', level: 'warn', target: 't1' });
  });

  it('is ok while someone works and idle otherwise, without a target', () => {
    expect(statusLine(rows('working', 'idle', 'idle', 'none'), name)).toEqual({ text: '1 working · 3 idle', level: 'ok', target: null });
    expect(statusLine(rows('idle', 'none'), name)).toEqual({ text: '2 idle', level: 'idle', target: null });
  });
});

describe('taskTitle', () => {
  const items = [{ id: 'a', title: 'Fix the flaky test' }, { id: 'b' }];

  it('is the person’s own name, else the list’s title, else nothing', () => {
    expect(taskTitle('a', items, new Map([['a', 'Mine']]))).toBe('Mine');
    expect(taskTitle('a', items, new Map())).toBe('Fix the flaky test');
    expect(taskTitle('b', items, new Map())).toBe('');
    expect(taskTitle(undefined, items, new Map())).toBe('');
    expect(taskTitle('a', null, new Map())).toBe('');
  });
});

describe('jumpItems: what the command bar adds to its list', () => {
  const claudes = of(session('a', 'main', 'working'), session('b', 'p2', 'idle'));
  const name = (pane: string) => ({ main: 'api', p2: 'auth' })[pane] ?? pane;
  const paneOf = (id: string) => (id === 'a' ? 'main' : id === 'b' ? 'p2' : null);
  const rowsOf = (panes: string[], waiting: ApprovalView[] = []) => agentRows(panes, 'main', claudes, waiting);

  it('is empty with one terminal and nothing waiting (no empty headings)', () => {
    expect(jumpItems(rowsOf(['main']), name, [], paneOf)).toEqual({ needs: [], agents: [] });
  });

  it('lists every terminal in grid order once there are two, with its ⌘ number', () => {
    const { agents } = jumpItems(rowsOf(['p2', 'main']), name, [], paneOf);
    expect(agents.map((x) => [x.pane, x.title, x.hint])).toEqual([['p2', 'auth', '⌘1'], ['main', 'api', '⌘2']]);
  });

  it('names a waiting request with its terminal and the one redacted line, and sends Enter to that terminal', () => {
    const r = ask('r1', 'b');
    const { needs } = jumpItems(rowsOf(['main', 'p2'], [r]), name, [r], paneOf);
    expect(needs).toHaveLength(1);
    expect(needs[0]).toMatchObject({ pane: 'p2', hint: '⌘2' });
    expect(needs[0]!.title).toBe('auth wants to use Bash: ls');
  });

  it('leaves out a request from a session in no known terminal (the request slot still shows it)', () => {
    const r = ask('r2', 'zzz');
    expect(jumpItems(rowsOf(['main', 'p2'], [r]), name, [r], paneOf).needs).toEqual([]);
  });

  it('gives every row its own key, also for two requests of one terminal with the same line', () => {
    const r1 = ask('r1', 'a');
    const r2 = ask('r2', 'a');
    const { needs, agents } = jumpItems(rowsOf(['main', 'p2'], [r1, r2]), name, [r1, r2], paneOf);
    const keys = [...needs, ...agents].map((x) => x.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(needs.map((x) => x.title)).toEqual(['api wants to use Bash: ls', 'api wants to use Bash: ls']);
  });

  it('keeps one item per request, oldest first', () => {
    const r1 = ask('r1', 'a');
    const r2 = ask('r2', 'b');
    expect(jumpItems(rowsOf(['main', 'p2'], [r1, r2]), name, [r1, r2], paneOf).needs.map((x) => x.pane)).toEqual(['main', 'p2']);
  });
});
