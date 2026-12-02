import type { VNode } from 'preact';

export type MarkState = 'none' | 'idle' | 'working' | 'needs-you';

const SAYS: Record<MarkState, string> = { none: 'Claude is not running', idle: 'Claude is idle', working: 'Claude is working', 'needs-you': 'Claude needs you' };

/**
 * The Core (1.9.0): the mark of one agent. Three rings and a centre; its colour is the state (the card's own), its outer arc is how
 * much of the context window is used (`ctx`, 0 to 100, only when it is known and cost figures are on) and a fixed arc otherwise. Pure
 * drawing: every look is a data attribute, the motion is CSS and stops with Animations off and Reduce motion.
 */
export function AgentMark({ state, ctx }: { state: MarkState; ctx?: number | null }): VNode {
  const known = typeof ctx === 'number' && Number.isFinite(ctx);
  const arc = known ? Math.max(2, Math.min(100, ctx)) : 72;
  return (
    <svg class="agent-mark" viewBox="0 0 80 80" role="img" aria-label={`${SAYS[state]}${known ? `, context ${Math.round(ctx)} percent used` : ''}`} data-state={state} data-ctx={known ? String(Math.round(ctx)) : undefined}>
      <circle class="am-base" cx="40" cy="40" r="35" />
      <circle class="am-ring" cx="40" cy="40" r="27" pathLength="100" stroke-dasharray={`${arc} 100`} />
      <circle class="am-inner" cx="40" cy="40" r="19" />
      <circle class="am-halo" cx="40" cy="40" r="14" />
      <circle class="am-core" cx="40" cy="40" r="8" />
    </svg>
  );
}
