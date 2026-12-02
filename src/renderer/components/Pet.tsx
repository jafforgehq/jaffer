import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { cfg, claudeFor, paneActivityAt, paneBellAt, paneCompanion, paneFailedAt, paneFixedAt, paneInfo } from '../state';
import { processBadge } from '../../shared/process-badge';
import { isDozing, isDrowsy, petMood, petTool, type PetMood } from '../../shared/pet-mood';
import { contextShare, isNight, petFx, WINCE_MS, type PetFx } from '../../shared/pet-fx';
import { crewMoods, crewSize } from '../../shared/pet-crew';
import { effortLevel, longestRunning, type Effort } from '../../shared/pet-effort';
import { COMPANIONS, companionOf, petScale, type Companion } from '../../shared/companions';
import { Scene } from './Scenes';
import { terminals } from './TerminalView';

/** What a scene says for itself. */
const SCENE_SAYS: Record<PetMood, string> = {
  sleep: 'Nothing is running',
  rest: 'Claude Code is open',
  dig: 'Something is running',
  alert: 'Claude needs you!',
  cheer: 'Done!',
};

/** Whether a line of the terminal's screen reaches under the companion's corner (a printed line longer than the column where the companion starts, in the rows it covers). */
function textUnder(pane: string, el: HTMLElement): boolean {
  const term = terminals.get(pane)?.term;
  const screen = term?.element?.querySelector<HTMLElement>('.xterm-screen');
  if (!term || !screen || term.cols < 1 || term.rows < 1) return false;
  const s = screen.getBoundingClientRect();
  const p = el.getBoundingClientRect();
  if (s.width < 1 || s.height < 1) return false;
  const cellW = s.width / term.cols;
  const cellH = s.height / term.rows;
  const col0 = Math.floor((p.left - s.left) / cellW);
  const row0 = Math.max(0, Math.floor((p.top - s.top) / cellH));
  const row1 = Math.min(term.rows, Math.ceil((p.bottom - s.top) / cellH));
  const buf = term.buffer.active;
  for (let r = row0; r < row1; r++) {
    const line = buf.getLine(buf.viewportY + r);
    if (line && line.translateToString(true).length > col0) return true;
  }
  return false;
}

/** What the extra pose says, for the screen reader and the hover title. */
const FX_SAYS: Record<PetFx, string> = {
  think: 'Claude is thinking',
  wince: 'A command failed',
  compact: 'Claude is compacting its context',
  impatient: 'Claude has been waiting for you a while',
};

/** How long the "Fixed it!" burst and the bell's flinch last. */
const BURST_MS = 1400;
const FLINCH_MS = 400;
/** "Fixed it!": a ring of sparks flying out of the companion for a moment (CSS only; Settings → Animations and Reduce motion keep it away). */
const SPARKS = Array.from({ length: 8 }, (_, i) => ({ a: i * 45 + 12, d: 46 + (i % 3) * 8, dl: (i % 4) * 0.05 }));
function Burst(): VNode {
  return (
    <div class="pet-burst" aria-hidden="true">
      {SPARKS.map((p, i) => (
        <i key={i} class="pet-spark" style={{ '--a': `${p.a}deg`, '--d': `${p.d}px`, animationDelay: `${p.dl}s` } as never} />
      ))}
    </div>
  );
}

/** A live specimen of one companion for Settings, shown hard at work with two agents so the choice is made on what it does. */
export function CompanionPreview({ companion }: { companion: Companion }): VNode {
  const name = COMPANIONS.find((c) => c.id === companion)?.name ?? 'Core';
  return (
    <Scene
      variant={companion}
      mood="dig"
      effort={1}
      agents={[
        { mood: 'dig', effort: 0 },
        { mood: 'dig', effort: 1 },
      ]}
      label={`${name} preview`}
    />
  );
}

/**
 * The companion in a corner of the terminal: a scene (the Core by default) with a satellite for every background agent Claude has running. Pure
 * decoration: every pose is a CSS state, the motion stops with Settings → Animations.
 */
export function Pet({ pane }: { pane: string }): VNode | null {
  const session = claudeFor(pane);
  const live = session?.state;
  const runningAgents = session && Array.isArray(session.subagents) ? session.subagents.filter((a) => a.status === 'running').sort((a, b) => a.startedAt - b.startedAt) : [];
  const running = runningAgents.length;
  const paneBusy = paneInfo.value[pane];
  const busy = paneBusy?.busy ?? null;

  // the longer something works, the harder its companion works: re-check every few seconds while anything is running
  const [, tick] = useState(0);
  const active = live === 'working' || live === 'needs-you' || running > 0 || !!busy;
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => tick((n) => n + 1), 5000);
    return () => clearInterval(t);
  }, [active]);

  const [cheering, setCheering] = useState(false);
  const prev = useRef(live);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    if (prev.current === 'working' && live === 'idle') {
      setCheering(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCheering(false), 2400);
    } else if (live === 'working') {
      clearTimeout(timer.current);
      setCheering(false);
    }
    prev.current = live;
  }, [live]);
  useEffect(() => () => clearTimeout(timer.current), []);

  // helpers arrive at once and leave after a moment of cheering
  const target = crewSize(running);
  const [shown, setShown] = useState(target);
  const leave = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    clearTimeout(leave.current);
    if (target >= shown) setShown(target);
    else leave.current = setTimeout(() => setShown(target), 1300);
  }, [target]);
  useEffect(() => () => clearTimeout(leave.current), []);

  // a command that worked after three failures: a burst of sparks for a moment
  const fixed = paneFixedAt.value[pane];
  const [burst, setBurst] = useState(0);
  useEffect(() => {
    if (!fixed || Date.now() - fixed > BURST_MS) return;
    setBurst(fixed);
    const t = setTimeout(() => setBurst(0), BURST_MS);
    return () => clearTimeout(t);
  }, [fixed]);

  // a failed command: a wince for a moment
  const failed = paneFailedAt.value[pane];
  const [wince, setWince] = useState(false);
  useEffect(() => {
    if (!failed || Date.now() - failed > WINCE_MS) return;
    setWince(true);
    const t = setTimeout(() => setWince(false), WINCE_MS);
    return () => clearTimeout(t);
  }, [failed]);

  // a bell: a flinch
  const bell = paneBellAt.value[pane];
  const [flinch, setFlinch] = useState(false);
  useEffect(() => {
    if (!bell || Date.now() - bell > FLINCH_MS) return;
    setFlinch(true);
    const t = setTimeout(() => setFlinch(false), FLINCH_MS);
    return () => clearTimeout(t);
  }, [bell]);

  // ten quiet minutes: doze. Any activity (the signal changes) wakes it at once; the clock is looked at twice a minute
  const mountedAt = useRef(Date.now());
  const lastActivity = paneActivityAt.value[pane] ?? mountedAt.current; // (no news yet: quiet since this companion appeared)
  const [, slowTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => slowTick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  // Companion size: a factor, kept to half of the terminal's width and height when it would grow the corner past that (never below normal)
  const corner = useRef<HTMLDivElement>(null);
  const want = petScale(String(cfg.value?.appearance.petSize));
  const shownOn = cfg.value?.appearance.pet !== false;
  const kind = companionOf(paneCompanion.value[pane] ?? cfg.value?.appearance.companion);
  useEffect(() => {
    const el = corner.current;
    const area = el?.parentElement;
    if (!el || !area) return;
    const fit = () => {
      const cap = Math.min((0.5 * area.clientWidth) / (el.offsetWidth || 1), (0.5 * area.clientHeight) / (el.offsetHeight || 1)); // offset sizes are the unscaled layout size
      // (1.9.0) a pane narrower or shorter than the scene (four terminals in a small window) shrinks it, to half at most
      const room = Math.min((area.clientWidth - 24) / (el.offsetWidth || 1), (area.clientHeight - 24) / (el.offsetHeight || 1)); // (24: the corner's own margin and a little air)
      const base = want > 1 ? Math.max(1, Math.min(want, cap)) : want;
      el.style.setProperty('--pet-scale', String(Math.max(0.5, Math.min(base, room))));
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(area);
    ro.observe(el);
    return () => ro.disconnect();
  }, [want, shownOn, kind]);

  // (1.7.0) text printed under the companion: it fades (checked every 0.8 s, only while it shows)
  const [cover, setCover] = useState(false);
  useEffect(() => {
    const el = corner.current;
    if (!el || !shownOn) return setCover(false);
    const t = setInterval(() => setCover(textUnder(pane, el)), 800);
    return () => clearInterval(t);
  }, [pane, shownOn, kind]);

  if (cfg.value?.appearance.pet === false) return null;
  const companion = kind;
  const mood = petMood({ badge: processBadge(busy, live), claude: live, cheering });
  const now = Date.now();
  const effort = mood === 'dig' ? effortLevel(longestRunning([live === 'working' ? session?.since : undefined, busy ? paneBusy?.busySince ?? undefined : undefined], now)) : 0;
  const tired = effort >= 2 ? ' · working hard' : '';
  const crew = running > 0 ? ` · ${running} background agent${running === 1 ? '' : 's'} working` : '';
  const helpers = crewMoods(running, shown);
  const tool = petTool(session);
  const dozing = live !== 'working' && live !== 'needs-you' && running === 0 && !processBadge(busy, live).spin && isDozing(lastActivity, now);
  const drowsy = !dozing && live !== 'working' && live !== 'needs-you' && running === 0 && !processBadge(busy, live).spin && isDrowsy(lastActivity, now);
  const fx = petFx({ claude: live, compacting: session?.compacting, tool, agents: running, busy: !!busy, since: session?.since, failedAt: wince ? failed : undefined, now });
  const ctx = session && live !== 'ended' ? contextShare(session.context) : null;
  const night = isNight(new Date(now));
  const fxSays = fx ? ` · ${FX_SAYS[fx]}` : '';
  const sparks = burst && cfg.value?.appearance.animations !== false ? <Burst key={burst} /> : null;
  const name = COMPANIONS.find((c) => c.id === companion)!.name;
  return (
    <div class="pet-corner" data-companion={companion} data-cover={cover ? '1' : undefined} data-side={cfg.value?.appearance.petCorner === 'left' ? 'left' : undefined} ref={corner}>
      <Scene
        variant={companion}
        mood={mood}
        effort={effort}
        agents={helpers.map((m, i) => ({ mood: m, effort: m === 'dig' ? effortLevel(longestRunning([runningAgents[i]?.startedAt], now)) : (0 as Effort) }))}
        label={`${name}: ${SCENE_SAYS[mood]}${tired}${fxSays}${crew}`}
        tool={tool}
        dozing={dozing}
        drowsy={drowsy}
        flinch={flinch}
        fx={fx}
        ctx={ctx}
        night={night}
      />
      {sparks}
    </div>
  );
}
