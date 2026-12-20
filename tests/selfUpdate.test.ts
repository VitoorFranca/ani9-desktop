import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_TRIES,
  SWAP_SCRIPT,
  SWAP_WAIT_SECONDS,
  createUpdater,
  noteStart,
  ownBundle,
  systemAtLeast,
  type Place,
  type UpdateState,
} from "../src/main/selfUpdate.js";
import { bundleName, testFeed } from "../src/main/updates.js";

const FEED = testFeed("http://127.0.0.1:4390")!;
const OWN_ID = "online.ani9.desktop";
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function folder() {
  const path = mkdtempSync(join(tmpdir(), "ani9-atualizacao-"));
  folders.push(path);
  return path;
}

describe("where the app can replace itself", () => {
  const all = () => true;

  it("a packaged app in a folder this user may change", () => {
    expect(ownBundle("/Applications/ANI-9.app/Contents/MacOS/ANI-9", true, all)).toEqual({
      ok: true,
      bundle: "/Applications/ANI-9.app",
    });
    expect(ownBundle("/Users/ana/Apps/Meu ANI.app/Contents/MacOS/ANI-9", true, all)).toEqual({
      ok: true,
      bundle: "/Users/ana/Apps/Meu ANI.app",
    });
  });

  it("not in development, from the disk image, or from where macOS runs a just-downloaded app", () => {
    expect(ownBundle("/Applications/ANI-9.app/Contents/MacOS/ANI-9", false, all)).toEqual({
      ok: false,
      why: "desenvolvimento",
    });
    for (const path of [
      "/Volumes/ANI-9/ANI-9.app/Contents/MacOS/ANI-9",
      "/private/var/folders/ab/T/AppTranslocation/1F2E/d/ANI-9.app/Contents/MacOS/ANI-9",
      "/usr/local/bin/ani9",
      "ANI-9.app/Contents/MacOS/ANI-9",
    ])
      expect(ownBundle(path, true, all)).toEqual({ ok: false, why: "lugar" });
  });

  it("not where the app or its folder cannot be written", () => {
    const exec = "/Applications/ANI-9.app/Contents/MacOS/ANI-9";
    expect(ownBundle(exec, true, (path) => path !== "/Applications")).toEqual({ ok: false, why: "permissao" });
    expect(ownBundle(exec, true, (path) => path !== "/Applications/ANI-9.app")).toEqual({
      ok: false,
      why: "permissao",
    });
  });
});

describe("the macOS an app asks for", () => {
  it("compares part by part, as numbers", () => {
    expect(systemAtLeast("26.6.2", "26.0")).toBe(true);
    expect(systemAtLeast("26.0", "26.0.0")).toBe(true);
    expect(systemAtLeast("26.10", "26.9")).toBe(true);
    expect(systemAtLeast("26.6.2", "27.0")).toBe(false);
    expect(systemAtLeast("26.6.2", "26.6.3")).toBe(false);
    expect(systemAtLeast("26.6.2", "lixo")).toBe(false);
  });
});

describe("the first thing a run does", () => {
  it("says this version opened, and nothing else when no swap was under way", () => {
    const dir = join(folder(), "atualizacao");
    expect(noteStart(dir, "0.7.0")).toBeNull();
    expect(readFileSync(join(dir, "abriu"), "utf8")).toBe("0.7.0");
  });

  it("a swap to this version happened; a swap to another did not; either is told once", () => {
    const dir = join(folder(), "atualizacao");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "aplicando"), JSON.stringify({ version: "0.7.1" }));
    expect(noteStart(dir, "0.7.1")).toEqual({ updated: "0.7.1" });
    expect(noteStart(dir, "0.7.1")).toBeNull();
    writeFileSync(join(dir, "aplicando"), JSON.stringify({ version: "0.7.2" }));
    expect(noteStart(dir, "0.7.1")).toEqual({ failed: "0.7.2" });
    writeFileSync(join(dir, "aplicando"), "lixo");
    expect(noteStart(dir, "0.7.1")).toBeNull();
    expect(existsSync(join(dir, "aplicando"))).toBe(false);
  });

  it("notes what happened with the hour of this Mac, as the script of the swap does in the same file", () => {
    const dir = join(folder(), "atualizacao");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "aplicando"), JSON.stringify({ version: "0.7.1" }));
    noteStart(dir, "0.7.1");
    const line = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) abriu na versão 0\.7\.1\n$/.exec(
      readFileSync(join(dir, "registro.txt"), "utf8"),
    );
    expect(line).not.toBeNull();
    // Without a zone, a date and an hour are read as local time.
    const noted = new Date(`${line![1]}T${line![2]}`).getTime();
    expect(Math.abs(Date.now() - noted)).toBeLessThan(10_000);
  });
});

interface Opened {
  id?: string;
  version?: string;
  minimum?: string | null;
  signed?: boolean;
  /** What comes out of the .zip. */
  entries?: string[];
}

function setup(
  options: {
    current?: string;
    /** The version of the latest release; null: there is none. */
    latest?: string | null;
    zip?: Buffer;
    /** The size and the SHA-256 the release tells, when they are not the file's own. */
    size?: number;
    sum?: string;
    digest?: string;
    /** A release without the .zip. */
    byHand?: boolean;
    place?: Place;
    free?: number;
    opened?: Opened;
    /** The download breaks after the first piece. */
    breaks?: boolean;
    /** The feed cannot be reached. */
    offline?: boolean;
  } = {},
) {
  const root = folder();
  const current = options.current ?? "0.7.0";
  const own = join(root, "Aplicativos", "ANI-9.app");
  const dir = join(root, "dados", "atualizacao");
  const info = (bundle: string, data: Opened) => {
    mkdirSync(join(bundle, "Contents"), { recursive: true });
    writeFileSync(join(bundle, "Contents", "Info.plist"), JSON.stringify(data));
  };
  info(own, { id: OWN_ID, version: current });
  const world = {
    latest: options.latest === undefined ? "0.7.1" : options.latest,
    zip: options.zip ?? Buffer.from("o app novo, zipado ".repeat(500)),
    opened: options.opened ?? {},
    offline: options.offline ?? false,
    breaks: options.breaks ?? false,
    sum: options.sum,
    free: options.free ?? 10_000_000_000,
  };
  const fetched: string[] = [];
  const ran: string[][] = [];
  const launched: { program: string; args: string[] }[] = [];
  const states: UpdateState[] = [];

  const updater = createUpdater({
    current,
    place: options.place ?? { ok: true, bundle: own },
    dir,
    feed: FEED,
    system: "26.6.2",
    pid: 4242,
    env: { ANI9_DESKTOP_URL: "http://127.0.0.1:4320", ANI9_DESKTOP_PROFILE: "teste", OUTRA: "não vai" },
    idleMs: 200,
    onChange: (state) => states.push(state),
    freeBytes: async () => world.free,
    launch: (program, args) => launched.push({ program, args }),
    fetch: async (url) => {
      fetched.push(url);
      if (world.offline) throw new Error("sem rede");
      const version = world.latest;
      const answer = (status: number, body: unknown, pieces: Buffer[] | null = null) => ({
        ok: status === 200,
        status,
        json: async () => body,
        text: async () => String(body),
        body: pieces
          ? (async function* () {
              yield pieces[0]!;
              if (world.breaks) throw new Error("a rede caiu");
              for (const piece of pieces.slice(1)) yield piece;
            })()
          : null,
      });
      if (url === FEED.latest) {
        if (!version) return answer(404, {});
        const name = bundleName(version);
        const file = (asset: string, more: object) => ({
          name: asset,
          browser_download_url: `${FEED.files}v${version}/${asset}`,
          ...more,
        });
        return answer(200, {
          tag_name: `v${version}`,
          html_url: `${FEED.pages}tag/v${version}`,
          assets: options.byHand
            ? []
            : [
                file(name, {
                  size: options.size ?? world.zip.length,
                  ...(options.digest ? { digest: `sha256:${options.digest}` } : {}),
                }),
                file(`${name}.sha256`, { size: 94 }),
              ],
        });
      }
      if (url.endsWith(".zip.sha256"))
        return answer(200, `${world.sum ?? sha256(world.zip)}  ${url.split("/").pop()}\n`);
      if (url.endsWith(".zip")) {
        const half = Math.floor(world.zip.length / 2);
        return answer(200, "", [world.zip.subarray(0, half), world.zip.subarray(half)]);
      }
      return answer(404, {});
    },
    run: async (program, args) => {
      ran.push([program, ...args]);
      const read = (bundle: string) =>
        JSON.parse(readFileSync(join(bundle, "Contents", "Info.plist"), "utf8")) as Opened;
      if (program.endsWith("/ditto")) {
        const into = args.at(-1)!;
        for (const name of world.opened.entries ?? ["ANI-9.app"])
          info(join(into, name), {
            id: world.opened.id ?? OWN_ID,
            version: world.opened.version ?? world.latest ?? "0.0.0",
            minimum: world.opened.minimum === undefined ? "26.0" : world.opened.minimum,
            signed: world.opened.signed ?? true,
          });
        return { code: 0, stdout: "" };
      }
      if (program.endsWith("/plutil")) {
        const data = JSON.parse(readFileSync(args.at(-1)!, "utf8")) as Opened;
        const value = {
          CFBundleIdentifier: data.id,
          CFBundleShortVersionString: data.version,
          LSMinimumSystemVersion: data.minimum,
        }[args[1]!];
        return value ? { code: 0, stdout: `${value}\n` } : { code: 1, stdout: "" };
      }
      if (program.endsWith("/codesign")) return { code: read(args.at(-1)!).signed === false ? 1 : 0, stdout: "" };
      return { code: 127, stdout: "" };
    },
  });
  const tries = () => {
    try {
      return JSON.parse(readFileSync(join(dir, "tentativas.json"), "utf8")) as { version: string; n: number };
    } catch {
      return null;
    }
  };
  const stagedApp = join(dir, "pronta", "ANI-9.app");
  return { root, own, dir, updater, world, fetched, ran, launched, states, tries, stagedApp, info };
}

const downloads = (fetched: string[]) => fetched.filter((url) => url.endsWith(".zip")).length;

describe("a newer release", () => {
  it("is downloaded, checked and left ready, without a word from the person", async () => {
    const t = setup();
    expect(await t.updater.check(false)).toMatchObject({ step: "downloading", release: { version: "0.7.1" } });
    expect(await t.updater.settled()).toMatchObject({ step: "ready", release: { version: "0.7.1" } });
    expect(existsSync(join(t.stagedApp, "Contents", "Info.plist"))).toBe(true);
    // Nothing of the download is left behind, and the running app was not touched.
    expect(readdirSync(t.dir).sort()).toEqual(["pronta", "registro.txt"]);
    expect(readdirSync(join(t.root, "Aplicativos"))).toEqual(["ANI-9.app"]);
    expect(t.ran.map(([program]) => program!.split("/").pop())).toEqual(
      expect.arrayContaining(["ditto", "plutil", "codesign"]),
    );
    expect(t.states.map((state) => state.step)).toEqual(expect.arrayContaining(["downloading", "ready"]));
    expect(t.launched).toEqual([]);
    // The next check finds it ready: nothing is downloaded twice.
    expect(await t.updater.check(false)).toMatchObject({ step: "ready" });
    expect(downloads(t.fetched)).toBe(1);
  });

  it("no newer release: nothing to do", async () => {
    for (const latest of ["0.7.0", "0.6.9", null]) {
      const t = setup({ latest });
      expect(await t.updater.check(true)).toEqual({ step: "none" });
      expect(downloads(t.fetched)).toBe(0);
    }
  });

  it("the releases cannot be read: an error the menu can report", async () => {
    await expect(setup({ offline: true }).updater.check(true)).rejects.toThrow();
  });

  it("is left for the person where the app cannot replace itself, or the release has no .zip", async () => {
    for (const why of ["desenvolvimento", "lugar", "permissao"] as const) {
      const t = setup({ place: { ok: false, why } });
      expect(await t.updater.check(true)).toMatchObject({ step: "manual", why, release: { version: "0.7.1" } });
      expect(downloads(t.fetched)).toBe(0);
    }
    const byHand = setup({ byHand: true });
    expect(await byHand.updater.check(false)).toMatchObject({ step: "manual", why: "release" });
  });

  it("is not downloaded onto a disk without room for it", async () => {
    const t = setup({ free: 1000 });
    await t.updater.check(false);
    expect(await t.updater.settled()).toMatchObject({ step: "manual", why: "espaco" });
    expect(downloads(t.fetched)).toBe(0);
    expect(t.tries()).toBeNull();
  });
});

describe("what is refused", () => {
  const refused = async (options: Parameters<typeof setup>[0]) => {
    const t = setup(options);
    await t.updater.check(false);
    const end = await t.updater.settled();
    expect(existsSync(t.stagedApp)).toBe(false);
    expect(existsSync(join(t.dir, "baixando"))).toBe(false);
    return { ...t, end };
  };

  it("a file that is not the one the release published", async () => {
    const { end, tries } = await refused({ sum: "b".repeat(64) });
    expect(end).toMatchObject({ step: "manual", why: "falhas" });
    expect(tries()).toEqual({ version: "0.7.1", n: 1 });
  });

  it("a release whose SHA-256 is not the one GitHub computed, before downloading anything", async () => {
    const { end, fetched } = await refused({ digest: "c".repeat(64) });
    expect(end).toMatchObject({ step: "manual", why: "falhas" });
    expect(downloads(fetched)).toBe(0);
  });

  it("a file bigger than the release says", async () => {
    expect((await refused({ size: 100 })).end).toMatchObject({ step: "manual", why: "falhas" });
  });

  it("another app, another version, an older one, one for a newer macOS, or a broken signature", async () => {
    for (const opened of [
      { id: "com.outro.app" },
      { version: "0.7.2" },
      { version: "0.6.0" },
      { version: "lixo" },
      { minimum: "27.0" },
      { signed: false },
      { entries: ["ANI-9.app", "Outro.app"] },
      { entries: ["leia-me.txt"] },
      { entries: [] },
    ]) {
      const { end, tries } = await refused({ opened });
      expect(end, JSON.stringify(opened)).toMatchObject({ step: "manual", why: "falhas" });
      expect(tries()).toEqual({ version: "0.7.1", n: 1 });
    }
  });

  it("a download that stops in the middle is only tried again: it does not count against the version", async () => {
    const t = await refused({ breaks: true });
    expect(t.end).toMatchObject({ step: "manual", why: "rede" });
    expect(t.tries()).toBeNull();
    // The network is back: the next check gets it.
    t.world.breaks = false;
    await t.updater.check(false);
    expect(await t.updater.settled()).toMatchObject({ step: "ready" });
  });

  it("a version that failed three times is no longer tried by the app on its own, only when the person asks", async () => {
    const t = setup({ sum: "b".repeat(64) });
    for (let i = 0; i < MAX_TRIES; i++) {
      await t.updater.check(false);
      await t.updater.settled();
    }
    expect(t.tries()).toEqual({ version: "0.7.1", n: MAX_TRIES });
    expect(downloads(t.fetched)).toBe(MAX_TRIES);
    expect(await t.updater.check(false)).toMatchObject({ step: "manual", why: "falhas" });
    expect(downloads(t.fetched)).toBe(MAX_TRIES);
    // The release was fixed, and the person asks.
    t.world.sum = undefined;
    await t.updater.check(true);
    expect(await t.updater.settled()).toMatchObject({ step: "ready" });
  });
});

describe("from one run to the next", () => {
  it("a release prepared before is ready again, once checked again", async () => {
    const first = setup();
    await first.updater.check(false);
    await first.updater.settled();
    const again = setup();
    again.info(again.stagedApp, { id: OWN_ID, version: "0.7.1", minimum: "26.0" });
    mkdirSync(join(again.dir, "baixando"), { recursive: true });
    mkdirSync(join(again.dir, "anterior.app"), { recursive: true });
    await again.updater.resume(null);
    expect(again.updater.state()).toMatchObject({
      step: "ready",
      release: { version: "0.7.1", url: `${FEED.pages}tag/v0.7.1` },
    });
    expect(readdirSync(again.dir)).toEqual(["pronta"]);
  });

  it("what was prepared and no longer passes the checks is thrown away", async () => {
    for (const data of [
      { id: "com.outro.app", version: "0.7.1" },
      { id: OWN_ID, version: "0.7.0" },
      { id: OWN_ID, version: "0.7.1", signed: false },
    ]) {
      const t = setup();
      t.info(t.stagedApp, data);
      await t.updater.resume(null);
      expect(t.updater.state()).toEqual({ step: "none" });
      expect(existsSync(join(t.dir, "pronta"))).toBe(false);
    }
  });

  it("a swap that did not happen: that version is no longer tried by the app on its own", async () => {
    const t = setup();
    t.info(t.stagedApp, { id: OWN_ID, version: "0.7.1" });
    await t.updater.resume({ failed: "0.7.1" });
    expect(existsSync(join(t.dir, "pronta"))).toBe(false);
    expect(await t.updater.check(false)).toMatchObject({ step: "manual", why: "falhas" });
    expect(downloads(t.fetched)).toBe(0);
  });

  it("a release that is no longer offered is not installed", async () => {
    const t = setup();
    await t.updater.check(false);
    await t.updater.settled();
    t.world.latest = "0.7.0";
    expect(await t.updater.check(false)).toEqual({ step: "none" });
    expect(existsSync(t.stagedApp)).toBe(false);
    expect(t.updater.apply(false)).toBe(false);
  });

  it("a newer release than the one that is ready takes its place", async () => {
    const t = setup();
    await t.updater.check(false);
    await t.updater.settled();
    t.world.latest = "0.7.2";
    await t.updater.check(false);
    expect(await t.updater.settled()).toMatchObject({ step: "ready", release: { version: "0.7.2" } });
    expect(JSON.parse(readFileSync(join(t.stagedApp, "Contents", "Info.plist"), "utf8"))).toMatchObject({
      version: "0.7.2",
    });
  });
});

describe("handing the swap over", () => {
  it("nothing to hand over while no release is ready", async () => {
    const t = setup();
    expect(t.updater.apply(true)).toBe(false);
    await t.updater.check(false);
    expect(t.updater.apply(true)).toBe(false);
    expect(t.launched).toEqual([]);
  });

  it("gives the script the app, the new app and how to open it again, and notes what is under way", async () => {
    const t = setup();
    await t.updater.check(false);
    await t.updater.settled();
    expect(t.updater.apply(true)).toBe(true);
    expect(JSON.parse(readFileSync(join(t.dir, "aplicando"), "utf8"))).toEqual({ version: "0.7.1" });
    expect(t.launched).toEqual([
      {
        program: "/bin/sh",
        args: [
          "-c",
          SWAP_SCRIPT,
          "ani9-atualizacao",
          "4242",
          t.own,
          t.stagedApp,
          t.dir,
          "0.7.1",
          "1",
          String(SWAP_WAIT_SECONDS),
          "/usr/bin/open",
          "-n",
          // Only what keeps a development profile the same goes along.
          "--env",
          "ANI9_DESKTOP_URL=http://127.0.0.1:4320",
          "--env",
          "ANI9_DESKTOP_PROFILE=teste",
          t.own,
        ],
      },
    ]);
    // The next run tells what came of it.
    expect(noteStart(t.dir, "0.7.1")).toEqual({ updated: "0.7.1" });
  });

  it("when the person only quits, the app is not opened again", async () => {
    const t = setup();
    await t.updater.check(false);
    await t.updater.settled();
    expect(t.updater.apply(false)).toBe(true);
    expect(t.launched[0]!.args[8]).toBe("0");
  });
});

describe("the script that swaps the app", () => {
  /** A process that already ended: its number is what "the app closed" looks like. */
  const gone = () =>
    new Promise<number>((resolve) => {
      const child = spawn("/bin/sh", ["-c", "exit 0"], { stdio: "ignore" });
      child.on("exit", () => resolve(child.pid!));
    });

  async function swap(options: {
    reopen: boolean;
    /** The new version says it opened. */
    opens?: boolean;
    /** The app never closes. */
    stays?: boolean;
    /** The new app is not where it should be. */
    noStaged?: boolean;
  }) {
    const root = folder();
    const target = join(root, "Aplicativos", "Meu ANI.app");
    const dir = join(root, "dados", "atualizacao");
    const staged = join(dir, "pronta", "ANI-9.app");
    for (const [bundle, version] of [
      [target, "velha"],
      [staged, "nova"],
    ] as const) {
      mkdirSync(bundle, { recursive: true });
      writeFileSync(join(bundle, "versao"), version);
    }
    if (options.noStaged) rmSync(staged, { recursive: true });
    writeFileSync(join(dir, "abriu"), "0.7.0");
    // Stands for `open`: notes that it was called and, when the version "opens", says so as the app would.
    const opener = join(root, "abrir.sh");
    writeFileSync(opener, 'echo "$1" >> "$2"\nif [ "$3" = 1 ]; then echo x > "$4"; fi\n');
    const calls = join(root, "aberturas");
    const pid = options.stays ? process.pid : await gone();
    const code = await new Promise<number>((resolve) => {
      execFile(
        "/bin/sh",
        [
          "-c",
          SWAP_SCRIPT,
          "teste",
          String(pid),
          target,
          staged,
          dir,
          "0.7.1",
          options.reopen ? "1" : "0",
          "1",
          "/bin/sh",
          opener,
          target,
          calls,
          options.opens ? "1" : "0",
          join(dir, "abriu"),
        ],
        (error) => resolve(!error ? 0 : typeof error.code === "number" ? error.code : 1),
      );
    });
    const installed = existsSync(join(target, "versao")) ? readFileSync(join(target, "versao"), "utf8") : null;
    const opened = existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [];
    const log = existsSync(join(dir, "registro.txt")) ? readFileSync(join(dir, "registro.txt"), "utf8") : "";
    return { code, installed, opened, log, dir, staged, target };
  }

  it("on quit: the new version takes the place of the old one, and nothing is opened", async () => {
    const t = await swap({ reopen: false });
    expect(t).toMatchObject({ code: 0, installed: "nova", opened: [] });
    expect(existsSync(t.staged)).toBe(false);
    expect(existsSync(join(t.dir, "anterior.app"))).toBe(false);
    expect(t.log).toContain("versão 0.7.1 no lugar");
  });

  it("on restart: opens the new version and, once it says it opened, throws the old one away", async () => {
    const t = await swap({ reopen: true, opens: true });
    expect(t).toMatchObject({ code: 0, installed: "nova", opened: [t.target] });
    expect(existsSync(join(t.dir, "anterior.app"))).toBe(false);
    expect(t.log).toContain("a versão 0.7.1 abriu");
  });

  it("the new version does not open: the previous one goes back and is opened", async () => {
    const t = await swap({ reopen: true, opens: false });
    expect(t).toMatchObject({ code: 1, installed: "velha", opened: [t.target, t.target] });
    expect(readdirSync(t.dir).sort()).toEqual(["pronta", "registro.txt"]);
    expect(t.log).toContain("a versão anterior voltou");
  });

  it("the app does not close: nothing is touched", async () => {
    const t = await swap({ reopen: true, stays: true });
    expect(t).toMatchObject({ code: 1, installed: "velha", opened: [] });
    expect(existsSync(t.staged)).toBe(true);
    expect(readFileSync(join(t.dir, "abriu"), "utf8")).toBe("0.7.0");
    expect(t.log).toContain("o app não fechou");
  });

  it("the new app is not there: the running version stays where it was, and is opened again", async () => {
    const t = await swap({ reopen: true, noStaged: true });
    expect(t).toMatchObject({ code: 1, installed: "velha", opened: [t.target] });
    expect(existsSync(join(t.dir, "anterior.app"))).toBe(false);
    expect(t.log).toContain("a anterior voltou");
  });
});
