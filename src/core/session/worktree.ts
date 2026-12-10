import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { gitSafe, gitUsable } from './git-status';

/** A git worktree Jaffer made for a terminal (1.10.0): the repository's main folder, the new folder and its new branch. */
export interface Worktree {
  root: string;
  path: string;
  branch: string;
}

/** What the person hears when one cannot be made or removed (fixed: git's own words name paths and are not passed on). */
export const WORKTREE_ERRORS = {
  norepo: 'This terminal is not in a git repository.',
  unsafe: 'This repository names its own filter program, so Jaffer runs no git checkout in it.',
  failed: 'git could not make the worktree.',
  dirty: 'The worktree has changes or untracked files, so it was kept.',
} as const;

const MAX_TEXT = 1 << 16;
/** A checkout of a large repository takes a while; past this it is killed. */
const ADD_TIMEOUT_MS = 60_000;
/** The names tried: `wt-1` to `wt-50`. */
const MAX_N = 50;

/** The main working tree, from `git worktree list --porcelain` (its first line is `worktree <path>`). Pure. */
export function mainWorktree(text: string): string | undefined {
  const line = text.slice(0, MAX_TEXT).split('\n', 1)[0] ?? '';
  const p = line.startsWith('worktree ') ? line.slice(9) : '';
  return path.isAbsolute(p) ? p : undefined;
}

/** Where the nth worktree of a repository goes: beside it, `<repo>.worktrees/wt-<n>`, on the branch `jaffer/wt-<n>`. Pure. */
export function worktreeFor(root: string, n: number): Worktree {
  return { root, path: path.join(`${root}.worktrees`, `wt-${n}`), branch: `jaffer/wt-${n}` };
}

function git(cwd: string, args: string[], timeout = 1000): Promise<{ ok: boolean; out: string }> {
  // hooks are off: a worktree's checkout would run the repository's post-checkout hook
  const all = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args];
  return new Promise((resolve) => execFile('git', all, { cwd, timeout, killSignal: 'SIGKILL', maxBuffer: MAX_TEXT, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, out) => resolve({ ok: !err, out })));
}

/**
 * A new worktree of the repository `cwd` is in, on a new branch from its HEAD. Only on the person's click (`pane.worktree`). Refused, as
 * the status is, for a repository whose own config names a filter driver: the checkout would run it.
 */
export async function addWorktree(cwd: string): Promise<Worktree> {
  if (!(await gitUsable())) throw new Error(WORKTREE_ERRORS.norepo);
  const root = mainWorktree((await git(cwd, ['worktree', 'list', '--porcelain'])).out);
  if (!root) throw new Error(WORKTREE_ERRORS.norepo);
  if (!(await gitSafe(root))) throw new Error(WORKTREE_ERRORS.unsafe);
  for (let n = 1; n <= MAX_N; n++) {
    const w = worktreeFor(root, n);
    if (fs.existsSync(w.path) || (await git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${w.branch}`])).ok) continue;
    if ((await git(cwd, ['worktree', 'add', '-b', w.branch, w.path], ADD_TIMEOUT_MS)).ok) return w;
    break;
  }
  throw new Error(WORKTREE_ERRORS.failed);
}

/** Takes the worktree's folder away; its branch stays. Without `--force`: git refuses when anything in it is changed or untracked. */
export async function removeWorktree(w: Worktree): Promise<void> {
  if (!(await git(w.root, ['worktree', 'remove', w.path], ADD_TIMEOUT_MS)).ok) throw new Error(WORKTREE_ERRORS.dirty);
}
