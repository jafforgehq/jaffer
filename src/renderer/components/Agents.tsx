import type { VNode } from 'preact';
import { useState } from 'preact/hooks';
import { approvals, cfg, claudeFor, claudeLive, claudeToday, clock, currentClaude, paneName, panes, showConversations, tick, turnHistory, usage5h } from '../state';
import { COST_ESTIMATE } from '../claude-ui';
import { nowCardModel, todayTimeline } from '../panel';
import { slotRequest } from '../agents';
import { askToExplain, explainCard, explainLast, explainSupported } from './Explain';
import { ApprovalAsk } from './Chrome';
import { AgentMark } from './AgentMark';
import { InfoButton } from './InfoButton';
import { copyTurnCard } from '../turn-card';
import { contextShare } from '../../shared/pet-fx';
import { formatUsd } from '../../shared/claude-cost';

const pct = (f: number) => `${Math.round(Math.min(1, Math.max(0, f)) * 100)}%`;

/**
 * The one place a waiting permission prompt is answered from the panel: its first child, so nothing above it appears or grows and *Allow*
 * does not move under the pointer. The oldest request only; keyed by its id, so the next one arms afresh.
 */
export function RequestSlot(): VNode | null {
  const slot = slotRequest(approvals.value, claudeLive.value, panes.value);
  if (!slot) return null;
  return (
    <section class="ap-slot" aria-label="Permission request">
      {/* (always there, empty or not: a line that came and went would move an armed Allow under the pointer) */}
      <div class="ap-from">
        {slot.pane && <AgentMark state="needs-you" />}
        <span class="ap-who" hidden={!slot.pane}>{slot.pane ? `${paneName(slot.pane)} · ⌘${panes.value.indexOf(slot.pane) + 1}` : ''}</span>
        <span class="ap-count" style={{ visibility: slot.total > 1 ? 'visible' : 'hidden' }}>{`1 of ${slot.total}`}</span>
      </div>
      <ApprovalAsk key={slot.a.id} a={slot.a} place="card" />
    </section>
  );
}

/** One terminal's Claude, in its expanded card: its state, the tool and the turn's time, context, cost, the files and, folded, the rest. */
export function AgentBody({ pane, focused }: { pane: string; focused: boolean }): VNode {
  const s = claudeFor(pane);
  const c = cfg.value?.claude;
  // (the second clock only runs while Claude works; otherwise the slow one keeps the agents' times roughly current)
  const now = s?.state === 'working' ? tick.value : (void clock.value, Date.now());
  const m = nowCardModel(s, { now, cfg: c, typicalTurnMs: c?.typicalTurnMs ?? 0 });
  const [open, setOpen] = useState(false);
  // a permission prompt waiting for a click: it is asked in the slot, and the terminal has no prompt to answer yet
  const asking = !!s && approvals.value.some((a) => a.sessionId === s.id);
  if (asking) m.hint = undefined;
  const folded = !!m.counts || m.agents.length > 0;
  return (
    <div class="now-card" data-tour={focused ? 'now' : undefined} data-state={asking ? 'needs-you' : m.state}>
      <div class="now-head">
        <span class="now-dot" />
        <span class="now-label">{asking ? 'Claude needs you' : m.label}</span>
        {m.elapsed && <span class="now-elapsed">{m.elapsed}</span>}
        {focused && <InfoButton id="session" tour="now-info" />}
      </div>
      {m.tool && <div class="now-tool">{m.tool}</div>}
      {m.hint && <div class="now-hint">{m.hint}</div>}
      {m.progress !== null && (
        <div class="now-progress" title="This turn against a typical one">
          <i style={{ width: pct(m.progress) }} />
        </div>
      )}
      {m.context && (
        <div class="now-ctx" data-level={m.context.level} title="An estimate from the token counts of the latest response: how much of the context window it used">
          <span>
            {m.context.text}
            <InfoButton id="context-window" />
          </span>
          {m.context.fraction !== null && (
            <span class="now-ctx-bar" role="meter" aria-label="Context used (estimate)" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(m.context.fraction * 100)} style={{ '--p': m.context.fraction.toFixed(3) }} />
          )}
        </div>
      )}
      {m.cost && (
        <div class="now-cost" data-live={m.cost.live ? '' : undefined} title={COST_ESTIMATE}>
          {m.cost.text}
          <InfoButton id="cost-estimate" />
        </div>
      )}
      {m.files.length > 0 && (
        <div class="now-files">
          {m.files.map((f) => (
            <button key={f.path} title={`Show ${f.name} in Finder`} onClick={() => void window.jaffer.revealPath(f.path).catch(() => undefined)}>
              {f.name}
            </button>
          ))}
          {m.moreFiles > 0 && <span class="now-more">+{m.moreFiles} more</span>}
        </div>
      )}
      {m.summary && <div class="now-summary">{m.summary}</div>}
      {folded && (
        <button class="now-fold-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Fewer details' : 'Details'}
        </button>
      )}
      <div class="now-fold" hidden={!open}>
        {m.counts && <div class="now-counts">{m.counts}</div>}
        {m.agents.length > 0 && (
          <ul class="now-agents">
            {m.agents.map((a, n) => (
              <li key={n}>{a}</li>
            ))}
          </ul>
        )}
      </div>
      {s?.state === 'idle' && s.turns > 0 && (
        <div class="now-ex">
          {cfg.value?.permissions?.explain === true && explainSupported.value !== false && (
            <button class="btn small now-explain" disabled={!!explainCard.value && 'busy' in explainCard.value} onClick={() => void explainLast(s.id)}>
              Explain the last answer
            </button>
          )}
          {m.summary && (
            <button class="btn ghost small now-card-copy" title="Copies the turn's summary as a picture to share (nothing is saved)" onClick={() => copyTurnCard(m.summary, m.files.map((f) => f.name), m.moreFiles)}>
              Copy turn card
            </button>
          )}
          <button class="btn ghost small now-ask" title="Copies a prompt that asks the Claude in the terminal to explain; you paste it" onClick={askToExplain}>
            Ask Claude to explain
          </button>
        </div>
      )}
    </div>
  );
}

/** A round gauge: a ring filled to `value` (0 to 1) when there is a scale to measure against, else a plain ring with the number inside (the cost figures are estimates with no limit here). */
function Gauge({ kind, label, text, value, level, title }: { kind: string; label: string; text: string; value: number | null; level?: 'ok' | 'warn' | 'danger'; title?: string }): VNode {
  const meter = value !== null;
  return (
    <div
      class="gauge"
      data-kind={kind}
      data-level={level}
      title={title}
      role={meter ? 'meter' : 'img'}
      aria-label={`${label}: ${text}`}
      aria-valuemin={meter ? 0 : undefined}
      aria-valuemax={meter ? 100 : undefined}
      aria-valuenow={meter ? Math.round(value * 100) : undefined}
    >
      <span class="gauge-ring" style={{ '--p': (meter ? value : 1).toFixed(3) }} />
      <b class="gauge-num">{text}</b>
      <small>{label}</small>
    </div>
  );
}

/** The panel's round gauges (only with cost figures on): how full the focused Claude's context is, today's cost and the last 5 hours. */
function Gauges({ s }: { s: ReturnType<typeof currentClaude> }): VNode | null {
  const c = cfg.value?.claude;
  if (c?.showCost === false) return null;
  const ctx = s && s.state !== 'ended' ? contextShare(s.context) : null;
  const today = claudeToday.value;
  const budget = c?.dailyBudgetUsd ?? 0;
  const five = usage5h.value;
  const items: VNode[] = [];
  if (ctx !== null) items.push(<Gauge key="context" kind="context" label="context" text={`${Math.round(ctx * 100)}%`} value={ctx} level={ctx >= 0.9 ? 'danger' : ctx >= 0.7 ? 'warn' : 'ok'} />);
  if (today && today.usd > 0) items.push(<Gauge key="today" kind="today" label="today" text={formatUsd(today.usd)} title={COST_ESTIMATE} value={budget > 0 ? Math.min(1, today.usd / budget) : null} level={budget > 0 ? (today.usd >= budget ? 'danger' : today.usd >= budget * 0.8 ? 'warn' : 'ok') : undefined} />);
  if (five && typeof five.usd === 'number' && five.usd > 0) items.push(<Gauge key="usage5h" kind="usage5h" label="last 5 h" text={formatUsd(five.usd)} title={COST_ESTIMATE} value={null} />);
  return items.length ? <div class="sp-gauges">{items}</div> : null;
}

/** Under the cards, the numbers that are about the whole day, not one terminal. */
export function PanelFoot(): VNode {
  const s = currentClaude();
  const c = cfg.value?.claude;
  const now = s?.state === 'working' ? tick.value : (void clock.value, Date.now());
  const m = nowCardModel(s, { now, cfg: c, today: claudeToday.value, turns: turnHistory.value, usage5h: usage5h.value });
  const timeline = todayTimeline(turnHistory.value, now, c?.showCost !== false);
  const [tlOpen, setTlOpen] = useState(false);
  /** The last 5 hours, the turn bars and today's list sit behind one button (memory only). */
  const [detailsOpen, setDetailsOpen] = useState(false);
  return (
    <section class="sp-foot" aria-label="Today">
      <Gauges s={s} />
      {m.worked && (
        <div class="now-worked" data-level={m.workedLevel}>
          {m.worked}
          <InfoButton id="turn" />
        </div>
      )}
      {(m.last5h || m.bars || timeline.length > 0) && (
        <button class="now-details-toggle" aria-expanded={detailsOpen} onClick={() => setDetailsOpen(!detailsOpen)}>
          {detailsOpen ? 'Fewer details' : 'More details'}
        </button>
      )}
      <div class="now-details" hidden={!detailsOpen}>
        {m.last5h && (
          <div class="now-5h" title="An estimate from the token counts in Claude Code's transcripts of the last 5 hours, at API list prices; your plan's limits are counted by Anthropic, not here">
            {m.last5h}
          </div>
        )}
        {m.bars && (
          <div class="lr-line">
            <svg class="now-turns" viewBox={`0 0 ${m.bars.w} ${m.bars.h}`} width={m.bars.w} height={m.bars.h} role="img" aria-label={m.bars.label}>
              {m.bars.bars.map((b, i) => (
                <rect key={i} x={b.x} y={b.y} width={b.w} height={b.h} rx="1.5" data-level={b.level}>
                  <title>{b.title}</title>
                </rect>
              ))}
            </svg>
            <InfoButton id="turn" />
          </div>
        )}
        {timeline.length > 0 && (
          <div class="now-tl">
            <button class="now-tl-toggle" aria-expanded={tlOpen} onClick={() => setTlOpen(!tlOpen)}>
              Today ({timeline.length})
            </button>
            {tlOpen && (
              <ol class="now-tl-list">
                {timeline.map((t, i) => (
                  <li key={i} title={t}>
                    {t}
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}
      </div>
      <button class="btn small sp-history" data-tour="conversations" onClick={showConversations}>
        <span>Past conversations</span>
        <kbd>⇧⌘O</kbd>
      </button>
    </section>
  );
}
