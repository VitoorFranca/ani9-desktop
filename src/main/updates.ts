// New versions: the app looks up the latest release on GitHub. Where it can
// replace itself (selfUpdate.ts) it installs the release's own .zip; where it
// cannot, it only tells the person and links to the release.

export const REPOSITORY = "VitoorFranca/ani9-desktop";
export const RELEASES_URL = `https://github.com/${REPOSITORY}/releases`;

/** Where releases are read from. Only addresses that begin as these say are ever opened or downloaded. */
export interface Feed {
  /** The latest release, as GitHub's API describes it. */
  latest: string;
  /** Every page of a release begins with this. */
  pages: string;
  /** Every file of a release begins with this. */
  files: string;
}

export const GITHUB_FEED: Feed = {
  latest: `https://api.github.com/repos/${REPOSITORY}/releases/latest`,
  pages: `${RELEASES_URL}/`,
  files: `${RELEASES_URL}/download/`,
};

/**
 * A feed for tests, built into a test build (build.mjs): only a server on
 * this Mac. Anything else gives null, and the app reads GitHub.
 */
export function testFeed(base: string | undefined): Feed | null {
  if (!base) return null;
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port) return null;
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) return null;
  return { latest: `${url.origin}/latest`, pages: `${url.origin}/releases/`, files: `${url.origin}/download/` };
}

/** The app as a release publishes it for the app itself to install. */
export interface Bundle {
  url: string;
  /** Bytes of the .zip, as the release lists it. */
  size: number;
  /** The file with the SHA-256 of the .zip. */
  sumUrl: string;
  /** The SHA-256 GitHub itself computed, when it tells. */
  digest?: string;
}

export interface Release {
  version: string;
  url: string;
  /** Absent in a release without the .zip (before 0.7.0): that one is only downloaded by hand. */
  bundle?: Bundle;
}

/** No release of the app comes near this; a bigger file is not one. */
export const MAX_BUNDLE_BYTES = 1024 * 1024 * 1024;

export const bundleName = (version: string) => `ANI-9-${version}-macos-arm64.zip`;

type Version = [number, number, number];

export function parseVersion(text: string): Version | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Whether `latest` is newer than `current` (both like "1.2.3" or "v1.2.3"). */
export function isNewer(latest: string, current: string): boolean {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i]! !== b[i]!) return a[i]! > b[i]!;
  }
  return false;
}

type Fetch = (
  url: string,
  init?: { headers?: Record<string, string> },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** The .zip of this version among the files of the release, only at the exact address a release of this repository has. */
function bundleOf(assets: unknown, version: string, feed: Feed): Bundle | undefined {
  if (!Array.isArray(assets)) return undefined;
  const name = bundleName(version);
  const at = (file: string) => `${feed.files}v${version}/${file}`;
  const find = (file: string) =>
    assets.find(
      (asset): asset is { name: string; size?: unknown; digest?: unknown } =>
        typeof asset === "object" &&
        asset !== null &&
        (asset as { name?: unknown }).name === file &&
        (asset as { browser_download_url?: unknown }).browser_download_url === at(file),
    );
  const zip = find(name);
  const sum = find(`${name}.sha256`);
  if (!zip || !sum) return undefined;
  const size = zip.size;
  if (typeof size !== "number" || !Number.isInteger(size) || size <= 0 || size > MAX_BUNDLE_BYTES) return undefined;
  const digest = typeof zip.digest === "string" ? /^sha256:([0-9a-f]{64})$/.exec(zip.digest)?.[1] : undefined;
  return { url: at(name), size, sumUrl: at(`${name}.sha256`), ...(digest ? { digest } : {}) };
}

/** The latest published release, or null when there is none yet. Throws when GitHub cannot be reached. */
export async function latestRelease(fetchImpl: Fetch, feed: Feed = GITHUB_FEED): Promise<Release | null> {
  const response = await fetchImpl(feed.latest, {
    headers: { accept: "application/vnd.github+json", "user-agent": "ani9-desktop" },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub respondeu ${response.status}`);
  const body = (await response.json()) as { tag_name?: unknown; html_url?: unknown; assets?: unknown };
  const tag = typeof body.tag_name === "string" ? body.tag_name : "";
  const url = typeof body.html_url === "string" ? body.html_url : "";
  const parsed = parseVersion(tag);
  // Only a page of this repository's releases is ever opened.
  if (!parsed || !url.startsWith(feed.pages)) return null;
  const version = parsed.join(".");
  const bundle = bundleOf(body.assets, version, feed);
  return { version, url, ...(bundle ? { bundle } : {}) };
}

/** The release to offer, when it is newer than the running app. */
export async function checkForUpdate(
  current: string,
  fetchImpl: Fetch,
  feed: Feed = GITHUB_FEED,
): Promise<Release | null> {
  const latest = await latestRelease(fetchImpl, feed);
  return latest && isNewer(latest.version, current) ? latest : null;
}
