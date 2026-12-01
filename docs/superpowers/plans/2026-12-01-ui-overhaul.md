# UI overhaul (1.8.0) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One card per agent in the side panel, a fixed permission-request slot, past conversations in an overlay, a status light and terminal headers, and a HUD theme.

**Architecture:** Rework the existing Preact components in place; the pure decisions go into one new module, `src/renderer/agents.ts`, with unit tests. No daemon, main-process or config change. Existing class names (`tm-*`, `now-*`, `sp-convos`, `conv-*`, `pn-*`) move with their elements, so the UI tests keep most of their selectors.

**Tech Stack:** Preact, @preact/signals, xterm.js, Vitest, playwright-core (Chrome).

**Spec:** `docs/superpowers/specs/2026-12-01-ui-overhaul-design.md`

## Global Constraints

- No new daemon method, transcript reader, config key or IPC channel. Nothing new is typed into a shell.
- `ApprovalAsk` (`components/Chrome.tsx`) keeps its rules: trusted click, `detail === 1`, `ARM_MS` = 750, *Allow* only when `allowable`.
- Cost and context only with `claude.showCost`. Commands only through `safeCommand()`.
- No tabs, fifth terminal, draggable divider, second panel, saved layout. Motion off with Animations off or *Reduce motion*.
- CSS is global: before adding a class, check it is not already a standalone selector.
- No function the window has today may be lost.
- Work on branch `feat/ui-agents`. No commit, push or release without the person's word.
- **Green** means: `npm run typecheck && npm run lint && npm run build && npm test`, then `JAFFER_CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" TMPDIR=/tmp/ npx vitest run --config vitest.e2e.config.ts`, then `npm run test:electron`, all with no failure (a timing test that fails under load passes alone). Never run the app against the real `~/.jaffer`.

## Review Focus

- A second permission request replaces the first: its *Allow* must be unarmed for 750 ms (Task 2).
- A request from a session in no known terminal must still show in the slot (Task 1).
- Esc inside a rename field, tag menu or Remove menu in the history overlay closes only that, and closing the overlay gives the keyboard back to the terminal (Task 3).
- Panel closed with four terminals: titles load once per turn start or end, never on a timer (Task 4).
- Panel at 220 px and window at 640 px with four terminals: slot buttons, header ✕ and ⌘ number stay visible; names and titles truncate (Tasks 2 and 4).

---

### Task 1: Agent decisions (pure)

**Files:** Create `src/renderer/agents.ts`, `test/agents.test.ts`.

**Interfaces — Produces:**

```ts
export interface AgentRow { pane: string; n: number; focused: boolean; state: 'none' | 'idle' | 'working' | 'needs-you'; expanded: boolean }
export function agentRows(panes: string[], active: string, claudeOf: (pane: string) => ClaudeSession | null, waiting: ApprovalView[]): AgentRow[];
export interface Slot { a: ApprovalView; pane: string | null; at: number; total: number } // at: 1-based position shown, always 1
export function slotRequest(waiting: ApprovalView[], live: ClaudeSession[], panes: string[]): Slot | null;
export function statusLine(rows: AgentRow[], name: (pane: string) => string): { text: string; level: 'ok' | 'warn' | 'idle'; target: string | null };
```

- [ ] Write failing tests with these assertions:
  - rows keep the order of `panes`, `n` is 1-based, a waiting request makes its row `needs-you` even when the session says `working`;
  - `expanded` is true exactly for the focused row and `needs-you` rows;
  - `slotRequest` returns `waiting[0]` with `total === waiting.length`; `pane` is null when no live session of `a.sessionId` names a pane in `panes`; null for an empty list;
  - `statusLine`: `"api needs you · 1 working · 2 idle"` with `level 'warn'` and `target` the first needy row; two needy: `"2 need you · 1 working"`, same target rule; none needy: `"1 working · 3 idle"`, `level 'ok'`, `target null`; all idle or none: `level 'idle'`. Zero counts are left out; `none` counts as idle.
- [ ] Run `npx vitest run test/agents.test.ts`: FAIL (module missing).
- [ ] Implement the three functions. A pane's session comes from `claudeOf`; a request belongs to a pane through its `sessionId`.
- [ ] Run again: PASS.

### Task 2: Request slot, agent cards, panel footer

**Files:** Create `src/renderer/components/Agents.tsx`. Modify `components/SidePanel.tsx`, `components/Terminals.tsx` (rows become cards), `styles.css`, `test/e2e/ui.test.ts`.

**Interfaces — Consumes:** Task 1. **Produces:** `RequestSlot()`, `AgentBody({ pane }: { pane: string })`, `PanelFoot()`.

- [ ] UI tests first, in `test/e2e/ui.test.ts`:
  - `.side-panel` children in order: handle, `.ap-slot` (only while a request waits), cards (What's New, Explain), `.tm-card`, `.sp-foot`, conversations, Setup;
  - with two waiting requests the slot holds one `.ap-ask` and the text `1 of 2`; after Deny the next `.ap-allow` has `aria-disabled="true"` and is enabled 750 ms later; a trusted click before that answers nothing;
  - no `.tm-row .ap-ask` exists; the asking row has `data-state="needs-you"`;
  - rows keep grid order while one needs you; a collapsed row shows name and second line; the focused and needy rows contain `.now-card`;
  - at panel width 220 the slot's buttons are inside the panel's box.
- [ ] Run: the new tests FAIL.
- [ ] `RequestSlot`: first child after the handle, `position: sticky; top: 0`; shows `name · ⌘n` when `pane` is known and `1 of N` when `total > 1`; renders `<ApprovalAsk key={a.id} a={a} place="card" />`.
- [ ] Turn `NowCard`'s body into `AgentBody`, fed by `claudeFor(pane)`, without the approval, today, worked, last-5-hours, bars and timeline parts; render it inside an expanded `.tm-row`, keeping the class `.now-card` and `data-tour="now"` on the focused one. Rename, drag, ⌥↑/⌥↓, split, zoom, close, *New terminal*, *Close idle…* stay as they are; each row shows `⌘n`.
- [ ] `PanelFoot` (`.sp-foot`): today line, worked line, *More details* (last 5 h, bars, timeline). The section heading reads *Agents*.
- [ ] Context becomes a ring: `.now-ctx-bar` keeps `role="meter"`, drawn with `conic-gradient` from a `--p` custom property.
- [ ] Update the old tests that expected the previous structure. Then **Green**.

### Task 3: Past conversations in an overlay

**Files:** Modify `shared` overlay type (where `Overlay` is declared), `state.ts`, `app.tsx`, `resume.ts`, `components/SidePanel.tsx`, `components/Overlays.tsx`, `components/Conversations.tsx`, `styles.css`, `src/shared/tour.ts`, `test/e2e/ui.test.ts`.

**Interfaces — Produces:** overlay kind `'history'`; `showConversations()` opens it (unchanged signature); `wantsHistory(): boolean` in `state.ts` (panel open, overlay `history`, or two or more terminals).

- [ ] UI tests first: ⇧⌘O, the footer's *Past conversations* button and the menu action `history` open `.overlay .sp-convos` with the search focused; `.side-panel .sp-convos` does not exist; Esc closes it and the focused terminal has the keyboard; Esc in a rename field, the tag menu and the Remove menu closes only that; a click on a row closes the overlay and then types or copies as today; budget toasts still fire with the overlay never opened.
- [ ] Add a helper `openHistory()` in the UI test and use it where tests read conversation rows in the panel. Run: FAIL.
- [ ] Render `<Conversations/>` in the existing `Modal` for kind `history`. `resumeConversation` sets `overlay.value = null` when it is `history`, before its idle check.
- [ ] Move the reads (`loadHistory`, `claude.usage5h`) out of `Conversations`' mount into one effect in `state.ts`: run when `wantsHistory()` turns true and on each `turnsEnded` change while it is true. `Conversations` keeps its refresh button.
- [ ] Update the tour steps that point at the panel's list. Then **Green**.

### Task 4: Status light, today's figure, terminal headers, titles

**Files:** Modify `components/Chrome.tsx`, `components/PaneTree.tsx`, `components/SidePanel.tsx`, `components/Terminals.tsx`, `state.ts`, `styles.css`, `test/agents.test.ts`, `test/e2e/ui.test.ts`.

**Interfaces — Produces:** in `agents.ts`, `taskTitle(sessionId: string | undefined, items: Conversation[] | null, names: Map<string,string>): string` (own name, else `title`, else `''`).

- [ ] Unit test `taskTitle` for the three cases and an undefined session; run: FAIL; implement; PASS.
- [ ] UI tests first: with one terminal no `.tb-status` and the chip as today; with two, `.tb-status` shows the `statusLine` text, a click focuses the needy terminal and `pty.write` count does not change; each `.pn-chip[data-head]` has dot, name, branch, title, `⌘n`, ✕, keeps the ssh/prod marker, and the terminal's text starts below it; the cards show the title; with the panel closed and two terminals one `claude.history` call follows a turn start and one a turn end, none in 20 s of idleness; panel open: `.tb-right` shows today's estimate and `.sp-foot` has no today line; panel closed: the figure is today's per-answer one; at 640×420 with four terminals every header ✕ is visible.
- [ ] Run: FAIL. Implement. `.tb-status` sits left of `.session-pill`; `data-level` colours its dot. The history effect of Task 3 also runs when a session's `turns` increases. Branch comes from `paneInfo.value[id].branch`.
- [ ] Then **Green**.

### Task 5: HUD theme and settings polish

**Files:** Modify `themes.ts`, `styles.css`, `components/Overlays.tsx`, `test/themes.test.ts`, `test/e2e/ui.test.ts`, `README.md`.

- [ ] Tests first: `THEMES` has `{ id: 'jaffer-hud', name: 'Jaffer HUD', dark: true, accent: '#5ee6ff' }` with `background: '#070d14'`; the existing contrast and opacity loops pass for it; picking it sets `data-theme-id="jaffer-hud"` on the root, and with Animations off no element under it animates; with hooks on, *Reinstall* has no primary class. Run: FAIL.
- [ ] Add the theme and CSS scoped to `:root[data-theme-id="jaffer-hud"]` (thin lines `#1d4a63`, corner radius 4px, glow `rgba(94,230,255,.28)`).
- [ ] Settings: *Reinstall* primary only while hooks are off; the two status boxes take the rows' width; the nav label stays on one line. "Eleven themes" becomes "Twelve themes" in the README.
- [ ] Then **Green**.

### Task 6: Rules, documents, version

**Files:** `CLAUDE.md`, `docs/RULES.md`, `SECURITY.md`, `README.md`, `docs/ARCHITECTURE.md`, `src/shared/glossary.ts`, `src/shared/tips.ts`, `docs/screenshots/*`, `docs/releases/v1.8.0.md`, `package.json`.

- [ ] Rewrite what the spec's *Rules this changes* lists; replace "Now card" wording in glossary, tips and tour with the cards; say *Allow* lives only in the request slot.
- [ ] `npm version 1.8.0 --no-git-tag-version`; write the release notes (first line `## What is new in 1.8.0`, the standard last line); `npm run gen:notes`.
- [ ] Regenerate screenshots (`npm run screenshots` needs a short `TMPDIR`; on macOS follow `CLAUDE.md` *Verify*) and look at each one.
- [ ] **Green**. Then one fresh reviewer reads the whole branch diff; fix what it confirms. Stop and report; the release waits for the person.
