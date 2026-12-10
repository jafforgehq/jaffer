import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addWorktree, mainWorktree, removeWorktree, worktreeFor, WORKTREE_ERRORS } from '../src/core/session/worktree';

describe('worktree: pure pieces', () => {
  it('reads the main working tree from the first line of `git worktree list --porcelain`', () => {
    expect(mainWorktree('worktree /a/repo\nHEAD abc\nbranch refs/heads/main\n\nworktree /a/repo.worktrees/wt-1\n')).toBe('/a/repo');
    for (const bad of ['', 'fatal: not a git repository', 'worktree relative/path\n', 'HEAD abc\nworktree /a\n']) expect(mainWorktree(bad), bad).toBeUndefined();
  });

  it('stays fast on 8 MB', () => {
    const t0 = performance.now();
    expect(mainWorktree(`worktree /${'a'.repeat(8_000_000)}`)).toBeDefined();
    expect(performance.now() - t0).toBeLessThan(500);
  });

  it('puts the nth worktree beside the repository, on its own branch', () => {
    expect(worktreeFor('/a/repo', 2)).toEqual({ root: '/a/repo', path: '/a/repo.worktrees/wt-2', branch: 'jaffer/wt-2' });
  });
});

describe('worktree: real git, in temporary repositories only', () => {
  let dir: string;
  let repo: string;
  const saved = { global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM };
  const env = () => ({ ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' });
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: env(), stdio: 'ignore' });

  beforeAll(() => {
    process.env.GIT_CONFIG_GLOBAL = '/dev/null';
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jaffer-wt-')));
    repo = path.join(dir, 'repo');
    fs.mkdirSync(path.join(repo, 'sub'), { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'first');
  });
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [k, v] of [['GIT_CONFIG_GLOBAL', saved.global], ['GIT_CONFIG_NOSYSTEM', saved.nosystem]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('refuses outside a repository', async () => {
    await expect(addWorktree(dir)).rejects.toThrow(WORKTREE_ERRORS.norepo);
  });

  it('makes one beside the repository, from a subfolder too, and the next from inside a worktree is a sibling, not nested', async () => {
    const one = await addWorktree(path.join(repo, 'sub'));
    expect(one).toEqual(worktreeFor(repo, 1));
    expect(fs.readFileSync(path.join(one.path, 'a.txt'), 'utf8')).toBe('a\n');
    const two = await addWorktree(one.path);
    expect(two).toEqual(worktreeFor(repo, 2));
  });

  it('does not run the repository\'s post-checkout hook', async () => {
    const mark = path.join(dir, 'hook-ran');
    fs.writeFileSync(path.join(repo, '.git/hooks/post-checkout'), `#!/bin/sh\ntouch '${mark}'\n`, { mode: 0o755 });
    const w = await addWorktree(repo);
    expect(fs.existsSync(w.path)).toBe(true);
    expect(fs.existsSync(mark)).toBe(false);
    fs.rmSync(path.join(repo, '.git/hooks/post-checkout'));
  });

  it('removal keeps a worktree with changes, takes a clean one away and leaves its branch', async () => {
    const w = worktreeFor(repo, 1);
    fs.writeFileSync(path.join(w.path, 'new.txt'), 'x');
    await expect(removeWorktree(w)).rejects.toThrow(WORKTREE_ERRORS.dirty);
    expect(fs.existsSync(path.join(w.path, 'new.txt'))).toBe(true);
    fs.rmSync(path.join(w.path, 'new.txt'));
    await removeWorktree(w);
    expect(fs.existsSync(w.path)).toBe(false);
    expect(() => git(repo, 'show-ref', '--verify', '--quiet', `refs/heads/${w.branch}`)).not.toThrow();
  });

  it('a kept branch name is not taken again', async () => {
    expect((await addWorktree(repo)).branch).not.toBe('jaffer/wt-1');
  });

  it('refuses a repository whose own config names a filter driver, and makes nothing', async () => {
    git(repo, 'config', 'filter.x.smudge', 'cat');
    const before = fs.readdirSync(`${repo}.worktrees`).length;
    await expect(addWorktree(repo)).rejects.toThrow(WORKTREE_ERRORS.unsafe);
    expect(fs.readdirSync(`${repo}.worktrees`).length).toBe(before);
  });
});
