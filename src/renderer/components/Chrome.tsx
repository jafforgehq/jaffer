import type { VNode } from 'preact';
import { agentRows, statusLine } from '../agents';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { answerApproval, approvals, openOverlay, cfg, claudeToday, currentClaude, daemonUp, dismissToast, info, panelOpen, port, safeCommand, systemStats, tick, tildePath, timesAnswered, toasts, togglePanel, turnHistory, activePane, claudeFor, focusPane, paneName, panes } from '../state';
import { processBadge } from '../../shared/process-badge';
import { formatTokens, formatUsd } from '../../shared/claude-cost';
import type { ClaudeSession } from '../../core/claude/watcher';
import type { ApprovalView } from '../../core/claude/approvals';
import { baseName, budgetLevel, COST_ESTIMATE, costFigure, fmtDuration, gitText, ordinal, progressFraction, sessionClockText, sparkPath } from '../claude-ui';
import { IconBranch, IconInfo, IconPencil, IconSearch, IconSidebar, IconX } from './icons';
import { InfoButton } from './InfoButton';

function shortPath(p: string): string {
  if (!p) return '';
  const s = tildePath(p);
  const parts = s.split('/');
  return parts.length > 4 ? `…/${parts.slice(-3).join('/')}` : s;
}

/** The folder's name; when it changes, the old one slides out and the new one in (not with Animations off). */
function FolderLabel({ text, title }: { text: string; title: string }): VNode {
  const prev = useRef(text);
  const [old, setOld] = useState<string | null>(null);
  const [moved, setMoved] = useState(false);
  useLayoutEffect(() => {
    if (prev.current === text) return;
    const was = prev.current;
    prev.current = text;
    setMoved(true);
    if (cfg.value?.appearance.animations === false) return setOld(null);
    setOld(was);
    const t = setTimeout(() => setOld(null), 220);
    return () => clearTimeout(t);
  }, [text]);
  return (
    <span class="cwd-box" title={title}>
      {old !== null && (
        <span class="cwd-old" aria-hidden="true">
          {old}
        </span>
      )}
      <span class={`cwd${moved ? ' morph' : ''}`} key={text}>
        {text}
      </span>
    </span>
  );
}

/** The ring's tooltip: the session clock and the background agents still running (their ids are opaque: never shown). */
function ringTitle(s: ClaudeSession, now: number, showCost: boolean): string {
  const agents = (Array.isArray(s.subagents) ? s.subagents : []).filter((a) => a.status === 'running');
  return [sessionClockText({ startedAt: s.startedAt, now, turns: s.turns, usd: showCost ? s.cost?.totalUsd : undefined }), ...agents.map((a, n) => `Agent ${n + 1} · ${fmtDuration(now - a.startedAt)}`)].join('\n');
}

/** A small line through the last turns' values. */
function Spark({ values, label }: { values: number[]; label: string }): VNode | null {
  const d = sparkPath(values, 120, 20);
  if (!d) return null;
  return (
    <div class="spark-row">
      <span>{label}</span>
      <svg class="spark" viewBox="0 -2 120 24" width="120" height="24" aria-hidden="true">
        <path d={d} />
      </svg>
    </div>
  );
}

/**
 * What the answer Claude just gave cost (lighting up for a moment on every answer), or, while it works, what it has cost so far
 * (greyed); coloured against the daily budget. Hovering shows the session, today, what the figure is, and the last turns.
 */
function CostChip({ s, asToday }: { s: ClaudeSession | null; asToday: boolean }): VNode | null {
  const c = cfg.value?.claude;
  const cost = s?.cost && typeof s.cost === 'object' ? s.cost : undefined;
  const l = cost?.last && typeof cost.last === 'object' ? cost.last : undefined;
  const lv = c?.liveCost !== false && (s?.state === 'working' || s?.state === 'needs-you') ? s.live : undefined;
  const live = lv && typeof lv === 'object' ? lv : undefined;
  const figure = s ? costFigure(s, c?.liveCost !== false) : undefined;
  const today = claudeToday.value;
  const budget = c?.dailyBudgetUsd ?? 0;
  const level = budgetLevel(today?.usd ?? 0, budget);
  // with the panel open the cards say what each answer cost, and the title bar says today
  const showsToday = asToday && !!today && today.usd > 0;
  const text = showsToday ? `Today ≈ ${formatUsd(today.usd)}${budget > 0 ? ` of ${formatUsd(budget)}` : ''}` : figure?.text;
  if (!text) return null;
  const lines = [
    live && `This answer so far ${live.usd !== undefined ? `≈ ${formatUsd(live.usd)}` : '(no price known for this model)'}: ${formatTokens(live.input)} in, ${formatTokens(live.output)} out`,
    l && `This answer ${l.usd !== undefined ? `≈ ${formatUsd(l.usd)}` : '(no price known for this model)'}: ${formatTokens(l.input + l.cacheWrite)} new in, ${formatTokens(l.cacheRead)} cached, ${formatTokens(l.output)} out`,
    cost && typeof cost.totalUsd === 'number' && `This session ${cost.partial ? 'at least ' : ''}≈ ${formatUsd(cost.totalUsd)} over ${cost.answers} answer${cost.answers === 1 ? '' : 's'}`,
    today && `Today ≈ ${formatUsd(today.usd)}${budget > 0 ? ` of ${formatUsd(budget)}` : ''}`,
    COST_ESTIMATE,
  ].filter(Boolean) as string[];
  const hist = turnHistory.value;
  return (
    <span class="cost-wrap">
      <span class={`cost-chip${level === 'warn' || level === 'danger' ? ` ${level}` : ''}`} key={showsToday ? 'today' : live ? 'live' : cost?.at} data-cost-chip data-today={showsToday ? '' : undefined} data-live={live && !showsToday ? '' : undefined}>
        {text}
      </span>
      <div class="cost-pop" role="tooltip">
        {lines.map((t) => (
          <div key={t}>{t}</div>
        ))}
        <Spark label={`Last ${hist.length} turns: time`} values={hist.map((h) => h.durMs)} />
        <Spark label="cost" values={hist.map((h) => h.usd ?? 0)} />
        <div class="lr-hint">What these figures are: ⓘ in the side panel, or Help → Glossary… → Cost estimate</div>
      </div>
    </span>
  );
}

const level = (v: number, warn: number, danger: number, low = false) => ((low ? v <= danger : v >= danger) ? 'danger' : (low ? v <= warn : v >= warn) ? 'warn' : 'ok');
/** A battery the page can see (a Mac without one reports a full, charging battery that never runs down). */
type Battery = { level: number; charging: boolean; chargingTime: number; dischargingTime: number; addEventListener(t: string, f: () => void): void; removeEventListener(t: string, f: () => void): void };
const hasBattery = (b: Battery) => !(b.charging && b.level === 1 && b.chargingTime === 0 && b.dischargingTime === Infinity);

/** Settings → Appearance → System stats: CPU, memory and battery as three small bars. */
function SystemStats(): VNode | null {
  const [bat, setBat] = useState<number | null>(null);
  useEffect(() => {
    let b: Battery | null = null;
    let gone = false;
    const up = () => !gone && b && setBat(hasBattery(b) ? b.level : null);
    void (navigator as unknown as { getBattery?: () => Promise<Battery> })
      .getBattery?.()
      .then((x) => {
        if (gone) return; // (unmounted before the answer: nothing to listen to)
        b = x;
        up();
        b.addEventListener('levelchange', up);
        b.addEventListener('chargingchange', up);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      b?.removeEventListener('levelchange', up);
      b?.removeEventListener('chargingchange', up);
    };
  }, []);
  const s = systemStats.value;
  if (!s) return null;
  const bars: [string, string, number, string][] = [
    ['cpu', 'CPU', s.cpu, level(s.cpu, 0.7, 0.9)],
    ['mem', 'Memory', s.mem, level(s.mem, 0.8, 0.9)],
  ];
  if (bat !== null) bars.push(['bat', 'Battery', bat, level(bat, 0.2, 0.1, true)]);
  return (
    <span class="sys-stats">
      {bars.map(([id, name, v, lv]) => (
        <span key={id} class="stat-bar" data-stat={id} data-level={lv} title={`${name} ${Math.round(v * 100)}%`}>
          <i style={{ width: `${Math.round(Math.min(1, Math.max(0, v)) * 100)}%` }} />
        </span>
      ))}
    </span>
  );
}

/** Allow takes no click for this long after its request first shows: a double-click, or a click meant for the one before, never allows it. */
const ARM_MS = 750;

/**
 * A permission prompt that waits for a click (1.2.0, approvals): the seconds left, Deny, Allow and "Answer in terminal" (the hook lets go
 * and Claude Code's own prompt appears at once). Render it keyed by the request's id. Allow is offered only in the side panel’s request slot (`place`
 * 'card'), next to the whole request, and only when that line is the request as it is (`allowable`). It answers only a real single click
 * (no keyboard: out of the tab order, a press from the keyboard or a click a script makes does nothing), once it has armed. A press keeps
 * the terminal's focus, so the keys typed next go to the shell.
 */
export function ApprovalAsk({ a, place }: { a: ApprovalView; place: 'chip' | 'card' }): VNode {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setArmed(true), ARM_MS);
    return () => clearTimeout(t);
  }, []);
  const secs = Math.max(0, Math.ceil((a.expiresAt - tick.value) / 1000));
  const card = place === 'card';
  const keep = (e: MouseEvent) => e.preventDefault();
  const allow = (e: MouseEvent) => {
    if (!armed || !e.isTrusted || e.detail !== 1) return;
    answerApproval(a.id, 'allow');
  };
  return (
    <span class="ap-ask" data-id={a.id}>
      <span class="ap-text">
        {a.tool} · Waiting for your answer ({secs} s)
      </span>
      {card && a.detail && <span class="ap-detail">{a.detail}</span>}
      {card && (
        <span class="lr-ap">
          What is this? <InfoButton id="permission-prompt" />
        </span>
      )}
      {card && !a.allowable && <span class="ap-why">Not the whole request here: answer it in the terminal to see it, or deny it.</span>}
      <span class="ap-btns">
        <button type="button" class="ap-deny" onMouseDown={keep} onClick={() => answerApproval(a.id, 'deny')}>
          Deny
        </button>
        {card && a.allowable && (
          <button type="button" class="ap-allow" tabIndex={-1} aria-disabled={armed ? undefined : 'true'} onMouseDown={keep} onClick={allow}>
            Allow
          </button>
        )}
        <button type="button" class="ap-term" onMouseDown={keep} onClick={() => answerApproval(a.id, 'ask')}>
          Answer in terminal
        </button>
      </span>
    </span>
  );
}

/** (1.7.0) How long the running command has run, from 5 seconds on (not for Claude: its ring and clock say it). Ticks once a second while it shows. */
function RunClock({ since }: { since: number }): VNode | null {
  const [, tick1] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick1((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const ms = Date.now() - since;
  return ms >= 5000 ? <span class="run-clock">{fmtDuration(ms)}</span> : null;
}

/** With several terminals: who needs the person, who works. A click goes to the first terminal that needs them; it types and answers nothing. */
function StatusLight(): VNode {
  const l = statusLine(agentRows(panes.value, activePane.value, claudeFor, approvals.value), paneName);
  return (
    <button class="tb-status" data-level={l.level} title={l.text} onMouseDown={(e) => e.preventDefault()} onClick={() => l.target && focusPane(l.target)}>
      <span class="tb-core" aria-hidden="true" />
      <span class="tb-status-text">{l.text}</span>
    </button>
  );
}

export function TitleBar(): VNode {
  const i = info.value;
  const c = cfg.value;
  const running = i.busy ?? null;
  const claude = currentClaude();
  const badge = processBadge(running, claude?.state);
  const showCost = c?.claude?.showCost !== false;
  const isClaude = badge.kind === 'claude' && !!claude;
  const compacting = isClaude && !!claude.compacting;
  const working = isClaude && claude.state === 'working';
  const now = working ? tick.value : Date.now();
  const typical = c?.claude?.typicalTurnMs ?? 0;
  // the ring fills against the typical turn (none known yet: a plain spin); past it, it stays full and pulses
  const frac = working && typical > 0 && typeof claude.turnStartedAt === 'number' ? progressFraction(now - claude.turnStartedAt, typical) : null;
  const git = gitText(i.git);
  const file = typeof claude?.file === 'string' ? claude.file : '';
  const asked = claude?.state === 'needs-you' ? claude.tool?.name : undefined;
  const times = claude && asked ? timesAnswered(claude.id, asked) : 0;
  const notice = claude?.state === 'needs-you' && typeof claude.notice === 'string' ? claude.notice.slice(0, 60) : '';
  // a permission prompt waiting for a click (approvals): the chip asks it, whatever the session's state
  const ap = approvals.value[0];
  return (
    <div class="titlebar">
      <div class="tb-left">
        <button class="tb-search" aria-label="Search or jump (⌘P)" title="Search commands, terminals and past conversations (⌘P)" onClick={() => openOverlay('palette')}>
          <IconSearch size={13} />
          <span class="tb-search-text">Search or jump</span>
          <kbd>⌘P</kbd>
        </button>
      </div>
      <div class="tb-center">
        {panes.value.length > 1 && <StatusLight />}
        <span class="session-pill" data-tour="titlebar">
          <span class={`live ${daemonUp.value ? '' : 'off'}`} />
          <FolderLabel text={shortPath(i.cwd) || 'Jaffer'} title={i.cwd} />
          {i.branch && (
            <>
              <span class="sep" />
              <span class="branch">
                <IconBranch size={12} /> {i.branch}
              </span>
              {git && <span class="git-stat">{git}</span>}
            </>
          )}
          {running && (
            <>
              <span class="sep" />
              <span class="running" data-kind={badge.kind} title={isClaude ? ringTitle(claude, now, showCost) : undefined}>
                {badge.spin || compacting ? (
                  <span
                    class="spinner"
                    data-progress={frac !== null ? '' : undefined}
                    data-full={frac === 1 ? '' : undefined}
                    data-compacting={compacting ? '' : undefined}
                    style={frac !== null ? { '--p': frac.toFixed(3) } : undefined}
                  />
                ) : (
                  <span class="run-dot" />
                )}{' '}
                {safeCommand(running).slice(0, 28)}
              </span>
              {!isClaude && badge.spin && typeof i.busySince === 'number' && <RunClock since={i.busySince} />}
              {port.value && c?.terminal?.portLinks !== false && (
                <button class="port-chip" title={`Open http://localhost:${port.value} in your browser`} onClick={() => void window.jaffer.openExternal(`http://localhost:${port.value}`)}>
                  :{port.value} ↗
                </button>
              )}
            </>
          )}
          {file && (
            <button class="edit-chip" title={`Claude is editing ${baseName(file)}: click to show it in Finder`} onClick={() => void window.jaffer.revealPath(file).catch(() => undefined)}>
              <IconPencil size={11} />
              {baseName(file)}
            </button>
          )}
          {ap ? (
            <span class="needs-chip" data-approval="" title={ap.detail ? `Claude asks to use ${ap.tool}: ${ap.detail}` : `Claude asks to use ${ap.tool}`}>
              <span class="alert-dot" />
              <ApprovalAsk key={ap.id} a={ap} place="chip" />
            </span>
          ) : claude?.state === 'needs-you' && (
            <span class="needs-chip" title="Claude needs you: answer it in the terminal">
              <span class="alert-dot" />
              {[asked, notice, times ? `${ordinal(times + 1)} time` : ''].filter(Boolean).join(' · ')}
            </span>
          )}
        </span>
      </div>
      <div class="tb-right">
        {c?.appearance?.systemStats === true && <SystemStats />}
        {showCost && <CostChip s={claude} asToday={panelOpen()} />}
        {/* (a click keeps the terminal's focus: the keys typed next go to the shell, not to this button) */}
        <button class="icon-btn sm panel-toggle" aria-label="Side panel" aria-pressed={panelOpen()} title="Side panel (⌘B)" onMouseDown={(e) => e.preventDefault()} onClick={() => togglePanel('button')}>
          <IconSidebar size={14} />
        </button>
      </div>
    </div>
  );
}

export function Toasts(): VNode {
  return (
    <div class="toasts">
      {toasts.value.map((t) => (
        <div key={t.id} class={`toast ${t.kind}`}>
          <span class="toast-ico">{t.kind === 'error' ? <IconX size={13} /> : <IconInfo size={13} />}</span>
          <span class="toast-text">{t.text}</span>
          <button class="icon-btn sm" onClick={() => dismissToast(t.id)} aria-label="Dismiss">
            <IconX size={12} />
          </button>
          {!!t.actions?.length && (
            <span class="toast-acts">
              {t.actions.map((a, n) => (
                <button key={n} class="toast-act" onClick={a.run}>
                  {a.label}
                </button>
              ))}
              {t.note && <span class="toast-note">{t.note}</span>}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

export function DaemonBanner(): VNode | null {
  if (daemonUp.value) return null;
  return <div class="daemon-banner">The terminal stopped.</div>;
}
