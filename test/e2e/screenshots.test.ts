import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MockAnthropic } from '../helpers/mock-anthropic';
import { cleanEnv } from '../helpers/env';
import { fakeClaude } from '../helpers/fake-claude';
import { makePaths } from '../../src/shared/paths';
import { tryConnect } from '../../src/core/daemon-client';
import { findClaude } from '../../src/core/integrations/claude';

/**
 * Generates the README screenshots: `npm run screenshots` (writes docs/screenshots/*.png).
 *
 * What is real: the renderer, the session daemon, a zsh PTY with Jaffer's shell integration, a git repository and the
 * companion. What is scripted: the Claude Code hook events the companion follows (what
 * `jaffer hook` would deliver from a real session, injected through the daemon so the run is deterministic and needs
 * no sign-in), and the demo project's test script, which prints output in the style of a JS test runner. Nothing here
 * is a mock-up image.
 */
const OUT = process.env.JAFFER_SCREENSHOTS;
const root = path.resolve(__dirname, '../..');
/** The real `claude`, when present: the first-run sign-in passes through a stand-in that answers `auth`, and the opt-in scene runs the real TUI. */
const CLAUDE = await findClaude().catch(() => null);
const CHROME = [process.env.JAFFER_CHROME, '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', '/opt/pw-browsers/chromium/chrome-linux/chrome'].find((p) => p && fs.existsSync(p));

let tmp = '';
let userHome = '';
let repo = '';
let mock: MockAnthropic;
let bridge: ChildProcess;
let browser: Browser;
let page: Page;
let url = '';
let signedIn: ReturnType<typeof fakeClaude>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(fn: () => Promise<T | false | null | undefined>, ms = 20_000, what = 'condition'): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await sleep(80);
  }
}

async function termLines(): Promise<string[]> {
  return page.evaluate(() => {
    const t = (window as any).__jaffer.terminals.get('main').term;
    const b = t.buffer.active;
    const out: string[] = [];
    for (let i = 0; i < b.length; i++) out.push(b.getLine(i)!.translateToString(true));
    return out;
  });
}

const promptCount = (lines: string[]) => lines.filter((l) => l.includes('❯')).length;

/** Type a command like a person would and wait for the next prompt. */
async function typeCommand(cmd: string): Promise<void> {
  const before = promptCount(await termLines());
  await page.click('.term');
  await page.keyboard.type(cmd, { delay: 14 });
  await page.keyboard.press('Enter');
  await until(
    async () => {
      const lines = (await termLines()).filter((l) => l.trim());
      return promptCount(lines) >= before + 1 && /❯\s*$/.test(lines[lines.length - 1]!);
    },
    30_000,
    `prompt after "${cmd}"`,
  );
  await sleep(250);
}

async function shot(name: string): Promise<void> {
  fs.mkdirSync(OUT!, { recursive: true });
  await sleep(350); // let animations settle
  await page.screenshot({ path: path.join(OUT!, `${name}.png`) });
}

async function clearToasts(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    const close = await page.$('.toast .icon-btn[aria-label="Dismiss"]');
    if (!close) break;
    await close.click().catch(() => undefined);
    await sleep(120);
  }
}

/** The caller's environment minus anything that would change how Claude Code or the shell behaves in the demo. */
function git(...args: string[]): void {
  execFileSync('git', args, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: 'Maya Chen', GIT_AUTHOR_EMAIL: 'maya@acme.dev', GIT_COMMITTER_NAME: 'Maya Chen', GIT_COMMITTER_EMAIL: 'maya@acme.dev' }, stdio: 'ignore' });
}

function writeDemoProject(): void {
  const w = (rel: string, body: string, mode?: number) => {
    const f = path.join(repo, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body, { mode });
  };
  w('package.json', JSON.stringify({ name: 'acme-api', version: '2.4.1', private: true, type: 'module', scripts: { test: './bin/test' } }, null, 2) + '\n');
  w('README.md', '# acme-api\n\nBilling and auth API for Acme.\n');
  w('src/auth/token.ts', "export function parseBearer(header: string | undefined): string | null {\n  const m = /^Bearer (.+)$/.exec(header ?? '');\n  return m ? m[1]! : null;\n}\n");
  w(
    'src/auth/session.ts',
    [
      'export interface Session {',
      '  id: string;',
      '  userId: string;',
      '  expiresAt: number; // epoch ms',
      '}',
      '',
      'const TTL_MS = 30 * 60 * 1000;',
      '',
      'export function createSession(userId: string, now = Date.now()): Session {',
      '  return { id: crypto.randomUUID(), userId, expiresAt: now + TTL_MS };',
      '}',
      '',
      'export function isExpired(session: Session, now = Date.now()): boolean {',
      '  return session.expiresAt < now;',
      '}',
      '',
    ].join('\n'),
  );
  w(
    'src/auth/session.test.ts',
    [
      "import { createSession, isExpired } from './session';",
      '',
      "test('createSession sets a 30 minute expiry', () => {",
      "  expect(createSession('u_1', 0).expiresAt).toBe(1_800_000);",
      '});',
      '',
      "test('isExpired is true exactly at expiresAt', () => {",
      "  const s = createSession('u_1', 1_000);",
      '  expect(isExpired(s, s.expiresAt - 1)).toBe(false);',
      '  expect(isExpired(s, s.expiresAt)).toBe(true);',
      '});',
      '',
    ].join('\n'),
  );
  w('src/billing/invoice.ts', 'export const total = (lines: number[]) => lines.reduce((a, b) => a + b, 0);\n');
  const test = `#!/usr/bin/env bash
cd "$(dirname "$0")/.."
G=$'\\e[32m'; R=$'\\e[31m'; D=$'\\e[2m'; B=$'\\e[1m'; X=$'\\e[0m'; Y=$'\\e[33m'
sleep 0.4
echo
echo " \${B}RUN\${X}  v2.4.1 \${D}~/code/acme-api\${X}"
echo
echo " \${G}✓\${X} src/auth/token.test.ts \${D}(5 tests)\${X} \${D}12ms\${X}"
echo " \${G}✓\${X} src/billing/invoice.test.ts \${D}(9 tests)\${X} \${D}31ms\${X}"
if grep -q 'expiresAt < now' src/auth/session.ts; then
  echo " \${R}❯\${X} src/auth/session.test.ts \${D}(2 tests | 1 failed)\${X} \${D}8ms\${X}"
  echo "   \${G}✓\${X} createSession sets a 30 minute expiry"
  echo "   \${R}×\${X} isExpired is true exactly at expiresAt"
  echo "     \${R}→ expected false to be true // Object.is equality\${X}"
  echo
  echo "\${R}\${B} FAIL \${X} src/auth/session.test.ts > isExpired is true exactly at expiresAt"
  echo "\${R}AssertionError: expected false to be true // Object.is equality\${X}"
  echo " \${D}❯\${X} src/auth/session.test.ts:10:37"
  echo "      8|   const s = createSession('u_1', 1_000);"
  echo "      9|   expect(isExpired(s, s.expiresAt - 1)).toBe(false);"
  echo "     10|   expect(isExpired(s, s.expiresAt)).toBe(true);"
  echo "       |                                      \${R}^\${X}"
  echo
  echo " \${B}Test Files\${X}  \${R}1 failed\${X} | \${G}2 passed\${X} (3)"
  echo "      \${B}Tests\${X}  \${R}1 failed\${X} | \${G}15 passed\${X} (16)"
  echo "   \${B}Duration\${X}  412ms"
  exit 1
fi
echo " \${G}✓\${X} src/auth/session.test.ts \${D}(2 tests)\${X} \${D}6ms\${X}"
echo
echo " \${B}Test Files\${X}  \${G}3 passed\${X} (3)"
echo "      \${B}Tests\${X}  \${G}16 passed\${X} (16)"
echo "   \${B}Duration\${X}  398ms"
`;
  w('bin/test', test, 0o755);
  const dev = `#!/usr/bin/env bash
G=$'\\e[32m'; Y=$'\\e[33m'; R=$'\\e[31m'; D=$'\\e[2m'; B=$'\\e[1m'; C=$'\\e[36m'; X=$'\\e[0m'
echo
echo "  \${B}acme-api\${X} dev server \${D}v2.4.1\${X}"
echo
sleep 0.5
echo "  \${G}➜\${X}  Local:   \${C}http://localhost:4000/\${X}"
echo "  \${G}➜\${X}  Ready in \${B}312 ms\${X}"
echo
i=0
for line in "GET  /health            200 3ms" "POST /v1/sessions        201 41ms" "GET  /v1/invoices       200 18ms" "GET  /v1/invoices/9f2   200 9ms" "POST /v1/sessions/refresh 200 12ms" "GET  /v1/me             401 2ms" "GET  /v1/invoices       200 17ms" "PUT  /v1/profile        200 26ms" "GET  /health            200 2ms" "POST /v1/sessions        201 38ms" "GET  /v1/invoices       200 16ms" "GET  /v1/invoices/a71   200 8ms"; do
  i=$((i+1)); code=$(echo "$line" | awk '{print $(NF-1)}'); c=$G; [ "$code" -ge 400 ] && c=$Y
  printf '  %s  %s%s%s\\n' "\${D}$(date +%H:%M:%S)\${X}" "$c" "$line" "$X"
  sleep 0.55
done
sleep 30
`;
  w('bin/dev', dev, 0o755);
  git('init', '-q', '-b', 'main');
  const commit = (msg: string, date: string, files: string[]) => {
    git('add', ...files);
    execFileSync('git', ['commit', '-q', '-m', msg, '--date', date], { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: 'Maya Chen', GIT_AUTHOR_EMAIL: 'maya@acme.dev', GIT_COMMITTER_NAME: 'Maya Chen', GIT_COMMITTER_EMAIL: 'maya@acme.dev', GIT_COMMITTER_DATE: date } });
  };
  commit('Initial commit', '2026-09-22T10:02:11', ['README.md', 'package.json']);
  commit('Add invoice totals', '2026-09-24T15:41:03', ['src/billing']);
  commit('Add bearer token parsing', '2026-09-30T09:12:40', ['src/auth/token.ts']);
  commit('Add session expiry with 30 minute TTL', '2026-10-02T17:25:18', ['src/auth/session.ts', 'src/auth/session.test.ts', 'bin/test', 'bin/dev']);
  fs.appendFileSync(path.join(repo, 'README.md'), '\n## Testing\n\nRun `./bin/test`.\n');
}

/** Six conversations in the demo person's own (temporary) Claude folder: ids, folders, times and titles (the first message's first line) are read from them; the rest of the "words" are placeholders. */
function plantConversations(): void {
  const T = Date.now();
  const titles = ['Fix the flaky session expiry test', 'Add rate limiting to the invoice API', 'Dark mode for the settings page', 'Document the release steps', 'Migrate billing to the new tax rules', 'Tidy the dev scripts'];
  const demo: [string, number, number, number, number][] = [
    ['projects/app', 4 * 60_000, 18 * 60_000, 21_000, 6_800],
    ['projects/api', 2 * 3_600_000, 41 * 60_000, 64_000, 17_200],
    ['projects/web', 5 * 3_600_000, 7 * 60_000, 9_000, 2_400],
    ['projects/docs', 26 * 3_600_000, 12 * 60_000, 15_000, 4_100],
    ['code/acme-api', 3 * 86_400_000, 55 * 60_000, 120_000, 31_000],
    ['projects/tools', 6 * 86_400_000, 3 * 60_000, 4_000, 900],
  ];
  demo.forEach(([dir, endAgo, dur, inTok, outTok], i) => {
    const cwd = path.join(userHome, dir);
    const proj = path.join(userHome, '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
    fs.mkdirSync(proj, { recursive: true });
    const file = path.join(proj, `${`0000000${i + 1}`.slice(-8)}-1111-4222-8333-444455556666.jsonl`);
    const line = (type: string, at: number, extra: object) => JSON.stringify({ type, cwd, timestamp: new Date(at).toISOString(), ...extra });
    fs.writeFileSync(
      file,
      [
        line('user', T - endAgo - dur, { message: { role: 'user', content: titles[i] } }),
        line('assistant', T - endAgo, { message: { id: `demo${i}`, model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'demo' }], usage: { input_tokens: inTok, output_tokens: outTok } } }),
      ].join('\n') + '\n',
    );
    fs.utimesSync(file, (T - endAgo) / 1000, (T - endAgo) / 1000);
  });
}

describe.skipIf(!OUT)('README screenshots', () => {
  beforeAll(async () => {
    expect(CHROME, 'a Chromium binary is required (set JAFFER_CHROME)').toBeTruthy();
    execFileSync(process.execPath, [path.join(root, 'scripts/build.mjs')], { stdio: 'ignore' });
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jaffer-demo-')));
    userHome = path.join(tmp, 'maya');
    repo = path.join(userHome, 'code', 'acme-api');
    fs.mkdirSync(repo, { recursive: true });
    fs.writeFileSync(path.join(userHome, '.zshenv'), 'skip_global_compinit=1\n');
    fs.writeFileSync(
      path.join(userHome, '.zshrc'),
      [
        'setopt PROMPT_SUBST',
        'git_branch() { local b; b=$(git symbolic-ref --short HEAD 2>/dev/null) && print -n " %F{magenta}${b}%f"; }',
        "PROMPT='%F{blue}%~%f$(git_branch) %F{green}❯%f '",
        'alias ll="ls -lah"',
        '# the sandbox this demo is generated in injects its own variables; a real Mac has none of them',
        'for v in ${(k)parameters}; do [[ $v == CCR_* || $v == CLAUDE_* || $v == CLAUDECODE ]] && unset $v; done',
        'unset ANTHROPIC_API_KEY  # the app keeps its key in the Keychain; Claude Code gets its own (apiKeyHelper below)',
        '',
      ].join('\n'),
    );
    writeDemoProject();
    plantConversations();
    // (1.4.0) first-time tips and the tour's offer would put toasts and a coach mark into the pictures; first run itself is untouched (`onboarded` stays false)
    fs.mkdirSync(path.join(userHome, '.jaffer'), { recursive: true });
    fs.writeFileSync(path.join(userHome, '.jaffer', 'config.json'), JSON.stringify({ tips: { enabled: false }, tour: { done: true } }));
    mock = new MockAnthropic();
    const mockUrl = await mock.listen();
    // the demo person is signed in to Claude: first run passes the sign-in step by itself (everything but `claude auth` is the real claude)
    signedIn = fakeClaude(path.join(tmp, 'bin'), { loggedIn: true, passthrough: CLAUDE });
    bridge = spawn(process.execPath, [path.join(root, 'dist/dev/bridge.cjs')], {
      env: { ...cleanEnv(), PATH: `${signedIn.dir}:${process.env.PATH}`, JAFFER_HOME: path.join(userHome, '.jaffer'), HOME: userHome, SHELL: fs.existsSync('/usr/bin/zsh') ? '/usr/bin/zsh' : '/bin/zsh', ANTHROPIC_API_KEY: 'sk-ant-demo-0000000000000000', ANTHROPIC_MODEL: 'claude-sonnet-5-5', ANTHROPIC_BASE_URL: mockUrl, JAFFER_BRIDGE_TOKEN: 'tok', CLAUDE_CONFIG_DIR: path.join(userHome, '.claude'), JAFFER_KEEP_ANTHROPIC_ENV: '1', DISABLE_AUTOUPDATER: '1', DISABLE_TELEMETRY: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
      stdio: ['ignore', 'pipe', 'inherit'],
      cwd: repo,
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
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    bridge?.kill();
    const c = await tryConnect(makePaths(path.join(userHome, '.jaffer')));
    await c?.call('app.shutdown', {}).catch(() => undefined);
    await sleep(400);
    await mock?.close();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 });
  });

  it('first run, then a real working session', async () => {
    await page.goto(`${url}?debug=1&renderer=dom`);
    await page.waitForSelector('.onboard[data-step="choices"]', { timeout: 30_000 }); // sign-in passes by itself, then the consent choices
    await shot('01-welcome');
    // this demo person starts Claude Code themselves (the scripted session below stands in for it)
    await page.locator('.onboard .choices label', { hasText: 'Start Claude Code in the terminal now' }).locator('.switch').click();
    await page.click('.onboard .btn.primary'); // Get started → the privacy stage (1.4.0)
    await page.waitForSelector('.onboard[data-step="privacy"]');
    await page.click('.onboard .btn.primary');
    await page.waitForSelector('.term .xterm');
    await until(async () => (await termLines()).some((l) => l.includes('❯')), 30_000, 'the shell prompt');
    // the daemon starts the shell in $HOME; go to the project like a person would
    await typeCommand('cd ~/code/acme-api');
    await typeCommand('git log --oneline -4');
    await typeCommand('git status -sb');
    await typeCommand('./bin/test');
    await until(async () => /1 failed/.test((await termLines()).join('\n')), 10_000, 'the failing test output');
    await sleep(600);
    await clearToasts();
  }, 120_000);

  it('the companion follows the Claude in the terminal: at work, waiting for you, then done', async () => {
    const session = path.join(repo, 'src/auth/session.ts');
    // where Claude Code would write the conversation: the answer's token counts are read from it (nothing else)
    // (1.4.1: inside <CLAUDE_CONFIG_DIR>/projects, the only place the cost readers read)
    fs.mkdirSync(path.join(userHome, '.claude', 'projects', '-demo'), { recursive: true });
    const transcript = path.join(userHome, '.claude', 'projects', '-demo', 'demo-transcript.jsonl');
    fs.writeFileSync(transcript, '');
    /** One Claude Code hook event, as `jaffer hook` would deliver it from inside this terminal. */
    const hook = (name: string, over: Record<string, unknown> = {}) => page.evaluate((p) => window.jaffer.call('claude.event', p), { session_id: 'demo-1', hook_event_name: name, cwd: repo, transcript_path: transcript, ...over });
    await hook('SessionStart', { model: 'claude-opus-5-5' });
    await hook('UserPromptSubmit', { prompt: 'why is the auth test failing?' });
    await hook('PreToolUse', { tool_name: 'Read', tool_input: { file_path: session }, tool_use_id: 'd1' });
    await page.waitForSelector('.pet-corner .scene[data-mood="dig"]');
    await sleep(700); // let the motion be mid-way, not at its first frame
    await clearToasts();
    await shot('03a-digging');
    // three background agents: a satellite for each
    for (const id of ['demo-sub-1', 'demo-sub-2', 'demo-sub-3']) await hook('SubagentStart', { agent_id: id, agent_type: id === 'demo-sub-1' ? 'Explore' : 'general-purpose' });
    await until(async () => (await page.locator('.pet-corner .scene[data-agents="3"]').count()) === 1, 8_000, 'three satellites');
    // the longer they work the harder the Core works: age the turn and the agents the way the daemon's clock would
    const aged = (await page.evaluate(() => window.jaffer.call('claude.state'))).sessions.map((s: any) => ({ ...s, since: Date.now() - 6 * 60_000, subagents: s.subagents.map((a: any, i: number) => ({ ...a, startedAt: Date.now() - [6 * 60_000, 150_000, 45_000][i]! })) }));
    await page.evaluate((sessions) => (window as any).__event('claude.state', { sessions }), aged);
    await sleep(1100);
    await shot('03b-crew');
    for (const id of ['demo-sub-1', 'demo-sub-2', 'demo-sub-3']) await hook('SubagentStop', { agent_id: id, agent_type: 'Explore' });
    await until(async () => (await page.locator('.pet-corner .scene[data-agents="0"]').count()) === 1, 8_000, 'the satellites to leave');
    await hook('PostToolUse', { tool_name: 'Read', tool_input: { file_path: session }, tool_use_id: 'd1', duration_ms: 42 });
    // it found the bug and proposes the fix: now it waits for the user
    const edit = { file_path: session, old_string: 'return session.expiresAt < now;', new_string: 'return session.expiresAt <= now;' };
    await hook('PreToolUse', { tool_name: 'Edit', tool_input: edit, tool_use_id: 'd2' });
    await hook('Notification', { message: 'Claude needs your permission to edit session.ts', notification_type: 'permission_prompt' });
    await page.waitForSelector('.pet-corner .scene[data-mood="alert"]');
    await sleep(500);
    await clearToasts();
    await shot('03-needs-you');
    // the user says yes in the terminal: the edit happens, then the tests run
    fs.writeFileSync(session, fs.readFileSync(session, 'utf8').replace(edit.old_string, edit.new_string));
    await hook('PostToolUse', { tool_name: 'Edit', tool_input: edit, tool_use_id: 'd2', duration_ms: 310 });
    await hook('PreToolUse', { tool_name: 'Bash', tool_input: { command: './bin/test' }, tool_use_id: 'd3' });
    await typeCommand('./bin/test');
    await until(async () => /16 passed/.test((await termLines()).join('\n')), 15_000, 'passing run in the terminal');
    await hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: './bin/test' }, tool_use_id: 'd3', duration_ms: 1900 });
    // the answer, as Claude Code would have recorded it: (3000 × 4 + 4200 × 20 + 180000 × 0.2) / 1e6 ≈ $0.13 at Opus 5.5's list price
    fs.appendFileSync(transcript, `${JSON.stringify({ type: 'assistant', message: { id: 'demo-a1', model: 'claude-opus-5-5', role: 'assistant', content: [], usage: { input_tokens: 3000, output_tokens: 4200, cache_read_input_tokens: 180_000 } } })}\n`);
    await hook('Stop', { last_assistant_message: 'Fixed.' });
    await page.waitForSelector('.pet-corner .scene[data-mood="cheer"]');
    await page.waitForSelector('[data-cost-chip]');
    await sleep(350);
    expect(fs.readFileSync(session, 'utf8')).toContain('expiresAt <= now');
    await shot('02-terminal');
  }, 120_000);

  it('the other companions: the same busy moment in each, and the picker in Settings', async () => {
    await clearToasts();
    const sessions = () => page.evaluate(() => window.jaffer.call('claude.state')).then((r: any) => r.sessions as { id: string }[]);
    const end = (id: string) => page.evaluate(([i, cwd]) => window.jaffer.call('claude.event', { session_id: i, hook_event_name: 'SessionEnd', cwd }), [id, repo] as const);
    for (const x of await sessions()) await end(x.id);
    await sleep(700);
    // Claude has been working for six minutes with three agents of different ages (what the daemon would push, aged the way its clock would)
    const busy = () =>
      page.evaluate(() => {
        const now = Date.now();
        (window as any).__event('claude.state', {
          sessions: [{ id: 'demo-2', state: 'working', since: now - 6 * 60_000, subagents: [6 * 60_000, 150_000, 45_000].map((age, i) => ({ id: `c${i}`, type: i ? 'general-purpose' : 'Explore', status: 'running', startedAt: now - age })) }],
        });
      });
    // every crop is the same size (a scene plus a margin): the corner's bottom right
    const crop = async (name: string) => {
      const b = (await page.locator('.pet-corner').boundingBox())!;
      const [w, h, pad] = [256, 96, 8];
      fs.mkdirSync(OUT!, { recursive: true });
      await page.screenshot({ path: path.join(OUT!, `${name}.png`), clip: { x: b.x + b.width + pad - w, y: b.y + b.height + pad - h, width: w, height: h } });
    };
    for (const companion of ['core', 'matrix', 'agents', 'warp', 'radar', 'cat', 'garden']) {
      await page.evaluate((c) => window.jaffer.call('config.patch', { appearance: { companion: c } }), companion);
      await page.waitForSelector(`.pet-corner[data-companion='${companion}']`);
      await busy();
      await until(async () => (await page.locator('.scene[data-agents="3"]').count()) === 1, 8_000, `${companion}: three agents`);
      await sleep(1500);
      await crop(`companion-${companion}`);
    }
    await page.evaluate(() => window.jaffer.call('config.patch', { appearance: { companion: 'core' } }));
    await end('demo-2');
    // the picker
    await page.keyboard.press('Meta+,');
    await page.waitForSelector('.settings');
    await page.click('.settings-nav button:text-is("Appearance")');
    await page.locator('.companions').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await sleep(400);
    await shot('15-companions');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.settings', { state: 'detached' });
  }, 90_000);

  it('command palette, themes, settings', async () => {
    await clearToasts();
    await page.keyboard.press('Meta+p');
    await page.waitForSelector('.palette input');
    await sleep(300); // an Escape sent the instant it appears can be lost
    await page.keyboard.press('Escape');
    await page.waitForSelector('.palette input', { state: 'detached' });
    await page.evaluate(() => window.jaffer.call('config.patch', { appearance: { theme: 'jaffer-light' } }));
    await until(async () => (await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg-solid').trim())) === '#fdfcfa', 8000, 'light theme');
    await shot('07-light');
    await page.evaluate(() => window.jaffer.call('config.patch', { appearance: { theme: 'jaffer-midnight' } }));
    await until(async () => (await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg-solid').trim())) === '#0d1020', 8000, 'midnight');
    await page.evaluate(() => window.jaffer.call('config.patch', { appearance: { theme: 'jaffer-dark' } }));
    await page.click('.term');
    await page.keyboard.type('clear', { delay: 14 });
    await page.keyboard.press('Enter');
    await sleep(600);
    await typeCommand('./bin/test');
    await sleep(500);
    await page.keyboard.press('Meta+,');
    await page.waitForSelector('.settings');
    await page.click('.settings-nav button:text-is("Claude Code")');
    await sleep(300);
    await shot('12-claude-code-settings');
    await page.click('.settings-nav button:text-is("Updates")');
    await sleep(200);
    await page.evaluate(() => (window as any).__event('update.state', { status: 'ready', current: '0.2.0', version: '0.2.1', auto: true })); // what Settings shows once a release is downloaded
    await page.waitForSelector('.upd-line[data-upd-status="ready"]');
    await shot('13-updates');
    await page.keyboard.press('Escape');
  }, 60_000);

  it('past Claude conversations (read from transcripts planted in the demo home)', async () => {
    await clearToasts();
    // (the six conversations were planted before the app started, so the panel has had them in every shot)
    await page.evaluate(() => (window as any).__menu('history'));
    await page.waitForSelector('.modal .conv-search input'); // (⇧⌘O opens the list over the window with the search focused)
    await page.click('.sp-convos .conv-refresh'); // (a refresh, as a person would press it)
    await until(async () => (await page.locator('.sp-convos .conv-row').count()) === 6, 10_000, 'the six conversations');
    expect(await page.textContent('.sp-convos .conv-list')).toContain('~/projects/app'); // the demo person's home, shown as ~
    await shot('18-past-conversations');
    await page.focus('.sp-convos .conv-search input');
    await page.keyboard.press('Escape'); // (the keyboard back to the terminal)
    await page.waitForSelector('.modal .sp-convos', { state: 'detached' });
    // the whole panel: the agent card while Claude works (edited files, context, cost) and the day's figures; today against a budget in the title bar
    await page.evaluate(() => window.jaffer.call('config.patch', { claude: { dailyBudgetUsd: 10, typicalTurnMs: 240_000 } }));
    // (1.2.0: ten finished turns, so the Now card draws its turn bars: each is a working state, then an idle one with its cost)
    await page.evaluate(() => {
      const ev = (window as any).__event;
      const now = Date.now();
      [95, 40, 210, 75, 160, 55, 300, 120, 35, 180].forEach((sec, i) => {
        const turnStartedAt = now - sec * 1000;
        const base = { id: 'demo-turns', startedAt: now - 3_600_000, turns: i + 1, calls: [], counts: {}, files: [], subagents: [], turnStartedAt };
        ev('claude.state', { sessions: [{ ...base, state: 'working', since: turnStartedAt }] });
        ev('claude.state', { sessions: [{ ...base, state: 'idle', since: now, cost: { last: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, usd: [0.04, 0.02, 0.31, 0.06, 0.12, 0.03, 0.42, 0.09, 0.02, 0.15][i] }, totalUsd: 1, answers: i + 1, partial: false, at: i + 1 } }] });
      });
    });
    await page.evaluate(
      ([dir]) => {
        const now = Date.now();
        const call = (name: string, category: string, startAgo: number, endAgo?: number) => ({ name, category, startedAt: now - startAgo, endedAt: endAgo === undefined ? undefined : now - endAgo });
        (window as any).__event('claude.state', {
          sessions: [
            {
              id: 'demo-panel',
              state: 'working',
              since: now,
              startedAt: now - 42 * 60_000,
              turns: 9,
              turnStartedAt: now - 150_000,
              tool: { name: 'Edit', id: 'p9' },
              calls: [call('Read', 'read', 148_000, 145_000), call('Grep', 'read', 144_000, 143_000), call('Read', 'read', 140_000, 137_000), call('Bash', 'shell', 130_000, 112_000), call('Edit', 'write', 100_000, 94_000), call('Edit', 'write', 55_000, 47_000), call('Edit', 'write', 8_000)],
              counts: { read: 3, write: 3, shell: 1 },
              files: ['src/auth/session.ts', 'src/auth/session.test.ts', 'src/auth/token.ts'].map((f) => `${dir}/${f}`),
              subagents: [
                { id: 'p-a', status: 'running', startedAt: now - 6 * 60_000, tool: 'Read' },
                { id: 'p-b', status: 'running', startedAt: now - 150_000 },
              ],
              live: { input: 184_000, output: 5_200, usd: 0.06, at: now },
              cost: { last: { input: 3000, output: 4200, cacheRead: 180_000, cacheWrite: 0, usd: 0.13 }, totalUsd: 1.2, answers: 8, partial: false, at: now - 120_000 },
              context: { tokens: 620_000, window: 1_000_000, at: now - 120_000 }, // (1.4.0) the context meter
            },
          ],
          today: { usd: 4.82, date: new Date().toISOString().slice(0, 10), workMs: 4_320_000 },
        });
      },
      [repo] as const,
    );
    await page.waitForSelector('.now-card[data-state="working"] .now-files button');
    await page.waitForSelector('.now-turns', { state: 'attached' }); // (1.2.0)
    await page.evaluate(() => (document.querySelector('.now-details-toggle[aria-expanded="false"]') as HTMLElement | null)?.click()); // (1.7.0)
    await clearToasts();
    await sleep(400);
    await shot('19-side-panel');
    await page.evaluate(() => (window as any).__event('claude.state', { sessions: [] }));
    // 1.2.0: the What's New card (an update from 1.1.1 to this version) above the Now card, then the card dismissed as a person would
    await page.evaluate(() => window.jaffer.call('config.patch', { updates: { seenVersion: '1.1.1' } }));
    await page.waitForSelector('.side-panel > .wn-card');
    await clearToasts();
    await shot('20-whats-new');
    await page.click('.wn-card button:has-text("Dismiss")');
    await page.waitForSelector('.side-panel > .wn-card', { state: 'detached' });
    // 1.2.0: the shortcuts sheet (⌘/, Help → Keyboard Shortcuts)
    await page.evaluate(() => (window as any).__menu('shortcuts'));
    await page.waitForSelector('.ks-sheet');
    await shot('21-shortcuts');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.ks-sheet', { state: 'detached' });
    await page.evaluate(() => window.jaffer.call('config.patch', { claude: { dailyBudgetUsd: 0 } }));
  }, 40_000);

  it('command blocks (marks, one lit, a pinned line) and the title bar while Claude works', async () => {
    await clearToasts();
    // something for the git counts in the title bar: one staged, one changed (the fixed session.ts), one untracked
    git('add', 'README.md');
    fs.writeFileSync(path.join(repo, 'notes.md'), '# notes\n');
    await page.click('.term');
    await page.keyboard.type('clear', { delay: 14 });
    await page.keyboard.press('Enter');
    await sleep(600);
    // real commands, so the marks are the shell's own: worked, worked, failed, worked
    await typeCommand('git status -sb');
    await typeCommand('./bin/test');
    await typeCommand('ls src/missing');
    await typeCommand('git log --oneline -3');
    const blocks = (): Promise<{ id: number; cmd?: string; endedAt?: number }[]> => page.evaluate(() => (window as any).__jaffer.blocks());
    const ran = await until(async () => (await blocks()).find((b) => b.cmd === './bin/test' && b.endedAt !== undefined), 10_000, 'the block of ./bin/test');
    await until(async () => (await page.locator('.xterm-decoration.gutter-mark[data-state="fail"]').count()) > 0, 10_000, 'a red mark');
    // pin the summary line of the test run: the selection is the person's, ⇧⌘L pins it
    await page.evaluate(() => {
      const t = (window as any).__jaffer.terminals.get('main').term;
      const b = t.buffer.active;
      for (let y = b.length - 1; y >= 0; y--) if (/Tests\s+16 passed/.test(b.getLine(y)!.translateToString(true))) return void t.selectLines(y, y);
    });
    await page.evaluate(() => (window as any).__menu('pin-selection'));
    await page.waitForSelector('.pins .pin');
    await page.evaluate(() => (window as any).__jaffer.terminals.get('main').term.clearSelection());
    await sleep(400); // the terminal refits under the pin strip
    await page.hover(`.xterm-decoration.gutter-mark[data-block="${ran.id}"]`);
    await page.waitForSelector('.block-hl', { state: 'attached' });
    await shot('16-command-blocks');
    await page.locator('.pins .pin button').click();
    await page.waitForSelector('.pins', { state: 'detached' });
    await page.mouse.move(700, 4);

    // the title bar with Claude at work: a stand-in `claude` that only waits gives the running command; its hook state is scripted
    await page.click('.term');
    await page.keyboard.type('claude() { sleep 120; }', { delay: 14 });
    await page.keyboard.press('Enter');
    await sleep(300);
    await page.keyboard.type('claude', { delay: 14 });
    await page.keyboard.press('Enter');
    await page.waitForSelector('.session-pill .running[data-kind="claude"]');
    await page.evaluate(() => window.jaffer.call('config.patch', { claude: { typicalTurnMs: 240_000 } }));
    await page.evaluate(
      ([file]) => {
        const now = Date.now();
        const call = (name: string, category: string, startAgo: number, endAgo?: number, failed?: boolean) => ({ name, category, failed, startedAt: now - startAgo, endedAt: endAgo === undefined ? undefined : now - endAgo });
        (window as any).__event('claude.state', {
          sessions: [
            {
              id: 'demo-title',
              state: 'working',
              since: now,
              startedAt: now - 42 * 60_000,
              turns: 9,
              turnStartedAt: now - 150_000,
              tool: { name: 'Edit', id: 't12' },
              file,
              calls: [
                call('Read', 'read', 148_000, 145_000),
                call('Grep', 'read', 144_000, 143_000),
                call('Read', 'read', 142_000, 138_000),
                call('Bash', 'shell', 130_000, 112_000),
                call('Read', 'read', 110_000, 108_000),
                call('Edit', 'write', 100_000, 94_000),
                call('Bash', 'shell', 90_000, 62_000, true),
                call('Read', 'read', 60_000, 57_000),
                call('Edit', 'write', 55_000, 47_000),
                call('Bash', 'shell', 45_000, 20_000),
                call('Edit', 'write', 8_000),
              ],
              counts: { read: 5, write: 3, shell: 3 },
              files: [],
              subagents: [],
              live: { input: 184_000, output: 5_200, usd: 0.06, at: now },
              cost: { last: { input: 3000, output: 4200, cacheRead: 180_000, cacheWrite: 0, usd: 0.13 }, totalUsd: 1.2, answers: 8, partial: false, at: now - 120_000 },
            },
          ],
          today: { usd: 4.82, date: new Date().toISOString().slice(0, 10) },
        });
      },
      [path.join(repo, 'src/auth/session.ts')] as const,
    );
    await page.waitForSelector('.edit-chip');
    await page.waitForSelector('.running .spinner[data-progress]');
    await page.waitForSelector('[data-cost-chip]'); // (1.9.0: with the panel open it says today's figure, steady, not the answer's running one)
    await until(async () => (await page.locator('.git-stat').count()) > 0, 10_000, 'the git counts');
    await sleep(500);
    fs.mkdirSync(OUT!, { recursive: true });
    // the top of the window is the picture: a clip keeps the small things readable
    await page.screenshot({ path: path.join(OUT!, '17-title-bar.png'), clip: { x: 0, y: 0, width: 1360, height: 150 } });
    // back to a quiet window
    await page.evaluate(() => (window as any).__event('claude.state', { sessions: [] }));
    await page.click('.term');
    await page.keyboard.press('Control+c');
    await page.keyboard.type('unset -f claude', { delay: 14 });
    await page.keyboard.press('Enter');
    await sleep(300);
  }, 120_000);

  // Opt-in (JAFFER_CLAUDE_SHOT=1): the real Claude Code UI running inside Jaffer, talking to the scripted API. Run it on a
  // normal machine; inside a hosted sandbox Claude Code prints that sandbox's own auth warning, which would end up in the picture.
  it.skipIf(!process.env.JAFFER_CLAUDE_SHOT)('runs the real Claude Code inside the terminal', async () => {
    const claude = await findClaude().catch(() => null);
    if (!claude) return;
    const key = 'sk-ant-demo-0000000000000000';
    fs.writeFileSync(
      path.join(userHome, '.claude.json'),
      JSON.stringify({ hasCompletedOnboarding: true, theme: 'dark', numStartups: 12, customApiKeyResponses: { approved: [key.slice(-20)], rejected: [] }, projects: { [repo]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true, allowedTools: [] } } }),
    );
    await page.evaluate(() => window.jaffer.call('config.patch', { appearance: { theme: 'jaffer-dark' } }));
    await page.keyboard.press('Escape');
    fs.mkdirSync(path.join(userHome, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(userHome, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'default' }, apiKeyHelper: `echo ${key}` }));
    await sleep(600);
    await page.click('.term');
    await page.keyboard.type('clear', { delay: 14 });
    await page.keyboard.press('Enter');
    await sleep(500);
    await page.keyboard.type('claude', { delay: 20 });
    await page.keyboard.press('Enter');
    await until(async () => /Claude Code/.test((await termLines()).join('\n')), 40_000, 'the Claude Code banner');
    await sleep(2500);
    mock.queue({
      kind: 'text',
      when: (b) => (b.tools?.length ?? 0) > 0 && JSON.stringify(b.messages ?? []).includes('last commit'), // the main request carries tools; the title generator does not
      text: 'The last commit, `3122e07`, adds session expiry with a 30 minute TTL:\n\n- `src/auth/session.ts` gets `createSession()` and `isExpired()`\n- `src/auth/session.test.ts` covers creation and the expiry boundary\n- `bin/test` is the small runner used by the suite\n\nAfter your uncommitted change, `isExpired()` is inclusive of `expiresAt`.',
    });
    await page.keyboard.type('summarize the last commit', { delay: 20 });
    await page.keyboard.press('Enter');
    try {
      await until(async () => /uncommitted change/.test((await termLines()).join('\n')), 40_000, 'Claude Code answer');
    } catch (e) {
      await shot('zz-debug');
      console.error((await termLines()).filter((l) => l.trim()).slice(-25).join('\n'));
      console.error('MOCK REQUESTS', mock.requests.map((r) => `${r.path} ${r.body?.model} ${JSON.stringify(r.body?.messages ?? []).slice(0, 120)}`).join('\n'));
      throw e;
    }
    await sleep(1200);
    await shot('11-claude-code');
  }, 150_000);

  it('a long-running process shows up everywhere it should', async () => {
    if ((await page.$$('.term .xterm')).length > 1) {
      await page.evaluate(() => (window as any).__menu('close-pane'));
      await until(async () => (await page.$$('.term .xterm')).length === 1, 10_000, 'back to a single pane');
    }
    await page.click('.term');
    await page.keyboard.type('clear', { delay: 14 });
    await page.keyboard.press('Enter');
    await sleep(600);
    await page.keyboard.type('./bin/dev', { delay: 20 });
    await page.keyboard.press('Enter');
    await until(async () => /Ready in/.test((await termLines()).join('\n')) && /GET\s+\/v1\/invoices\/9f2/.test((await termLines()).join('\n')), 20_000, 'dev server output');
    await until(async () => !!(await page.$('.session-pill .running')), 10_000, 'the running process in the toolbar');
    await sleep(1800);
    await page.keyboard.press('Control+c');
  }, 60_000);

  // (1.4.0) split terminals, Privacy and permissions, the Setup list and a coach mark of the tour
  it('1.4.0: four terminals, the privacy switches, the Setup list and the tour', async () => {
    await clearToasts();
    const menu = (id: string) => page.evaluate((i) => (window as any).__menu(i), id);
    const paneText = (id: string) => page.evaluate((p) => {
      const t = (window as any).__jaffer.terminals.get(p)?.term;
      if (!t) return '';
      const b = t.buffer.active;
      const out: string[] = [];
      for (let i = 0; i < b.length; i++) out.push(b.getLine(i)!.translateToString(true));
      return out.join('\n');
    }, id);
    const ranIn = async (id: string, cmd: string, done: RegExp) => {
      await until(async () => /❯/.test(await paneText(id)), 20_000, `a prompt in ${id}`);
      await page.keyboard.type(cmd, { delay: 14 });
      await page.keyboard.press('Enter');
      await until(async () => done.test(await paneText(id)), 20_000, `${cmd} in ${id}`);
      await sleep(250);
    };
    const panes = () => page.locator('.panes > .pane').count();
    // main: a quiet screen with the git status
    await page.click('.term');
    await page.keyboard.type('clear', { delay: 14 });
    await page.keyboard.press('Enter');
    await sleep(500);
    await ranIn('main', 'git status -sb', /acme-api|main/);
    // three splits: each new terminal starts in the folder of the one that was focused, and takes the keyboard
    await menu('split-terminal');
    await until(async () => (await panes()) === 2, 10_000, 'two terminals');
    await ranIn('p2', 'git log --oneline -4', /Add session expiry/);
    await menu('split-terminal');
    await until(async () => (await panes()) === 3, 10_000, 'three terminals');
    await ranIn('p3', './bin/test', /16 passed/);
    await menu('split-terminal');
    await until(async () => (await panes()) === 4, 10_000, 'four terminals');
    await ranIn('p4', 'cd src/auth && ls', /session\.ts/);
    // a Claude in the last terminal: its chip gets the working dot (the hook says which terminal it runs in)
    await page.evaluate((cwd) => window.jaffer.call('claude.event', { session_id: 'demo-split', hook_event_name: 'UserPromptSubmit', cwd, jaffer_pane: 'p4', prompt: 'x' }), repo);
    await page.evaluate((cwd) => window.jaffer.call('claude.event', { session_id: 'demo-split', hook_event_name: 'PreToolUse', cwd, jaffer_pane: 'p4', tool_name: 'Read', tool_input: { file_path: `${cwd}/README.md` }, tool_use_id: 's1' }), repo);
    await page.waitForSelector('.pane[data-pane="p4"] .pn-dot');
    await menu('focus-terminal-1');
    await clearToasts();
    await page.mouse.move(700, 4);
    await shot('22-split-terminals');
    // 1.9.0: Search or jump (⌘P), the glass bar over the split window
    await page.evaluate(() => (window as any).__menu('palette'));
    await page.waitForSelector('.palette.cmdbar');
    await sleep(300);
    await shot('26-search-or-jump');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.palette', { state: 'detached' });
    await page.evaluate((cwd) => window.jaffer.call('claude.event', { session_id: 'demo-split', hook_event_name: 'SessionEnd', cwd, jaffer_pane: 'p4' }), repo);
    for (const id of ['p4', 'p3', 'p2']) await page.evaluate((p) => window.jaffer.call('pane.close', { pane: p }), id);
    await until(async () => (await panes()) === 1, 10_000, 'back to one terminal');
    await page.waitForSelector('.pn-confirm', { state: 'detached' });

    // Settings → Privacy and permissions
    await page.keyboard.press('Meta+,');
    await page.waitForSelector('.settings');
    await page.click('.settings-nav button:text-is("Privacy and permissions")');
    await page.waitForSelector('.pv-list');
    const taller = await page.addStyleTag({ content: '.modal { max-height: none !important } .settings { height: 780px !important }' }); // room for the locked rules under the switches
    await sleep(500);
    await shot('23-privacy');
    await taller.evaluate((el) => (el as Element).remove());
    await page.keyboard.press('Escape');
    await page.waitForSelector('.settings', { state: 'detached' });

    // the Setup list: planted in the demo person's project and Claude folder (the temporary home), then a click on Check MCP servers
    const w = (file: string, body: string) => (fs.mkdirSync(path.dirname(file), { recursive: true }), fs.writeFileSync(file, body));
    const claudeDir = path.join(userHome, '.claude');
    w(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { github: { command: 'npx' }, postgres: { command: 'npx' } } }));
    w(path.join(repo, 'CLAUDE.md'), '# acme-api\n\nRun ./bin/test before you commit. Keep sessions short-lived.\n');
    w(path.join(repo, '.claude/rules/testing.md'), '---\npaths:\n  - "src/**/*.test.ts"\n---\nTests live next to the code they cover.\n');
    w(path.join(repo, '.claude/skills/release-notes/SKILL.md'), '---\nname: release-notes\ndescription: Draft the release notes from the merged pull requests\n---\nSteps.\n');
    w(path.join(repo, '.claude/agents/reviewer.md'), '---\nname: reviewer\ndescription: Reviews a diff for bugs\n---\nReview.\n');
    w(path.join(claudeDir, 'skills/review/SKILL.md'), '---\nname: review\ndescription: Review the current branch before a pull request\n---\nSteps.\n');
    w(path.join(claudeDir, 'plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'tidy@acme-tools': [{ scope: 'user', version: '1.2.0' }] } }));
    const settingsFile = path.join(claudeDir, 'settings.json');
    const settings = fs.existsSync(settingsFile) ? JSON.parse(fs.readFileSync(settingsFile, 'utf8')) : {};
    fs.writeFileSync(settingsFile, JSON.stringify({ ...settings, enabledPlugins: { 'tidy@acme-tools': true } }));
    signedIn.setMcpList('Checking MCP server health…\n\ngithub: npx -y @acme/github-mcp - ✓ Connected\npostgres: npx -y @acme/postgres-mcp - ✗ Failed to connect\n');
    // fewer rows of other things, so the Setup section has room beside the conversations
    await page.evaluate(() => window.jaffer.call('hello', { client: 'app', protocol: 1 })); // only the app's own connection may run the check: the bridge's stands in for it
    await page.setViewportSize({ width: 1360, height: 1260 }); // room for the whole list
    await page.click('.sx-setup .sx-head');
    await page.waitForSelector('.sx-setup .sx-item');
    await page.click('.sx-setup button:has-text("Check MCP servers")');
    await page.waitForSelector('.sx-setup .sx-dot[data-state="attention"]', { timeout: 30_000 }); // the failed server, after the check
    await clearToasts();
    await page.mouse.move(700, 4);
    await shot('24-setup-list');
    await page.setViewportSize({ width: 1360, height: 860 });
    await page.click('.sx-setup .sx-head'); // collapsed again

    // the tour: one coach mark, over the Now card
    await menu('start-tour');
    await page.waitForSelector('.lr-tour[data-step="terminal"][data-found]');
    await page.click('.lr-next');
    await page.waitForSelector('.lr-tour[data-step="now"][data-found]');
    await sleep(400);
    await shot('25-tour');
    await page.click('.lr-skip');
    await page.waitForSelector('.lr-tour', { state: 'detached' });
  }, 150_000);
});
