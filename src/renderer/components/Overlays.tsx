import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { activePane, appVersion, approvals, cfg, claudeFor, claudeLive, commands, dismissToast, fmtAgo, focusPane, glossaryAt, historyItems, homeDir, lastFind, openGlossary, overlay, paneName, panes, pasteAsk, patchConfig, pins, safeCommand, setTips, settingsAt, startTour, toast, updateState, type ClaudeAuthState } from '../state';
import { conversationName, paletteConversations } from '../../shared/history-label';
import { agentRows, jumpItems } from '../agents';
import { AgentMark, type MarkState } from './AgentMark';
import { filterRecent, groupByFolder, type RecentMode } from '../../shared/recent-commands';
import { SECTION_ORDER, filterShortcuts, shortcutGroups } from '../../shared/shortcuts';
import { parseNames } from '../../shared/history-names';
import { loadHistory, resumeConversation } from '../resume';
import { Conversations } from './Conversations';
import { EDITOR_SCHEMES, editorUrl } from '../../shared/editor-url';
import type { UpdateState } from '../../shared/update-policy';
import { InstallCommand } from './ClaudeInstall';
import { actions, runClaude, type Action } from '../actions';
import { FIND_OPTS, terminals } from './TerminalView';
import { THEMES } from '../themes';
import { fmtDuration, hookHealthWarning } from '../claude-ui';
import { COMPANIONS, PET_SIZES, companionOf, petScale } from '../../shared/companions';
import { CompanionPreview } from './Pet';
import { explainSupported } from './Explain';
import { InfoButton } from './InfoButton';
import { searchGlossary } from '../../shared/glossary';
import { IconAgent, IconCommandKey, IconGear, IconInfo, IconLayout, IconPalette, IconPlug, IconSearch, IconTerminal, IconX, IconBolt, IconDownload, IconReset, IconLock } from './icons';
import { FONTS } from '../../shared/fonts';

const call = <T = any,>(m: string, p?: unknown) => window.jaffer.call<T>(m, p);

export function Modal({ title, onClose, children, wide, xwide, center }: { title?: string; onClose: () => void; children: preact.ComponentChildren; wide?: boolean; xwide?: boolean; center?: boolean }): VNode {
  const dialog = useRef<HTMLDivElement>(null);
  // (a layout effect: an Esc pressed right after the dialog appeared must already find this listener)
  useLayoutEffect(() => {
    // (an ⓘ popover's Esc closes only the popover, and the tour's Esc is the tour's, also over Settings; a menu's and a name field's Esc are theirs)
    const k = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('.lr-pop, .lr-tour, .ctx-menu') && !document.activeElement?.matches('.conv-rename') && (e.stopPropagation(), onClose());
    window.addEventListener('keydown', k, true);
    // keyboard focus goes into the dialog (the terminal keeps it otherwise, and Tab and typing would go to the shell behind it)
    const el = dialog.current;
    if (el && !el.contains(document.activeElement)) el.focus();
    return () => {
      window.removeEventListener('keydown', k, true);
      // and back to the terminal when the dialog goes, unless something else has taken it
      requestAnimationFrame(() => {
        if (!document.activeElement || document.activeElement === document.body) terminals.get(activePane.value)?.focus();
      });
    };
  }, []);
  return (
    <div class={`scrim ${center ? 'center' : ''}`} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={dialog} tabIndex={-1} class={`modal ${wide ? 'wide' : ''} ${xwide ? 'xwide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        {title && (
          <div class="modal-head">
            <h3>{title}</h3>
            <button class="icon-btn" onClick={onClose} aria-label="Close">
              <IconX size={15} />
            </button>
          </div>
        )}
        {children}
      </div>
    </div>
  );
}

function Switch({ checked, onChange, disabled, id }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; id?: string }): VNode {
  return (
    <span class="switch">
      <input type="checkbox" id={id} checked={checked} disabled={disabled} onChange={(e) => onChange((e.target as HTMLInputElement).checked)} />
      <i />
    </span>
  );
}

// ------------------------------------------------------------------ palette

const SECTION_ICON: Record<string, (p: { size: number }) => VNode> = {
  View: IconLayout,
  Claude: IconAgent,
  Terminal: IconTerminal,
  Integrations: IconPlug,
  Appearance: IconPalette,
  App: IconGear,
  Conversation: IconAgent,
};

function highlight(text: string, q: string): VNode | string {
  const t = q.trim().toLowerCase();
  const i = t ? text.toLowerCase().indexOf(t) : -1;
  if (i < 0) return text;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + t.length)}</mark>
      {text.slice(i + t.length)}
    </>
  );
}

/** Past conversations over the window (⇧⌘O): the list with everything it can do; resuming one closes it. */
export function History(): VNode {
  return (
    <Modal wide onClose={() => (overlay.value = null)}>
      <Conversations />
    </Modal>
  );
}

/** A row of the bar: an action, or (1.9.0) a jump to a terminal, which carries the state its mark shows. */
type BarRow = Action & { mark?: MarkState };

/** The terminals the bar can jump to, and the requests that wait (only a focus: a jump types nothing and answers nothing). */
function jumpRows(): { needs: BarRow[]; agents: BarRow[] } {
  const rows = agentRows(panes.value, activePane.value, claudeFor, approvals.value);
  const live = claudeLive.value;
  const j = jumpItems(rows, paneName, approvals.value, (id) => live.find((s) => s.id === id)?.pane ?? null);
  const row = (x: (typeof j.needs)[number], section: string): BarRow => ({ id: `jump:${x.key}`, title: x.title, section, keys: x.hint, mark: x.state, run: () => focusPane(x.pane) });
  return { needs: j.needs.map((x) => row(x, 'Needs you')), agents: j.agents.map((x) => row(x, 'Agents')) };
}

export function Palette(): VNode {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => input.current?.focus(), []); // before paint, so the first keystrokes land here
  // the past conversations it can find: read at every open (the list the window has shows meanwhile)
  useEffect(() => void loadHistory().catch(() => undefined), []); // (an answer older than the newest read is not kept)
  const items = historyItems.value;
  const namesList = cfg.value?.history?.names;
  const jumps = jumpRows();
  const jumpKey = jumps.needs.map((x) => x.id).join('|') + '#' + jumps.agents.map((x) => `${x.id}:${x.mark}`).join('|');
  const results = useMemo<BarRow[]>(() => {
    const t = q.trim().toLowerCase();
    if (!t) return [...jumps.needs, ...jumps.agents, ...[...actions].sort((a, b) => SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section))];
    const names = parseNames(namesList);
    // with two characters or more, up to 5 past conversations by name, title or folder: Enter resumes one as a click in the panel does
    const convs = paletteConversations(items, q, homeDir(), names).map<Action>((c) => ({ id: `conv:${c.id}`, title: conversationName(c, names, homeDir()), section: 'Conversation', run: () => resumeConversation(c) }));
    return [...jumps.needs, ...jumps.agents, ...actions]
      .map((a) => {
        const hay = `${a.title} ${a.section} ${a.keywords ?? ''}`.toLowerCase();
        let s = 0;
        if (hay.includes(t)) s = 10 - Math.min(9, hay.indexOf(t) / 6);
        else if (t.split(/\s+/).every((w) => hay.includes(w))) s = 4;
        return { a, s };
      })
      .filter((x) => x.s > 0)
      .sort((x, y) => y.s - x.s)
      .map((x) => x.a)
      .slice(0, 55)
      .concat(convs);
  }, [q, items, namesList, jumpKey]);
  const total = results.length;
  useEffect(() => setSel(0), [q, items, jumpKey]); // (a list read again, or a request that comes or goes, moves the rows: the selection starts over)
  useEffect(() => {
    list.current?.querySelector('.pal-row.sel')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);
  const close = () => (overlay.value = null);
  const run = (i: number) => {
    close();
    if (i < results.length) void results[i]!.run();
  };
  const rows: VNode[] = [];
  let lastSection = '';
  results.slice(0, 60).forEach((a, i) => {
    if (!q.trim() && a.section !== lastSection) {
      lastSection = a.section;
      rows.push(
        <div class="pal-group" key={`g-${a.section}`}>
          {a.section}
        </div>,
      );
    }
    const Ico = SECTION_ICON[a.section] ?? IconCommandKey;
    const mark = a.mark;
    rows.push(
      <button key={a.id} class={`pal-row ${i === sel ? 'sel' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => run(i)}>
        <span class="pal-ico">{mark ? <AgentMark state={mark} /> : <Ico size={13} />}</span>
        <span class="pal-title">{highlight(a.title, q)}</span>
        {q.trim() && <span class="pal-sec">{a.section}</span>}
        {a.keys && <kbd>{a.keys}</kbd>}
      </button>,
    );
  });
  return (
    <Modal onClose={close}>
      <div class="palette cmdbar">
        <div class="pal-input">
          <IconSearch size={17} />
          <input
            ref={input}
            placeholder="Search or jump…"
            value={q}
            onInput={(e) => setQ((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') (e.preventDefault(), setSel((sel + 1) % Math.max(1, total)));
              else if (e.key === 'ArrowUp') (e.preventDefault(), setSel((sel - 1 + total) % Math.max(1, total)));
              else if (e.key === 'Enter' && !e.isComposing) (e.preventDefault(), total && run(sel)); // (Enter that ends an IME composition runs nothing)
            }}
          />
        </div>
        <div class="palette-list" ref={list}>
          {rows}
        </div>
        <div class="pal-foot">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> navigate
          </span>
          <span>
            <kbd>↵</kbd> run
          </span>
          <span>
            <kbd>esc</kbd> close
          </span>
        </div>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ find

export function FindBar(): VNode {
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<{ resultIndex: number; resultCount: number } | null>(null);
  useLayoutEffect(() => input.current?.focus(), []);
  const h = () => terminals.get(activePane.value);
  // the focused terminal's search: when the focus moves, the count follows it and the other terminal's marks go
  const pane = activePane.value;
  useEffect(() => {
    const t = terminals.get(pane);
    const sub = t?.search.onDidChangeResults(setHits);
    return () => {
      sub?.dispose();
      t?.search.clearDecorations();
      setHits(null);
    };
  }, [pane]);
  const close = () => {
    h()?.search.clearDecorations();
    overlay.value = null;
    h()?.focus();
  };
  const opts = FIND_OPTS;
  const count = !q || !hits ? '' : hits.resultCount === 0 ? 'No results' : hits.resultIndex >= 0 ? `${hits.resultIndex + 1} of ${hits.resultCount}` : `${hits.resultCount}+`;
  return (
    <div class="findbar">
      <input
        ref={input}
        placeholder="Find in terminal"
        value={q}
        onInput={(e) => {
          const v = (e.target as HTMLInputElement).value;
          setQ(v);
          if (v) lastFind.value = v;
          h()?.search.findNext(v, { ...opts, incremental: true });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.shiftKey ? h()?.search.findPrevious(q, opts) : h()?.search.findNext(q, opts));
          else if (e.key === 'Escape') close();
        }}
      />
      <span class="find-count" aria-live="polite">
        {count}
      </span>
      <button class="icon-btn" onClick={() => h()?.search.findPrevious(q, opts)} title="Previous (⇧↵)" aria-label="Previous match">
        ↑
      </button>
      <button class="icon-btn" onClick={() => h()?.search.findNext(q, opts)} title="Next (↵)" aria-label="Next match">
        ↓
      </button>
      <button class="icon-btn" onClick={close} aria-label="Close search">
        <IconX size={14} />
      </button>
    </div>
  );
}

// ------------------------------------------------------------------ recent commands, the paste question, pins

/** ⌘R: this session's commands (sensitive ones were never kept). Enter copies the chosen one to the clipboard; nothing is typed. */
export function RecentCommands(): VNode {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => input.current?.focus(), []);
  /** By folder (1.2.0): the rows under their folder, the newest folder first; memory only, like the list. */
  const [byFolder, setByFolder] = useState(false);
  /** (1.7.0) *Failed* and *Slowest*: memory only, like the list. */
  const [mode, setMode] = useState<RecentMode>('all');
  const groups = useMemo(() => {
    const t = q.trim().toLowerCase();
    const rows = filterRecent(commands.value, mode).map((c) => ({ c, cwd: c.cwd, shown: safeCommand(c.cmd).replace(/\s+/g, ' ').trim() })).filter((r) => !t || r.shown.toLowerCase().includes(t));
    return byFolder ? groupByFolder(rows, homeDir()) : [{ label: '', items: rows }];
  }, [q, commands.value, byFolder, mode]); // (a command that ends while the list is open shows up)
  const rows = groups.flatMap((g) => g.items);
  useEffect(() => setSel(0), [q, byFolder, mode]);
  useEffect(() => {
    list.current?.querySelector('.pal-row.sel')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);
  const close = () => (overlay.value = null);
  const pick = (i: number) => {
    const r = rows[i];
    close();
    if (!r) return;
    void navigator.clipboard.writeText(r.c.cmd).then(
      () => toast({ kind: 'info', text: 'Copied. Paste it in the terminal.' }, 3500),
      () => toast({ kind: 'error', text: 'Could not copy to the clipboard.' }),
    );
  };
  return (
    <Modal onClose={close}>
      <div class="palette recent-list">
        <div class="pal-input">
          <IconSearch size={17} />
          <input
            ref={input}
            placeholder="Recent commands…"
            value={q}
            onInput={(e) => setQ((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              const n = Math.max(1, rows.length);
              if (e.key === 'ArrowDown') (e.preventDefault(), setSel((sel + 1) % n));
              else if (e.key === 'ArrowUp') (e.preventDefault(), setSel((sel - 1 + n) % n));
              else if (e.key === 'Enter') (e.preventDefault(), pick(sel));
            }}
          />
          {(['failed', 'slow'] as const).map((m) => (
            <button key={m} class={`rc-mode ${mode === m ? 'on' : ''}`} aria-pressed={mode === m} title={m === 'failed' ? 'Only the commands that failed' : 'The commands that took longest, longest first'} onClick={() => (setMode(mode === m ? 'all' : m), input.current?.focus())}>
              {m === 'failed' ? 'Failed' : 'Slowest'}
            </button>
          ))}
          <button class={`rc-toggle ${byFolder ? 'on' : ''}`} aria-pressed={byFolder} title="Group the commands by the folder they ran in" onClick={() => (setByFolder(!byFolder), input.current?.focus())}>
            By folder
          </button>
        </div>
        <div class="palette-list" ref={list}>
          {rows.length === 0 && <div class="pal-group">{commands.value.length ? (mode === 'failed' ? 'No failed commands' : mode === 'slow' ? 'Nothing took a second or more' : 'No match') : 'No commands yet in this session'}</div>}
          {rows.slice(0, 200).flatMap((r, i) => {
            const row = (
              <button key={`${r.c.at}-${i}`} class={`pal-row ${i === sel ? 'sel' : ''}`} data-exit={r.c.exit ?? ''} onMouseEnter={() => setSel(i)} onClick={() => pick(i)}>
                <span class="pal-title recent-cmd">{highlight(r.shown.slice(0, 200), q)}</span>
                {mode === 'failed' && typeof r.c.exit === 'number' && <span class="recent-tag" data-kind="fail">exit {r.c.exit}</span>}
                {mode === 'slow' && <span class="recent-tag">{fmtDuration(r.c.durMs)}</span>}
                <span class="recent-ago">{fmtAgo(r.c.at)}</span>
              </button>
            );
            const g = byFolder ? groups.find((x) => x.items[0] === r) : undefined;
            return g ? [<div class="pal-group rc-folder" key={`f-${i}`}>{g.label}</div>, row] : [row];
          })}
        </div>
        <div class="pal-foot">
          <span>
            <kbd>↵</kbd> copy to the clipboard
          </span>
          <span>
            <kbd>esc</kbd> close
          </span>
          <span>Nothing is typed; this list is not saved.</span>
        </div>
      </div>
    </Modal>
  );
}

/** ⌘/ (1.2.0): every shortcut, from the palette's own actions and the terminal's keys, by section; a search narrows it. Nothing runs from here. */
export function ShortcutsSheet(): VNode {
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => input.current?.focus(), []);
  const groups = useMemo(() => filterShortcuts(shortcutGroups(actions), q), [q]);
  const close = () => (overlay.value = null);
  return (
    <Modal onClose={close} title="Keyboard shortcuts">
      <div class="palette ks-sheet">
        <div class="pal-input">
          <IconSearch size={17} />
          <input ref={input} placeholder="Search shortcuts…" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
        </div>
        <div class="palette-list">
          {groups.length === 0 && <div class="pal-group">No match</div>}
          {groups.map((g) => (
            <section key={g.section} class="ks-group">
              <div class="pal-group">{g.section}</div>
              {g.items.map((i) => (
                <div key={i.keys} class="pal-row ks-row">
                  <span class="pal-title">{highlight(i.title, q)}</span>
                  <kbd>{i.keys}</kbd>
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </Modal>
  );
}

/**
 * (1.4.0) The Glossary (Help → Glossary…, the palette, an ⓘ's "More in the glossary", a tip's Explain): the words of Claude Code and Jaffer in
 * plain language, a search over them, a click on one shows more. Asked for one entry, it opens with that one shown and in view.
 */
export function Glossary(): VNode {
  const [q, setQ] = useState('');
  const asked = glossaryAt.value;
  const [open, setOpen] = useState<Set<string>>(() => new Set(asked.id ? [asked.id] : []));
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    if (asked.id) setOpen((o) => new Set([...o, asked.id!]));
    const row = asked.id ? list.current?.querySelector<HTMLElement>(`[data-id="${asked.id}"]`) : null;
    if (row) (row.scrollIntoView({ block: 'nearest' }), row.querySelector<HTMLElement>('.lr-term')?.focus());
    else input.current?.focus();
  }, [asked]);
  const entries = useMemo(() => searchGlossary(q), [q]);
  const flip = (id: string) => setOpen((o) => (o.has(id) ? new Set([...o].filter((x) => x !== id)) : new Set([...o, id])));
  return (
    <Modal onClose={() => (overlay.value = null)} title="Glossary" wide>
      <div class="palette lr-glossary">
        <div class="pal-input">
          <IconSearch size={17} />
          <input ref={input} placeholder="Search the glossary…" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
        </div>
        <ul class="lr-list" ref={list}>
          {entries.length === 0 && <li class="pal-group">No match</li>}
          {entries.map((e) => (
            <li key={e.id} class="lr-entry" data-id={e.id} data-open={open.has(e.id) ? '' : undefined}>
              <button class="lr-term" aria-expanded={open.has(e.id)} aria-controls={`lr-more-${e.id}`} onClick={() => flip(e.id)}>
                <b>{highlight(e.title, q)}</b>
                <span>{e.short}</span>
              </button>
              {open.has(e.id) && (
                <p class="lr-more" id={`lr-more-${e.id}`}>
                  {e.more}
                </p>
              )}
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}

/** Feature 10: "Paste 14 lines?" over the bottom of the terminal; Enter pastes, Esc does not. */
export function PasteBar(): VNode | null {
  const ask = pasteAsk.value;
  const done = (paste: boolean) => {
    pasteAsk.value = null;
    // into the terminal it was pasted into, wherever the focus is now; the keyboard stays with the focused one
    const into = ask && terminals.get(ask.pane);
    if (paste && ask && !into) toast({ kind: 'info', text: 'That terminal is closed: nothing was pasted.' });
    if (paste && ask) into?.paste(ask.text);
    terminals.get(activePane.value)?.focus();
  };
  useLayoutEffect(() => {
    if (!ask) return;
    const key = (e: KeyboardEvent) => {
      if ((e.key !== 'Enter' && e.key !== 'Escape') || (overlay.value && overlay.value !== 'find')) return; // another dialog's keys are its own (the find bar is no dialog)
      e.preventDefault();
      e.stopPropagation();
      done(e.key === 'Enter');
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [ask]);
  if (!ask) return null;
  return (
    <div class="paste-bar" role="alertdialog" aria-label={`Paste ${ask.lines} lines?`}>
      <b>Paste {ask.lines} lines?</b>
      <code class="paste-first">{ask.first}</code>
      <button class="btn primary" onClick={() => done(true)}>
        Paste <kbd>↵</kbd>
      </button>
      <button class="btn" onClick={() => done(false)}>
        Cancel <kbd>esc</kbd>
      </button>
    </div>
  );
}

/** Feature 39: up to three pinned lines under the title bar; memory only. */
export function Pins(): VNode | null {
  const strip = useRef<HTMLDivElement>(null);
  const n = pins.value.length;
  // what anchors at the top of the card (the sticky command header, the find bar) moves down by the strip's height
  useLayoutEffect(() => {
    const area = strip.current?.parentElement ?? document.querySelector<HTMLElement>('.terminal-area');
    area?.style.setProperty('--pins-h', `${strip.current?.offsetHeight ?? 0}px`);
  }, [n]);
  if (!n) return null;
  return (
    <div class="pins" ref={strip}>
      {pins.value.map((p) => (
        <div key={p.id} class="pin" title={p.text}>
          <span class="pin-text">{p.text}</span>
          <button class="icon-btn sm" aria-label="Unpin" onClick={() => (pins.value = pins.value.filter((x) => x.id !== p.id))}>
            <IconX size={11} />
          </button>
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ settings

/** A setting's row. `info` (an ⓘ beside the words) needs `id`, the control's id: the words stay its label, with the ⓘ outside it. */
function Field({ label, hint, children, buttons, info, id }: { label: string; hint?: string; children: preact.ComponentChildren; buttons?: boolean; info?: string; id?: string }): VNode {
  if (info)
    return (
      <div class="field">
        <span class="field-label">
          <span class="lr-label">
            <label htmlFor={id}>{label}</label>
            <InfoButton id={info} />
          </span>
          {hint && <small>{hint}</small>}
        </span>
        <span class="field-ctl">{children}</span>
      </div>
    );
  const body = (
    <>
      <span class="field-label">
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <span class="field-ctl">{children}</span>
    </>
  );
  // A <label> forwards a click on its words to its first button, which would press "Reinstall" or "Reset…" for a stray click.
  return buttons ? <div class="field">{body}</div> : <label class="field">{body}</label>;
}

type Section = 'appearance' | 'terminal' | 'integrations' | 'privacy' | 'help' | 'updates' | 'reset';

/**
 * Privacy and permissions (1.4.0): what Jaffer may read, send or do, one switch each, in plain words. Shared by Settings and the last
 * stage of first run; a switch writes at once (the daemon keeps it). The locked rules have no switch.
 */
function PrivacySwitches({ c, set }: { c: NonNullable<typeof cfg.value>; set: (p: object) => void }): VNode {
  const p = c.permissions;
  return (
    <div class="pv-list">
      <Field
        label="Explain the last answer with a helper Claude"
        hint={`Reads Claude's latest reply and sends it to a separate Claude run on your subscription to write a plain explanation. Uses your plan's usage. Off: Jaffer never reads a reply.${explainSupported.value === false ? ' Your Claude Code cannot run a helper without tools and without saving it: update Claude Code to use this.' : ''}`}
      >
        <Switch checked={p?.explain === true} onChange={(v) => set({ permissions: { explain: v } })} />
      </Field>
      <Field label="Search the text of past conversations" info="transcript" id="pv-deep-search" hint="Scans your conversation files when you search with Search text on. Shows only which conversations match. Nothing is stored.">
        <Switch id="pv-deep-search" checked={p?.deepSearch === true} onChange={(v) => set({ permissions: { deepSearch: v } })} />
      </Field>
      <Field label="Type the resume line for you" hint="Clicking a past conversation types claude --resume into an idle terminal. Off: it only copies the command.">
        <Switch checked={p?.resumeTyping !== false} onChange={(v) => set({ permissions: { resumeTyping: v } })} />
      </Field>
      <Field label="Move conversations to the Trash" hint="Lets you remove past conversations from the panel. Always asks first; never deletes for good.">
        <Switch checked={p?.trash !== false} onChange={(v) => set({ permissions: { trash: v } })} />
      </Field>
      <Field label="Answer permission prompts from the notification" info="permission-prompt" id="pv-approvals" hint="Experimental. Claude Code waits up to 20 s for your click on the notification; if you don't answer, its own prompt appears as usual.">
        <Switch id="pv-approvals" checked={c.claude?.approvals === true} onChange={(v) => set({ claude: { approvals: v } })} />
      </Field>
      <div class="pv-locked" role="note" aria-label="Always locked">
        <b>
          <IconLock size={12} /> Always locked
        </b>
        <ul>
          <li>Allow on a permission prompt needs your own click, with the whole request shown.</li>
          <li>Jaffer never reads Claude's login files or your keychain.</li>
          <li>Nothing is deleted for good: removed conversations go to the Trash.</li>
          <li>Everything Jaffer shows is redacted first, and a sensitive command is never named.</li>
        </ul>
      </div>
    </div>
  );
}

/** Settings (⌘,); `at`: the section it opens on (the tour shows it on Privacy), else the one asked for with `openSettings`, else Appearance. */
export function Settings({ at }: { at?: Section } = {}): VNode {
  const c = cfg.value!;
  const [section, setSection] = useState<Section>(() => {
    const asked = settingsAt.value as Section | null;
    settingsAt.value = null;
    return at ?? asked ?? 'appearance';
  });
  const [claude, setClaude] = useState<{ claudeInstalled: boolean; hooks: boolean } | null>(null);
  const [busy, setBusy] = useState('');
  const refresh = () => {
    void call('setup.claude.status', {}).then(setClaude).catch(() => undefined);
  };
  useEffect(refresh, []);
  const set = (p: object) => void patchConfig(p).catch((e) => toast({ kind: 'error', text: e instanceof Error ? e.message : String(e) }));
  // (1.9.0) the search: a query shows every section's settings that match it (their label and hint), nothing else
  const [q, setQ] = useState('');
  const query = q.trim().toLowerCase();
  const searching = query.length > 0;
  const bodyRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = bodyRef.current;
    if (!root) return;
    let shown = 0;
    root.querySelectorAll<HTMLElement>('.field').forEach((f) => {
      const hit = !query || (f.textContent ?? '').toLowerCase().includes(query);
      f.hidden = !hit;
      if (hit) shown++;
    });
    root.querySelectorAll<HTMLElement>('.set-sec').forEach((sec) => (sec.hidden = !!query && !sec.querySelector('.field:not([hidden])')));
    const none = root.querySelector<HTMLElement>('.settings-none');
    if (none) none.hidden = !(query && shown === 0);
  });
  /** The daily budget field: what was typed, kept to 0..100000 (anything else keeps the setting); the field shows what was kept, also when the config does not change and nothing re-renders. */
  const commitBudget = (el: HTMLInputElement) => {
    const kept = cfg.value?.claude?.dailyBudgetUsd ?? 0;
    const v = Number(el.value);
    const usd = Number.isFinite(v) ? Math.min(100_000, Math.max(0, v)) : kept;
    el.value = String(usd);
    if (usd !== kept) set({ claude: { dailyBudgetUsd: usd } });
  };
  /** (1.4.0) The daily work-time budget in whole minutes, 0..1440 (anything else keeps the setting), shown as kept, as the cost budget. */
  const commitWorkBudget = (el: HTMLInputElement) => {
    const kept = cfg.value?.claude?.dailyWorkBudgetMin ?? 0;
    const v = Number(el.value);
    const min = Number.isFinite(v) ? Math.round(Math.min(1440, Math.max(0, v))) : kept;
    el.value = String(min);
    if (min !== kept) set({ claude: { dailyWorkBudgetMin: min } });
  };
  /** (1.4.0) The project budgets: the textarea's non-empty lines, trimmed, at most 20 (each read when it is used: a bad line is skipped, never refused here). */
  const budgetEdit = useRef<{ el: HTMLTextAreaElement; t: ReturnType<typeof setTimeout> } | null>(null);
  const commitProjectBudgets = (el: HTMLTextAreaElement) => {
    clearTimeout(budgetEdit.current?.t);
    budgetEdit.current = null;
    const lines = el.value.split('\n').map((l) => l.trim()).filter((l) => l && l.length <= 4200).slice(0, 20);
    if (lines.join('\n') !== (cfg.value?.claude?.projectBudgets ?? []).join('\n')) set({ claude: { projectBudgets: lines } });
  };
  useEffect(() => () => void (budgetEdit.current && commitProjectBudgets(budgetEdit.current.el)), []); // (an edit still waiting when Settings closes is kept)
  const [openAtLogin, setOpenAtLogin] = useState(false);
  useEffect(() => void window.jaffer.appInfo().then((i) => setOpenAtLogin(!!i.openAtLogin)).catch(() => undefined), []);
  const run = async (name: string, fn: () => Promise<unknown>, ok: string) => {
    setBusy(name);
    try {
      await fn();
      toast({ kind: 'info', text: ok });
    } catch (e) {
      toast({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy('');
      refresh();
    }
  };

  const nav: { id: Section; label: string; icon: VNode }[] = [
    { id: 'appearance', label: 'Appearance', icon: <IconPalette size={14} /> },
    { id: 'terminal', label: 'Terminal', icon: <IconTerminal size={14} /> },
    { id: 'integrations', label: 'Claude Code', icon: <IconPlug size={14} /> },
    { id: 'privacy', label: 'Privacy and permissions', icon: <IconLock size={14} /> },
    { id: 'help', label: 'Help', icon: <IconInfo size={14} /> },
    { id: 'updates', label: 'Updates', icon: <IconDownload size={14} /> },
    { id: 'reset', label: 'Reset', icon: <IconReset size={14} /> },
  ];

  return (
    <Modal title="Settings" onClose={() => (overlay.value = null)} xwide center>
      <div class="settings">
        <nav class="settings-nav">
          <label class="settings-search">
            <IconSearch size={13} />
            <input type="search" placeholder="Search settings" aria-label="Search settings" spellcheck={false} value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
          </label>
          {nav.map((n) => (
            <button key={n.id} class={section === n.id ? 'on' : ''} data-tour={n.id === 'privacy' ? 'settings-privacy' : undefined} onClick={() => setSection(n.id)}>
              {n.icon}
              {n.label}
            </button>
          ))}
          <div class="grow" />
          <div class="faint" style={{ padding: '0 9px', fontSize: '11px' }}>
            Jaffer {appVersion.value}
          </div>
        </nav>
        <div class="settings-body" ref={bodyRef} data-searching={searching ? '' : undefined}>
          <p class="settings-none" hidden>
            No setting matches your search.
          </p>
          {(searching || section === 'appearance') && (
            <div class="set-sec" data-sec="appearance">
              <h4>Appearance</h4>
              <p class="lede">Themes restyle the whole app, not just the terminal.</p>
              <div class="themes">
                {THEMES.map((t) => (
                  <button key={t.id} class={`theme-card ${c.appearance.theme === t.id ? 'on' : ''}`} onClick={() => set({ appearance: { theme: t.id } })}>
                    <span class="theme-prev" style={{ background: t.term.background, color: t.term.foreground }}>
                      <span class="tl">
                        <b style={{ color: t.accent }}>❯</b> git log
                      </span>
                      <span class="tl" style={{ color: t.term.green }}>
                        ✓ 16 passed
                      </span>
                      <span class="tl">
                        <span style={{ color: t.term.blue }}>src/</span> <span style={{ color: t.term.magenta }}>app.ts</span>
                      </span>
                    </span>
                    {t.name}
                  </button>
                ))}
              </div>
              <Field label="Follow macOS / time of day" hint="the theme above is the dark one; the light theme below takes over in macOS's light appearance, or from 07:00 to 19:00">
                <select value={c.appearance.autoTheme ?? 'off'} onChange={(e) => set({ appearance: { autoTheme: (e.target as HTMLSelectElement).value } })}>
                  <option value="off">Off</option>
                  <option value="system">macOS appearance</option>
                  <option value="time">Time of day</option>
                </select>
              </Field>
              <Field label="Light theme">
                <select value={c.appearance.lightTheme} onChange={(e) => set({ appearance: { lightTheme: (e.target as HTMLSelectElement).value } })}>
                  {THEMES.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Font size">
                <input type="number" min={8} max={28} value={c.appearance.fontSize} onChange={(e) => set({ appearance: { fontSize: Math.min(28, Math.max(8, Math.round(Number((e.target as HTMLInputElement).value)) || c.appearance.fontSize)) } })} />
              </Field>
              <Field label="Font family">
                <select value={c.appearance.fontFamily} onChange={(e) => set({ appearance: { fontFamily: (e.target as HTMLSelectElement).value } })}>
                  {FONTS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Cursor">
                <select value={c.appearance.cursorStyle} onChange={(e) => set({ appearance: { cursorStyle: (e.target as HTMLSelectElement).value } })}>
                  <option value="block">Block</option>
                  <option value="bar">Bar</option>
                  <option value="underline">Underline</option>
                </select>
              </Field>
              <Field label="Screen reader support" hint="Exposes terminal text to VoiceOver. Slower with lots of output. Auto turns it on when macOS reports a screen reader.">
                <select value={['on', 'off'].includes(c.terminal?.screenReader) ? c.terminal.screenReader : 'auto'} onChange={(e) => set({ terminal: { screenReader: (e.target as HTMLSelectElement).value } })}>
                  <option value="auto">Auto</option>
                  <option value="on">On</option>
                  <option value="off">Off</option>
                </select>
              </Field>
              <Field label="Option key acts as Meta" hint="word movement and Claude Code shortcuts">
                <Switch checked={c.appearance.optionAsMeta} onChange={(v) => set({ appearance: { optionAsMeta: v } })} />
              </Field>
              <Field label="Window opacity" hint="shows the desktop through the window (only while the blur below is on)">
                <input type="range" min={0.6} max={1} step={0.02} value={c.appearance.opacity} onInput={(e) => set({ appearance: { opacity: Number((e.target as HTMLInputElement).value) } })} />
              </Field>
              <Field label="Blur behind the window" hint="frosted glass: what is behind the window is blurred. Off, the window is solid">
                <Switch checked={c.appearance.blur !== false} onChange={(v) => set({ appearance: { blur: v } })} />
              </Field>
              <Field label="Window glow" hint="a soft light on the window's edge: a pulse while Claude needs you, steady while it works, a flash when it is done. Not with Animations off">
                <Switch checked={c.appearance.glow !== false} onChange={(v) => set({ appearance: { glow: v } })} />
              </Field>
              <Field label="System stats in the title bar" hint="small bars for CPU, memory and battery, refreshed every 5 seconds while this is on">
                <Switch checked={c.appearance.systemStats === true} onChange={(v) => set({ appearance: { systemStats: v } })} />
              </Field>
              <Field label="Show the side panel" hint="what Claude is doing now and your past conversations, at the right of the terminal (⌘B)">
                <Switch checked={c.panel?.open !== false} onChange={(v) => set({ panel: { open: v } })} />
              </Field>
              <Field label="Animations" hint="a little life while Claude works. Also off when macOS Reduce motion is on">
                <Switch checked={c.appearance.animations !== false} onChange={(v) => set({ appearance: { animations: v } })} />
              </Field>
              <Field label="Companion" hint="a little animation in a corner of the terminal: it works while something runs, and shows when Claude needs you">
                <Switch checked={c.appearance.pet !== false} onChange={(v) => set({ appearance: { pet: v } })} />
              </Field>
              <div
                class="companions"
                role="radiogroup"
                aria-label="Companion"
                data-off={c.appearance.pet === false ? '' : undefined}
                onKeyDown={(e) => {
                  const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
                  if (!step) return;
                  e.preventDefault();
                  // one step from the card that has the focus (not from the last render: a held key repeats faster than the config comes back)
                  const group = e.currentTarget as HTMLElement;
                  const here = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-id]')?.dataset.id ?? companionOf(c.appearance.companion);
                  const at = Math.max(0, COMPANIONS.findIndex((o) => o.id === here));
                  const next = COMPANIONS[(at + step + COMPANIONS.length) % COMPANIONS.length]!;
                  group.querySelector<HTMLElement>(`[data-id='${next.id}']`)?.focus();
                  set({ appearance: { companion: next.id } });
                }}
              >
                {COMPANIONS.map((o) => {
                  const on = companionOf(c.appearance.companion) === o.id;
                  return (
                    <button
                      key={o.id}
                      data-id={o.id}
                      role="radio"
                      aria-checked={on}
                      tabIndex={on ? 0 : -1}
                      class={`companion-card ${on ? 'on' : ''}`}
                      onClick={() => set({ appearance: { companion: o.id } })}
                    >
                      <span class="comp-prev" data-companion={o.id} aria-hidden="true">
                        <CompanionPreview companion={o.id} />
                      </span>
                      <span class="comp-name">{o.name}</span>
                      <span class="comp-blurb">{o.blurb}</span>
                    </button>
                  );
                })}
              </div>
              <Field label="Theme by folder" hint="one per line, a folder and a theme: ~/code/prod-api=Ember. The window wears that theme while the focused terminal is in the folder (or below it)">
                <textarea class="budget-lines" rows={3} spellcheck={false} placeholder="~/code/prod-api=Ember" defaultValue={(c.appearance.folderThemes ?? []).join('\n')}
                  onBlur={(e) => {
                    const lines = (e.target as HTMLTextAreaElement).value.split('\n').map((l) => l.trim()).filter((l) => l && l.length <= 4200).slice(0, 20);
                    if (lines.join('\n') !== (cfg.value?.appearance.folderThemes ?? []).join('\n')) set({ appearance: { folderThemes: lines } });
                  }} />
              </Field>
              <Field label="Companion size" info="companion" id="ap-pet-size" hint="Makes the companion bigger or smaller in the corner.">
                <select id="ap-pet-size" value={PET_SIZES.find((s) => petScale(c.appearance.petSize) === s.scale)?.id ?? 'normal'} onChange={(e) => set({ appearance: { petSize: (e.target as HTMLSelectElement).value } })}>
                  {PET_SIZES.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Companion corner" id="ap-pet-corner" hint="Which bottom corner of each terminal. It also steps back (fades) when printed text is under it.">
                <select id="ap-pet-corner" value={c.appearance.petCorner === 'left' ? 'left' : 'right'} onChange={(e) => set({ appearance: { petCorner: (e.target as HTMLSelectElement).value } })}>
                  <option value="right">Bottom right</option>
                  <option value="left">Bottom left</option>
                </select>
              </Field>
              <Field label="Seasonal touches" hint="a few drifting dots in the scenes, around Halloween, the winter holidays and Valentine's Day">
                <Switch checked={c.appearance.seasonal !== false} onChange={(v) => set({ appearance: { seasonal: v } })} />
              </Field>
              <Field label="GPU rendering" hint="turn off if text looks wrong (applies the next time you open Jaffer)">
                <Switch checked={c.appearance.renderer !== 'dom'} onChange={(v) => set({ appearance: { renderer: v ? 'webgl' : 'dom' } })} />
              </Field>
              <Field label="Global hotkey" hint="summons Jaffer from anywhere">
                <input type="text" value={c.hotkey} onChange={(e) => set({ hotkey: (e.target as HTMLInputElement).value })} />
              </Field>
              <Field label="Keep my Mac awake while Claude works" hint="While Claude or a long command works, your Mac does not go to sleep on its own (the screen still can). A laptop with its lid closed still sleeps unless it is plugged in with an external display and a keyboard or mouse (macOS’s closed-display mode).">
                <Switch checked={c.session?.stayAwake !== false} onChange={(v) => set({ session: { stayAwake: v } })} />
              </Field>
              <Field label="Open at login" hint="so Jaffer is always one keystroke away">
                <Switch
                  checked={openAtLogin}
                  onChange={(v) => {
                    setOpenAtLogin(v);
                    void window.jaffer.setLoginItem(v).catch(() => setOpenAtLogin(!v));
                  }}
                />
              </Field>
              <h4>Window</h4>
              <Field label="When I close the window" hint="the red button and ⌘W. A hidden window keeps the terminal running: the menu bar icon, the hotkey or the Dock bring it back. Ask needs the menu bar icon">
                <select value={c.window?.closeAction ?? 'menubar'} onChange={(e) => set({ window: { closeAction: (e.target as HTMLSelectElement).value } })}>
                  <option value="menubar">Hide to the menu bar</option>
                  <option value="quit">Quit Jaffer</option>
                  <option value="ask">Ask</option>
                </select>
              </Field>
              <Field label="Show Jaffer in the menu bar" hint="an icon that shows what Claude is doing: click it to show or hide the window, right-click it for a menu (hold ⌥ for more)">
                <Switch checked={c.window?.menuBar !== false} onChange={(v) => set({ window: { menuBar: v } })} />
              </Field>
              <Field label="Only in the menu bar (hide the Dock icon)" hint="needs the menu bar icon; quit from its menu">
                <Switch checked={c.window?.menuBarOnly === true && c.window?.menuBar !== false} disabled={c.window?.menuBar === false} onChange={(v) => set({ window: { menuBarOnly: v } })} />
              </Field>
              <Field label="Drop-down mode" hint="the hotkey brings Jaffer down at the top of the screen under the pointer; it hides when you click elsewhere. Needs the hotkey">
                <Switch checked={c.window?.dropdown === true && !!c.hotkey?.trim()} disabled={!c.hotkey?.trim()} onChange={(v) => set({ window: { dropdown: v } })} />
              </Field>
              <Field label="Menu bar text" hint="beside the icon. The costs are estimates and need “Show what each answer cost” (Claude Code)">
                <select value={c.window?.menuBarTitle ?? 'off'} onChange={(e) => set({ window: { menuBarTitle: (e.target as HTMLSelectElement).value } })}>
                  <option value="off">Nothing</option>
                  <option value="cost">This session’s cost</option>
                  <option value="time">Running turn</option>
                  <option value="today">Today’s cost</option>
                </select>
              </Field>
            </div>
          )}

          {(searching || section === 'terminal') && (
            <div class="set-sec" data-sec="terminal">
              <h4>Terminal</h4>
              <p class="lede">What the terminal adds around your commands. Nothing of a command or its output is kept.</p>
              <Field label="Command blocks" hint="a mark beside every command (green when it worked, red when it failed; hover for its times, click to select its output, right-click to copy or save it), ⌘↑ / ⌘↓ between prompts, and the command pinned on top while you read its output">
                <Switch checked={c.terminal?.blocks !== false} onChange={(v) => set({ terminal: { blocks: v } })} />
              </Field>
              <Field label="Ask before pasting several lines" hint="a paste of two or more lines waits for Paste (↵) or Cancel (esc), so a stray newline does not run anything">
                <Switch checked={c.terminal?.pasteGuard !== false} onChange={(v) => set({ terminal: { pasteGuard: v } })} />
              </Field>
              <Field label="Column ruler" hint="a faint line at that column">
                <select value={String(c.terminal?.ruler ?? 0)} onChange={(e) => set({ terminal: { ruler: Number((e.target as HTMLSelectElement).value) } })}>
                  <option value="0">Off</option>
                  <option value="80">80</option>
                  <option value="100">100</option>
                  <option value="120">120</option>
                </select>
              </Field>
              <Field
                label="Open file links in"
                hint={`⌘-click a file path the terminal printed. Empty: it is shown in Finder. Or an editor link with {path}, {line} and {col}; allowed: ${EDITOR_SCHEMES.join(', ')}.${c.terminal?.editorUrl && !editorUrl(c.terminal.editorUrl, '/') ? ' This one is not allowed, so files are shown in Finder.' : ''}`}
              >
                <input type="text" placeholder="vscode://file/{path}:{line}:{col}" value={c.terminal?.editorUrl ?? ''} onChange={(e) => set({ terminal: { editorUrl: (e.target as HTMLInputElement).value.trim() } })} />
              </Field>
              <Field label="Inline images" hint="pictures programs print in the terminal (sixel, iTerm inline images)">
                <Switch checked={c.terminal?.images !== false} onChange={(v) => set({ terminal: { images: v } })} />
              </Field>
              <Field label="Links to local servers" hint="when a running command prints localhost:5173, a chip in the title bar opens it in your browser">
                <Switch checked={c.terminal?.portLinks !== false} onChange={(v) => set({ terminal: { portLinks: v } })} />
              </Field>
            </div>
          )}

          {(searching || section === 'integrations') && (
            <div class="set-sec" data-sec="integrations">
              <h4>Claude Code</h4>
              <p class="lede">Jaffer follows the Claude Code you run in its terminal, through hooks: the companion and the notification show what Claude is doing. Install and sign-in help is right here too; Claude is optional.</p>
              {!searching && <SignInStep onDone={refresh} />}
              <Field buttons label="Claude Code" hint={claude ? (claude.claudeInstalled ? (claude.hooks ? 'hooks on' : 'hooks off') : 'not found on PATH') : '…'}>
                <span class="row">
                  <button class={claude?.hooks ? 'btn' : 'btn primary'} disabled={busy === 'cc' || !claude?.claudeInstalled} onClick={() => void run('cc', () => call('setup.claude.install', {}), 'Claude Code is connected: Jaffer’s hooks are installed.')}>
                    {claude?.hooks ? 'Reinstall' : 'Connect'}
                  </button>
                  {claude?.hooks && (
                    <button class="btn" disabled={busy === 'ccr'} onClick={() => void run('ccr', () => call('setup.claude.remove', {}), 'Disconnected from Claude Code.')}>
                      Disconnect
                    </button>
                  )}
                </span>
              </Field>
              <Field label="Tell me when Claude finishes" hint="a notification when a turn that took half a minute or more ends while Jaffer is in the background">
                <Switch checked={c.notifications?.claudeFinished !== false} onChange={(v) => set({ notifications: { claudeFinished: v } })} />
              </Field>
              <Field label="Show what each answer cost" hint="Reads token counts from your conversation files to show cost, context and recent usage: an estimate at API prices, not a bill">
                <Switch checked={c.claude?.showCost !== false} onChange={(v) => set({ claude: { showCost: v } })} />
              </Field>
              <Field label="Live cost while Claude works" hint="the figure grows while Claude answers (greyed), read from the token counts every 2 seconds">
                <Switch checked={c.claude?.liveCost !== false} disabled={c.claude?.showCost === false} onChange={(v) => set({ claude: { liveCost: v } })} />
              </Field>
              <Field label="Daily budget (USD, 0 = off)" hint="the figure turns yellow at 80 % of today's estimate and red past it; memory only, it starts again at midnight">
                <input type="number" min={0} max={100_000} step={0.5} value={c.claude?.dailyBudgetUsd ?? 0}
                  /* on change and on blur: whether the browser fires `change` for a value that was set from code differs between Chromium versions */
                  onChange={(e) => commitBudget(e.target as HTMLInputElement)} onBlur={(e) => commitBudget(e.target as HTMLInputElement)}
                />
              </Field>
              <Field label="Daily work-time budget (minutes, 0 = off)" hint="the side panel's “Claude worked … today” turns yellow at 80 % and red past it, with one notice when it is passed; memory only, it starts again at midnight">
                <input type="number" min={0} max={1440} step={15} value={c.claude?.dailyWorkBudgetMin ?? 0}
                  onChange={(e) => commitWorkBudget(e.target as HTMLInputElement)} onBlur={(e) => commitWorkBudget(e.target as HTMLInputElement)}
                />
              </Field>
              <Field label="Project budgets" hint="one per line, a folder and dollars per week: ~/code/api=20. Cost by folder tints a folder at 80 % and past it, from the 30 newest conversations (an estimate)">
                <textarea class="budget-lines" rows={3} spellcheck={false} placeholder="~/code/api=20" defaultValue={(c.claude?.projectBudgets ?? []).join('\n')} 
                  /* every edit is kept 400 ms after the typing stops, so closing Settings with Esc keeps it */
                  onInput={(e) => { const el = e.target as HTMLTextAreaElement; clearTimeout(budgetEdit.current?.t); budgetEdit.current = { el, t: setTimeout(() => commitProjectBudgets(el), 400) }; }}
                  onBlur={(e) => commitProjectBudgets(e.target as HTMLTextAreaElement)} />
              </Field>
              <Field label="Weekly summary" hint="at Jaffer's start, once a week: a notification of last week's time with Claude (and its estimated cost, with the cost shown)">
                <Switch checked={c.notifications?.weeklyDigest !== false} onChange={(v) => set({ notifications: { weeklyDigest: v } })} />
              </Field>
              <Field label="Tool strip" hint="a thin line under the title bar: this turn's tool calls, coloured by kind, red when one failed">
                <Switch checked={c.claude?.toolStrip !== false} onChange={(v) => set({ claude: { toolStrip: v } })} />
              </Field>
              <Field label="Turn summary" hint="when a turn of 10 seconds or more ends: how long it took, what Claude did and the files it edited (click one to show it in Finder)">
                <Switch checked={c.claude?.turnSummary !== false} onChange={(v) => set({ claude: { turnSummary: v } })} />
              </Field>
              <p class="lede">Answering permission prompts from the notification is in Privacy and permissions.</p>
              {!searching && <HookHealth />}
            </div>
          )}

          {(searching || section === 'privacy') && (
            <div class="set-sec" data-sec="privacy">
              <h4>Privacy and permissions</h4>
              <p class="lede">What Jaffer may read, send or do. Each switch takes effect at once.</p>
              <PrivacySwitches c={c} set={set} />
            </div>
          )}

          {!searching && section === 'help' && (
            <>
              <h4>Help</h4>
              <p class="lede">New to Claude Code? A short tour of the window, the words in plain language, and a tip the first time something new comes up.</p>
              <Field buttons label="The tour" hint="about a minute: the terminal, the side panel, the palette, split terminals and your privacy switches">
                <button class="btn primary lr-start" onClick={startTour}>
                  Start the tour
                </button>
              </Field>
              <Field buttons label="The glossary" hint="sessions, tokens, the context window, hooks, MCP servers, skills and more">
                <button class="btn lr-open" onClick={() => openGlossary()}>
                  Open the glossary
                </button>
              </Field>
              <Field label="Show tips" hint="the first time something comes up (compaction, a helper Claude, a permission prompt…), a quiet note asks if you want to know what it is">
                <Switch checked={c.tips?.enabled !== false} onChange={(v) => setTips({ enabled: v })} />
              </Field>
              <Field buttons label="Tips you have seen" hint={`${c.tips?.seen?.length ?? 0} shown so far; each shows once`}>
                <button class="btn lr-again" disabled={!c.tips?.seen?.length} onClick={() => (setTips({ seen: [] }), toast({ kind: 'info', text: 'Tips will show again.' }, 3000))}>
                  Show tips again
                </button>
              </Field>
            </>
          )}
          {!searching && section === 'reset' && <ResetSection />}
          {!searching && section === 'updates' && <UpdatesSection auto={c.updates?.auto !== false} onAuto={(v) => set({ updates: { auto: v } })} />}
        </div>
      </div>
    </Modal>
  );
}

/** Settings → Claude Code → Hook health: when each of the eleven hook events was last heard since the app started (asked now, and every 10 s while this is open). */
function HookHealth(): VNode {
  const [events, setEvents] = useState<Record<string, number | null> | null>(null);
  useEffect(() => {
    let open = true;
    const load = () =>
      void call<{ events: Record<string, number | null> }>('claude.hooks', {})
        .then((r) => open && setEvents(r.events))
        .catch(() => undefined);
    load();
    const t = setInterval(load, 10_000);
    return () => {
      open = false;
      clearInterval(t);
    };
  }, []);
  const now = Date.now();
  const warning = events && hookHealthWarning(events, now, claudeLive.value.some((s) => s.state === 'working' || s.state === 'needs-you'));
  return (
    <div class="hook-health">
      <span class="field-label">
        Hook health
        <small>when each of Claude Code's hook events was last heard (since Jaffer started)</small>
      </span>
      <ul>
        {Object.entries(events ?? {}).map(([name, at]) => (
          <li key={name} data-seen={at === null ? '0' : '1'}>
            <span>{name}</span>
            <span>{at === null ? 'not seen yet' : `last seen ${fmtAgo(at, now)}`}</span>
          </li>
        ))}
      </ul>
      {warning && <p class="hh-warn">{warning}</p>}
    </div>
  );
}

/** Start from scratch. The app asks again in a dialog of its own (and offers to keep a backup) before it touches anything. */
function ResetSection(): VNode {
  const [busy, setBusy] = useState(false);
  const reset = async () => {
    setBusy(true);
    try {
      await window.jaffer.reset();
    } catch (e) {
      toast({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <h4>Reset</h4>
      <p class="lede">Start from scratch, for a clean install. This ends your terminal session and removes Jaffer's settings and hooks from this Mac. Claude Code itself, its login and your own Claude settings are not touched. Unless you choose to delete it, a backup of ~/.jaffer is kept next to it.</p>
      <Field buttons label="Reset Jaffer" hint="asks first; the app restarts as if it were freshly installed">
        <button class="btn danger" disabled={busy} onClick={() => void reset()}>
          Reset…
        </button>
      </Field>
    </>
  );
}

function updateText(s: UpdateState): string {
  switch (s.status) {
    case 'unavailable':
      return 'Updates are off in this build: only the signed release updates itself.';
    case 'checking':
      return 'Checking…';
    case 'downloading':
      return `Downloading ${s.version ?? 'the update'}…`;
    case 'ready':
      return `${s.version} is ready`;
    case 'uptodate':
      return 'Up to date';
    case 'error':
      return `Could not check: ${s.error ?? 'unknown error'}`;
    default:
      return 'Not checked yet';
  }
}

/** Jaffer asks before it updates (a native dialog); this is where to look, switch the background check off, or ask now. */
function UpdatesSection({ auto, onAuto }: { auto: boolean; onAuto: (v: boolean) => void }): VNode {
  const s = updateState.value;
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    try {
      updateState.value = await window.jaffer.updates.check();
    } catch (e) {
      toast({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  const status = s?.status ?? 'idle';
  return (
    <>
      <h4>Updates</h4>
      <p class="lede">Jaffer looks for new signed releases on GitHub and asks before installing one. Updating restarts Jaffer and ends your terminal session, so it is always your call.</p>
      <Field label="Check automatically" hint="shortly after launch, then every few hours">
        <Switch checked={auto} onChange={onAuto} />
      </Field>
      <div class="upd-line" data-upd-status={status}>
        <span>
          Jaffer {s?.current ?? appVersion.value}
          <small>{updateText(s ?? { status: 'idle', current: appVersion.value, auto })}</small>
        </span>
        {status !== 'unavailable' && (
          <button class={status === 'ready' ? 'btn primary' : 'btn'} disabled={busy || status === 'checking' || status === 'downloading'} onClick={() => void check()}>
            {status === 'ready' ? `Install ${s?.version}` : 'Check now'}
          </button>
        )}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ onboarding

/** First thing on a first run: is Claude Code installed and signed in? Nothing is typed into the terminal here. */
function SignInStep({ onDone, onSkip }: { onDone: () => void; onSkip?: () => void }): VNode {
  const [auth, setAuth] = useState<ClaudeAuthState | null>(null);
  const [busy, setBusy] = useState(false);
  const inflight = useRef(false);
  const refresh = () => {
    if (inflight.current) return;
    inflight.current = true;
    void call<ClaudeAuthState>('setup.claude.auth', {})
      .then(setAuth)
      .catch(() => undefined)
      .finally(() => (inflight.current = false));
  };
  const running = auth?.loginRunning ?? false;
  const signedIn = auth?.loggedIn ?? false;
  useEffect(() => {
    refresh();
    if (signedIn) return; // signed in: nothing to wait for (each check starts `claude auth status`)
    const t = setInterval(refresh, running ? 1000 : 2500);
    return () => clearInterval(t);
  }, [running, signedIn]);
  useEffect(() => {
    if (!auth?.loggedIn) return;
    const t = setTimeout(onDone, 700); // long enough to see the tick
    return () => clearTimeout(t);
  }, [auth?.loggedIn]);
  const signIn = async (restart = false) => {
    setBusy(true);
    try {
      await call('setup.claude.login', { restart });
      refresh();
    } catch (e) {
      toast({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  const installState = !auth ? 'wait' : auth.installed ? 'ok' : 'bad';
  const signedState = !auth ? 'wait' : auth.loggedIn ? 'ok' : auth.loginRunning ? 'wait' : auth.installed ? 'bad' : 'idle';
  return (
    <div class="ob-signin">
      <ul class="ob-checks" aria-live="polite">
        <li data-state={installState}>
          <span class="ob-mark" />
          Claude Code is installed
        </li>
        <li data-state={signedState}>
          <span class="ob-mark" />
          Signed in to Claude
        </li>
      </ul>
      {auth && !auth.installed && (
        <div class="ob-install">
          <p>
            Claude Code is not installed yet. Run this in any terminal (Terminal.app works), then come back: Jaffer notices by itself.
          </p>
          <InstallCommand />
          <div class="ob-actions">
            <button class="btn primary big" onClick={refresh}>
              Check again
            </button>
          </div>
        </div>
      )}
      {auth && auth.installed && !auth.loggedIn && (
        <div class="ob-actions">
          <button class="btn primary big" disabled={busy || auth.loginRunning} onClick={() => void signIn()}>
            {auth.loginRunning ? 'Waiting for your browser…' : 'Sign in with Claude'}
          </button>
          {auth.loginRunning && (
            <button class="btn ghost" onClick={() => void signIn(true)}>
              Try again
            </button>
          )}
        </div>
      )}
      {auth?.loginError && <p class="ob-error">{auth.loginError}</p>}
      {!auth?.loggedIn && onSkip && (
        <div class="ob-actions">
          <button class="btn ghost" onClick={onSkip}>
            Use Jaffer as a plain terminal for now
          </button>
        </div>
      )}
      <p class="faint ob-note">
        Sign-in opens your browser. Claude Code needs a Claude Pro, Max, Team or Enterprise plan. Nothing is typed into your terminal during setup.
      </p>
    </div>
  );
}

/** The person said yes to starting Claude Code: wait for the terminal to be there and its prompt to draw, then type `claude` for them. */
async function startClaudeWhenReady(): Promise<void> {
  for (let i = 0; i < 50 && !terminals.get(activePane.value); i++) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 400));
  await runClaude();
}

/** First run is done: one offer of the tour, unless it was taken or skipped before. */
function offerTour(): void {
  if (cfg.value?.tour?.done === true) return;
  const id = toast({ kind: 'info', text: 'Take a 1-minute tour?', actions: [{ label: 'Start', run: () => (dismissToast(id), startTour()) }] });
}

export function Onboarding(): VNode {
  const [stage, setStage] = useState<'signin' | 'choices' | 'privacy'>('signin');
  const [plain, setPlain] = useState(false); // chose a terminal without Claude: no Claude choices, nothing installed, nothing typed
  const [claude, setClaude] = useState(true);
  const [start, setStart] = useState(true);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      if (plain) {
        // Nothing about Claude is on until the person adds it (Settings → Claude Code offers it): not the hooks
        await patchConfig({ onboarded: true, claude: { skipped: true }, updates: { seenVersion: appVersion.value } });
        overlay.value = null;
        offerTour();
        return;
      }
      await patchConfig({ onboarded: true, updates: { seenVersion: appVersion.value } }); // (a first start has no news)
      if (claude) await call('setup.claude.install', {}).catch((e) => toast({ kind: 'error', text: e.message })); // the hooks, so the companion and the notification can follow Claude
      overlay.value = null;
      if (start) void startClaudeWhenReady(); // after the hooks are in, so this very session is seen
      offerTour();
    } catch (e) {
      toast({ kind: 'error', text: `Could not save your choices: ${e instanceof Error ? e.message : String(e)}` });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal onClose={() => undefined} xwide center>
      <div class="onboard" data-step={stage}>
        <div class="hero">
          <div class="logo-mark" aria-hidden="true">
            <span>❯</span>
            <i />
          </div>
          <h2>Welcome to Jaffer</h2>
          {stage === 'signin' ? (
            <p>
              A calm terminal with a companion that shows what <b>Claude Code</b> is doing. Sign in to Claude to connect it, or start with a plain terminal.
            </p>
          ) : stage === 'choices' ? (
            <p>
              A calm terminal, with a companion for <b>Claude Code</b>.
            </p>
          ) : (
            <p>Jaffer only reads or does what you allow. Check the switches; you can change them any time in Settings.</p>
          )}
        </div>
        {stage === 'signin' ? (
          <SignInStep onDone={() => setStage('choices')} onSkip={() => (setPlain(true), setStage('choices'))} />
        ) : stage === 'privacy' ? (
          <>
            <PrivacySwitches c={cfg.value!} set={(p) => void patchConfig(p).catch((e) => toast({ kind: 'error', text: e instanceof Error ? e.message : String(e) }))} />
            <div class="onboard-foot">
              <button class="btn primary big" onClick={() => void go()} disabled={busy}>
                {busy ? 'Setting up…' : 'Looks good'}
              </button>
              <span class="faint">Everything here can be changed later in Settings → Privacy and permissions.</span>
            </div>
          </>
        ) : (
          <>
            <div class="features">
              <div class="feature">
                <div class="f-ico">
                  <IconTerminal size={15} />
                </div>
                <b>One calm terminal</b>
                One shell, a thin title bar and the companion. Closing the window hides it to the menu bar (you can change that in Settings); quitting Jaffer ends the shell and anything running in it.
              </div>
              <div class="feature">
                <div class="f-ico">
                  <IconBolt size={15} />
                </div>
                <b>Claude Code, supercharged</b>
                Run <code>claude</code> right here. A little companion shows when it works and when it needs you, and Jaffer tells you when it has finished.
              </div>
            </div>
            <div class="choices">
              {!plain && (
              <>
              <label>
                <Switch checked={claude} onChange={setClaude} />
                <span class="t">
                  <b>Let Jaffer follow Claude Code</b>
                  <small>Adds hooks to Claude Code. They tell Jaffer what it does in this terminal (your prompts, its tool calls and replies) so the companion can react and you get a notification when Claude needs you; they only listen to a Claude Code running in Jaffer's own terminal. More options are in Settings → Claude Code.</small>
                </span>
              </label>
              <label>
                <Switch checked={start} onChange={setStart} />
                <span class="t">
                  <b>Start Claude Code in the terminal now</b>
                  <small>Types claude for you. Claude Code then asks its own questions (trust this folder, allow a tool) right there in the terminal; Jaffer never answers them for you.</small>
                </span>
              </label>
              </>
              )}
              {plain && <p class="faint ob-note">Claude Code is optional. Whenever you want it, add it in Settings → Claude Code.</p>}
            </div>
            <div class="onboard-foot">
              <button class="btn primary big" onClick={() => setStage('privacy')}>
                Get started
              </button>
              <span class="faint">Everything here can be changed later in Settings.</span>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

