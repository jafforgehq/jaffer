import type { ApprovalView } from '../core/claude/approvals';
import type { ClaudeSession } from '../core/claude/watcher';

/** The side panel's agent cards, its request slot, the title bar's status line and the terminals' task titles: the pure decisions. */

export interface AgentRow {
  pane: string;
  /** Its place in the grid, from 1 (⌘1..⌘4). */
  n: number;
  focused: boolean;
  state: 'none' | 'idle' | 'working' | 'needs-you';
  expanded: boolean;
}

/** One row per terminal, in the grid's order. A waiting request makes its terminal need the person. */
export function agentRows(panes: string[], active: string, claudeOf: (pane: string) => ClaudeSession | null, waiting: ApprovalView[]): AgentRow[] {
  return panes.map((pane, i) => {
    const s = claudeOf(pane);
    const asks = !!s && waiting.some((a) => a.sessionId === s.id);
    const state = asks ? 'needs-you' : !s ? 'none' : s.state === 'working' || s.state === 'needs-you' ? s.state : 'idle';
    const focused = pane === active;
    return { pane, n: i + 1, focused, state, expanded: focused || state === 'needs-you' };
  });
}

export interface Slot {
  a: ApprovalView;
  /** The asking terminal; null when it is not one of ours (the request shows all the same). */
  pane: string | null;
  total: number;
}

/** The one request the slot shows: the oldest. */
export function slotRequest(waiting: ApprovalView[], live: ClaudeSession[], panes: string[]): Slot | null {
  const a = waiting[0];
  if (!a) return null;
  const pane = live.find((s) => s.id === a.sessionId)?.pane;
  return { a, pane: pane && panes.includes(pane) ? pane : null, total: waiting.length };
}

/** "api needs you · 1 working · 2 idle", and the terminal a click on it goes to (none unless one needs the person). */
export function statusLine(rows: AgentRow[], name: (pane: string) => string): { text: string; level: 'ok' | 'warn' | 'idle'; target: string | null } {
  const need = rows.filter((r) => r.state === 'needs-you');
  const working = rows.filter((r) => r.state === 'working').length;
  const idle = rows.length - need.length - working;
  const text = [need.length === 1 ? `${name(need[0]!.pane)} needs you` : need.length ? `${need.length} need you` : '', working ? `${working} working` : '', idle ? `${idle} idle` : ''].filter(Boolean).join(' · ');
  return { text, level: need.length ? 'warn' : working ? 'ok' : 'idle', target: need[0]?.pane ?? null };
}

/** What a terminal's Claude works on: the person's own name for the conversation, else the title the past-conversation list has, else nothing. */
export function taskTitle(sessionId: string | undefined, items: { id: string; title?: string }[] | null, names: Map<string, string>): string {
  if (!sessionId) return '';
  return names.get(sessionId) || items?.find((c) => c.id === sessionId)?.title || '';
}

export interface JumpItem {
  pane: string;
  title: string;
  /** The terminal's key in the grid: "⌘2". */
  hint: string;
  state: AgentRow['state'];
  /** Unique among the rows of the bar (two requests of one terminal with one line are two rows). */
  key: string;
}

/**
 * What the command bar adds to its list: the requests that wait (each one's terminal and the one redacted line, oldest first;
 * a request from a session in no known terminal is left out, the request slot shows it) and, with two terminals or more, every
 * terminal in grid order. A jump only focuses a terminal.
 */
export function jumpItems(rows: AgentRow[], name: (pane: string) => string, waiting: ApprovalView[], paneOf: (sessionId: string) => string | null): { needs: JumpItem[]; agents: JumpItem[] } {
  const row = (pane: string) => rows.find((r) => r.pane === pane);
  const needs: JumpItem[] = [];
  for (const a of waiting) {
    const r = row(paneOf(a.sessionId) ?? '');
    if (r) needs.push({ pane: r.pane, title: `${name(r.pane)} wants to use ${a.tool}: ${a.detail}`, hint: `⌘${r.n}`, state: 'needs-you', key: `need:${a.id}` });
  }
  const agents: JumpItem[] = rows.length >= 2 ? rows.map((r) => ({ pane: r.pane, title: name(r.pane), hint: `⌘${r.n}`, state: r.state, key: `agent:${r.pane}` })) : [];
  return { needs, agents };
}
