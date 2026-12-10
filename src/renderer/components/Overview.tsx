import type { VNode } from 'preact';
import { useEffect } from 'preact/hooks';
import { activePane, approvals, claudeFor, focusPane, overlay, paneInfo, paneName, panes } from '../state';
import { agentRows } from '../agents';
import { AgentBody } from './Agents';
import { AgentMark } from './AgentMark';
import { Modal } from './Overlays';

/**
 * The overview (1.10.0, ⇧⌘A, overlay kind `overview`): every terminal as a tile in the grid's order, with its Core, name, branch and the
 * same card the side panel shows. A click on a tile's head, or 1 to 4, only focuses that terminal: nothing is typed and nothing answered.
 */
export function Overview(): VNode {
  const rows = agentRows(panes.value, activePane.value, claudeFor, approvals.value);
  const go = (pane: string) => {
    overlay.value = null;
    focusPane(pane);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      const pane = e.metaKey || e.ctrlKey || e.altKey ? undefined : panes.value[Number(e.key) - 1];
      if (pane) (e.preventDefault(), e.stopPropagation(), go(pane));
    };
    window.addEventListener('keydown', k, true);
    return () => window.removeEventListener('keydown', k, true);
  }, []);
  return (
    <Modal onClose={() => (overlay.value = null)} title="Overview" xwide>
      <div class="ov-grid" data-n={rows.length}>
        {rows.map((r) => (
          <section key={r.pane} class="ov-tile" data-state={r.state} data-focused={r.focused ? '' : undefined}>
            <button class="ov-go" title="Go to this terminal" onClick={() => go(r.pane)}>
              <AgentMark state={r.state} />
              <span class="ov-name">{paneName(r.pane)}</span>
              <span class="ov-branch">{paneInfo.value[r.pane]?.branch ?? ''}</span>
              <kbd>{r.n}</kbd>
            </button>
            <AgentBody pane={r.pane} focused={false} />
          </section>
        ))}
      </div>
    </Modal>
  );
}
