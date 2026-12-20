import { describe, expect, it } from "vitest";
import {
  GITHUB_FEED,
  bundleName,
  checkForUpdate,
  isNewer,
  latestRelease,
  parseVersion,
  testFeed,
} from "../src/main/updates.js";

const reply =
  (status: number, body: unknown = {}) =>
  async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const release = (tag: string, url = `https://github.com/VitoorFranca/ani9-desktop/releases/tag/${tag}`) =>
  reply(200, { tag_name: tag, html_url: url });

describe("versions", () => {
  it("compares major, minor and patch as numbers", () => {
    expect(parseVersion("v1.2.3")).toEqual([1, 2, 3]);
    expect(parseVersion("1.2")).toBeNull();
    expect(isNewer("0.1.1", "0.1.0")).toBe(true);
    expect(isNewer("v0.10.0", "0.9.9")).toBe(true);
    expect(isNewer("1.0.0", "0.99.99")).toBe(true);
    expect(isNewer("0.1.0", "0.1.0")).toBe(false);
    expect(isNewer("0.0.9", "0.1.0")).toBe(false);
    expect(isNewer("lixo", "0.1.0")).toBe(false);
  });
});

describe("latestRelease", () => {
  it("reads the latest release of this repository", async () => {
    expect(await latestRelease(release("v0.2.0"))).toEqual({
      version: "0.2.0",
      url: "https://github.com/VitoorFranca/ani9-desktop/releases/tag/v0.2.0",
    });
  });

  it("no release yet, or a page outside the repository: nothing to offer", async () => {
    expect(await latestRelease(reply(404))).toBeNull();
    expect(await latestRelease(release("v9.9.9", "https://evil.com/ani9.dmg"))).toBeNull();
    expect(await latestRelease(release("nightly"))).toBeNull();
  });

  it("GitHub unreachable: an error the menu can report", async () => {
    await expect(latestRelease(reply(503))).rejects.toThrow(/503/);
  });
});

describe("the app as a release publishes it", () => {
  const FILES = "https://github.com/VitoorFranca/ani9-desktop/releases/download";
  const zip = bundleName("0.7.1");
  const asset = (name: string, more: Record<string, unknown> = {}) => ({
    name,
    size: 140_000_000,
    browser_download_url: `${FILES}/v0.7.1/${name}`,
    ...more,
  });
  const withAssets = (assets: unknown) =>
    reply(200, {
      tag_name: "v0.7.1",
      html_url: "https://github.com/VitoorFranca/ani9-desktop/releases/tag/v0.7.1",
      assets,
    });

  it("is the .zip of that version with its SHA-256 file, at the address of that release", async () => {
    expect(zip).toBe("ANI-9-0.7.1-macos-arm64.zip");
    const release = await latestRelease(
      withAssets([
        asset("ANI-9-0.7.1-macos-arm64.dmg"),
        asset(zip, { digest: `sha256:${"a".repeat(64)}` }),
        asset(`${zip}.sha256`, { size: 94 }),
      ]),
    );
    expect(release?.bundle).toEqual({
      url: `${FILES}/v0.7.1/${zip}`,
      size: 140_000_000,
      sumUrl: `${FILES}/v0.7.1/${zip}.sha256`,
      digest: "a".repeat(64),
    });
  });

  it("a release without the .zip or without its SHA-256 is only downloaded by hand", async () => {
    expect((await latestRelease(withAssets([asset("ANI-9-0.7.1-macos-arm64.dmg")])))?.bundle).toBeUndefined();
    expect((await latestRelease(withAssets([asset(zip)])))?.bundle).toBeUndefined();
    expect((await latestRelease(withAssets("lixo")))?.version).toBe("0.7.1");
  });

  it("a file that lives anywhere else, has another version's name or an absurd size is not it", async () => {
    const sum = asset(`${zip}.sha256`);
    const bundle = async (file: unknown) => (await latestRelease(withAssets([file, sum])))?.bundle;
    expect(await bundle(asset(zip, { browser_download_url: `https://evil.com/${zip}` }))).toBeUndefined();
    expect(await bundle(asset(zip, { browser_download_url: `${FILES}/v0.7.0/${zip}` }))).toBeUndefined();
    expect(
      await bundle(asset(zip, { browser_download_url: `${FILES}/v0.7.1/../../../../evil/${zip}` })),
    ).toBeUndefined();
    expect(await bundle(asset(bundleName("0.7.0")))).toBeUndefined();
    expect(await bundle(asset(zip, { size: 0 }))).toBeUndefined();
    expect(await bundle(asset(zip, { size: 5 * 1024 * 1024 * 1024 }))).toBeUndefined();
    expect(await bundle(asset(zip, { size: "140" }))).toBeUndefined();
    // A digest that is not a SHA-256 is left out, not trusted.
    expect((await bundle(asset(zip, { digest: "md5:abc" })))?.digest).toBeUndefined();
  });
});

describe("feeds", () => {
  it("GitHub is where the releases come from", () => {
    expect(GITHUB_FEED.latest).toBe("https://api.github.com/repos/VitoorFranca/ani9-desktop/releases/latest");
    expect(GITHUB_FEED.files).toBe("https://github.com/VitoorFranca/ani9-desktop/releases/download/");
  });

  it("a test build may only name a server on this Mac", async () => {
    expect(testFeed("http://127.0.0.1:4390")).toEqual({
      latest: "http://127.0.0.1:4390/latest",
      pages: "http://127.0.0.1:4390/releases/",
      files: "http://127.0.0.1:4390/download/",
    });
    for (const other of [
      undefined,
      "",
      "lixo",
      "https://evil.com",
      "http://evil.com:4390",
      "http://localhost:4390",
      "http://127.0.0.1",
      "http://127.0.0.1:4390/outra",
      "http://127.0.0.1:4390/?a=1",
      "http://user@127.0.0.1:4390",
      "https://127.0.0.1:4390",
    ])
      expect(testFeed(other)).toBeNull();
  });

  it("the release of a test feed is read from it, and only from it", async () => {
    const feed = testFeed("http://127.0.0.1:4390")!;
    const seen: string[] = [];
    const answer = async (url: string) => {
      seen.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({ tag_name: "v0.7.1", html_url: "http://127.0.0.1:4390/releases/tag/v0.7.1" }),
      };
    };
    expect(await checkForUpdate("0.7.0", answer, feed)).toMatchObject({ version: "0.7.1" });
    expect(seen).toEqual(["http://127.0.0.1:4390/latest"]);
    // GitHub's page is not a page of this feed.
    expect(await latestRelease(release("v0.7.1"), feed)).toBeNull();
  });
});

describe("checkForUpdate", () => {
  it("offers only a newer version", async () => {
    expect(await checkForUpdate("0.1.0", release("v0.1.1"))).toMatchObject({ version: "0.1.1" });
    expect(await checkForUpdate("0.1.1", release("v0.1.1"))).toBeNull();
  });
});
