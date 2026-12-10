import { batch, computed, effect, signal } from '@preact/signals';
import { parseNames } from '../shared/history-names';
import { taskTitle } from './agents';
import type { JafferConfig } from '../shared/config';
import type { ClaudeSession } from '../core/claude/watcher';
import type { UpdateState } from '../shared/update-policy';
import { Emitter } from '../shared/emitter';
import { isSensitiveCommand, redactText } from '../shared/redact';
import { COMMAND_HEAD } from '../shared/process-badge';
import { fmtAgo, tildeOf } from '../shared/history-label';
import { RELEASE_NOTES } from '../generated/release-notes';
import { effectiveSeen, unseenNotes, type ReleaseNote } from '../shared/whats-new';
import type { GitStatus } from '../core/session/git-status';
import type { Conversation } from '../core/claude/history';
import type { ApprovalView } from '../core/claude/approvals';
import { baseName, countsText, fmtDuration, turnCounts, turnSummaryText } from './claude-ui';
import { fmtMinutes } from './panel';
import { budgetLevels, parseProjectBudgets } from '../shared/project-budgets';
import { weekId } from '../shared/usage-week';
import { formatUsd } from '../shared/claude-cost';
import { FailTracker } from './fail-tracker';
import { winceExit } from '../shared/pet-fx';
import type { Companion } from '../shared/companions';
import { shouldTip, TIPS, type TipId } from '../shared/tips';
import { resolveTheme, themeById, THEMES, type JafferTheme } from './themes';
import { parseFolderThemes, themeForFolder } from '../shared/folder-themes';
import { isPaneId } from '../shared/session-id';
import { cleanPaneLabel, firstPaneId, movePane, reorderPanes } from '../shared/pane-tools';

export { fmtDuration };

const jaffer = () => window.jaffer;

// ------------------------------------------------------------------ session & ui

export interface SessionInfo {
  cwd: string;
  project?: string;
  branch?: string;
  busy?: string | null;
  /** When the running command started (ms since epoch). */
  busySince?: number | null;
  version?: string;
  startedAt?: string;
  /** The folder's repository, counted (after each prompt); absent outside one. */
  git?: GitStatus;
}

export type Overlay = null | 'settings' | 'palette' | 'onboarding' | 'find' | 'recent' | 'keys' | 'learn' | 'tour' | 'history' | 'overview';

export const cfg = signal<JafferConfig | null>(null);
export const daemonUp = signal(true);
/** (1.4.1) macOS says a screen reader or other assistive technology is on (main sends `app.accessibility`). */
export const assistiveTech = signal(false);
export const ready = signal(false);
/** The focused terminal (1.4.0: one of up to four): the keyboard, the menus, the find bar, resume and ⇧⌘C act on it. */
export const activePane = signal('main');
/** The terminals, in the order they were opened (the daemon's ids; an id can come back after a close). Memory only. */
export const panes = signal<string[]>(['main']);
/** Each terminal's folder, repository and running command, from its own events and `session.info {pane}`. Memory only. */
export const paneInfo = signal<Record<string, SessionInfo>>({});
/** The focused terminal's info: the title bar, the companion and resume read this, so they follow the focus. */
export const info = computed<SessionInfo>(() => paneInfo.value[activePane.value] ?? { cwd: '' });
/** Bumped when a terminal's box moves or changes size (a split, a close, the window resized): what is placed over a terminal follows it. */
export const paneLayout = signal(0);
/** The terminal whose ✕ waits for End terminal or Cancel (something runs in it). Memory only. */
export const closeAsk = signal<string | null>(null);
/** A click on a past conversation while that terminal's Claude waits at its prompt: the question under the terminal's chip (1.6.6). Memory only. */
export const resumeAsk = signal<{ pane: string; id: string; cwd?: string; title?: string } | null>(null);
/** Bumped when an id is opened again, so its view starts fresh (and attaches again) instead of keeping a closed terminal's. */
const paneGen = new Map<string, number>();
export const paneKey = (id: string): string => `${id}#${paneGen.get(id) ?? 0}`;
function setPaneInfo(pane: string, patch: Partial<SessionInfo>): void {
  if (!panes.value.includes(pane)) return; // (a closed terminal's late answer)
  paneInfo.value = { ...paneInfo.value, [pane]: { cwd: '', ...paneInfo.value[pane], ...patch } };
}
/** A terminal was opened (a split, or one the window had not seen): it goes last. */
export function addPane(id: string): void {
  if (panes.value.includes(id)) return;
  paneGen.set(id, (paneGen.get(id) ?? 0) + 1);
  panes.value = [...panes.value, id];
  zoomPane.value = null; // (a new terminal ends the zoom)
}
/** Each terminal's label, as the person typed it (cleaned). Memory only; a closed terminal's label goes with it. */
export const paneLabels = signal<Record<string, string>>({});
/** Sets (or, with an empty text, clears) a terminal's label. */
export function setPaneLabel(id: string, raw: string): void {
  if (!panes.value.includes(id)) return;
  const label = cleanPaneLabel(raw);
  const { [id]: _old, ...rest } = paneLabels.value;
  paneLabels.value = label ? { ...rest, [id]: label } : rest;
}
/** What a terminal is called: its label, else its folder's name, else `Terminal n`. */
export function paneName(id: string): string {
  return paneLabels.value[id] || baseName(paneInfo.value[id]?.cwd ?? '') || `Terminal ${panes.value.indexOf(id) + 1}`;
}
/** The terminal shown alone over the whole area (null: the grid). Follows the focus; memory only. */
export const zoomPane = signal<string | null>(null);
/** ⇧⌘↩: zoom the focused terminal, or leave the zoom. Nothing to do with one terminal. */
export function toggleZoom(): void {
  if (panes.value.length < 2) return void toast({ kind: 'info', text: 'Only one terminal.' });
  zoomPane.value = zoomPane.value ? null : activePane.value;
}
/** The one way to focus a terminal: a zoom moves with the focus. */
export function focusPane(id: string): void {
  activePane.value = id;
  if (zoomPane.value) zoomPane.value = id;
}
/** Drag and drop: `id` takes the place of `to` (the grid cell and ⌘1..⌘4 follow the order). */
export function reorderPane(id: string, to: string): void {
  panes.value = reorderPanes(panes.value, id, to);
}
/** ⌥↑ / ⌥↓ on a row: one step. */
export function shiftPane(id: string, dir: -1 | 1): void {
  panes.value = movePane(panes.value, id, dir);
}
/** A terminal was closed: its info goes, and the focus moves to the one now in its place (or the one before it). */
export function removePane(id: string): void {
  const i = panes.value.indexOf(id);
  if (i < 0) return;
  const next = panes.value.filter((p) => p !== id);
  batch(() => {
    panes.value = next;
    const { [id]: _gone, ...rest } = paneInfo.value;
    paneInfo.value = rest;
    const { [id]: _label, ...labels } = paneLabels.value;
    paneLabels.value = labels;
    if (zoomPane.value === id) zoomPane.value = null;
    {
      const { [id]: _c, ...left } = paneCompanion.value;
      paneCompanion.value = left;
    }
    for (const s of [paneActivityAt, paneFixedAt, paneBellAt, paneFailedAt]) {
      const { [id]: _t, ...left } = s.value;
      s.value = left;
    }
    if (activePane.value === id && next.length) focusPane(next[Math.min(i, next.length - 1)]!);
    if (resumeAsk.value?.pane === id) resumeAsk.value = null;
    if (closeAsk.value === id) closeAsk.value = null; // (the question goes with it: an id opened again starts without it)
  });
  fails.delete(id);
  clearTimeout(infoTimers.get(id));
  infoTimers.delete(id);
  clearTimeout(gitTimers.get(id));
  gitTimers.delete(id);
}
/** A slow clock for relative times ("2m ago") without a timer per component. */
export const clock = signal(Date.now());
setInterval(() => (clock.value = Date.now()), 15_000);
export const overlay = signal<Overlay>(null);
/** Open a dialog, but not over the first-run screen: that has to be answered, and a shortcut would replace it and leave first run unfinished. */
export function openOverlay(next: Exclude<Overlay, 'onboarding' | null>): void {
  if (overlay.value === 'onboarding') return;
  overlay.value = next;
}
/** (1.4.0) The section Settings opens on next (Settings → Help, the tour's Open Settings); read once when it opens. */
export const settingsAt = signal<string | null>(null);
export function openSettings(section: string): void {
  settingsAt.value = section;
  openOverlay('settings');
}

// ------------------------------------------------------------------ learn (1.4.0): the glossary, the tour, first-time tips

/** The entry the glossary opens on, expanded (a new object on every ask, so an open glossary follows it too). */
export const glossaryAt = signal<{ id?: string }>({});
/** The Glossary (Help → Glossary…, the palette, an ⓘ's "More in the glossary", a tip's Explain), at one entry when `id` names one. */
export function openGlossary(id?: string): void {
  if (overlay.value === 'onboarding') return;
  glossaryAt.value = { id };
  openOverlay('learn');
}

/** The tour's step while it runs (null: no tour). It pauses while a Try it shows the palette or Settings, and comes back when that closes. */
export const tourStep = signal<number | null>(null);
export function startTour(): void {
  if (overlay.value === 'onboarding') return;
  tourStep.value = 0;
  overlay.value = 'tour';
}
effect(() => {
  if (overlay.value === null && tourStep.value !== null) overlay.value = 'tour';
});
/** Finished or skipped: `tour.done` (the one setting the tour writes), so the offer after first run is not made again. */
export function endTour(): void {
  tourStep.value = null;
  if (overlay.value === 'tour') overlay.value = null;
  const c = cfg.value;
  if (!c || c.tour?.done) return;
  cfg.value = { ...c, tour: { done: true } };
  void patchConfig({ tour: { done: true } }).catch(() => undefined);
}

/** When the last tip showed (memory only): at most one in 90 s. */
let tipAt = 0;
/**
 * Tip `id`'s teaser and buttons when it may show now (`shouldTip`), and then it counts as seen (`tips.seen`, at once); null otherwise.
 * For a toast of its own (`tip`) or added to one that says the same thing (the budget's).
 */
export function takeTip(id: TipId): Pick<Toast, 'text' | 'actions'> | null {
  const c = cfg.value;
  const now = Date.now();
  // (away: a tip that comes from one moment (a compaction) is dropped; one that comes from a state (a helper running) is asked again at the next push)
  const away = !windowFocused.value || document.visibilityState !== 'visible';
  if (!c || !shouldTip(id, c.tips, { now, lastAt: tipAt, busy: overlay.value === 'onboarding' || tourStep.value !== null, away })) return null;
  tipAt = now;
  const seen = [...new Set([...c.tips.seen.filter((x) => Object.hasOwn(TIPS, x)), id])].slice(-Object.keys(TIPS).length);
  cfg.value = { ...c, tips: { ...c.tips, seen } };
  void patchConfig({ tips: { seen } }).catch(() => undefined);
  const t = TIPS[id];
  return {
    text: t.text,
    actions: [
      { label: 'Explain', run: () => openGlossary(t.glossary) },
      { label: "Don't show tips", run: () => setTips({ enabled: false }) },
    ],
  };
}
function tip(id: TipId): void {
  const t = takeTip(id);
  if (t) toast({ kind: 'info', ...t });
}
/** Settings → Help's Show tips switch and Show tips again (`seen: []`), and a tip's Don't show tips. */
export function setTips(p: Partial<JafferConfig['tips']>): void {
  const c = cfg.value;
  if (c) cfg.value = { ...c, tips: { ...c.tips, ...p } };
  void patchConfig({ tips: p }).catch(() => undefined);
}

export const windowFocused = signal(true);
/** When Claude last worked or asked for the person, or a command last started or ended (ms since epoch): the companion dozes after ten quiet minutes. */
export const lastActivityAt = signal(Date.now());
/** When a command last worked after three failures in a row (the companion's "Fixed it!" burst), and when a bell last rang (its flinch); 0 = never. */
export const fixedAt = signal(0);
export const bellAt = signal(0);
/** The same three, per terminal (1.5.0: each terminal's companion reads only its own). Memory only; a closed terminal's go with it. */
export const paneActivityAt = signal<Record<string, number>>({});
export const paneFixedAt = signal<Record<string, number>>({});
export const paneBellAt = signal<Record<string, number>>({});
/** (1.7.0) A different companion for one terminal than the Settings one (memory only, like the terminal names). */
export const paneCompanion = signal<Record<string, Companion>>({});
/** (1.7.0) When a command last failed in each terminal (memory only): the companion winces for a moment. */
export const paneFailedAt = signal<Record<string, number>>({});
const stamp = (s: typeof paneActivityAt, pane: string, t: number): void => void (s.value = { ...s.value, [pane]: t });
/** Failures in a row, per terminal (a fix in one terminal is not the end of another's failures). */
const fails = new Map<string, FailTracker>();
const failTracker = (pane: string): FailTracker => fails.get(pane) ?? (fails.set(pane, new FailTracker()), fails.get(pane)!);
/** A bell rings again at once when a program rings in a loop: the companion flinches at most once in this long. */
const BELL_GAP_MS = 2000;
export const appVersion = signal('');
/** Focus mode (⌥⌘F): the title bar, the tool strip, the pins and the companion fade, and the app holds its notifications. Session only. */
export const focusMode = signal(false);
export function setFocusMode(on: boolean): void {
  focusMode.value = on;
  void Promise.resolve(window.jaffer.setFocusMode?.(on)).catch(() => undefined);
}
/** For Settings → Appearance → Follow macOS / time of day: whether macOS is dark, and the hour (0..23); the window keeps them current while the setting needs them. */
export const systemDark = signal(globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true);
export const hour = signal(new Date().getHours());
/** The theme that is on now: the chosen one, or the light one by macOS or by the hour. Reads signals, so an effect that calls it follows them. */
export function activeTheme(): JafferTheme {
  const a = cfg.value?.appearance;
  // (1.7.0) a theme the person tied to the focused terminal's folder wins over the chosen one
  const byFolder = themeForFolder(parseFolderThemes(a?.folderThemes, homeDir(), (n) => THEMES.find((t) => t.id === n.toLowerCase() || t.name.toLowerCase() === n.toLowerCase())?.id), info.value.cwd);
  if (byFolder) return themeById(byFolder);
  return resolveTheme({ autoTheme: a?.autoTheme ?? 'off', theme: a?.theme ?? '', lightTheme: a?.lightTheme ?? '', systemDark: systemDark.value, hour: hour.value });
}
/** Where the self-update stands (Settings → Updates). Null until the app answers. */
export const updateState = signal<UpdateState | null>(null);

// ------------------------------------------------------------------ terminal power (memory only: nothing here is written anywhere)

export interface RecentCommand {
  cmd: string;
  exit: number | null;
  at: number;
  durMs: number;
  /** The folder the command ran in (the end-of-command mark comes before the folder update; redacted, at most 4096 characters), for ⌘R by folder. The same command again keeps only its newest folder. */
  cwd?: string;
}
/** This session's commands for ⌘R (newest first, at most 200). A sensitive command is never kept, and one longer than a command's head is left out. */
export const commands = signal<RecentCommand[]>([]);
/** The last thing searched for, so ⌘G / ⇧⌘G work with the find bar closed. */
export const lastFind = signal('');
/** Lines pinned under the title bar (⇧⌘L), at most 3, already redacted. */
export const pins = signal<{ id: number; text: string }[]>([]);
/** The latest local server port the focused terminal's running command printed; gone when it ends or the focus moves. */
export const port = signal<number | null>(null);
effect(() => void (activePane.value && (port.value = null)));
/** A paste of several lines, waiting for Paste or Cancel, and the terminal it was pasted into. */
export const pasteAsk = signal<{ text: string; lines: number; first: string; pane: string } | null>(null);

/** How many lines a paste has: `\r\n`, `\n` and a lone `\r` each end one; a trailing break does not start another. */
export function lineCount(text: string): number {
  let n = 1;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
    if ((c === 10 || c === 13) && i < text.length - 1) n++;
  }
  return n;
}
/** The first line of a paste (of its head: a paste can be any size). */
export const firstLine = (text: string): string => text.slice(0, 4 * COMMAND_HEAD).split(/\r\n|\r|\n/)[0]!;

let pinId = 1;
export function addPin(text: string): void {
  pins.value = [...pins.value.slice(-2), { id: pinId++, text }];
}

export function remember(c: RecentCommand): void {
  if (!c.cmd.trim() || c.cmd.length > 4 * COMMAND_HEAD || isSensitiveCommand(c.cmd)) return;
  const cwd = typeof c.cwd === 'string' && c.cwd ? redactText(c.cwd.slice(0, 4 * COMMAND_HEAD)).slice(0, 4096) : undefined;
  commands.value = [{ ...c, cwd }, ...commands.value.filter((x) => x.cmd !== c.cmd)].slice(0, 200);
}

/** Feature 9: the toast for long commands that finished while the window was away, the most recent first. */
export function awayText(done: { cmd: string; exit: number | null; durMs: number }[]): string {
  const c = done[0]!;
  const shown = safeCommand(c.cmd);
  const name = shown === '(hidden)' ? 'A command' : shown.replace(/\s+/g, ' ').trim().slice(0, 40);
  return `${name} finished in ${fmtDuration(c.durMs)}${typeof c.exit === 'number' ? ` (exit ${c.exit})` : ''}${done.length > 1 ? ` and ${done.length - 1} more` : ''}`;
}
/** Commands of 30 s or more that finished while the window was not focused, newest first. */
let away: { cmd: string; exit: number | null; durMs: number }[] = [];

// ------------------------------------------------------------------ toasts

export interface Toast {
  id: number;
  kind: 'info' | 'error';
  text: string;
  /** Buttons under the text (the files a turn edited: a click reveals one). */
  actions?: { label: string; run: () => void }[];
  /** Plain text after the buttons ("+2 more"). */
  note?: string;
}
export const toasts = signal<Toast[]>([]);
let toastId = 1;
/** Shows a toast for `ttl` ms (longer when it has buttons), or until it is dismissed; returns its id, for `dismissToast`. */
export function toast(t: Omit<Toast, 'id'>, ttl = t.actions?.length ? 10_000 : 6000): number {
  const id = toastId++;
  toasts.value = [...toasts.value.slice(-3), { ...t, id }];
  setTimeout(() => dismissToast(id), ttl);
  return id;
}
export function dismissToast(id: number): void {
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

// ------------------------------------------------------------------ Claude

export interface ClaudeAuthState {
  installed: boolean;
  loggedIn: boolean;
  loginRunning: boolean;
  loginError?: string;
}
/** What the Claude in the terminal is doing, pushed by the daemon from its hook events (newest change first). */
export const claudeLive = signal<ClaudeSession[]>([]);
/** The Claude session the companion and the title bar follow: the focused terminal's (its hooks name the terminal), else the most recently changed one that has not ended. */
export const currentClaude = (): ClaudeSession | null => {
  const live = claudeLive.value.filter((s) => s.state !== 'ended');
  return live.find((s) => s.pane === activePane.value) ?? live[0] ?? null;
};
/** The Claude of one terminal, when its hooks named that terminal and it has not ended. */
export const claudeIn = (pane: string): ClaudeSession | null => claudeLive.value.find((s) => s.state !== 'ended' && s.pane === pane) ?? null;
/** `claudeIn`, and for the first terminal also a session that names no terminal of ours (a hook without `JAFFER_PANE`: the daemon treats it as its first pane's, not the window's first row). */
export const claudeFor = (pane: string): ClaudeSession | null =>
  claudeIn(pane) ?? (pane === firstPaneId(panes.value) ? claudeLive.value.find((s) => s.state !== 'ended' && !(s.pane && panes.value.includes(s.pane))) ?? null : null);
async function loadClaudeState(): Promise<void> {
  try {
    setClaude(await jaffer().call('claude.state', {}));
  } catch {
    /* the daemon is not there yet; its next push fills this in */
  }
}

// Everything below is memory only: it ends with the window.
/** What the answers finished today cost (the daemon's estimate; it starts again at local midnight), for the daily budget, and how long they took. */
export const claudeToday = signal<{ usd: number; date: string; workMs?: number } | null>(null);
/**
 * The last 20 finished turns: how long each took and, once it is known, what it cost (the cost chip's sparklines); since 1.4.0 also when it
 * ended, its calls by kind as text and how many files it edited (the Now card's Today list).
 */
export const turnHistory = signal<{ id: string; durMs: number; usd?: number; at?: number; counts?: string; files?: number }[]>([]);
/** (1.4.0) The last 5 hours across the transcripts (`claude.usage5h`: tokens and estimated dollars), read with the panel's list; null: not read. */
export const usage5h = signal<{ tokens: number; usd?: number } | null>(null);
/** A turn just finished: the window's edge flashes once. */
export const turnDone = signal(false);
/**
 * Permission prompts waiting for a click on Allow or Deny (1.2.0, `claude.approvals`, opt-in), as the daemon lists them: what is shown of
 * each and when it stops waiting. Memory only. The title bar's chip and the request slot ask with them; an answer from here or from the
 * notification counts as an answered prompt.
 */
export const approvals = signal<ApprovalView[]>([]);
/** A clock that ticks every second, only while Claude works (the ring's progress, the running tool call's segment). */
export const tick = signal(Date.now());
let ticker: ReturnType<typeof setInterval> | null = null;
effect(() => {
  const on = currentClaude()?.state === 'working' || approvals.value.length > 0; // (and the countdown of a prompt that waits)
  if (on && !ticker) {
    tick.value = Date.now();
    ticker = setInterval(() => (tick.value = Date.now()), 1000);
  } else if (!on && ticker) {
    clearInterval(ticker);
    ticker = null;
  }
});
/** How many times a permission prompt was answered, per session and tool (`id \n tool`). */
const answered = new Map<string, number>();

function setApprovals(data: { items?: unknown; answered?: { sessionId?: unknown; tool?: unknown } } | null | undefined): void {
  const items = Array.isArray(data?.items) ? data.items : [];
  approvals.value = items.filter((a): a is ApprovalView => !!a && typeof a.id === 'string' && typeof a.tool === 'string' && typeof a.detail === 'string' && typeof a.allowable === 'boolean' && typeof a.expiresAt === 'number');
  const a = data?.answered;
  if (a && typeof a.sessionId === 'string' && typeof a.tool === 'string' && a.tool) answered.set(`${a.sessionId}\n${a.tool}`, timesAnswered(a.sessionId, a.tool) + 1);
}
async function loadApprovals(): Promise<void> {
  try {
    setApprovals(await jaffer().call('claude.approvals', {}));
  } catch {
    /* the daemon's next push fills this in */
  }
}
/** The person clicked Allow, Deny or "Answer in terminal" (`ask`; the daemon takes it only for a prompt that still waits, and Allow only for one shown whole). */
export function answerApproval(id: string, decision: 'allow' | 'deny' | 'ask'): void {
  if (decision === 'ask') {
    // (1.5.0) "Answer in terminal": the prompt is in the asking session's terminal, so the focus goes there (a session in no known terminal: nothing)
    const sid = approvals.value.find((a) => a.id === id)?.sessionId;
    const pane = claudeLive.value.find((s) => s.id === sid)?.pane;
    if (pane && panes.value.includes(pane)) focusPane(pane);
  }
  void jaffer().call('claude.approval.answer', { id, decision }).catch(() => undefined);
}
export const timesAnswered = (sessionId: string, tool: string): number => answered.get(`${sessionId}\n${tool}`) ?? 0;

/** Each Claude session as last pushed, by id: turns are counted per session, whichever terminal has the focus. */
let seen = new Map<string, ClaudeSession>();
let doneTimer: ReturnType<typeof setTimeout> | undefined;
/** (1.4.0) The sessions whose context passed 85 % (one toast each). */
const contextWarned = new Set<string>();
/** A finished turn's summary, waiting (up to 3 s) for the turn's cost; `where` names its terminal when several are open. */
let pending: { id: string; durMs: number; counts: Record<string, number>; files: string[]; where: string; timer: ReturnType<typeof setTimeout> } | null = null;
/** Bumped when any session's turn ends (working → idle): the past conversations read their list again. */
export const turnsEnded = signal(0);

/** "split-b: " for a session in one of several terminals (its folder's name, else its number); nothing with one terminal. */
function whereOf(s: ClaudeSession): string {
  const i = s.pane ? panes.value.indexOf(s.pane) : -1;
  if (panes.value.length < 2 || i < 0) return '';
  return `${baseName(paneInfo.value[s.pane!]?.cwd ?? '') || `Terminal ${i + 1}`}: `;
}

/** A `claude.state` from the daemon (or a test: any field may be missing), and what its changes to each session mean. */
function setClaude(data: { sessions?: ClaudeSession[]; today?: { usd: number; date: string; workMs?: number } } | null | undefined): void {
  batch(() => {
    claudeLive.value = Array.isArray(data?.sessions) ? data.sessions : [];
    claudeToday.value = typeof data?.today?.usd === 'number' ? data.today : null;
    const busy = claudeLive.value.filter((c) => c?.state === 'working' || c?.state === 'needs-you');
    if (busy.length) lastActivityAt.value = Date.now();
    for (const c of busy) stamp(paneActivityAt, c.pane && panes.value.includes(c.pane) ? c.pane : firstPaneId(panes.value), Date.now());
  });
  const before = seen;
  seen = new Map();
  for (const s of claudeLive.value) {
    if (!s || typeof s.id !== 'string') continue;
    const p = before.get(s.id) ?? null;
    seen.set(s.id, s);
    sessionChanged(s, p);
  }
}

/** One session's change since its last push (`p`: null the first time it is seen). */
function sessionChanged(s: ClaudeSession, p: ClaudeSession | null): void {
  if (p && s.compacting && !p.compacting) {
    toast({ kind: 'info', text: `${whereOf(s)}Claude is compacting its context` });
    contextWarned.delete(s.id); // (a compaction brings the meter down: the next time it fills, it says so again)
    tip('compaction');
  }
  if (s.state === 'needs-you' && p?.state !== 'needs-you') tip('permission');
  if (Array.isArray(s.subagents) && s.subagents.some((a) => a?.status === 'running')) tip('subagent');
  const ctx = s.context;
  if (cfg.value?.claude?.showCost !== false && ctx && typeof ctx.window === 'number' && ctx.window > 0 && ctx.tokens / ctx.window >= 0.8) tip('context');
  if (cfg.value?.claude?.showCost !== false && ctx && typeof ctx.window === 'number' && ctx.window > 0 && ctx.tokens / ctx.window >= 0.85 && !contextWarned.has(s.id)) {
    contextWarned.add(s.id);
    if (contextWarned.size > 100) contextWarned.delete(contextWarned.values().next().value!);
    toast({ kind: 'info', text: `${whereOf(s)}Context is 85% full. Claude compacts it automatically near the limit.` });
  }
  const asked = p?.tool?.name;
  if (p?.state === 'needs-you' && s.state === 'working' && asked) answered.set(`${s.id}\n${asked}`, timesAnswered(s.id, asked) + 1);
  if (p?.state === 'working' && s.state === 'idle') turnsEnded.value++;
  const cost = s.cost && s.cost.at !== p?.cost?.at ? s.cost.last : undefined;
  if (p?.state === 'working' && s.state === 'idle' && !s.cutShort) turnFinished(s, cost?.usd, !!cost);
  else if (cost) {
    const h = turnHistory.value;
    const last = h[h.length - 1];
    if (last?.id === s.id && last.usd === undefined) turnHistory.value = [...h.slice(0, -1), { ...last, usd: cost.usd }];
    if (pending?.id === s.id) showSummary(cost.usd);
  }
}

function turnFinished(s: ClaudeSession, usd: number | undefined, costKnown: boolean): void {
  turnDone.value = true;
  clearTimeout(doneTimer);
  doneTimer = setTimeout(() => (turnDone.value = false), 1200);
  const durMs = s.since - (s.turnStartedAt as number);
  if (!Number.isFinite(durMs) || durMs < 0) return; // (no times to tell how long it took: nothing to say)
  if (durMs >= 5 * 60_000) tip('longturn');
  const counts = turnCounts(s.calls, s.turnStartedAt);
  // (a turn without a prompt keeps the last prompt's files: only a turn that wrote lists them)
  const files = counts.write && Array.isArray(s.files) ? s.files : [];
  turnHistory.value = [...turnHistory.value, { id: s.id, durMs, usd, at: s.since, counts: countsText(counts), files: files.length }].slice(-20);
  if (pending) showSummary(undefined); // an earlier turn's summary still waiting: it goes as it is
  if (cfg.value?.claude?.turnSummary === false || durMs < 10_000) return;
  pending = { id: s.id, durMs, counts, files, where: whereOf(s), timer: setTimeout(() => showSummary(undefined), 3000) };
  if (costKnown || cfg.value?.claude?.showCost === false) showSummary(usd);
}

function showSummary(usd: number | undefined): void {
  const p = pending;
  if (!p) return;
  pending = null;
  clearTimeout(p.timer);
  const shown = p.files.slice(0, 5);
  toast({
    kind: 'info',
    text: p.where + turnSummaryText({ durMs: p.durMs, counts: p.counts, usd: cfg.value?.claude?.showCost === false ? undefined : usd }),
    actions: shown.map((f) => ({ label: baseName(f), run: () => void jaffer().revealPath(f).catch(() => undefined) })),
    note: p.files.length > shown.length ? `+${p.files.length - shown.length} more` : undefined,
  });
}

/** CPU and memory in use (0..1), from the app every 5 s while Settings → Appearance → System stats is on. */
export const systemStats = signal<{ cpu: number; mem: number } | null>(null);
effect(() => {
  if (cfg.value?.appearance?.systemStats !== true) systemStats.value = null; // switched on again, only a new sample shows
});

// ------------------------------------------------------------------ pty bus (consumed by terminal views)

export const ptyBus = new Emitter<{ event: string; data: any }>();

// ------------------------------------------------------------------ bootstrap

async function refreshInfo(pane: string): Promise<void> {
  try {
    const i = await jaffer().call('session.info', { pane });
    const { recentCommands: _recent, panes: _panes, ...rest } = i as SessionInfo & { panes?: unknown; recentCommands?: unknown };
    setPaneInfo(pane, { project: undefined, branch: undefined, git: undefined, ...rest }); // (the answer leaves out what there is none of: outside a repository there is no branch, not the last one)
  } catch {
    /* ignore (a terminal closed meanwhile) */
  }
}

/** The daemon's terminals (at the start, and after the terminal host came back): the ones the window has keep their place, new ones go last. */
async function refreshPanes(): Promise<void> {
  try {
    const list = ((await jaffer().call('pane.list', {})) as { id: string }[]).map((p) => p.id);
    batch(() => {
      for (const id of panes.value) if (!list.includes(id)) removePane(id);
      for (const id of list) addPane(id);
      if (!panes.value.includes(activePane.value)) focusPane(panes.value[0] ?? 'main');
    });
    await Promise.all(panes.value.map(refreshInfo));
  } catch {
    /* ignore */
  }
}

export async function bootstrap(): Promise<void> {
  const j = jaffer();
  j.onEvent((event, data) => {
    if (event.startsWith('pty.')) {
      ptyBus.emit({ event, data });
      const pane = typeof data?.pane === 'string' ? data.pane : 'main';
      if (event === 'pty.start') {
        lastActivityAt.value = Date.now();
        stamp(paneActivityAt, pane, Date.now());
        setPaneInfo(pane, { busy: data.cmd || 'command', busySince: Date.now() });
        if (pane === activePane.value) port.value = null;
        refreshInfoSoon(pane);
      } else if (event === 'pty.command') {
        lastActivityAt.value = Date.now();
        stamp(paneActivityAt, pane, Date.now());
        setPaneInfo(pane, { busy: null, busySince: null });
        if (pane === activePane.value) port.value = null;
        if (winceExit(data.exit)) stamp(paneFailedAt, pane, Date.now());
        if (failTracker(pane).record(String(data.cmd ?? ''), typeof data.exit === 'number' ? data.exit : null)) {
          fixedAt.value = Date.now();
          stamp(paneFixedAt, pane, Date.now());
        }
        remember({ cmd: String(data.cmd ?? ''), exit: data.exit ?? null, at: Date.now(), durMs: Number(data.durMs) || 0, cwd: typeof data.cwd === 'string' && data.cwd ? data.cwd : paneInfo.value[pane]?.cwd });
        if (Number(data.durMs) >= 30_000 && !windowFocused.value) away = [{ cmd: String(data.cmd ?? ''), exit: data.exit ?? null, durMs: Number(data.durMs) }, ...away].slice(0, 50);
        refreshInfoSoon(pane);
      } else if (event === 'pty.bell') {
        const now = Date.now();
        if (now - bellAt.value >= BELL_GAP_MS) bellAt.value = now;
        if (now - (paneBellAt.value[pane] ?? 0) >= BELL_GAP_MS) stamp(paneBellAt, pane, now);
      } else if (event === 'pty.cwd') {
        setPaneInfo(pane, { cwd: data.cwd });
        refreshInfoSoon(pane);
      } else if (event === 'pty.prompt') {
        // the daemon counts the repository after each prompt (debounced, git takes up to a second): read it once that is done
        clearTimeout(gitTimers.get(pane));
        gitTimers.set(pane, setTimeout(() => void refreshInfo(pane), 1500));
      }
    } else if (event === 'claude.state') setClaude(data);
    else if (event === 'claude.approvals') setApprovals(data);
    else if (event === 'update.state') updateState.value = data;
    else if (event === 'app.accessibility') assistiveTech.value = data === true;
    else if (event === 'app.focus-pane') {
      // (1.5.0) a click on a notification: the terminal of the session it was about (main sends a pane id; an unknown or odd one does nothing)
      if (isPaneId(data?.pane) && panes.value.includes(data.pane)) focusPane(data.pane);
    }
    else if (event === 'app.digest' && typeof data?.text === 'string') {
      // (1.4.0) the weekly digest, from main: its line, and the side panel a click away
      toast({ kind: 'info', text: data.text.slice(0, 200), actions: [{ label: 'Open panel', run: () => void (panelOpen() || patchPanel({ open: true })) }] });
    }
    else if (event === 'config.changed') cfg.value = data;
    else if (event === 'session.lifecycle' && typeof data?.pane === 'string') {
      if (data.lifecycle === 'closed') removePane(data.pane);
      else {
        if (data.lifecycle === 'spawned') addPane(data.pane);
        void refreshInfo(data.pane);
      }
    }
    else if (event === 'daemon.down') {
      daemonUp.value = false;
      approvals.value = []; // (no answer can reach it)
    }
    else if (event === 'daemon.up') {
      daemonUp.value = true;
      void loadClaudeState();
      void loadApprovals();
      // the views attach again only once the window knows which terminals the host has (a gone one is removed first, never attached)
      void refreshPanes().then(() => ptyBus.emit({ event: 'daemon.up', data: {} }));
    }
  });
  j.onFocus((f) => {
    windowFocused.value = f;
    if (f && away.length) {
      toast({ kind: 'info', text: awayText(away) }, 9000);
      away = [];
    }
  });
  j.onSystemStats?.((st) => cfg.value?.appearance?.systemStats === true && (systemStats.value = st));
  const [config, app] = await Promise.all([j.call('config.get', {}), j.appInfo()]);
  batch(() => {
    cfg.value = config;
    appVersion.value = app.version;
    overlay.value = config.onboarded ? null : 'onboarding';
  });
  // after an update: one toast (not on a first start, which has nothing unseen, and not when the open panel already shows the card)
  if (config.onboarded && !panelOpen() && unseenReleaseNotes().length) toast({ kind: 'info', text: `Jaffer updated to ${app.version}`, actions: [{ label: "What's new", run: showWhatsNew }] });
  await Promise.all([refreshPanes(), loadClaudeState(), loadApprovals()]);
  void Promise.resolve(j.updates?.state?.()).then((s) => s && (updateState.value = s)).catch(() => undefined);
  ready.value = true;
}

const infoTimers = new Map<string, ReturnType<typeof setTimeout>>();
const gitTimers = new Map<string, ReturnType<typeof setTimeout>>();
function refreshInfoSoon(pane: string): void {
  clearTimeout(infoTimers.get(pane));
  infoTimers.set(pane, setTimeout(() => void refreshInfo(pane), 120));
}

export async function patchConfig(p: object): Promise<void> {
  const next = await jaffer().call('config.patch', p);
  cfg.value = next;
}

// ------------------------------------------------------------------ the side panel

/** Whether the side panel is open (`panel.open`, open by default). */
export const panelOpen = (): boolean => cfg.value?.panel?.open !== false;
/** A change to the panel: shown at once (a drag ends without a jump back, ⌘B twice is open again), then kept in the config. */
export function patchPanel(p: Partial<JafferConfig['panel']>): void {
  const c = cfg.value;
  if (!c) return;
  cfg.value = { ...c, panel: { ...c.panel, ...p } };
  void patchConfig({ panel: p }).catch(() => undefined);
}
/** ⌘B, the title bar's button, the palette, Settings. */
let lastPanelToggle = { at: 0, via: '' };
/** ⌘B reaches the window twice in the packaged app (the menu's accelerator and the key itself): a toggle from the other source within 250 ms is that same press. */
export const togglePanel = (via = 'other'): void => {
  const now = Date.now();
  if (via !== lastPanelToggle.via && now - lastPanelToggle.at < 250 && (via === 'key' || lastPanelToggle.via === 'key')) return;
  lastPanelToggle = { at: now, via };
  patchPanel({ open: !panelOpen() });
};
/** (1.4.0) The side panel's Setup section is expanded (memory only: each start has it collapsed). */
export const setupOpen = signal(false);
/** The past conversations the panel last read (`claude.history`: ids, folders, times, token costs), so it shows them at once when it opens again; null: never read. Memory only. */
export const historyItems = signal<Conversation[] | null>(null);
// (1.4.0) The budgets: one toast when the day's work time passes `claude.dailyWorkBudgetMin` (once a day), and one per folder and week
// when a folder's cost passes its project budget (from the costed past conversations). Memory only.
let workWarnedDay = '';
effect(() => {
  const min = cfg.value?.claude?.dailyWorkBudgetMin ?? 0;
  const t = claudeToday.value;
  if (!(min > 0) || !t || workWarnedDay === t.date || !((t.workMs ?? 0) >= min * 60_000)) return;
  workWarnedDay = t.date;
  toast({ kind: 'info', text: `You have passed your daily limit of ${fmtMinutes(min)} with Claude today.` });
});
const budgetWarned = new Set<string>();
effect(() => {
  const items = historyItems.value;
  const c = cfg.value?.claude;
  if (!items || c?.showCost === false) return;
  const now = Date.now();
  for (const b of budgetLevels(items, parseProjectBudgets(c?.projectBudgets, homeDir()), now)) {
    const key = `${b.cwd}\n${weekId(now)}`;
    if (b.level !== 'danger' || budgetWarned.has(key)) continue;
    budgetWarned.add(key);
    const text = `${tildePath(b.cwd)} passed its weekly budget: ≈ ${formatUsd(b.usd)} of ${formatUsd(b.budget)} in the last 7 days (an estimate).`;
    // (outside this effect: the tip writes the config this effect reads; the first time, the tip rides on this toast)
    queueMicrotask(() => {
      const t = takeTip('budget');
      toast({ kind: 'info', text: t ? `${text} ${t.text}` : text, actions: t?.actions });
    });
  }
});

/** The task title of a terminal's Claude ('' for none): from what the window already reads, memory only. */
export const paneTitle = (pane: string): string => taskTitle(claudeFor(pane)?.id, historyItems.value, parseNames(cfg.value?.history?.names));

/** Bumped by ⇧⌘O: the panel's search takes the keyboard (once per bump, also when the bump opened the panel). */
export const panelFocusSearch = signal(0);
/** ⇧⌘O, the panel's button, the menu bar's All Past Conversations…: the list opens over the window with its search focused. */
export function showConversations(): void {
  if (overlay.value === 'onboarding') return; // (first run has to be answered first)
  overlay.value = 'history';
  panelFocusSearch.value++;
}
// ------------------------------------------------------------------ what is new

/** The release notes of versions the person has not dismissed yet (none until the window knows the config and the version). */
export function unseenReleaseNotes(): ReleaseNote[] {
  const c = cfg.value;
  const v = appVersion.value;
  return c && v ? unseenNotes(RELEASE_NOTES, effectiveSeen({ seenVersion: c.updates?.seenVersion, onboarded: c.onboarded }, v), v) : [];
}
/** The What's New card was asked for (Help menu, palette, the toast, the menu bar item): it shows even with nothing unseen. */
export const whatsNewOpen = signal(false);
/** The card lists every version instead of the unseen notes. */
export const whatsNewAll = signal(false);
/** Help → What's New…: the panel opens (when closed) with the card at its top (the unseen notes, else the history). */
export function showWhatsNew(): void {
  if (overlay.value === 'onboarding') return; // (first run has to be answered first)
  if (!panelOpen()) patchPanel({ open: true });
  whatsNewAll.value = unseenReleaseNotes().length === 0;
  whatsNewOpen.value = true;
}
/** Dismiss: the card goes, and this version's notes count as seen (`updates.seenVersion`). */
export function dismissWhatsNew(): void {
  whatsNewOpen.value = false;
  whatsNewAll.value = false;
  const c = cfg.value;
  const v = appVersion.value;
  if (!c || !v || c.updates?.seenVersion === v) return;
  cfg.value = { ...c, updates: { ...c.updates, seenVersion: v } };
  void patchConfig({ updates: { seenVersion: v } }).catch(() => undefined);
}

/** True while the panel's edge is dragged: the terminal keeps its size and fits once when it is let go (not a resize per pixel). */
export const layoutHold = signal(false);

// ------------------------------------------------------------------ small display helpers

/** A command as it may be shown in the UI: secrets redacted, sensitive commands hidden. Only its head is read (a command line is forgeable at any length). */
export function safeCommand(cmd: string): string {
  const head = cmd.slice(0, 4 * COMMAND_HEAD);
  return isSensitiveCommand(head) ? '(hidden)' : redactText(head);
}

export function homeDir(): string {
  return (window as unknown as { __home?: string }).__home ?? '';
}

/** `/Users/maya/code/api` → `~/code/api`. */
export function tildePath(p: string): string {
  return tildeOf(p, homeDir());
}

export { fmtAgo };

