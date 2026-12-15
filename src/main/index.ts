// ANI-9 for macOS: the ANI-9 web app in its own window, plus what a browser
// tab cannot do — notices with the window closed, the number on the Dock,
// native menus, links opening in the browser and a new-version notice. The
// interface comes from the web, so each web deploy reaches the app on the
// next load; there is no domain logic here.

import {
  BrowserWindow,
  Menu,
  app,
  dialog,
  globalShortcut,
  ipcMain,
  nativeTheme,
  net,
  powerSaveBlocker,
  screen,
  session,
  shell,
  systemPreferences,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents,
} from "electron";
import { execFile } from "node:child_process";
import { accessSync, constants, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  CHANNELS,
  DEFAULT_CHANNEL,
  assistantAttachmentsSchema,
  assistantChannelSchema,
  assistantStartSchema,
  assistantTextSchema,
  badgeSchema,
  badgeText,
  generationSchema,
  noticeSchema,
  voiceAudioSchema,
  voiceSaySchema,
  type AssistantEvent,
  type VoiceEvent,
} from "../shared/bridge.js";
import { createAssistantHost, type AssistantHost } from "./assistant.js";
import { claudeCandidates, engineEnv } from "./assistantProfile.js";
import { createGithubTools, fileRepoStore, ghCandidates, ghEnv, type Answer, type RepoStore } from "./github.js";
import { createLocalTools, type LocalTools } from "./localTools.js";
import { createWriterTools } from "./writer.js";
import { createWriter } from "./writerEngine.js";
import { createIsland, type Island } from "./island.js";
import { createVoiceHost, type VoiceHost } from "./voice.js";
import { buildMenu } from "./menu.js";
import { appPathUrl, externalAction, isAppUrl, profileFolder, resolveAppUrl } from "./navigation.js";
import { createNotifier, type AppNotice } from "./notices.js";
import { RELEASES_URL, REPOSITORY, checkForUpdate, type Release } from "./updates.js";
import { MIN_SIZE, sanitizeState } from "./windowState.js";

const APP_NAME = "ANI-9";
/** Calls the Assistente from any app: in the island, or in the window when the ANI-9 is in front. */
const SUMMON_SHORTCUT = "CommandOrControl+Shift+Space";
const DAY_MS = 24 * 60 * 60 * 1000;
/** How long a question of the Assistente stays on the screen before it counts as not answered. */
const CONFIRM_MS = 4 * 60_000;
/** Permissions the ANI-9 page may use; notices go through the bridge, not web notifications. */
const ALLOWED_PERMISSIONS = new Set(["clipboard-sanitized-write", "fullscreen"]);

const appUrl = resolveAppUrl(process.env.ANI9_DESKTOP_URL);
const appOrigin = appUrl.origin;
const version = app.getVersion();
const here = __dirname;
const files = {
  preload: join(here, "preload.js"),
  noticePreload: join(here, "aviso-preload.js"),
  noticeHtml: join(here, "static", "aviso.html"),
  islandPreload: join(here, "ilha-preload.js"),
  offlineHtml: join(here, "static", "offline.html"),
};

let win: BrowserWindow | null = null;
let quitting = false;
let update: Release | null = null;
/** The channels the page in the window handles itself (reset on every full page load). */
let listening = new Set<string>();
/** The Assistente in the notch (island.ts); null until the app starts, or where it is given up. */
let island: Island | null = null;
/** Which page (the window's or the island's) holds each conversation with the engine. */
const channelPage = new Map<string, WebContents>();
/** The page that uses the voice now: it alone sends audio and hears the answers. */
let voicePage: WebContents | null = null;

app.setName(APP_NAME);
const folder = profileFolder(APP_NAME, process.env.ANI9_DESKTOP_URL, process.env.ANI9_DESKTOP_PROFILE);
if (folder !== APP_NAME) app.setPath("userData", join(app.getPath("appData"), folder));

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
  void app.whenReady().then(start);
}

function stateFile() {
  return join(app.getPath("userData"), "janela.json");
}

function readState() {
  try {
    return JSON.parse(readFileSync(stateFile(), "utf8")) as unknown;
  } catch {
    return null;
  }
}

function saveState() {
  if (!win || win.isDestroyed()) return;
  try {
    mkdirSync(dirname(stateFile()), { recursive: true });
    writeFileSync(stateFile(), JSON.stringify({ bounds: win.getNormalBounds(), maximized: win.isMaximized() }));
  } catch {
    // Only the window position is lost.
  }
}

/** Links that leave the app: web and e-mail in the default browser, the rest nowhere. */
function openOutside(url: string) {
  if (externalAction(url) === "open") void shell.openExternal(url);
}

function showWindow() {
  if (!win || win.isDestroyed()) createWindow();
  else {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
}

/** Opens a screen of the app: inside the page when it handles it, otherwise by loading the address. */
function go(path: string) {
  const full = appPathUrl(path, appOrigin);
  if (!full) return;
  showWindow();
  const contents = win?.webContents;
  if (!contents) return;
  if (listening.has(CHANNELS.navigate) && isAppUrl(contents.getURL(), appOrigin))
    contents.send(CHANNELS.navigate, path);
  else void contents.loadURL(full);
}

/** Messages count only from the ANI-9 page in the main window (its top frame). */
function fromApp(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  return !!win && event.sender === win.webContents && !!frame && frame.parent === null && frame.origin === appOrigin;
}

/** The Assistente and its voice also answer the island, the ANI-9 page in the notch. */
function fromPage(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  if (fromApp(event)) return true;
  const frame = event.senderFrame;
  return !!island?.owns(event.sender) && !!frame && frame.parent === null && frame.origin === appOrigin;
}

/** The ANI-9 pages that are up: the window's and the island's. */
function pages(): WebContents[] {
  return [win?.webContents, island?.contents()].filter(
    (contents): contents is WebContents =>
      !!contents && !contents.isDestroyed() && isAppUrl(contents.getURL(), appOrigin),
  );
}

function sendVoice(contents: WebContents | null | undefined, event: VoiceEvent) {
  if (contents && !contents.isDestroyed() && isAppUrl(contents.getURL(), appOrigin))
    contents.send(CHANNELS.voiceEvent, event);
}

/** "Ei, Ani" is heard by the island while it is up; otherwise by the window's page. */
const wakeHere = (contents: WebContents) => !island?.ready || island.owns(contents);

/** Tells each page whether the voice is ready, and whether "Ei, Ani" is its to hear. */
async function broadcastVoiceStatus() {
  const status = await voice.status();
  for (const page of pages()) sendVoice(page, { type: "status", status: { ...status, wakeHere: wakeHere(page) } });
}

/**
 * ⌘⇧Espaço or "Ei, Ani" (with what was said after the name). With the ANI-9
 * in front, the orb of the window answers; otherwise the island does. Without
 * the island (an older site, an account without the Assistente), the window
 * comes to the front, as before.
 */
function summon(text: string) {
  const front = !!win && !win.isDestroyed() && win.isVisible() && win.isFocused();
  if (!front && island?.ready) return island.summon(text);
  if (!front) showWindow();
  sendVoice(win?.webContents, { type: "wake", text });
}

function createWindow() {
  const state = sanitizeState(
    readState(),
    screen.getAllDisplays().map((display) => display.workArea),
  );
  win = new BrowserWindow({
    ...state.bounds,
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    show: false,
    title: APP_NAME,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1a1915" : "#f6f2e7",
    webPreferences: {
      preload: files.preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // The Rotina reminders run on the page's clock, also with the window closed.
      backgroundThrottling: false,
      spellcheck: true,
      additionalArguments: [`--ani9-version=${version}`],
    },
  });
  const current = win;
  if (state.maximized) current.maximize();
  const reveal = () => {
    if (!current.isDestroyed() && !current.isVisible()) current.show();
  };
  current.once("ready-to-show", reveal);
  setTimeout(reveal, 4000);

  let saveTimer: NodeJS.Timeout | undefined;
  const saveSoon = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveState, 500);
  };
  current.on("resize", saveSoon);
  current.on("move", saveSoon);

  // Closing hides: the app stays open (in the Dock) so reminders keep coming. ⌘Q quits.
  current.on("close", (event) => {
    saveState();
    if (quitting) return;
    event.preventDefault();
    if (current.isFullScreen()) {
      current.once("leave-full-screen", () => current.hide());
      current.setFullScreen(false);
    } else current.hide();
  });
  current.on("closed", () => {
    if (win === current) win = null;
  });

  const contents = current.webContents;
  contents.on("did-navigate", () => {
    listening = new Set();
    // A full page load forgets the window's conversations; their engines go with them (the island's stay).
    for (const [channel, page] of channelPage) {
      if (page !== contents) continue;
      channelPage.delete(channel);
      assistant?.stop(channel);
    }
  });
  contents.on("will-navigate", (event) => {
    if (isAppUrl(event.url, appOrigin)) return;
    event.preventDefault();
    openOutside(event.url);
  });
  contents.on("will-redirect", (event) => {
    if (!event.isMainFrame || isAppUrl(event.url, appOrigin)) return;
    event.preventDefault();
    openOutside(event.url);
  });
  contents.setWindowOpenHandler(({ url }) => {
    // A link to another screen of the ANI-9 opens in this window; other sites in the browser.
    if (isAppUrl(url, appOrigin)) void contents.loadURL(url);
    else openOutside(url);
    return { action: "deny" };
  });
  contents.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
    // -3: the load was replaced by another one, not a failure.
    if (!isMainFrame || code === -3 || !isAppUrl(url, appOrigin)) return;
    void contents.loadFile(files.offlineHtml, { query: { url } });
  });
  contents.on("render-process-gone", (_event, details) => {
    if (details.reason !== "clean-exit") setTimeout(() => !contents.isDestroyed() && contents.reload(), 1000);
  });

  void contents.loadURL(appUrl.href);
}

function setOpenAtLogin(on: boolean) {
  app.setLoginItemSettings({ openAtLogin: on });
  const settings = app.getLoginItemSettings();
  if (on && settings.status === "requires-approval") {
    void dialog.showMessageBox({
      type: "info",
      message: "Falta aprovar nos Ajustes do Sistema",
      detail: "Abra Ajustes do Sistema → Geral → Itens de Início e ative o ANI-9.",
    });
  }
  refreshMenu();
}

function refreshMenu() {
  Menu.setApplicationMenu(
    buildMenu({
      appName: APP_NAME,
      devTools: !app.isPackaged,
      openAtLogin: app.getLoginItemSettings().openAtLogin,
      update,
      assistantRepos: assistantRepos?.list() ?? [],
      removeAssistantRepo: (repo) => assistantRepos?.remove(repo),
      go,
      back: () => win?.webContents.navigationHistory.goBack(),
      forward: () => win?.webContents.navigationHistory.goForward(),
      checkForUpdates: () => void lookForUpdate(true),
      downloadUpdate: () => update && void shell.openExternal(update.url),
      setOpenAtLogin,
      openWebsite: () => void shell.openExternal(appUrl.href),
      openReleases: () => void shell.openExternal(RELEASES_URL),
      openSource: () => void shell.openExternal(`https://github.com/${REPOSITORY}`),
    }),
  );
}

let notifier: ReturnType<typeof createNotifier>;
let assistant: AssistantHost;
let voice: VoiceHost;
/** The tools of this Mac's own the Assistente may use (GitHub, through `gh`); null when they could not start. */
let localTools: LocalTools | null = null;
/** The GitHub repositories the person let the Assistente work on. */
let assistantRepos: RepoStore | null = null;
/** What the Assistente is writing for a pull request, in folders that go away when the app quits. */
let writer: { dispose(): void } | null = null;

function assistantDir() {
  return join(app.getPath("userData"), "assistente");
}

/** Each conversation is heard only by the page that holds it (the window's or the island's). */
function emitAssistant(event: AssistantEvent) {
  const holder = channelPage.get(event.channel ?? DEFAULT_CHANNEL);
  const contents = holder && !holder.isDestroyed() ? holder : win?.webContents;
  if (contents && !contents.isDestroyed() && isAppUrl(contents.getURL(), appOrigin))
    contents.send(CHANNELS.assistantEvent, event);
}

function findProgram(candidates: string[]): string | null {
  for (const path of candidates) {
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      // Try the next place.
    }
  }
  return null;
}

const findGh = () => findProgram(ghCandidates(homedir()));

/**
 * Runs the `gh` of this Mac, signed in by the person: no shell, outside any
 * repository, with a time limit. `input` is the body of a request, read by
 * `gh` from its input and never put on the command line.
 */
function runGh(args: string[], input?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const path = findGh();
  if (!path) return Promise.resolve({ code: 127, stdout: "", stderr: "a gh não está instalada neste Mac" });
  const cwd = join(assistantDir(), "vazio");
  mkdirSync(cwd, { recursive: true });
  return new Promise((resolve) => {
    const child = execFile(
      path,
      args,
      { cwd, env: ghEnv(process.env), timeout: 30_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) return resolve({ code: 0, stdout, stderr });
        const code = typeof error.code === "number" ? error.code : 1;
        const why = error.killed
          ? "a gh demorou demais para responder"
          : error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
            ? "a resposta do GitHub é grande demais para ler de uma vez"
            : "";
        resolve({ code, stdout, stderr: stderr || why });
      },
    );
    child.stdin?.on("error", () => {
      // `gh` closed before reading: its exit tells the rest.
    });
    child.stdin?.end(input ?? "");
  });
}

/** The same `gh`, for an answer that is not text: the copy of a repository the Assistente will write on. */
function downloadGh(args: string[]): Promise<{ code: number; data: Buffer; stderr: string }> {
  const path = findGh();
  if (!path) return Promise.resolve({ code: 127, data: Buffer.alloc(0), stderr: "a gh não está instalada neste Mac" });
  const cwd = join(assistantDir(), "vazio");
  mkdirSync(cwd, { recursive: true });
  return new Promise((resolve) => {
    const child = execFile(
      path,
      args,
      { cwd, env: ghEnv(process.env), timeout: 120_000, maxBuffer: 100 * 1024 * 1024, encoding: "buffer" },
      (error, stdout, stderr) => {
        const told = stderr.toString("utf8").slice(-2000);
        if (!error) return resolve({ code: 0, data: stdout, stderr: told });
        resolve({
          code: typeof error.code === "number" ? error.code : 1,
          data: Buffer.alloc(0),
          stderr: told || (error.killed ? "a gh demorou demais para responder" : "o repositório é grande demais"),
        });
      },
    );
    child.stdin?.end();
  });
}

let asking = false;
/**
 * The person's yes to something the Assistente wants to do on GitHub: a
 * notice of the system, opened by the app itself, which neither the model nor
 * the page can answer. One at a time.
 */
async function askOnScreen(ask: { message: string; detail: string; yes: string }, ended: AbortSignal): Promise<Answer> {
  if (asking) return "ocupado";
  if (ended.aborted) return "sem-resposta";
  asking = true;
  // The question goes away when nobody answers in time, and when the conversation that asked is over
  // (the page loaded again, the answer was stopped): a yes must never land where nothing records it.
  const giveUp = AbortSignal.any([AbortSignal.timeout(CONFIRM_MS), ended]);
  try {
    // On the window: on macOS a notice without one cannot be taken back when nobody answers.
    showWindow();
    app.focus({ steal: true });
    if (!win || win.isDestroyed()) return "sem-resposta";
    const { response } = await dialog.showMessageBox(win, {
      type: "question",
      message: ask.message,
      detail: ask.detail,
      buttons: [ask.yes, "Cancelar"],
      // Return and Esc both cancel: a yes is always a click on its own button.
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      signal: giveUp,
    });
    if (giveUp.aborted) return "sem-resposta";
    return response === 0 ? "sim" : "nao";
  } catch {
    return "sem-resposta";
  } finally {
    asking = false;
  }
}

async function lookForUpdate(asked: boolean) {
  try {
    const found = await checkForUpdate(version, (url, init) => net.fetch(url, init));
    if (!found) {
      if (asked) {
        await dialog.showMessageBox({
          type: "info",
          message: "Você já tem a versão mais nova.",
          detail: `${APP_NAME} ${version}`,
        });
      }
      return;
    }
    const isNew = update?.version !== found.version;
    update = found;
    refreshMenu();
    if (asked) {
      const { response } = await dialog.showMessageBox({
        type: "info",
        message: `A versão ${found.version} está disponível.`,
        detail: `Você usa a ${version}. O app não se atualiza sozinho: baixe a versão nova e arraste para Aplicativos, substituindo a atual.`,
        buttons: ["Baixar", "Agora não"],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0) void shell.openExternal(found.url);
    } else if (isNew) {
      notifier.notify({
        tag: "atualizacao",
        title: `Versão ${found.version} do app disponível`,
        body: "Abra para baixar. O app não se atualiza sozinho.",
        link: found.url,
      });
    }
  } catch {
    if (asked) {
      await dialog.showMessageBox({
        type: "warning",
        message: "Não deu para procurar atualizações agora.",
        detail: "Confira a conexão e tente de novo.",
      });
    }
  }
}

function openNotice(notice: AppNotice) {
  if (notice.link) {
    if (notice.link.startsWith(`${RELEASES_URL}/`)) void shell.openExternal(notice.link);
    return;
  }
  go(notice.url ?? "/");
}

function finishTask(taskId: string) {
  const contents = win?.webContents;
  if (contents && listening.has(CHANNELS.taskDone)) contents.send(CHANNELS.taskDone, taskId);
  // A page that cannot finish it here shows the task instead.
  else go("/rotina");
}

function guardSession() {
  const ses = session.defaultSession;
  // The microphone, for the Assistente's voice: the ANI-9 page may ask for sound, never the camera.
  const audioOnly = (details: { mediaTypes?: string[] }) =>
    (details.mediaTypes ?? []).length > 0 && (details.mediaTypes ?? []).every((type) => type === "audio");
  ses.setPermissionRequestHandler((_contents, permission, callback, details) => {
    const allowed =
      ALLOWED_PERMISSIONS.has(permission) ||
      (permission === "media" && audioOnly(details as { mediaTypes?: string[] }));
    callback(allowed && isAppUrl(details.requestingUrl, appOrigin));
  });
  ses.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => {
    const allowed =
      ALLOWED_PERMISSIONS.has(permission) ||
      (permission === "media" && (details as { mediaType?: string }).mediaType === "audio");
    return allowed && isAppUrl(requestingOrigin, appOrigin);
  });
  // The login is a cookie that lasts weeks: write it to disk as soon as it
  // changes, so quitting (or the app being closed by the system) right after
  // signing in does not lose it.
  ses.cookies.on("changed", (_event, cookie) => {
    if (cookie.name === "session") void ses.cookies.flushStore();
  });
  ses.on("will-download", (_event, item) => {
    item.setSaveDialogOptions({ title: "Salvar", defaultPath: join(app.getPath("downloads"), item.getFilename()) });
  });
}

function listen() {
  ipcMain.on(CHANNELS.notify, (event, payload: unknown) => {
    if (!fromApp(event)) return;
    const notice = noticeSchema.safeParse(payload);
    if (notice.success) notifier.notify(notice.data);
  });
  ipcMain.on(CHANNELS.setBadge, (event, payload: unknown) => {
    if (!fromApp(event)) return;
    const count = badgeSchema.safeParse(payload);
    if (count.success) app.dock?.setBadge(badgeText(count.data));
  });
  ipcMain.on(CHANNELS.listening, (event, channel: unknown) => {
    if (!fromApp(event)) return;
    if (channel === CHANNELS.navigate || channel === CHANNELS.taskDone) listening.add(channel);
  });

  // The Assistente: the page asks, the app runs the Claude Code installed here (see assistant.ts).
  ipcMain.handle(CHANNELS.assistantStatus, (event) =>
    fromPage(event) ? assistant.status() : { state: "error", detail: "origem" },
  );
  ipcMain.handle(CHANNELS.assistantGenerate, (event, payload: unknown) => {
    if (!fromPage(event)) return { ok: false, error: "origem" };
    const request = generationSchema.safeParse(payload);
    return request.success ? assistant.generate(request.data) : { ok: false, error: "pedido inválido" };
  });
  ipcMain.handle(CHANNELS.assistantStart, (event, payload: unknown) => {
    if (!fromPage(event)) return { ok: false, error: "origem" };
    const config = assistantStartSchema.safeParse(payload);
    if (!config.success) return { ok: false, error: "pedido inválido" };
    channelPage.set(config.data.channel ?? DEFAULT_CHANNEL, event.sender);
    return assistant.start(config.data);
  });
  // A channel only ever names one of the app's own engines; one that is not a valid name is ignored.
  const channelOf = (value: unknown): { ok: true; channel: string | undefined } | { ok: false } => {
    if (value === undefined || value === null) return { ok: true, channel: undefined };
    const parsed = assistantChannelSchema.safeParse(value);
    return parsed.success ? { ok: true, channel: parsed.data } : { ok: false };
  };
  ipcMain.on(CHANNELS.assistantSend, (event, payload: unknown, channel: unknown, files: unknown) => {
    if (!fromPage(event)) return;
    const text = assistantTextSchema.safeParse(payload);
    const to = channelOf(channel);
    const attachments = assistantAttachmentsSchema.safeParse(files ?? []);
    if (!text.success || !to.ok || !attachments.success) return;
    channelPage.set(to.channel ?? DEFAULT_CHANNEL, event.sender);
    assistant.send(text.data, to.channel, attachments.data);
  });
  ipcMain.on(CHANNELS.assistantInterrupt, (event, channel: unknown) => {
    const to = channelOf(channel);
    if (fromPage(event) && to.ok) assistant.interrupt(to.channel);
  });
  ipcMain.on(CHANNELS.assistantStop, (event, channel: unknown) => {
    const to = channelOf(channel);
    if (fromPage(event) && to.ok) assistant.stop(to.channel);
  });

  // The Assistente's voice (voice.ts): the page sends what the microphone hears and plays what comes back.
  ipcMain.handle(CHANNELS.voiceStatus, async (event) =>
    fromPage(event)
      ? { ...(await voice.status()), wakeHere: wakeHere(event.sender) }
      : { state: "error", detail: "origem" },
  );
  ipcMain.handle(CHANNELS.voiceInstall, (event) =>
    fromPage(event) ? voice.install() : { ok: false, error: "origem" },
  );
  ipcMain.handle(CHANNELS.voiceListen, async (event) => {
    if (!fromPage(event)) return { ok: false, error: "origem" };
    voicePage = event.sender;
    // macOS asks the person once; after a no, only System Settings gives it back.
    if (process.platform === "darwin" && systemPreferences.getMediaAccessStatus("microphone") !== "granted") {
      const granted = await systemPreferences.askForMediaAccess("microphone").catch(() => false);
      if (!granted) return { ok: false, error: "microfone" };
    }
    return voice.listen();
  });
  ipcMain.on(CHANNELS.voiceAudio, (event, payload: unknown) => {
    const samples = voiceAudioSchema.safeParse(payload);
    // Only the page that uses the voice now is heard: two microphones never mix.
    if (fromPage(event) && event.sender === voicePage && samples.success) voice.audio(samples.data);
  });
  const ownsVoice = (event: IpcMainEvent) => fromPage(event) && (event.sender === voicePage || voicePage === null);
  ipcMain.on(CHANNELS.voiceStop, (event) => ownsVoice(event) && voice.stop());
  ipcMain.on(CHANNELS.voiceCancel, (event) => ownsVoice(event) && voice.cancel());
  ipcMain.on(CHANNELS.voiceSay, (event, id: unknown, text: unknown) => {
    const said = voiceSaySchema.safeParse([id, text]);
    if (!fromPage(event) || !said.success) return;
    voicePage = event.sender;
    voice.say(said.data[0], said.data[1]);
  });
  ipcMain.on(CHANNELS.voiceHush, (event) => ownsVoice(event) && voice.hush());
  ipcMain.on(CHANNELS.voiceWake, (event, on: unknown) => {
    if (!fromPage(event)) return;
    if (on === true) {
      // "Ei, Ani" belongs to one page (the island, while it is up).
      if (!wakeHere(event.sender)) return;
      voicePage = event.sender;
      voice.wake(true);
    } else if (event.sender === voicePage) voice.wake(false);
  });
  // A conversation took the microphone or gave it back: the other page's "Ei, Ani" waits meanwhile.
  ipcMain.on(CHANNELS.voiceBusy, (event, on: unknown) => {
    if (!fromPage(event)) return;
    for (const page of pages()) if (page !== event.sender) sendVoice(page, { type: "busy", on: on === true });
  });
}

function start() {
  app.setAboutPanelOptions({
    applicationName: APP_NAME,
    applicationVersion: version,
    version: `Electron ${process.versions.electron}`,
    copyright: "Código aberto (MIT)",
  });
  // No other page may embed or open anything from the app.
  app.on("web-contents-created", (_event, contents: WebContents) => {
    contents.on("will-attach-webview", (event) => event.preventDefault());
  });
  notifier = createNotifier({
    preload: files.noticePreload,
    html: files.noticeHtml,
    onOpen: openNotice,
    onDone: finishTask,
    // Notices come down from the notch while the island is up (DESIGN.md, 2026-12-02).
    viaIsland: (notice) => island?.notify(notice) ?? false,
  });
  // The Assistente on GitHub: only the repositories the person allowed, and no change without their yes on the screen.
  assistantRepos = fileRepoStore(join(assistantDir(), "repositorios.json"), () => refreshMenu());
  const github = { run: runGh, repos: assistantRepos, confirm: askOnScreen };
  // What it writes is written by a second session of Claude Code, with tools for files only, on a copy in a
  // folder of the app's; it reaches GitHub only with the person's yes, and never on the main branch.
  let writingAwake: number | null = null;
  const writing = createWriterTools({
    ...github,
    download: downloadGh,
    write: createWriter({
      find: () => findProgram(claudeCandidates(homedir())),
      env: () => engineEnv(process.env),
    }),
    workDir: join(assistantDir(), "escritas"),
    onWriting: (writing) => {
      if (writing && writingAwake === null) writingAwake = powerSaveBlocker.start("prevent-app-suspension");
      else if (!writing && writingAwake !== null) {
        powerSaveBlocker.stop(writingAwake);
        writingAwake = null;
      }
    },
  });
  writer = writing;
  const tools = createLocalTools({
    tools: [...createGithubTools(github), ...writing.tools],
    onAction: (channel, action) => emitAssistant({ type: "local", ...action, channel }),
  });
  void tools.listen().then(
    () => {
      localTools = tools;
    },
    () => console.warn("ANI-9: as ferramentas deste Mac não abriram."),
  );
  // An answer may take minutes (a whole module of a roadmap): the Mac does not sleep in the middle of one.
  let awake: number | null = null;
  assistant = createAssistantHost({
    appOrigin,
    dataDir: assistantDir(),
    // Only on a Mac with the `gh`: without it these tools could do nothing.
    local: {
      open: (channel, model) => (localTools && findGh() ? localTools.open(channel, model) : null),
      close: (token) => localTools?.close(token),
    },
    onAnswering: (count) => {
      if (count > 0 && awake === null) awake = powerSaveBlocker.start("prevent-app-suspension");
      else if (count === 0 && awake !== null) {
        powerSaveBlocker.stop(awake);
        awake = null;
      }
    },
    emit: emitAssistant,
  });
  voice = createVoiceHost({
    binary: app.isPackaged
      ? join(process.resourcesPath, "ani9-voz")
      : join(app.getAppPath(), "native", "voz", "target", "release", "ani9-voz"),
    // The models are the same for every profile of the app (installed, development): kept once.
    modelsDir: join(app.getPath("appData"), APP_NAME, "modelos-de-voz"),
    emit: (event) => {
      // "Ei, Ani": the island answers, or the window when the ANI-9 is in front.
      if (event.type === "wake") return summon(event.text);
      if (event.type === "status") {
        for (const page of pages())
          sendVoice(page, { ...event, status: { ...event.status, wakeHere: wakeHere(page) } });
        return;
      }
      sendVoice(voicePage && !voicePage.isDestroyed() ? voicePage : win?.webContents, event);
    },
  });
  guardSession();
  listen();
  refreshMenu();
  createWindow();

  island = createIsland({
    url: new URL("/ilha", appUrl).href,
    appOrigin,
    preload: files.islandPreload,
    version,
    onOpenApp: go,
    onMicrophoneSettings: () =>
      void shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"),
    onNoticeAct: (notice, action) => {
      if (action === "open") openNotice(notice);
      else if (notice.taskId) finishTask(notice.taskId);
    },
    onReadyChange: () => void broadcastVoiceStatus(),
  });
  // ⌘⇧Espaço, from any app. Another app may already have it: then only ⌘J (in the window) and "Ei, Ani" call.
  if (!globalShortcut.register(SUMMON_SHORTCUT, () => summon(""))) console.warn("ANI-9: ⌘⇧Espaço já é de outro app.");

  setTimeout(() => void lookForUpdate(false), 15_000);
  setInterval(() => void lookForUpdate(false), DAY_MS);
}

app.on("before-quit", () => {
  quitting = true;
  void session.defaultSession.cookies.flushStore();
  globalShortcut.unregisterAll();
  island?.dispose();
  voice?.dispose();
  assistant?.dispose();
  localTools?.dispose();
  writer?.dispose();
});
app.on("activate", () => showWindow());
// The app stays open without windows (reminders); only ⌘Q quits.
app.on("window-all-closed", () => {});
