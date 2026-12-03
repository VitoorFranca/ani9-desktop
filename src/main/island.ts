// The island: the Assistente outside the app, in the notch of the MacBook
// (DESIGN.md, 2026-12-02). It is a window of its own, transparent, above the
// menu bar, that loads the ANI-9 page at /ilha; the page draws the black
// shape that grows out of the notch. Closed, the window is only the size of
// the notch (or of a thin strip at the top middle of a screen without one),
// so it takes nothing from the apps around it; open, it is large and lets
// every click outside the shape go through to the app behind.

import {
  BrowserWindow,
  globalShortcut,
  ipcMain,
  screen,
  type Display,
  type IpcMainEvent,
  type WebContents,
} from "electron";
import { execFile } from "node:child_process";
import {
  CHANNELS,
  islandNoticeActSchema,
  islandPathSchema,
  islandShapeSchema,
  type IslandCommand,
  type IslandDisplay,
} from "../shared/bridge.js";
import { islandBounds, matchScreen, notchOf, type NativeScreen, type Notch } from "./islandGeometry.js";
import type { AppNotice } from "./notices.js";

/** The page has this long to say it is the island; otherwise the island is given up for this run. */
const READY_MS = 30_000;
/** Closed, the strip follows the pointer to the screen it is on, looked up this often. */
const FOLLOW_MS = 1_000;

// JXA (JavaScript for macOS automation) reads the top areas of every screen;
// Electron does not know where the notch is.
const READ_SCREENS = `ObjC.import("AppKit");
const r = (a) => [a.origin.x, a.origin.y, a.size.width, a.size.height];
const list = [];
const screens = $.NSScreen.screens;
for (let i = 0; i < screens.count; i++) {
  const s = screens.objectAtIndex(i);
  list.push({ frame: r(s.frame), left: r(s.auxiliaryTopLeftArea), right: r(s.auxiliaryTopRightArea) });
}
JSON.stringify(list);`;

function readScreens(): Promise<NativeScreen[]> {
  if (process.platform !== "darwin") return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile("osascript", ["-l", "JavaScript", "-e", READ_SCREENS], { timeout: 5_000 }, (error, stdout) => {
      if (error) return resolve([]);
      try {
        const parsed = JSON.parse(stdout) as unknown;
        resolve(Array.isArray(parsed) ? (parsed as NativeScreen[]) : []);
      } catch {
        resolve([]);
      }
    });
  });
}

export interface Island {
  /** The page is up and this account has the Assistente. */
  readonly ready: boolean;
  owns(contents: WebContents): boolean;
  contents(): WebContents | null;
  /** ⌘⇧Espaço or "Ei, Ani": a conversation starts in the island (or ends, if one is on). */
  summon(text: string): void;
  /** Shows a notice in the island; false when the island cannot (then the app shows it as before). */
  notify(notice: AppNotice): boolean;
  dispose(): void;
}

export function createIsland(options: {
  url: string;
  appOrigin: string;
  preload: string;
  version: string;
  onOpenApp: (path: string) => void;
  onMicrophoneSettings: () => void;
  onNoticeAct: (notice: AppNotice, action: "open" | "done") => void;
  /** The island came up or went away (the main page takes "Ei, Ani" back when it goes). */
  onReadyChange: (ready: boolean) => void;
}): Island {
  let win: BrowserWindow | null = null;
  let ready = false;
  let given = false;
  let shape: "closed" | "active" = "closed";
  let talking = false;
  let natives: NativeScreen[] = [];
  let display: Display = screen.getPrimaryDisplay();
  let readyTimer: NodeJS.Timeout | undefined;
  let follow: NodeJS.Timeout | undefined;
  let retry: NodeJS.Timeout | undefined;
  const notices = new Map<string, AppNotice>();

  const notchOn = (on: Display): Notch | null => {
    const main = screen.getPrimaryDisplay();
    const native = matchScreen(on, natives, main.bounds.height);
    return native ? notchOf(native) : null;
  };

  /** Closed, the island waits at the top of the screen the pointer is on: in its notch, or in a thin strip. */
  const homeDisplay = (): Display => screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

  function send(command: IslandCommand) {
    const contents = win?.webContents;
    if (contents && !contents.isDestroyed()) contents.send(CHANNELS.islandCommand, command);
  }

  function describe(on: Display): IslandDisplay {
    const notch = notchOn(on);
    return {
      notch: notch ? { width: notch.width, height: notch.height } : null,
      menuBar: Math.max(24, on.workArea.y - on.bounds.y),
    };
  }

  function place() {
    if (!win || win.isDestroyed()) return;
    win.setBounds(islandBounds(display, notchOn(display), shape));
    // Closed, the window is only the notch: it always takes the pointer (nothing of another app is under it).
    if (shape === "closed") win.setIgnoreMouseEvents(false);
  }

  function moveTo(next: Display) {
    if (next.id === display.id && next.bounds.width === display.bounds.width) return;
    display = next;
    place();
    send({ type: "display", display: describe(display) });
  }

  function startFollowing() {
    clearInterval(follow);
    follow = setInterval(() => {
      if (shape === "closed" && ready) moveTo(homeDisplay());
    }, FOLLOW_MS);
  }

  async function refreshScreens() {
    natives = await readScreens();
    if (shape === "closed") display = homeDisplay();
    place();
    send({ type: "display", display: describe(display) });
  }

  function create() {
    display = homeDisplay();
    win = new BrowserWindow({
      ...islandBounds(display, notchOn(display), "closed"),
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      // It never takes the keyboard from the app the person is using.
      focusable: false,
      type: "panel",
      // Up at the very top, over the menu bar.
      enableLargerThanScreen: true,
      alwaysOnTop: true,
      title: "Ilha do ANI-9",
      webPreferences: {
        preload: options.preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // The island hears "Ei, Ani" and counts the Foco down while nobody looks at it.
        backgroundThrottling: false,
        spellcheck: false,
        additionalArguments: [`--ani9-version=${options.version}`],
      },
    });
    const current = win;
    current.setAlwaysOnTop(true, "status");
    current.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    const contents = current.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event) => {
      let target: URL | null = null;
      try {
        target = new URL(event.url);
      } catch {
        // Not an address: it simply stays.
      }
      // The island may load itself again (after signing in again, a new version of the site).
      if (target?.origin === options.appOrigin && target.pathname === "/ilha") return;
      event.preventDefault();
      // The page goes to the login when the session ends: the island asks the person instead.
      if (target?.origin === options.appOrigin && target.pathname === "/login") send({ type: "expired" });
    });
    contents.on("did-finish-load", () => {
      send({ type: "display", display: describe(display) });
      clearTimeout(readyTimer);
      readyTimer = setTimeout(() => {
        // A page that never says it is the island (an older site) is not left running.
        if (!ready) giveUp();
      }, READY_MS);
    });
    contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      clearTimeout(retry);
      retry = setTimeout(() => !contents.isDestroyed() && void contents.loadURL(options.url), 60_000);
    });
    contents.on("render-process-gone", () => {
      setReady(false);
      setTimeout(() => !contents.isDestroyed() && contents.reload(), 2_000);
    });
    current.on("closed", () => {
      if (win === current) win = null;
      setReady(false);
    });
    void contents.loadURL(options.url);
    void refreshScreens();
    startFollowing();
  }

  function setReady(value: boolean) {
    if (ready === value) return;
    ready = value;
    options.onReadyChange(value);
  }

  function giveUp() {
    given = true;
    setReady(false);
    clearInterval(follow);
    setTalking(false);
    const current = win;
    win = null;
    current?.destroy();
  }

  function setTalking(on: boolean) {
    if (talking === on) return;
    talking = on;
    // Esc ends the conversation, from any app, only while one is on.
    if (on) globalShortcut.register("Escape", () => send({ type: "escape" }));
    else globalShortcut.unregister("Escape");
  }

  const fromIsland = (event: IpcMainEvent) => {
    const frame = event.senderFrame;
    return (
      !!win &&
      event.sender === win.webContents &&
      !!frame &&
      frame.parent === null &&
      frame.origin === options.appOrigin
    );
  };

  ipcMain.on(CHANNELS.islandReady, (event, enabled: unknown) => {
    if (!fromIsland(event)) return;
    clearTimeout(readyTimer);
    if (enabled !== true) return giveUp();
    send({ type: "display", display: describe(display) });
    setReady(true);
    if (win && !win.isVisible()) win.showInactive();
  });
  ipcMain.on(CHANNELS.islandShape, (event, value: unknown) => {
    const parsed = islandShapeSchema.safeParse(value);
    if (!fromIsland(event) || !parsed.success || parsed.data === shape) return;
    shape = parsed.data;
    place();
    // Open, clicks outside the shape go to the app behind until the page says the pointer is on it.
    if (shape === "active") win?.setIgnoreMouseEvents(true, { forward: true });
  });
  ipcMain.on(CHANNELS.islandInteractive, (event, on: unknown) => {
    if (!fromIsland(event) || shape !== "active") return;
    if (on === true) win?.setIgnoreMouseEvents(false);
    else win?.setIgnoreMouseEvents(true, { forward: true });
  });
  ipcMain.on(CHANNELS.islandTalking, (event, on: unknown) => {
    if (fromIsland(event)) setTalking(on === true);
  });
  ipcMain.on(CHANNELS.islandOpenApp, (event, path: unknown) => {
    const parsed = islandPathSchema.safeParse(path);
    if (fromIsland(event) && parsed.success) options.onOpenApp(parsed.data);
  });
  ipcMain.on(CHANNELS.islandMicSettings, (event) => {
    if (fromIsland(event)) options.onMicrophoneSettings();
  });
  ipcMain.on(CHANNELS.islandNoticeAct, (event, tag: unknown, action: unknown) => {
    const parsed = islandNoticeActSchema.safeParse([tag, action]);
    if (!fromIsland(event) || !parsed.success) return;
    const [noticeTag, act] = parsed.data;
    const notice = notices.get(noticeTag);
    notices.delete(noticeTag);
    if (notice && act !== "dismiss") options.onNoticeAct(notice, act);
  });

  const onScreens = () => void refreshScreens();
  screen.on("display-added", onScreens);
  screen.on("display-removed", onScreens);
  screen.on("display-metrics-changed", onScreens);

  create();

  return {
    get ready() {
      return ready && !given && !!win;
    },
    owns: (contents) => !!win && !win.isDestroyed() && contents === win.webContents,
    contents: () => (win && !win.isDestroyed() ? win.webContents : null),
    summon(text) {
      if (!ready || !win) return;
      // It comes down on the screen the person is looking at.
      if (shape === "closed") moveTo(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()));
      send({ type: "summon", text });
    },
    notify(notice) {
      if (!ready || !win) return false;
      notices.set(notice.tag, notice);
      // Only the latest few wait for an answer.
      while (notices.size > 5) notices.delete(notices.keys().next().value as string);
      if (shape === "closed") moveTo(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()));
      send({
        type: "notice",
        notice: {
          tag: notice.tag,
          title: notice.title,
          ...(notice.body ? { body: notice.body } : {}),
          done: !!notice.taskId,
        },
      });
      return true;
    },
    dispose() {
      clearInterval(follow);
      clearTimeout(readyTimer);
      clearTimeout(retry);
      setTalking(false);
      screen.removeListener("display-added", onScreens);
      screen.removeListener("display-removed", onScreens);
      screen.removeListener("display-metrics-changed", onScreens);
      win?.destroy();
      win = null;
    },
  };
}
