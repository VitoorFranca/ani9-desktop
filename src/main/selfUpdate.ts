// The app replaces itself with a newer release. Electron's own updater needs
// an Apple signature, which this app does not have, so the same job is done
// with what macOS ships: the release's .zip is downloaded, checked against
// the SHA-256 the release publishes, opened with `ditto`, checked again (the
// same app, the version the release says, the signature intact) and put in
// the place of the running app by a shell script, once the app has quit. If
// the new version does not open, the script puts the previous one back.
//
// Nothing here talks to Electron: index.ts gives it the network, the
// programs and the clock, and the tests give it stand-ins.

import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import { checkForUpdate, isNewer, parseVersion, type Feed, type Release } from "./updates.js";

/** Where the running app is, when it can replace itself there. */
export type Place =
  | { ok: true; bundle: string }
  /** desenvolvimento: not a packaged app. lugar: opened from the disk image or the downloads folder. permissao: the folder cannot be written. */
  | { ok: false; why: "desenvolvimento" | "lugar" | "permissao" };

/** Why a newer release is left for the person to download. */
export type Manual =
  | Exclude<Place, { ok: true }>["why"]
  /** release: it has no .zip. espaco: the disk is full. rede: the download failed, and is tried again. falhas: it failed for good. */
  | "release"
  | "espaco"
  | "rede"
  | "falhas";

export type UpdateState =
  | { step: "none" }
  | { step: "manual"; release: Release; why: Manual; detail?: string }
  | { step: "downloading"; release: Release; received: number }
  | { step: "ready"; release: Release };

/** What the swap started by the previous run came to. */
export type Outcome = { updated: string } | { failed: string } | null;

export type Run = (program: string, args: string[]) => Promise<{ code: number; stdout: string }>;

export type Download = (
  url: string,
  init: { headers: Record<string, string>; signal?: AbortSignal },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
  body: AsyncIterable<Uint8Array> | null;
}>;

/** A version that failed this many times is no longer tried by the app on its own. */
export const MAX_TRIES = 3;
/** How long the script waits for the app to close, and then for the new version to say it opened. */
export const SWAP_WAIT_SECONDS = 60;
/** The .zip, the app opened from it and room to spare, in times the size of the .zip. */
const SPACE_FACTOR = 5;
const IDLE_MS = 60_000;
const HEADERS = { "user-agent": "ani9-desktop" };

const WORK = "baixando";
const READY = "pronta";
const BACKUP = "anterior.app";
const MARKER = "abriu";
const PENDING = "aplicando";
const TRIES = "tentativas.json";
const LOG = "registro.txt";

/**
 * The bundle the running program belongs to, when the app can put another in
 * its place: a packaged app, in a folder of the person's (not the disk image,
 * not the random read-only place macOS runs a just-downloaded app from), that
 * this user may change.
 */
export function ownBundle(execPath: string, packaged: boolean, canWrite: (path: string) => boolean): Place {
  if (!packaged) return { ok: false, why: "desenvolvimento" };
  const match = /^(\/.+\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath);
  if (!match) return { ok: false, why: "lugar" };
  const bundle = match[1]!;
  if (bundle.includes("/AppTranslocation/") || bundle.startsWith("/Volumes/")) return { ok: false, why: "lugar" };
  if (!canWrite(bundle) || !canWrite(dirname(bundle))) return { ok: false, why: "permissao" };
  return { ok: true, bundle };
}

/** Whether a macOS like "26.6.2" is at least the one an app asks for ("26.0"). */
export function systemAtLeast(system: string, minimum: string): boolean {
  const parts = (text: string) => text.split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : NaN));
  const a = parts(system);
  const b = parts(minimum);
  if (a.some(Number.isNaN) || b.some(Number.isNaN)) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const have = a[i] ?? 0;
    const want = b[i] ?? 0;
    if (have !== want) return have > want;
  }
  return true;
}

/**
 * Runs once the app is gone: waits for it to close, moves the running version
 * aside, moves the new one into its place and, when asked to reopen, waits for
 * the new version to say it opened; without that in time the previous version
 * goes back and is opened instead.
 *
 *   sh -c SCRIPT name <pid> <app> <new app> <folder> <version> <reopen 0|1> <seconds to wait> <command that opens the app…>
 *
 * The signals of a logout are ignored, so it is not stopped between the two moves.
 */
export const SWAP_SCRIPT = `
trap '' HUP INT TERM
pid="$1"; target="$2"; staged="$3"; dir="$4"; version="$5"; reopen="$6"; wait="$7"
shift 7
log="$dir/${LOG}"; marker="$dir/${MARKER}"; backup="$dir/${BACKUP}"
say() { printf '%s %s\\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >> "$log"; }
n=0
while kill -0 "$pid" 2>/dev/null; do
  n=$((n + 1))
  if [ "$n" -gt $((wait * 10)) ]; then say "o app não fechou; nada foi trocado"; exit 1; fi
  sleep 0.1
done
rm -rf "$backup" "$backup.falhou"
rm -f "$marker"
if ! mv "$target" "$backup" 2>> "$log"; then
  say "não deu para tirar a versão em uso do lugar; nada foi trocado"
  if [ "$reopen" = 1 ]; then "$@" 2>> "$log"; fi
  exit 1
fi
if ! mv "$staged" "$target" 2>> "$log"; then
  mv "$backup" "$target" 2>> "$log"
  say "não deu para pôr a versão $version no lugar; a anterior voltou"
  if [ "$reopen" = 1 ]; then "$@" 2>> "$log"; fi
  exit 1
fi
say "versão $version no lugar"
if [ "$reopen" != 1 ]; then rm -rf "$backup"; exit 0; fi
"$@" 2>> "$log"
n=0
while [ ! -f "$marker" ] && [ "$n" -lt $((wait * 2)) ]; do n=$((n + 1)); sleep 0.5; done
if [ -f "$marker" ]; then rm -rf "$backup"; say "a versão $version abriu"; exit 0; fi
say "a versão $version não abriu em $wait s; a anterior volta"
ps -axo pid=,comm= | while read -r p c; do
  case "$c" in "$target"/Contents/*) kill -9 "$p" 2>/dev/null ;; esac
done
if mv "$target" "$backup.falhou" 2>> "$log" && mv "$backup" "$target" 2>> "$log"; then
  rm -rf "$backup.falhou"
  say "a versão anterior voltou"
else
  say "não deu para voltar a versão anterior"
fi
"$@" 2>> "$log"
exit 1
`;

/** The hour of this Mac, written the way the script of the swap writes it: the two share one file. */
function stamp(now: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  return `${day} ${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}`;
}

function record(dir: string, message: string) {
  try {
    writeFileSync(join(dir, LOG), `${stamp(new Date())} ${message}\n`, { flag: "a" });
  } catch {
    // Only the note is lost.
  }
}

/**
 * The very first thing a run does with the updates folder: says "this version
 * opened" (the script of a swap waits for it) and reads what the previous run
 * left to do.
 */
export function noteStart(dir: string, current: string): Outcome {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, MARKER), current);
  } catch {
    return null;
  }
  try {
    // The notes of old swaps do not pile up.
    if (statSync(join(dir, LOG)).size > 200_000) rmSync(join(dir, LOG), { force: true });
  } catch {
    // No notes yet.
  }
  let pending: unknown;
  try {
    pending = JSON.parse(readFileSync(join(dir, PENDING), "utf8"));
  } catch {
    return null;
  } finally {
    rmSync(join(dir, PENDING), { force: true });
  }
  const version = (pending as { version?: unknown } | null)?.version;
  if (typeof version !== "string" || !parseVersion(version)) return null;
  const outcome: Outcome = version === current ? { updated: version } : { failed: version };
  record(dir, "updated" in outcome ? `abriu na versão ${version}` : `a troca para a ${version} não aconteceu`);
  return outcome;
}

/** A failure the app may try again by itself (the network, the disk); the rest counts against the version. */
class Passing extends Error {}

export interface UpdaterOptions {
  /** The version running. */
  current: string;
  place: Place;
  /** The app's own folder for updates (inside its data folder). */
  dir: string;
  feed: Feed;
  /** The macOS running, like "26.6.2". */
  system: string;
  fetch: Download;
  /** Runs a program of the system (ditto, plutil, codesign) and waits for it. */
  run: Run;
  freeBytes: (dir: string) => Promise<number>;
  /** Starts a program that outlives the app. */
  launch: (program: string, args: string[]) => void;
  pid: number;
  /** Carried to the app when it is reopened, so a development profile stays the same. */
  env: Record<string, string | undefined>;
  onChange: (state: UpdateState) => void;
  idleMs?: number;
}

export interface Updater {
  state(): UpdateState;
  /** Takes back a release prepared in an earlier run, and clears what a run left half done. */
  resume(outcome: Outcome): Promise<void>;
  /**
   * Looks for a newer release and, where the app can replace itself, starts
   * preparing it. `asked`: the person asked, so a version that failed before
   * is tried again. Throws when the releases cannot be read.
   */
  check(asked: boolean): Promise<UpdateState>;
  /** Resolves when no release is being prepared any more. */
  settled(): Promise<UpdateState>;
  /** Hands the prepared release to the script that swaps it in once the app is gone. False when there is none. */
  apply(reopen: boolean): boolean;
}

export function createUpdater(options: UpdaterOptions): Updater {
  const { dir, place, feed } = options;
  const work = join(dir, WORK);
  const ready = join(dir, READY);
  let state: UpdateState = { step: "none" };
  let job: Promise<void> | null = null;
  let stop: AbortController | null = null;
  let ownId: string | null = null;

  const set = (next: UpdateState) => {
    state = next;
    options.onChange(state);
  };

  function tries(version: string): number {
    try {
      const saved = JSON.parse(readFileSync(join(dir, TRIES), "utf8")) as { version?: unknown; n?: unknown };
      return saved.version === version && typeof saved.n === "number" ? saved.n : 0;
    } catch {
      return 0;
    }
  }

  function setTries(version: string, n: number) {
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, TRIES), JSON.stringify({ version, n }));
    } catch {
      // Without the count the app only tries once more than it should.
    }
  }

  async function plist(bundle: string, key: string): Promise<string | null> {
    const { code, stdout } = await options.run("/usr/bin/plutil", [
      "-extract",
      key,
      "raw",
      "-o",
      "-",
      join(bundle, "Contents", "Info.plist"),
    ]);
    return code === 0 && stdout.trim() ? stdout.trim() : null;
  }

  /** The folder with the one app prepared, when there is one. */
  function staged(): string | null {
    try {
      const [name, ...others] = readdirSync(ready);
      if (!name || others.length > 0 || !name.endsWith(".app")) return null;
      const path = join(ready, name);
      return lstatSync(path).isDirectory() ? path : null;
    } catch {
      return null;
    }
  }

  /** The version of an opened bundle, once it is this same app, newer, for this macOS and with its signature whole. */
  async function inspect(bundle: string, own: string): Promise<string> {
    ownId ??= await plist(own, "CFBundleIdentifier");
    if (!ownId) throw new Error("não deu para ler o identificador do app em uso");
    if ((await plist(bundle, "CFBundleIdentifier")) !== ownId) throw new Error("o pacote é de outro app");
    const version = await plist(bundle, "CFBundleShortVersionString");
    if (!version || !parseVersion(version) || !isNewer(version, options.current))
      throw new Error("o pacote não é de uma versão mais nova");
    const minimum = await plist(bundle, "LSMinimumSystemVersion");
    if (minimum && !systemAtLeast(options.system, minimum))
      throw new Error(`a versão ${version} pede o macOS ${minimum} ou mais novo`);
    const signature = await options.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
    if (signature.code !== 0) throw new Error("a assinatura do pacote não confere");
    return version;
  }

  /** The SHA-256 the release publishes for its .zip. */
  async function publishedSum(release: Release, signal: AbortSignal): Promise<string> {
    const bundle = release.bundle!;
    const response = await options.fetch(bundle.sumUrl, { headers: HEADERS, signal }).catch(() => null);
    if (!response?.ok) throw new Passing("não deu para ler o SHA-256 da release");
    const sum = /^([0-9a-f]{64})(\s|$)/.exec((await response.text()).slice(0, 1024))?.[1];
    if (!sum) throw new Error("a release não diz o SHA-256 do arquivo");
    if (bundle.digest && bundle.digest !== sum) throw new Error("o SHA-256 da release não bate com o do GitHub");
    return sum;
  }

  /** Writes the .zip to `file` and gives back its SHA-256. */
  async function download(release: Release, file: string, controller: AbortController): Promise<string> {
    const bundle = release.bundle!;
    // A download that stops coming is given up; one that is slow but alive is not.
    const idle = setTimeout(() => controller.abort(), options.idleMs ?? IDLE_MS);
    const hash = createHash("sha256");
    let out: FileHandle | null = null;
    let received = 0;
    let tooBig = false;
    try {
      const response = await options.fetch(bundle.url, { headers: HEADERS, signal: controller.signal });
      if (!response.ok || !response.body) throw new Passing(`o download respondeu ${response.status}`);
      out = await open(file, "wx", 0o600);
      let told = 0;
      for await (const chunk of response.body) {
        received += chunk.byteLength;
        if (received > bundle.size) {
          tooBig = true;
          break;
        }
        hash.update(chunk);
        await out.write(chunk);
        idle.refresh();
        // The Dock shows the progress: a step of 1% is enough.
        if (received - told >= bundle.size / 100) {
          told = received;
          set({ step: "downloading", release, received });
        }
      }
    } catch (error) {
      throw error instanceof Passing ? error : new Passing("o download parou no meio");
    } finally {
      clearTimeout(idle);
      await out?.close().catch(() => {});
    }
    if (tooBig) throw new Error("o arquivo é maior do que a release diz");
    if (received !== bundle.size) throw new Passing("o download parou antes do fim");
    return hash.digest("hex");
  }

  async function prepare(release: Release, own: string, controller: AbortController) {
    const bundle = release.bundle!;
    set({ step: "downloading", release, received: 0 });
    try {
      mkdirSync(dir, { recursive: true });
      const free = await options.freeBytes(dir).catch(() => 0);
      if (free < bundle.size * SPACE_FACTOR) {
        const need = Math.ceil((bundle.size * SPACE_FACTOR) / 1_000_000);
        return set({ step: "manual", release, why: "espaco", detail: `Faltam cerca de ${need} MB livres no disco.` });
      }
      rmSync(work, { recursive: true, force: true });
      mkdirSync(work, { recursive: true });
      const sum = await publishedSum(release, controller.signal);
      const zip = join(work, "app.zip");
      if ((await download(release, zip, controller)) !== sum)
        throw new Error("o arquivo baixado não confere com a release");
      const opened = join(work, "aberto");
      mkdirSync(opened);
      if ((await options.run("/usr/bin/ditto", ["-x", "-k", zip, opened])).code !== 0)
        throw new Error("o arquivo baixado não abriu");
      rmSync(zip, { force: true });
      const [name, ...others] = readdirSync(opened);
      if (!name || others.length > 0 || !name.endsWith(".app") || !lstatSync(join(opened, name)).isDirectory())
        throw new Error("o arquivo baixado não é o app");
      const version = await inspect(join(opened, name), own);
      if (version !== release.version) throw new Error(`o pacote é da versão ${version}, não da ${release.version}`);
      if (controller.signal.aborted) throw new Passing("interrompido");
      rmSync(ready, { recursive: true, force: true });
      mkdirSync(ready, { recursive: true });
      renameSync(join(opened, name), join(ready, name));
      rmSync(work, { recursive: true, force: true });
      record(dir, `versão ${release.version} pronta`);
      set({ step: "ready", release });
    } catch (error) {
      rmSync(work, { recursive: true, force: true });
      // Another check took over (a newer release): what it does is what counts.
      if (stop !== controller) return;
      const detail = error instanceof Error ? error.message : "erro";
      record(dir, `versão ${release.version}: ${detail}`);
      if (error instanceof Passing) return set({ step: "manual", release, why: "rede" });
      setTries(release.version, tries(release.version) + 1);
      set({ step: "manual", release, why: "falhas", detail: `O que houve: ${detail}.` });
    }
  }

  return {
    state: () => state,

    async resume(outcome) {
      rmSync(work, { recursive: true, force: true });
      rmSync(join(dir, BACKUP), { recursive: true, force: true });
      rmSync(join(dir, `${BACKUP}.falhou`), { recursive: true, force: true });
      if (outcome && "failed" in outcome) {
        // A swap that did not happen is not tried again by the app on its own.
        setTries(outcome.failed, MAX_TRIES);
        rmSync(ready, { recursive: true, force: true });
        return;
      }
      const bundle = staged();
      if (!bundle || !place.ok) return void rmSync(ready, { recursive: true, force: true });
      try {
        const version = await inspect(bundle, place.bundle);
        set({ step: "ready", release: { version, url: `${feed.pages}tag/v${version}` } });
      } catch {
        rmSync(ready, { recursive: true, force: true });
      }
    },

    async check(asked) {
      const found = await checkForUpdate(
        options.current,
        (url, init) => options.fetch(url, { headers: { ...HEADERS, ...init?.headers } }),
        feed,
      );
      if (!found) {
        // The release that was being prepared is no longer the one offered.
        stop?.abort();
        stop = null;
        rmSync(ready, { recursive: true, force: true });
        if (state.step !== "none") set({ step: "none" });
        return state;
      }
      const same = "release" in state && state.release.version === found.version;
      if (same && (state.step === "ready" || state.step === "downloading")) return state;
      stop?.abort();
      stop = null;
      rmSync(ready, { recursive: true, force: true });
      if (!place.ok) set({ step: "manual", release: found, why: place.why });
      else if (!found.bundle) set({ step: "manual", release: found, why: "release" });
      else if (!asked && tries(found.version) >= MAX_TRIES) set({ step: "manual", release: found, why: "falhas" });
      else {
        if (asked) setTries(found.version, 0);
        const controller = new AbortController();
        stop = controller;
        const running = prepare(found, place.bundle, controller).finally(() => {
          if (job === running) job = null;
          if (stop === controller) stop = null;
        });
        job = running;
      }
      return state;
    },

    async settled() {
      while (job) await job;
      return state;
    },

    apply(reopen) {
      const bundle = staged();
      if (state.step !== "ready" || !place.ok || !bundle) return false;
      const { version } = state.release;
      try {
        writeFileSync(join(dir, PENDING), JSON.stringify({ version }));
      } catch {
        return false;
      }
      const carried = ["ANI9_DESKTOP_URL", "ANI9_DESKTOP_PROFILE"].flatMap((name) => {
        const value = options.env[name];
        return value ? ["--env", `${name}=${value}`] : [];
      });
      record(dir, `troca para a ${version} entregue ao script (${reopen ? "reabre" : "ao sair"})`);
      options.launch("/bin/sh", [
        "-c",
        SWAP_SCRIPT,
        "ani9-atualizacao",
        String(options.pid),
        place.bundle,
        bundle,
        dir,
        version,
        reopen ? "1" : "0",
        String(SWAP_WAIT_SECONDS),
        "/usr/bin/open",
        "-n",
        ...carried,
        place.bundle,
      ]);
      return true;
    },
  };
}
