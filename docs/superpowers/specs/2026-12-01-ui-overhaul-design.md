# UI overhaul: one card per agent

Date: 2026-12-01. Status: draft, waiting for approval. Mockup the person approved: `.superpowers/brainstorm/33120-1796128279/content/mix-v1.html` (not committed).

## Intent

With several terminals the window does not answer "who needs me, and what is each one doing?". Seen in the 1.7.0 screenshots: the *Now* card is a long list of equal lines for the focused terminal only; the cost shows in three places; bars that look alike mean different things; terminals in the same folder carry the same name; past conversations and their filters take much of the panel. The person also wants Jaffer to grow toward one front door for working with their agents (an "Iron Man" assistant, later); this overhaul is the surface for that, and builds none of it.

## Goals

- One glance says which terminal needs the person.
- Every terminal's agent is visible in the panel, not only the focused one.
- Terminals are told apart without opening them.
- An optional HUD look. The calm look stays the default.

## Non-goals and anti-goals

- No voice, chat box, memory, new agent or background `claude`.
- No tabs, fifth terminal, draggable divider, second panel or saved layout.
- No new daemon method, no new transcript reader, no new config key.
- A failure: any change that makes *Allow* easier to hit by accident, types something new into a shell, or loses a function the window has today.

## Approaches

1. **Rework the existing components (chosen).** Merge `NowCard` and `Terminals` into one list, move `Conversations` into an overlay, restyle. Keeps state, safety code and most tests. The window changes in steps.
2. **A second UI behind a switch.** Safer to try, but two windows to maintain and test.
3. **Restyle only (a theme).** Cheap, but does not answer "who needs me".

Of the three directions shown (A calm polish, B agent cards, C HUD) the person chose a mix: B's structure, A's hierarchy, C's status light and an optional HUD look.

## Design

### 1. Agent cards (replace *Now* and *Terminals*)

- Panel order: edge handle, **the request slot** (section 2), What's New, Explain, **Agents**, a footer, *Setup* (the collapsed section it is today).
- One card per terminal, in the grid's order, each marked ⌘1 to ⌘4. Cards never reorder by themselves (builder check; the mockup's "needs you on top" is the request slot).
- Expanded: the focused terminal's card and every card whose terminal needs the person. A waiting request counts as needs you, as in the *Now* card today.
- A collapsed card has two lines: state dot, name and task title; then today's row line (cost and context, else the running command, else `idle`).
- An expanded card shows, in this order: state, tool and the turn's time; the turn bar (against a typical turn); the context ring; the answer's cost; edited files; *Details* (counts, helper agents, summary). Idle after a turn: summary, *Explain the last answer*, *Copy turn card*, *Ask Claude to explain*, under the same conditions as today.
- A terminal without Claude shows the running command (through `safeCommand`) or `idle`.
- Each card keeps today's row controls: rename, drag and ⌥↑ / ⌥↓, *Split here*, *Zoom*, *Close*. The header keeps *New terminal* and *Close idle…*.
- Cost and context only with `claude.showCost`, as today.

### 2. The request slot

(Call from the builder check: one fixed place keeps *Allow* from moving under the pointer.)

- The first thing in the panel, above everything that can appear or grow. Empty, it takes no room.
- It shows one waiting request at a time, the oldest, as today, with the asking terminal's name and ⌘ number, and "1 of 3" when more wait. A request whose terminal is unknown shows here without a name, so none is left out.
- It does not scroll away: the cards below scroll under it.
- `ApprovalAsk` keeps its buttons (*Deny*, *Allow*, *Answer in terminal*) and its rules: trusted click, `detail === 1`, armed after 750 ms, *Allow* only when the request is shown whole. It is keyed by the request's id, so the next request arms afresh.
- The asking terminal's card says `needs you` and does not repeat the buttons.

### 3. Footer and past conversations

- Footer: the worked-today line with the daily work-time level; *More details* (last 5 hours, turn bars, today's list, all of them across sessions); a *Past conversations* button.
- ⇧⌘O, the button and the menu bar's *All Past Conversations…* open an overlay (new kind `history`) holding today's `Conversations` component with every function it has now, search focused. Esc closes it. Resuming a conversation closes it.
- The list is still read when the panel opens and after a turn, so budget warnings and card titles work with the overlay closed.

### 4. Title bar

- With two or more terminals, a round status light with one line ("api needs you · 1 working · 2 idle") sits left of the folder pill. A click focuses the first terminal that needs the person, else does nothing. It types and answers nothing.
- The folder pill and everything in it stay, its filling ring included.
- The figure at the right: with the panel open, today's estimate (with the budget when set), its hover as today; with the panel closed, exactly what it shows today.

### 5. Terminal headers

- With two or more terminals the floating chip becomes a header row: state dot, name, git branch, task title, ⌘ number, ✕. The ssh and production markers stay on it. The close question and the resume question open under it as today.
- With one terminal nothing changes.
- The task title is the person's own name for the conversation, else the title `claude.history` already returns for that session id. No title yet: nothing is shown. Cards show the same title. The window reads `claude.history` as today and, when the panel is open or it has two or more terminals, also when a turn starts or ends. The title stays in memory.

### 6. Looks

- Calm (default): today's themes, with one meter shape per meaning: turn is a bar, context is a ring, budget is text with a level colour.
- HUD: one more theme, `Jaffer HUD`, with thin glowing lines and square corners. Picked in *Settings → Appearance* like any theme. No motion with Animations off or *Reduce motion*.
- Companions stay as they are.

### 7. Settings polish

*Reinstall* is a quiet button while the hooks are on; the two status boxes line up with the rows; the sidebar label *Privacy and permissions* fits on one line.

## Rules this changes

Update `CLAUDE.md`, `docs/RULES.md` and `SECURITY.md` where they say: the panel's sections; no modal list of past conversations; *Allow* only in the *Now* card; no terminal control in the title bar; when `claude.history` is read. Also the README, the screenshots, the tour and glossary text that point at the *Now* card, and the UI tests that pin the layout.

## Build order and checks

One release, 1.8.0, in four steps, each ending with typecheck, lint, unit, UI and Electron tests green: (1) agent cards and permissions, (2) history overlay, (3) title status and terminal headers, (4) HUD theme and settings polish. New tests at least for: the slot with several requests and with an unknown terminal, arming of the next request, card order against ⌘ numbers, the title for a session. Releasing needs the person's word.

## Left to the builder

Component and file names, spacing, exact colours of the HUD theme, wording of tooltips.
