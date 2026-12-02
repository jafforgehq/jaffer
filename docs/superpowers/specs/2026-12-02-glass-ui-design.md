# Glass UI (1.9.0): design

## Intent

The person wants Jaffer to look like the best modern terminal: Jarvis-like, not childish. They looked at three bigger directions
(Mission Control wall, Arc HUD, Glass command bar), then at pet ideas, then at four abstract agent marks. Their decisions:

- **Go with the glass command bar (C)**, and "overhaul other items" so the whole window looks modern.
- **No cute pets.** "Remove mole, use A": the mole companion is deleted; the **Core** (rings and a glowing centre, mockup A) is the
  default companion and the mark of every agent.
- **Ship all of it as one huge update** (1.9.0), not in two parts.

## Goals

1. A glass command bar: the palette (⌘P) restyled, with *Needs you* and *Agents* sections so it also jumps; a search pill in the title bar opens it.
2. Core as the mark: every agent card shows a Core whose colour is its state (working cyan and spinning, needs you amber, idle grey, just finished green) and whose arc is the context when it is known. The default companion in the terminal corner is the Core scene.
3. A modern window: calm title-bar pills, soft glow on the focused terminal, rounded panes, round gauges (context, last 5 hours, today) in the panel, glass toasts, thin scrollbars, one motion curve, a bundled monospace font (JetBrains Mono) first in the default font list, three new themes (Aurora, Glass, Ember), a calmer welcome and a search in Settings.
4. The four known small issues from 1.8.0 are fixed.

## Non-goals and anti-goals

- No Mission Control wall, no Arc HUD rails or corner brackets (deferred, say so in the notes).
- No animal companions as default. `cat` and `garden` stay as options (the person said only the mole goes).
- No chat or prompt box, no new IPC channel, no daemon method, no new transcript read. Nothing new is typed into a shell.
- A theme or look must never make text hard to read: every theme passes the existing contrast and opacity tests.
- Nothing the window can do today is lost (except the mole, by decision).

## Approaches considered

- **A Mission Control** (full-window wall of agents): big new overlay and new data views. Not chosen now.
- **B Arc HUD** (core in the title bar, rails, brackets): mostly decoration, conflicts with "calm terminal". Not chosen; the HUD theme stays.
- **C Glass command bar**: smallest change, reuses the palette, history and agent list. **Chosen**, with the Core mark and the window polish.

## Constraints

- Rules in `CLAUDE.md` / `docs/RULES.md` that change: the title bar gets a search pill (a pill that opens the palette, not a terminal control); the companion list loses the mole; the palette gains *Needs you* and *Agents*. Say so in the rules.
- Config: no new key. A saved `appearance.companion: "mole"` falls back to the default (`companionOf` already does this), now the Core.
- Motion off with Animations off or *Reduce motion*; `Blur behind the window` (already a setting) stays the way to turn glass off.
- Colours are the layered tokens from `themes.ts`; no literals in new CSS except inside a theme.
- CSS is global: check a new class is not already a standalone selector.

## Left to the builder

Exact CSS values, easing, the Core's drawing, and which text-heavy parts of Settings the search filters. Rulings go in the ledger.
