import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeEnv, type TestEnv } from '../helpers/env';
import { MockAnthropic } from '../helpers/mock-anthropic';
import { fakeClaude } from '../helpers/fake-claude';
import { tryConnect } from '../../src/core/daemon-client';
import { findClaude } from '../../src/core/integrations/claude';

/**
 * 1.9.0: the glass look. Drives the real renderer in headless Chromium against the real daemon (through the dev bridge), first run
 * already done, so each test starts from a plain window. Screenshots land in $JAFFER_SHOTS (default: a temp dir).
 */
const CLAUDE = await findClaude().catch(() => null);
const root = path.resolve(__dirname, '../..');
const shots = process.env.JAFFER_SHOTS ?? path.join(process.env.TMPDIR ?? '/tmp', 'jaffer-shots');
const CHROME = [process.env.JAFFER_CHROME, '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium/chrome-linux/chrome'].find((p) => p && fs.existsSync(p));

let env: TestEnv;
let fake: ReturnType<typeof fakeClaude>;
let mock: MockAnthropic;
let bridge: ChildProcess;
let browser: Browser;
let page: Page;
let url = '';

async function until<T>(fn: () => Promise<T | false | null | undefined>, ms = 15_000, what = 'condition'): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 60));
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sendHook = (name: string, over: Record<string, unknown> = {}) => page.evaluate((p) => window.jaffer.call('claude.event', p), { session_id: 'live-1', hook_event_name: name, cwd: '/tmp', ...over });
const cfgPatch = (p: object) => page.evaluate((x) => window.jaffer.call('config.patch', x), p);
const menu = (id: string) => page.evaluate((m) => (window as any).__menu(m), id);
const panes = () => page.$$eval('.panes > .pane', (els) => els.map((e) => (e as HTMLElement).dataset.pane ?? ''));
const endClaude = async () => {
  for (const s of (await page.evaluate(() => window.jaffer.call('claude.state'))).sessions) await sendHook('SessionEnd', { session_id: s.id });
  await sleep(500);
};
/** A session as the daemon pushes it; times are relative to now (ms ago) where the key ends in `Ago`. */
const inject = (sessions: Record<string, unknown>[], today?: object) =>
  page.evaluate(
    ([ss, t]) => {
      const now = Date.now();
      const at = (s: Record<string, any>) => {
        const o: Record<string, any> = { since: now, calls: [], counts: {}, files: [], subagents: [], turns: 1, startedAt: now - 60_000 };
        for (const [k, v] of Object.entries(s)) {
          if (k.endsWith('Ago')) o[k.slice(0, -3)] = v === undefined ? undefined : now - (v as number);
          else o[k] = v;
        }
        if (o.context) o.context = { ...o.context, at: now };
        return o;
      };
      (window as any).__event('claude.state', { sessions: (ss as Record<string, any>[]).map(at), today: t });
    },
    [sessions, today] as const,
  );
const cs = (sel: string, prop: string) => page.$eval(sel, (el, p) => (getComputedStyle(el) as any)[p as string], prop);
async function shot(name: string): Promise<void> {
  fs.mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
}
/** What a CSS token resolves to as a colour, so a test compares a colour with a colour. */
const token = (name: string) =>
  page.evaluate((n) => {
    const d = document.createElement('div');
    d.style.color = `var(${n})`;
    document.body.appendChild(d);
    const c = getComputedStyle(d).color;
    d.remove();
    return c;
  }, name);

beforeAll(async () => {
  expect(CHROME, 'a Chromium binary is required (set JAFFER_CHROME)').toBeTruthy();
  execFileSync(process.execPath, [path.join(root, 'scripts/build.mjs')], { stdio: 'ignore' });
  env = makeEnv();
  fs.mkdirSync(env.home, { recursive: true });
  fs.writeFileSync(env.paths.config, JSON.stringify({ onboarded: true, tips: { enabled: false }, tour: { done: true }, claude: { skipped: true, showCost: true }, panel: { open: true } }));
  fs.writeFileSync(path.join(env.userHome, '.bashrc'), "PS1='\\[\\e[32m\\]\\w\\[\\e[0m\\] ❯ '\n");
  fs.writeFileSync(path.join(env.userHome, '.zshenv'), 'skip_global_compinit=1\n');
  fs.writeFileSync(path.join(env.userHome, '.bash_profile'), '[ -f ~/.bashrc ] && . ~/.bashrc\n');
  fake = fakeClaude(path.join(env.root, 'bin'), { loggedIn: true, passthrough: CLAUDE, interactive: 'stub' });
  mock = new MockAnthropic();
  const mockUrl = await mock.listen();
  bridge = spawn(process.execPath, [path.join(root, 'dist/dev/bridge.cjs')], {
    env: { ...process.env, PATH: `${fake.dir}:${process.env.PATH}`, JAFFER_HOME: env.home, HOME: env.userHome, SHELL: '/bin/bash', ANTHROPIC_API_KEY: 'sk-ant-test-0000000000', ANTHROPIC_BASE_URL: mockUrl },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  url = await new Promise<string>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('bridge did not start')), 20_000);
    bridge.stdout!.on('data', (d) => {
      const m = /BRIDGE (\S+)/.exec(d.toString());
      if (m) (clearTimeout(t), resolve(m[1]!));
    });
  });
  browser = await chromium.launch({ executablePath: CHROME, args: ['--no-sandbox', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 2 });
  page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('PAGE ERROR', e.message));
  page.on('console', (m) => m.type() === 'error' && console.error('CONSOLE', m.text()));
  await page.goto(`${url}?debug=1&renderer=${process.env.JAFFER_RENDERER ?? 'dom'}`);
  await page.waitForSelector('.terminal-area', { timeout: 30_000 });
}, 120_000);

afterAll(async () => {
  await browser?.close();
  bridge?.kill();
  const c = await tryConnect(env.paths);
  await c?.call('app.shutdown', {}).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 400));
  await mock?.close();
  env?.cleanup();
});

describe('Jaffer glass UI (1.9.0)', () => {
  it('boots to the terminal with the Core as the companion', async () => {
    await page.waitForSelector(".pet-corner[data-companion='core'] .scene");
    expect(await page.locator('.pet-corner .pet').count()).toBe(0);
  });

  it('every agent card wears a Core: its colour is the state, its arc is the context, nothing moves with Animations off', async () => {
    await endClaude();
    await cfgPatch({ panel: { open: true }, appearance: { animations: true }, claude: { showCost: true } });
    try {
      for (const n of [2, 3]) {
        await menu('split-terminal');
        await until(async () => (await panes()).length === n, 10_000, `${n} terminals`);
      }
      const ids = await panes();
      await inject([
        { id: 'c-1', pane: ids[0], state: 'working', turnStartedAtAgo: 5_000, tool: { name: 'Bash', id: 'c1' }, context: { tokens: 400_000, window: 1_000_000 } },
        { id: 'c-3', pane: ids[2], state: 'needs-you', turnStartedAtAgo: 9_000, tool: { name: 'Bash', id: 'c3' } },
      ]);
      await until(async () => (await page.getAttribute(`.tm-row[data-pane="${ids[2]}"] .agent-mark`, 'data-state')) === 'needs-you', 5_000, 'the third mark to need you');
      const marks = await page.$$eval('.tm-card .tm-row', (els) => els.map((e) => [(e as HTMLElement).dataset.state, e.querySelector('.agent-mark')?.getAttribute('data-state')]));
      expect(marks).toEqual([['working', 'working'], ['none', 'none'], ['needs-you', 'needs-you']]); // one mark per card, in the card's own state
      expect(await page.locator('.tm-dot').count()).toBe(0); // the old dot is gone
      expect(await cs(`.tm-row[data-pane="${ids[2]}"] .agent-mark`, 'color')).toBe(await token('--warn')); // amber for the one that needs you
      // the arc is the share of the context, and only with cost figures on
      expect(await page.getAttribute(`.tm-row[data-pane="${ids[0]}"] .agent-mark`, 'data-ctx')).toBe('40');
      expect(await page.getAttribute(`.tm-row[data-pane="${ids[2]}"] .agent-mark`, 'data-ctx')).toBeNull(); // unknown: the fixed arc
      await cfgPatch({ claude: { showCost: false } });
      await until(async () => (await page.getAttribute(`.tm-row[data-pane="${ids[0]}"] .agent-mark`, 'data-ctx')) === null, 5_000, 'no context without cost figures');
      await cfgPatch({ claude: { showCost: true } });
      // it spins while it works; with Animations off nothing in it moves
      await until(async () => (await cs(`.tm-row[data-pane="${ids[0]}"] .agent-mark .am-ring`, 'animationName')) !== 'none', 5_000, 'the working ring to spin');
      await cfgPatch({ appearance: { animations: false } });
      await until(async () => (await page.$$eval('.agent-mark *', (els) => els.every((e) => getComputedStyle(e).animationName === 'none'))) === true, 5_000, 'every mark to stand still');
      // the request slot shows the asking terminal's mark next to its name
      const a = { id: 'g-1', sessionId: 'c-3', tool: 'Bash', detail: 'npm test', allowable: true, expiresAt: Date.now() + 15_000 };
      await page.evaluate((x) => (window as any).__event('claude.approvals', x), { items: [a] });
      await page.waitForSelector('.ap-slot .agent-mark[data-state="needs-you"]');
      await shot('glass-marks');
    } finally {
      await page.evaluate((x) => (window as any).__event('claude.approvals', x), { items: [] });
      await cfgPatch({ appearance: { animations: true } });
      await inject([]);
      for (const id of (await panes()).slice(1).reverse()) await page.evaluate((p) => window.jaffer.call('pane.close', { pane: p }), id);
      await until(async () => (await panes()).length === 1, 10_000, 'one terminal again');
    }
  }, 90_000);

  it('the glass command bar: Needs you and Agents come first and only focus a terminal; one terminal shows neither heading; the title bar pill opens it', async () => {
    await endClaude();
    await inject([]);
    await cfgPatch({ appearance: { animations: true } });
    await page.evaluate(() => {
      const w = window as any;
      if (w.__glassReal) return;
      w.__glassReal = w.jaffer.call;
      w.__glassWrites = 0;
      w.__glassAnswers = 0;
      w.jaffer.call = (m: string, p: unknown) => (m === 'pty.write' && w.__glassWrites++, m === 'claude.approval' && w.__glassAnswers++, w.__glassReal(m, p));
    });
    const groups = () => page.$$eval('.palette .pal-group', (els) => els.map((e) => e.textContent));
    const openBar = async () => {
      await menu('palette');
      await page.waitForSelector('.palette .pal-input input');
    };
    const closeBar = async () => {
      await page.keyboard.press('Escape');
      await page.waitForSelector('.palette', { state: 'detached' });
    };
    try {
      // one terminal and nothing waiting: the usual sections, no empty headings
      await openBar();
      expect(await groups()).not.toContain('Needs you');
      expect(await groups()).not.toContain('Agents');
      await closeBar();
      await menu('split-terminal');
      await until(async () => (await panes()).length === 2, 10_000, 'two terminals');
      const ids = await panes();
      await inject([
        { id: 'c-1', pane: ids[0], state: 'working', turnStartedAtAgo: 5_000, tool: { name: 'Bash', id: 'c1' } },
        { id: 'c-2', pane: ids[1], state: 'needs-you', turnStartedAtAgo: 9_000, tool: { name: 'Bash', id: 'c2' } },
      ]);
      await menu('focus-terminal-1');
      await page.evaluate((x) => (window as any).__event('claude.approvals', x), { items: [{ id: 'g-2', sessionId: 'c-2', tool: 'Bash', detail: 'npm test', allowable: true, expiresAt: Date.now() + 20_000 }] });
      await page.waitForSelector('.ap-slot .ap-ask[data-id="g-2"]');
      // the title bar pill opens it and says how
      expect(await page.textContent('.tb-search')).toMatch(/Search or jump/);
      expect(await page.textContent('.tb-search kbd')).toBe('⌘P');
      await page.click('.tb-search');
      await page.waitForSelector('.palette .pal-input input');
      expect((await groups()).slice(0, 2)).toEqual(['Needs you', 'Agents']);
      const first = await page.$$eval('.palette .pal-row', (els) => els.slice(0, 3).map((e) => e.textContent ?? ''));
      expect(first[0]).toContain('wants to use Bash: npm test');
      expect(first[0]).toContain('⌘2');
      expect(await cs('.palette', 'backdropFilter')).toContain('blur'); // glass
      // Enter goes to the terminal that needs you: it focuses, it types nothing and answers nothing
      await page.keyboard.press('Enter');
      await page.waitForSelector('.palette', { state: 'detached' });
      await until(async () => (await page.getAttribute('.tm-row[data-focused]', 'data-pane')) === ids[1], 5_000, 'the needy terminal to take focus');
      expect(await page.evaluate(() => [(window as any).__glassWrites, (window as any).__glassAnswers])).toEqual([0, 0]);
      expect(await page.evaluate(() => !!document.activeElement?.closest('.xterm'))).toBe(true); // the keyboard is in a terminal again
      // two requests of one terminal with the same line are two rows (one key each)
      await page.evaluate((x) => (window as any).__event('claude.approvals', x), { items: [{ id: 'g-2', sessionId: 'c-2', tool: 'Bash', detail: 'npm test', allowable: true, expiresAt: Date.now() + 20_000 }, { id: 'g-3', sessionId: 'c-2', tool: 'Bash', detail: 'npm test', allowable: true, expiresAt: Date.now() + 20_000 }] });
      await openBar();
      expect(await page.locator('.palette .pal-row', { hasText: 'wants to use Bash: npm test' }).count()).toBe(2);
      await closeBar();
      // typing "agents" finds both terminals by their section as well
      await openBar();
      await page.fill('.palette .pal-input input', 'agents');
      await until(async () => (await page.$$eval('.palette .pal-row .pal-sec', (els) => els.filter((e) => e.textContent === 'Agents').length)) === 2, 3_000, 'both terminals as Agent rows');
      await shot('glass-bar');
      await closeBar();
    } finally {
      await page.evaluate((x) => (window as any).__event('claude.approvals', x), { items: [] });
      await inject([]);
      for (const id of (await panes()).slice(1).reverse()) await page.evaluate((p) => window.jaffer.call('pane.close', { pane: p }), id);
      await until(async () => (await panes()).length === 1, 10_000, 'one terminal again');
    }
  }, 90_000);

  it('round gauges in the panel: context (a real percentage), today and the last 5 hours (numbers, no limit to measure against); none without cost figures', async () => {
    await endClaude();
    await cfgPatch({ panel: { open: true }, claude: { showCost: true, dailyBudgetUsd: 0 } });
    await inject([{ id: 'g-1', pane: 'main', state: 'idle', context: { tokens: 620_000, window: 1_000_000 } }], { usd: 0.13, date: new Date().toISOString().slice(0, 10), workMs: 7_000 });
    await page.waitForSelector('.sp-foot .gauge[data-kind="context"]');
    const g = (k: string) => page.locator(`.sp-foot .gauge[data-kind="${k}"]`);
    expect(await g('context').getAttribute('role')).toBe('meter');
    expect(await g('context').getAttribute('aria-valuenow')).toBe('62');
    expect(await g('context').textContent()).toContain('62%');
    expect(await g('today').textContent()).toContain('$0.13');
    expect(await g('today').getAttribute('role')).toBe('img'); // no budget: a number, not a percentage
    expect(await g('today').getAttribute('aria-valuenow')).toBeNull();
    // a daily budget gives today a real arc
    await cfgPatch({ claude: { dailyBudgetUsd: 1 } });
    await until(async () => (await g('today').getAttribute('role')) === 'meter', 3_000, 'today against the budget');
    expect(await g('today').getAttribute('aria-valuenow')).toBe('13');
    await shot('glass-gauges');
    // cost figures off: no gauge at all, and the context is not shown
    await cfgPatch({ claude: { showCost: false } });
    await until(async () => (await page.locator('.sp-foot .gauge').count()) === 0, 3_000, 'no gauges without cost figures');
    await cfgPatch({ claude: { showCost: true, dailyBudgetUsd: 0 } });
    await inject([]);
  }, 60_000);

  it('a modern window: the terminal you are in glows, the others do not; the request slot glows; toasts are glass; one spring curve', async () => {
    await endClaude();
    await inject([]);
    await cfgPatch({ appearance: { animations: true } });
    try {
      await menu('split-terminal');
      await until(async () => (await panes()).length === 2, 10_000, 'two terminals');
      const ids = await panes();
      await menu('focus-terminal-1');
      await until(async () => (await page.getAttribute('.tm-row[data-focused]', 'data-pane')) === ids[0], 5_000, 'focus on the first');
      const shadow = (id: string) => cs(`.pane[data-pane="${id}"]`, 'boxShadow');
      expect(await shadow(ids[0]!)).not.toBe('none');
      expect(await shadow(ids[1]!)).toBe('none');
      expect(await cs(`.pane[data-pane="${ids[0]}"]`, 'borderRadius')).toBe('12px');
      // a toast is blurred glass
      await menu('copy-output');
      await page.waitForSelector('.toast');
      expect(await cs('.toast', 'backdropFilter')).toContain('blur');
      // the one curve the springs share
      expect((await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ease-spring'))).trim()).toBe('cubic-bezier(0.2, 0.9, 0.3, 1.2)');
      // the request slot glows
      await inject([{ id: 'm-2', pane: ids[1], state: 'needs-you', turnStartedAtAgo: 3_000, tool: { name: 'Bash', id: 'm2' } }]);
      await page.evaluate((x) => (window as any).__event('claude.approvals', x), { items: [{ id: 'm-a', sessionId: 'm-2', tool: 'Bash', detail: 'ls', allowable: true, expiresAt: Date.now() + 20_000 }] });
      await page.waitForSelector('.ap-slot');
      expect(await cs('.ap-slot', 'boxShadow')).not.toBe('none');
      await shot('glass-window');
    } finally {
      await page.evaluate((x) => (window as any).__event('claude.approvals', x), { items: [] });
      await inject([]);
      for (const id of (await panes()).slice(1).reverse()) await page.evaluate((p) => window.jaffer.call('pane.close', { pane: p }), id);
      await until(async () => (await panes()).length === 1, 10_000, 'one terminal again');
    }
  }, 60_000);

  it('JetBrains Mono comes with the app: it is the first font of the terminal and it loads', async () => {
    await until(async () => (await page.evaluate(() => document.fonts.check('13px "JetBrains Mono"'))) === true, 5_000, 'the bundled font to load');
    expect(await page.evaluate(() => Array.from(document.fonts).some((f) => f.family.replace(/"/g, '') === 'JetBrains Mono' && f.status === 'loaded'))).toBe(true);
    expect(await page.evaluate(() => (window as any).__jaffer.terminals.get('main').term.options.fontFamily as string)).toMatch(/^"JetBrains Mono"/);
  }, 30_000);

  it('1.8.0 known issues: (a) at the smallest window the agent cards and the footer buttons stay in the window with a request waiting', async () => {
    await endClaude();
    await cfgPatch({ panel: { open: true, width: 300 } });
    try {
      await menu('split-terminal');
      await until(async () => (await panes()).length === 2, 10_000, 'two terminals');
      const ids = await panes();
      // with cost figures on (the default) and today's cost known, the gauges are there to take room too
      await inject([{ id: 'k-2', pane: ids[1], state: 'needs-you', turnStartedAtAgo: 3_000, tool: { name: 'Bash', id: 'k2' }, context: { tokens: 300_000, window: 1_000_000 } }], { usd: 0.13, date: new Date().toISOString().slice(0, 10) });
      await menu('focus-terminal-2');
      await page.evaluate((x) => (window as any).__event('claude.approvals', x), { items: [{ id: 'k-a', sessionId: 'k-2', tool: 'Bash', detail: 'ls', allowable: true, expiresAt: Date.now() + 25_000 }] });
      await page.waitForSelector('.ap-slot');
      await page.setViewportSize({ width: 640, height: 420 });
      await sleep(400);
      const card = (await page.locator('.tm-card').boundingBox())!;
      expect(card.height, 'the Agents card keeps room for at least one row').toBeGreaterThanOrEqual(60);
      const rows = await page.locator('.tm-row').count();
      expect(rows).toBe(2);
      const btn = (await page.locator('.sp-history').boundingBox())!;
      expect(btn.y + btn.height, 'the Past conversations button is inside the window').toBeLessThanOrEqual(420);
      const slot = (await page.locator('.ap-slot').boundingBox())!;
      expect(slot.y + slot.height).toBeLessThanOrEqual(420);
    } finally {
      await page.setViewportSize({ width: 1360, height: 860 });
      await page.evaluate((x) => (window as any).__event('claude.approvals', x), { items: [] });
      await inject([]);
      for (const id of (await panes()).slice(1).reverse()) await page.evaluate((p) => window.jaffer.call('pane.close', { pane: p }), id);
      await until(async () => (await panes()).length === 1, 10_000, 'one terminal again');
      await cfgPatch({ panel: { width: 300 } });
    }
  }, 60_000);

  it('1.8.0 known issues: (b) at 900 px the title bar pieces do not overlap, with two terminals and a request waiting', async () => {
    await endClaude();
    await cfgPatch({ panel: { open: true } });
    try {
      await menu('split-terminal');
      await until(async () => (await panes()).length === 2, 10_000, 'two terminals');
      const ids = await panes();
      await inject([{ id: 'k-2', pane: ids[1], state: 'needs-you', turnStartedAtAgo: 3_000, tool: { name: 'Bash', id: 'k2' } }], { usd: 0.13, date: new Date().toISOString().slice(0, 10) });
      await page.evaluate((x) => (window as any).__event('claude.approvals', x), { items: [{ id: 'k-b', sessionId: 'k-2', tool: 'Bash', detail: 'npm test', allowable: true, expiresAt: Date.now() + 25_000 }] });
      await page.waitForSelector('.titlebar .needs-chip button');
      for (const w of [1100, 900, 800]) {
        await page.setViewportSize({ width: w, height: 700 });
        await sleep(300);
        const box = (sel: string) =>
          page.$$eval(sel, (els) =>
            els
              .map((e) => {
                const r = e.getBoundingClientRect();
                return { n: (e as HTMLElement).className, x: r.x, r: r.x + r.width, w: r.width };
              })
              .filter((b) => b.w > 0),
          );
        const pieces = (await box('.titlebar .tb-search, .titlebar .tb-status, .titlebar .session-pill, .titlebar .tb-right')).sort((a, b) => a.x - b.x);
        for (let i = 1; i < pieces.length; i++) expect(pieces[i]!.x, `${w}px: ${pieces[i - 1]!.n} against ${pieces[i]!.n}`).toBeGreaterThanOrEqual(pieces[i - 1]!.r - 0.5);
        for (const p of pieces) expect(p.r, `${w}px: ${p.n} stays inside the window`).toBeLessThanOrEqual(w + 0.5);
        // the permission buttons are whole: inside the pill that holds them and inside the window
        const pill = (await box('.titlebar .session-pill'))[0]!;
        for (const btn of await box('.titlebar .needs-chip button')) {
          expect(btn.x, `${w}px: a permission button starts inside the pill`).toBeGreaterThanOrEqual(pill.x - 0.5);
          expect(btn.r, `${w}px: a permission button ends inside the pill and the window`).toBeLessThanOrEqual(Math.min(pill.r, w) + 0.5);
        }
      }
    } finally {
      await page.setViewportSize({ width: 1360, height: 860 });
      await page.evaluate((x) => (window as any).__event('claude.approvals', x), { items: [] });
      await inject([]);
      for (const id of (await panes()).slice(1).reverse()) await page.evaluate((p) => window.jaffer.call('pane.close', { pane: p }), id);
      await until(async () => (await panes()).length === 1, 10_000, 'one terminal again');
    }
  }, 60_000);

  it('1.8.0 known issues: (c) the title bar says today, steady, while an answer works; (d) a working Claude without cost figures reads working on its collapsed card', async () => {
    await endClaude();
    await cfgPatch({ panel: { open: true }, claude: { showCost: true } });
    try {
      await menu('split-terminal');
      await until(async () => (await panes()).length === 2, 10_000, 'two terminals');
      const ids = await panes();
      await menu('focus-terminal-1');
      const live = { input: 100, output: 50, cacheRead: 0, cacheWrite: 0, usd: 0.02 };
      await inject([{ id: 'w-1', pane: ids[0], state: 'working', turnStartedAtAgo: 4_000, live, tool: { name: 'Bash', id: 'w1' } }, { id: 'w-2', pane: ids[1], state: 'working', turnStartedAtAgo: 4_000, tool: { name: 'Bash', id: 'w2' } }], { usd: 0.13, date: new Date().toISOString().slice(0, 10) });
      await until(async () => /^Today/.test((await page.textContent('.cost-chip').catch(() => '')) ?? ''), 5_000, 'today in the title bar');
      expect(await page.getAttribute('.cost-chip', 'data-live')).toBeNull(); // not greyed as the answer's running figure
      expect(await cs('.cost-chip', 'animationName')).toBe('none'); // and it does not flash with each answer
      expect(await cs('.cost-chip', 'color')).toBe(await token('--muted'));
      // (d) with cost figures off a working Claude says so on its collapsed card
      await cfgPatch({ claude: { showCost: false } });
      await until(async () => (await page.textContent(`.tm-row[data-pane="${ids[1]}"] .tm-meta`).catch(() => '')) === 'working', 5_000, 'working on the collapsed card');
    } finally {
      await cfgPatch({ claude: { showCost: true } });
      await inject([]);
      for (const id of (await panes()).slice(1).reverse()) await page.evaluate((p) => window.jaffer.call('pane.close', { pane: p }), id);
      await until(async () => (await panes()).length === 1, 10_000, 'one terminal again');
    }
  }, 60_000);

  it('Settings has a search: it finds a setting in any section, hides the rest, says when nothing matches, and clearing it puts the section back', async () => {
    await page.evaluate(() => (window as any).__menu('settings'));
    await page.waitForSelector('.settings .settings-search input');
    const labels = () => page.$$eval('.settings-body .field:not([hidden]) .field-label', (els) => els.map((e) => (e.firstChild?.textContent ?? e.textContent ?? '').trim()));
    const before = await labels();
    expect(before).toContain('Font size'); // the Appearance section, as always
    expect(before).not.toContain('Command blocks'); // a Terminal setting is another section
    await page.fill('.settings-search input', 'blur');
    await until(async () => (await labels()).includes('Blur behind the window'), 3_000, 'the Blur setting');
    expect(await labels()).not.toContain('Font size');
    // from another section: Terminal's "Command blocks"
    await page.fill('.settings-search input', 'command blocks');
    await until(async () => (await labels()).includes('Command blocks'), 3_000, 'a setting of another section');
    expect((await page.$$eval('.settings-body h4:not([hidden])', (els) => els.map((e) => e.textContent)))).toContain('Terminal');
    // a privacy switch is found and shown (its list is not hidden), without the always-locked note
    await page.fill('.settings-search input', 'explain the last answer');
    await until(async () => (await labels()).some((l) => l.startsWith('Explain the last answer')), 3_000, 'the Explain switch');
    expect(await page.locator('.settings-body .pv-list').isVisible()).toBe(true);
    expect(await page.locator('.settings-body .pv-locked').isVisible()).toBe(false);
    // typing starts nothing hidden: no sign-in step is mounted behind the results
    expect(await page.locator('.settings-body .ob-signin').count()).toBe(0);
    // nothing matches
    await page.fill('.settings-search input', 'zzzzqqq');
    await page.waitForSelector('.settings-none:not([hidden])');
    expect(await labels()).toEqual([]);
    // cleared: the section as it was
    await page.fill('.settings-search input', '');
    await until(async () => (await labels()).includes('Font size') && !(await labels()).includes('Command blocks'), 3_000, 'the section back');
    expect(await page.locator('.settings-none:not([hidden])').count()).toBe(0);
    // from the Reset tab a search shows only settings: no reset controls under the results
    await page.click('.settings-nav button:text-is("Reset")');
    await page.waitForSelector('.settings-body h4:text-is("Reset")');
    await page.fill('.settings-search input', 'blur');
    await until(async () => (await labels()).includes('Blur behind the window'), 3_000, 'the Blur setting from the Reset tab');
    expect(await page.locator('.settings-body h4:text-is("Reset")').count()).toBe(0);
    await page.fill('.settings-search input', '');
    await shot('glass-settings');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.settings', { state: 'detached' });
  }, 60_000);

  it('the companion fits a narrow pane (four terminals at 640 px): smaller, never over the next pane', async () => {
    await endClaude();
    await cfgPatch({ panel: { open: true, width: 300 }, appearance: { companion: 'core', petSize: 'normal', pet: true } });
    try {
      for (const n of [2, 3, 4]) {
        await menu('split-terminal');
        await until(async () => (await panes()).length === n, 10_000, `${n} terminals`);
      }
      await page.setViewportSize({ width: 640, height: 640 });
      await sleep(600);
      for (const id of await panes()) {
        const pane = (await page.locator(`.pane[data-pane="${id}"]`).boundingBox())!;
        const pet = (await page.locator(`.pane[data-pane="${id}"] .pet-corner`).boundingBox())!;
        expect(pet.x, id).toBeGreaterThanOrEqual(pane.x - 0.5);
        expect(pet.x + pet.width, id).toBeLessThanOrEqual(pane.x + pane.width + 0.5);
        expect(pet.y + pet.height, id).toBeLessThanOrEqual(pane.y + pane.height + 0.5);
      }
    } finally {
      await page.setViewportSize({ width: 1360, height: 860 });
      for (const id of (await panes()).slice(1).reverse()) await page.evaluate((p) => window.jaffer.call('pane.close', { pane: p }), id);
      await until(async () => (await panes()).length === 1, 10_000, 'one terminal again');
    }
  }, 90_000);

  it('the overview (1.10.0): a tile per terminal in grid order; 2 focuses the second terminal and closes it', async () => {
    await endClaude();
    try {
      await menu('split-terminal');
      await until(async () => (await panes()).length === 2, 10_000, 'two terminals');
      const ids = await panes();
      await inject([{ id: 'o-1', pane: ids[0], state: 'working', turnStartedAtAgo: 5_000, tool: { name: 'Bash', id: 'o1' } }]);
      await menu('overview');
      await page.waitForSelector('.ov-tile');
      expect(await page.$$eval('.ov-tile', (els) => els.map((e) => (e as HTMLElement).dataset.state))).toEqual(['working', 'none']);
      await shot('glass-overview');
      await page.keyboard.press('2');
      await page.waitForSelector('.ov-grid', { state: 'detached' });
      await until(async () => (await page.getAttribute(`.tm-row[data-pane="${ids[1]}"]`, 'data-focused')) !== null, 5_000, 'the second terminal focused');
    } finally {
      await inject([]);
      for (const id of (await panes()).slice(1).reverse()) await page.evaluate((p) => window.jaffer.call('pane.close', { pane: p }), id);
      await until(async () => (await panes()).length === 1, 10_000, 'one terminal again');
    }
  }, 60_000);
});
