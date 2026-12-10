import { sshTarget } from '../../shared/ssh-target';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import type { VNode } from 'preact';
import { activePane, addPane, focusPane, claudeFor, closeAsk, daemonUp, overlay, paneLayout, paneInfo, paneKey, paneName, panes, removePane, resumeAsk, safeCommand, tildePath, toast, windowFocused, zoomPane, paneTitle } from '../state';
import { MAX_PANES, paneGrid } from '../../shared/pane-grid';
import { isClaudeCommand } from '../../shared/process-badge';
import { TerminalView, terminals } from './TerminalView';
import { Pet } from './Pet';
import { endAndResume } from '../resume';

/**
 * The split view (1.4.0): up to four terminals, each its own shell, opened only by the person (⌘D) and in the order they were opened; a
 * grid of equal parts (no drag). Each has a small chip (its Claude's state, its folder, ✕). Nothing of the layout is kept: a new start
 * has one terminal.
 */

const call = <T = any,>(m: string, p?: unknown) => window.jaffer.call<T>(m, p);


/** ⌘D: one more terminal in the focused one's folder (the daemon reads it from the terminal named; the panel's *Split here* names its own row), and it takes the keyboard. */
export async function splitTerminal(from: string = activePane.value): Promise<void> {
  if (panes.value.length >= MAX_PANES) return void toast({ kind: 'info', text: 'At most four terminals.' });
  try {
    const p = await call<{ id: string }>('pane.split', { pane: from });
    addPane(p.id);
    focusPane(p.id);
  } catch (e) {
    toast({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
  }
}

/** (1.10.0) The worktree each terminal was split into, by terminal. Memory only. */
const paneWorktree = new Map<string, string>();

/** ⇧⌘D: one more terminal, in a new git worktree (a new folder beside the repository, a new branch from its HEAD) of the focused terminal's repository. */
export async function splitWorktree(from: string = activePane.value): Promise<void> {
  if (panes.value.length >= MAX_PANES) return void toast({ kind: 'info', text: 'At most four terminals.' });
  try {
    const p = await call<{ id: string; worktree: { path: string; branch: string } }>('pane.worktree', { pane: from });
    paneWorktree.set(p.id, p.worktree.path);
    addPane(p.id);
    focusPane(p.id);
    toast({ kind: 'info', text: `New worktree on the branch ${p.worktree.branch}, in ${tildePath(p.worktree.path)}.` });
  } catch (e) {
    toast({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
  }
}

/** A closed terminal's worktree stays; the toast offers to remove it (git refuses one with changes, and the branch stays either way). */
function offerWorktreeRemoval(id: string): void {
  const wt = paneWorktree.get(id);
  paneWorktree.delete(id);
  if (!wt) return;
  const remove = () =>
    void call('worktree.remove', { path: wt }).then(
      () => toast({ kind: 'info', text: 'Worktree removed. Its branch is still there.' }),
      (e) => toast({ kind: 'error', text: e instanceof Error ? e.message : String(e) }),
    );
  toast({ kind: 'info', text: `The worktree is still in ${tildePath(wt)}.`, actions: [{ label: 'Remove worktree', run: remove }] });
}

/** ⌘1..⌘4: the nth terminal (nothing when there are fewer). */
export function focusTerminal(n: number): void {
  const id = panes.value[n - 1];
  if (id) focusPane(id);
}

/** ⌘] / ⌘[: the next or the previous terminal, round. */
export function cycleTerminal(dir: 1 | -1): void {
  const list = panes.value;
  const i = list.indexOf(activePane.value);
  focusPane(list[(i + dir + list.length) % list.length] ?? activePane.value);
}

/** What closing this terminal would stop, as the question says it (the command through `safeCommand`); null when nothing runs. */
export function whatRuns(id: string): string | null {
  const busy = paneInfo.value[id]?.busy;
  if (claudeFor(id) || (busy && isClaudeCommand(busy))) return 'Claude is running here';
  if (!busy) return null;
  const shown = safeCommand(busy).replace(/\s+/g, ' ').trim().slice(0, 60);
  return busy === 'command' || shown === '(hidden)' ? 'A command is running.' : `A command is running: ${shown}`;
}

/** The chip's ✕ and ⇧⌘W: asks first when something runs there, else ends the terminal at once. */
export function closeTerminal(id = activePane.value): void {
  if (!whatRuns(id)) return void endTerminal(id);
  focusPane(id);
  closeAsk.value = id;
}

/** The terminals whose close or restart is on its way. */
const ending = new Set<string>();

/** With several terminals this one closes; the last one restarts (a fresh shell in the same folder, a blank screen). */
export async function endTerminal(id: string): Promise<void> {
  closeAsk.value = null;
  if (ending.has(id)) return; // (a double click, or ⇧⌘W twice: one request)
  ending.add(id);
  try {
    if (panes.value.length > 1) {
      await call('pane.close', { pane: id });
      removePane(id); // (its `closed` event does the same; whichever comes first)
      offerWorktreeRemoval(id);
    } else {
      await call('session.restart', { pane: id });
      toast({ kind: 'info', text: 'Shell restarted in the same folder.' });
    }
  } catch (e) {
    toast({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
  } finally {
    ending.delete(id);
  }
}

function Chip({ id, alone, zoomed }: { id: string; alone: boolean; zoomed: boolean }): VNode {
  const c = claudeFor(id);
  const cwd = paneInfo.value[id]?.cwd ?? '';
  const label = alone ? 'Restart terminal' : 'Close terminal';
  return (
    <div class="pn-chip" data-head={alone ? undefined : ''} data-zoomed={zoomed ? '' : undefined}>
      {c && <span class="pn-dot" data-state={c.state} title={c.state === 'needs-you' ? 'Claude needs you' : c.state === 'working' ? 'Claude is working' : 'Claude is waiting'} />}
      <span class="pn-name" title={tildePath(cwd)}>
        {paneName(id)}
      </span>
      {!alone && (
        <>
          {paneInfo.value[id]?.branch && <span class="pn-branch">{paneInfo.value[id]!.branch}</span>}
          <span class="pn-task" title={paneTitle(id)}>{paneTitle(id)}</span>
          <span class="pn-n">{`⌘${panes.value.indexOf(id) + 1}`}</span>
        </>
      )}
      <button class="pn-x" aria-label={label} title={label} onClick={() => closeTerminal(id)}>
        ×
      </button>
    </div>
  );
}

/** The question under the chip: Cancel has the keyboard (Return and Esc keep the terminal); only a click on End terminal ends it. */
function Confirm({ id }: { id: string }): VNode {
  const cancelBtn = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => cancelBtn.current?.focus(), []); // (at once: a key pressed as it appears must not reach the terminal)
  const cancel = () => {
    closeAsk.value = null;
    terminals.get(id)?.focus();
  };
  return (
    <div class="pn-confirm" role="alertdialog" aria-label="End this terminal?" onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), cancel())}>
      <div class="pn-confirm-text">{whatRuns(id) ?? 'Nothing runs here now.'}</div>
      <div class="pn-confirm-btns">
        <button class="btn small danger" onClick={() => void endTerminal(id)}>
          End terminal
        </button>
        <button class="btn small" ref={cancelBtn} onClick={cancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** 1.6.6: a past conversation was clicked while this terminal's Claude waits at its prompt. Cancel has the keyboard; only a click on End and resume types `/exit`. */
function ResumeConfirm({ id }: { id: string }): VNode {
  const cancelBtn = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => cancelBtn.current?.focus(), []);
  const cancel = () => {
    resumeAsk.value = null;
    terminals.get(id)?.focus();
  };
  const title = resumeAsk.value?.title?.trim();
  return (
    <div class="pn-confirm" role="alertdialog" aria-label="End this conversation and resume another?" onKeyDown={(e) => e.key === 'Escape' && (e.preventDefault(), e.stopPropagation(), cancel())}>
      <div class="pn-confirm-text">{title ? `End the conversation running here and resume “${title}”?` : 'End the conversation running here and resume the one you picked?'} It stays in your past conversations.</div>
      <div class="pn-confirm-btns">
        <button class="btn small danger" onClick={(e) => e.isTrusted && void endAndResume()}>
          End and resume
        </button>
        <button class="btn small" ref={cancelBtn} onClick={cancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

/** (1.7.0) `ssh` while a terminal runs an ssh connection, `prod` when its host looks like production: the outline and the chip say so (the host itself is never shown). */
function remoteOf(id: string): 'ssh' | 'prod' | undefined {
  const t = sshTarget(paneInfo.value[id]?.busy);
  return t ? (t.prod ? 'prod' : 'ssh') : undefined;
}

export function PaneTree(): VNode {
  const list = panes.value.slice(0, MAX_PANES);
  const g = paneGrid(list.length);
  const multi = list.length > 1;
  const zoom = multi && zoomPane.value && list.includes(zoomPane.value) ? zoomPane.value : null; // (⇧⌘↩: one terminal over the whole area, the others hidden but alive)
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const ro = new ResizeObserver(() => paneLayout.value++);
    for (const el of box.current?.children ?? []) ro.observe(el);
    return () => ro.disconnect();
  }, [list.join()]);
  // The keyboard follows the focus once the render has shown the terminal: the terminal's own focus effect runs before a hidden pane
  // (display: none) is shown again, and a focus call into a hidden element does nothing, so a zoom that moves or ends would lose it.
  const active = activePane.value;
  useLayoutEffect(() => {
    if (!overlay.value && windowFocused.value && daemonUp.value) terminals.get(active)?.focus();
  }, [zoom, active]);
  return (
    <div ref={box} class="panes" data-tour="panes" data-count={list.length} style={{ gridTemplateColumns: `repeat(${g.cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${g.rows}, minmax(0, 1fr))` }}>
      {list.map((id, i) => {
        const c = g.cells[i]!;
        const live = claudeFor(id)?.state; // (the outline: only 'working' and 'needs-you' draw one)
        const cell = zoom === id ? { gridColumn: '1 / -1', gridRow: '1 / -1' } : { gridColumn: `${c.col}`, gridRow: `${c.row} / span ${c.rows}` };
        return (
          <div key={paneKey(id)} class="pane" data-pane={id} data-remote={remoteOf(id)} data-claude={live === 'working' || live === 'needs-you' ? live : undefined} data-focused={multi && activePane.value === id ? '' : undefined} data-hidden={zoom && zoom !== id ? '' : undefined} style={cell} onMouseDown={() => focusPane(id)}>
            <TerminalView pane={id} />
            <Chip id={id} alone={!multi} zoomed={zoom === id} />
            {closeAsk.value === id && <Confirm id={id} />}
            {resumeAsk.value?.pane === id && closeAsk.value !== id && <ResumeConfirm id={id} />}
            <Pet pane={id} />
          </div>
        );
      })}
    </div>
  );
}
