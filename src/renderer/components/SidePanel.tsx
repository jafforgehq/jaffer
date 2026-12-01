import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { activePane, cfg, layoutHold, panelOpen, patchPanel } from '../state';
import { panelWidth } from '../panel';
import { PanelFoot, RequestSlot } from './Agents';
import { Terminals } from './Terminals';
import { Setup } from './Setup';
import { WhatsNew } from './WhatsNew';
import { Explain } from './Explain';
import { terminals } from './TerminalView';

const SLIDE_MS = 180;
/** The arrow keys on the edge write `panel.width` (and fit the terminal) once they stop for this long. */
const KEY_SETTLE_MS = 400;
const motionOn = () => cfg.value?.appearance?.animations !== false && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * The side panel (⌘B): a column at the right of the terminal card. Closed, nothing of it renders. It slides in and out (not with motion
 * off); its layout width changes at once, so the terminal fits once. Its left edge is a handle: while it is dragged the terminal keeps its
 * size (`layoutHold`), and fits once when it is let go.
 */
export function SidePanel(): VNode | null {
  const open = panelOpen();
  const was = useRef(open);
  const anim = useRef<'in' | 'out' | null>(null);
  const [, setDone] = useState(0);
  if (was.current !== open) {
    was.current = open;
    anim.current = motionOn() ? (open ? 'in' : 'out') : null;
    // closed while it has the keyboard: the terminal takes it (read now: without the slide, the panel is gone before any effect runs)
    if (!open && document.activeElement?.closest('.side-panel')) queueMicrotask(() => terminals.get(activePane.value)?.focus());
  }
  const leaving = !open && anim.current === 'out';
  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => ((anim.current = null), setDone((n) => n + 1)), SLIDE_MS);
    return () => clearTimeout(t);
  }, [leaving]);
  const [dragW, setDragW] = useState<number | null>(null);
  // the window's width: the panel gives way in a narrow window, so the terminal keeps 360 px of it (the kept width stays as it is)
  const [winW, setWinW] = useState(window.innerWidth);
  useEffect(() => {
    const on = () => setWinW(window.innerWidth);
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  // the arrow keys: the width shows at once and the terminal waits; one write and one fit once they stop (or the edge loses the keyboard)
  const keyed = useRef<{ w: number; t: ReturnType<typeof setTimeout> } | null>(null);
  const settleKeys = () => {
    const k = keyed.current;
    if (!k) return;
    keyed.current = null;
    clearTimeout(k.t);
    patchPanel({ width: k.w });
    setDragW(null);
    layoutHold.value = false;
  };
  useEffect(() => () => (settleKeys(), void (layoutHold.value = false)), []);
  if (!open && !leaving) return null;
  const width = dragW ?? panelWidth(cfg.value?.panel?.width, winW);

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture?.(e.pointerId);
    const x0 = e.clientX;
    const w0 = width;
    let w = w0;
    layoutHold.value = true;
    const move = (ev: PointerEvent) => setDragW((w = panelWidth(w0 + x0 - ev.clientX, winW)));
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      if (w !== w0) patchPanel({ width: w });
      setDragW(null);
      layoutHold.value = false;
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowLeft' ? 20 : e.key === 'ArrowRight' ? -20 : 0;
    if (!step) return;
    e.preventDefault();
    const w = panelWidth(width + step, winW);
    if (keyed.current) clearTimeout(keyed.current.t);
    keyed.current = { w, t: setTimeout(settleKeys, KEY_SETTLE_MS) };
    layoutHold.value = true;
    setDragW(w);
  };

  return (
    <aside class="side-panel" style={{ width: `${width}px` }} data-anim={anim.current ?? undefined} aria-label="Side panel">
      <div
        class="sp-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Side panel width"
        aria-valuemin={220}
        aria-valuemax={480}
        aria-valuenow={width}
        tabIndex={0}
        data-drag={dragW !== null ? '' : undefined}
        onPointerDown={onDown}
        onKeyDown={onKey}
        onBlur={settleKeys}
      />
      <RequestSlot />
      <WhatsNew />
      <Explain />
      <Terminals />
      <PanelFoot />
      <Setup />
    </aside>
  );
}
