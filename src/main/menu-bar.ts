import { app, clipboard, Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron';
import os from 'node:os';
import type { RpcClient } from '../core/rpc';
import { VERSION } from '../core/version';
import { RELEASE_NOTES } from '../generated/release-notes';
import { TRAY_ICONS } from '../generated/tray-icons';
import type { ClaudeSession } from '../core/claude/watcher';
import type { Conversation } from '../core/claude/history';
import type { GitStatus } from '../core/session/git-status';
import type { DayTotal } from '../shared/claude-cost';
import { historyMenuItems, resumeCommand } from '../shared/history-label';
import { parseNames } from '../shared/history-names';
import { RecentCommands } from '../shared/recent-commands';
import { TrayIconPlayer, trayMenuLines, trayState, trayTitle, type MenuBarTitle, type TrayFrame } from '../shared/tray-state';
import { sleep } from '../shared/util';
import { effectiveSeen, unseenNotes } from '../shared/whats-new';

/** What the menu bar item reads from, and does to, the app (main.ts). */
export interface MenuBarDeps {
  config(): {
    window?: { menuBar?: boolean; menuBarOnly?: boolean; menuBarTitle?: string };
    claude?: { showCost?: boolean };
    history?: { names?: string[] };
    updates?: { seenVersion?: string };
    onboarded?: boolean;
  };
  client(): RpcClient | null;
  /** The Claude sessions of the last `claude.state`, and what today's finished answers cost. */
  sessions(): ClaudeSession[];
  today(): DayTotal | undefined;
  quitting(): boolean;
  visible(): boolean;
  focusMode(): boolean;
  show(): void;
  hide(): void;
  toggle(): void;
  quit(): void;
  /** Runs the window's menu action of this id. */
  menu(id: string): void;
}

/** The menu bar item (Settings → Show Jaffer in the menu bar) and, with it, whether the Dock icon is hidden. */
export function createMenuBar(d: MenuBarDeps) {
  let tray: Tray | null = null;
  let trayPlayer: TrayIconPlayer | null = null;
  /** The Dock icon is hidden (Settings → Only in the menu bar, which needs the menu bar icon). */
  let dockHidden = false;
  /** The last five commands that finished, for the menu (memory only; never a sensitive one). */
  const recentCommands = new RecentCommands();
  /** The newest past Claude conversations for the menu bar's submenu (ids, folders, times and the redacted titles; memory only). Refreshed in the background. */
  let pastConversations: Conversation[] = [];
  let pastBusy: Promise<void> | null = null;
  function refreshPastConversations(): Promise<void> {
    pastBusy ??= (d.client()?.call<{ items?: Conversation[] }>('claude.history', {}, 10_000) ?? Promise.resolve(undefined))
      .then((r) => void (Array.isArray(r?.items) && (pastConversations = r.items)))
      .catch(() => undefined)
      .finally(() => void (pastBusy = null));
    return pastBusy;
  }
  /** Ticks the menu bar text every second, only while it shows the running turn's time and a turn runs. */
  let titleTimer: NodeJS.Timeout | null = null;
  const trayImages = new Map<TrayFrame, Electron.NativeImage>();

  /** A frame of the icon, a template image (macOS tints it for the menu bar) at 1x and 2x. Throws when it cannot be made. */
  function trayImage(frame: TrayFrame): Electron.NativeImage {
    let img = trayImages.get(frame);
    if (!img) {
      img = nativeImage.createEmpty();
      img.addRepresentation({ scaleFactor: 1, dataURL: `data:image/png;base64,${TRAY_ICONS[frame].x1}` });
      img.addRepresentation({ scaleFactor: 2, dataURL: `data:image/png;base64,${TRAY_ICONS[frame].x2}` });
      if (img.isEmpty()) throw new Error(`tray icon ${frame} did not load`);
      img.setTemplateImage(true);
      trayImages.set(frame, img);
    }
    return img;
  }

  /** The icon is there while the setting is on (and not while the app quits); the Dock icon follows; the icon and its text show the state. */
  function syncMenuBar(): void {
    const want = d.config().window?.menuBar !== false && !d.quitting();
    if (want && !tray) {
      try {
        tray = new Tray(trayImage('idle'));
        tray.setToolTip('Jaffer');
        tray.on('click', () => d.toggle());
        tray.on('right-click', (e) => void openTrayMenu(!!e.altKey).catch(() => undefined));
        void refreshPastConversations(); // (the first right click already has the list)
        trayPlayer = new TrayIconPlayer({
          show: (f) => {
            try {
              tray?.setImage(trayImage(f));
            } catch {
              /* the frame before stays */
            }
          },
          setTimer: (fn, ms) => setTimeout(fn, ms),
          clearTimer: (x) => clearTimeout(x as NodeJS.Timeout),
        });
      } catch {
        destroyTray(); // (no icon, no crash: the window and the Dock work as before)
      }
    } else if (!want && tray) destroyTray();
    syncTrayState();
    syncDock();
  }

  function destroyTray(): void {
    trayPlayer?.destroy();
    trayPlayer = null;
    if (titleTimer) clearInterval(titleTimer);
    titleTimer = null;
    tray?.destroy();
    tray = null;
  }

  /** Only in the menu bar hides the Dock icon, and only while the menu bar icon is there to come back to. */
  function syncDock(): void {
    const hide = !!tray && d.config().window?.menuBarOnly === true;
    if (hide === dockHidden || !app.dock) return;
    dockHidden = hide;
    if (hide) app.dock.hide();
    else void app.dock.show();
  }

  /** The icon (idle, working, alert) and the text beside it, from the last `claude.state`. */
  function syncTrayState(): void {
    if (!tray) return;
    trayPlayer?.set(trayState(d.sessions()));
    syncTrayTitle();
  }

  function syncTrayTitle(): void {
    const mode = (d.config().window?.menuBarTitle ?? 'off') as MenuBarTitle;
    tray?.setTitle(trayTitle(mode, { sessions: d.sessions(), today: d.today(), now: Date.now(), showCost: d.config().claude?.showCost !== false }), { fontType: 'monospacedDigit' });
    const tick = !!tray && mode === 'time' && trayState(d.sessions()) !== 'idle';
    if (tick && !titleTimer) titleTimer = setInterval(syncTrayTitle, 1_000);
    else if (!tick && titleTimer) {
      clearInterval(titleTimer);
      titleTimer = null;
    }
  }

  /** The menu, built when it opens (so its status lines are current); with ⌥ held, more lines (and the repository's counts). */
  async function openTrayMenu(alt: boolean): Promise<void> {
    if (!tray) return;
    const git = alt ? await d.client()?.call<{ git?: GitStatus }>('session.info', {}, 1_000).then((i) => i?.git).catch(() => undefined) : undefined;
    if (!tray) return;
    // never block the menu: the last list is used if the daemon is slow (400 ms), and the refresh goes on in the background
    await Promise.race([refreshPastConversations(), sleep(400)]);
    if (!tray) return;
    const visible = d.visible();
    const recent = recentCommands.list();
    const past = historyMenuItems(pastConversations, os.homedir(), Date.now(), parseNames(d.config().history?.names));
    const template: MenuItemConstructorOptions[] = [
      ...trayMenuLines(d.sessions(), Date.now(), { alt, showCost: d.config().claude?.showCost !== false, git }).map((label) => ({ label, click: () => d.show() })),
      { type: 'separator' },
      ...(unseenNotes(RELEASE_NOTES, effectiveSeen({ seenVersion: d.config().updates?.seenVersion, onboarded: d.config().onboarded }, VERSION), VERSION).length
        ? [{ label: `What's New in ${VERSION}`, click: () => { d.show(); d.menu('whats-new'); } } as MenuItemConstructorOptions]
        : []),
      visible ? { label: 'Hide Jaffer', click: () => d.hide() } : { label: 'Show Jaffer', click: () => d.show() },
      {
        label: 'Recent Commands',
        // a click copies the command (nothing is typed): paste it in the terminal
        submenu: recent.length ? recent.map((c) => ({ label: c.label, click: () => clipboard.writeText(c.raw) })) : [{ label: 'No commands yet', enabled: false }],
      },
      // the newest conversations right in the menu (not behind a submenu): a click copies `claude --resume <id>` (nothing is typed), paste it in the terminal
      { type: 'separator' },
      { label: 'Past Claude Conversations', enabled: false },
      ...(past.length
        ? past.map((c): MenuItemConstructorOptions => ({ label: c.label, click: () => { const cmd = resumeCommand(c.id); if (cmd) clipboard.writeText(cmd); } }))
        : [{ label: 'No conversations found', enabled: false } as MenuItemConstructorOptions]),
      { label: 'All Past Conversations…', accelerator: 'Shift+Cmd+O', click: () => { d.show(); d.menu('history'); } },
      { type: 'separator' },
      { label: 'Focus Mode', type: 'checkbox', checked: d.focusMode(), click: () => d.menu('focus-mode') },
      {
        label: 'Settings…',
        click: () => {
          d.show();
          d.menu('settings');
        },
      },
      { type: 'separator' },
      { label: 'Quit Jaffer', click: () => d.quit() },
    ];
    tray.popUpContextMenu(Menu.buildFromTemplate(template));
  }

  return {
    sync: syncMenuBar,
    syncState: syncTrayState,
    destroy: destroyTray,
    refreshPastConversations,
    exists: (): boolean => !!tray,
    dockHidden: (): boolean => dockHidden,
    addCommand: (cmd: string): void => recentCommands.add(cmd),
  };
}
