// A copy of one commit of a repository, as GitHub hands it (a gzip tar),
// read and written to a folder without running `tar` or `git`: only plain
// files and folders are made, never a link, never anything outside the
// folder, and nothing larger than the limits. Kept free of Electron to be
// tested alone.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";

export interface SnapshotFile {
  /** Relative to the repository's root, with "/". */
  path: string;
  executable: boolean;
  data: Buffer;
}

export interface Snapshot {
  /** The commit the copy was made from, as the archive says. */
  commit: string | null;
  files: SnapshotFile[];
  /** What the repository has and the copy leaves out (links, names this Mac cannot hold). */
  skipped: string[];
}

/** The archive cannot be used: its text is written for the person. */
export class SnapshotError extends Error {}

export interface SnapshotLimits {
  files: number;
  bytes: number;
}

const BLOCK = 512;

function field(block: Buffer, start: number, length: number): string {
  const slice = block.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end < 0 ? slice.length : end).toString("utf8");
}

function octal(block: Buffer, start: number, length: number): number {
  // Sizes past 8 GB are written in another way; nothing that large belongs here.
  if ((block[start] ?? 0) & 0x80) throw new SnapshotError("O repositório tem um arquivo grande demais.");
  const value = field(block, start, length).trim();
  if (!value) return 0;
  const parsed = parseInt(value, 8);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new SnapshotError("A cópia do repositório veio ilegível.");
  return parsed;
}

/** The records of an extended header: "<length> <key>=<value>\n", one after the other. */
function records(data: Buffer): Map<string, string> {
  const found = new Map<string, string>();
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(0x20, at);
    if (space < 0) break;
    const length = Number(data.subarray(at, space).toString("latin1"));
    if (!Number.isInteger(length) || length <= space - at + 1 || at + length > data.length) break;
    const record = data.subarray(space + 1, at + length - 1).toString("utf8");
    const equals = record.indexOf("=");
    if (equals > 0) found.set(record.slice(0, equals), record.slice(equals + 1));
    at += length;
  }
  return found;
}

/**
 * Where an entry goes inside the copy: the archive's top folder is dropped,
 * and a name that could leave the folder, or that git itself would never
 * hold, is refused.
 */
export function insidePath(name: string): string | null {
  const parts = name.split("/");
  parts.shift();
  const kept = parts.filter((part) => part !== "");
  if (kept.length === 0) return null;
  for (const part of kept) {
    if (part === "." || part === ".." || part.toLowerCase() === ".git") return null;
    if (/[\\\0]/.test(part) || part.length > 255) return null;
  }
  return kept.join("/");
}

export function readSnapshot(archive: Buffer, limits: SnapshotLimits): Snapshot {
  let tar: Buffer;
  try {
    // The files' own size plus what the archive spends on each one; past that it is refused before being opened whole.
    tar = gunzipSync(archive, { maxOutputLength: limits.bytes + limits.files * 2048 + 1024 * 1024 });
  } catch (error) {
    if ((error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE")
      throw new SnapshotError("O repositório é grande demais para o Assistente escrever nele.");
    throw new SnapshotError("A cópia do repositório veio ilegível.");
  }

  const snapshot: Snapshot = { commit: null, files: [], skipped: [] };
  // This Mac holds one file or folder per name, whatever the capitals or the accents' encoding: of two
  // names that would land on the same place, the second stays out of the copy.
  const fold = (path: string) => path.normalize("NFC").toLowerCase();
  const fileKeys = new Set<string>();
  const folderSpelling = new Map<string, string>();
  const fits = (path: string): boolean => {
    const parts = path.split("/");
    if (fileKeys.has(fold(path)) || folderSpelling.has(fold(path))) return false;
    const folders: string[] = [];
    for (let depth = 1; depth < parts.length; depth += 1) {
      const folder = parts.slice(0, depth).join("/");
      const spelled = folderSpelling.get(fold(folder));
      if (fileKeys.has(fold(folder)) || (spelled !== undefined && spelled !== folder)) return false;
      folders.push(folder);
    }
    for (const folder of folders) folderSpelling.set(fold(folder), folder);
    fileKeys.add(fold(path));
    return true;
  };
  let total = 0;
  let longName: string | null = null;
  let at = 0;

  while (at + BLOCK <= tar.length) {
    const header = tar.subarray(at, at + BLOCK);
    at += BLOCK;
    if (header.every((byte) => byte === 0)) break;

    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] ?? 0);
    const body = tar.subarray(at, at + size);
    if (body.length !== size) throw new SnapshotError("A cópia do repositório veio cortada.");
    at += Math.ceil(size / BLOCK) * BLOCK;

    if (type === "g") {
      const comment = records(body).get("comment");
      if (comment && /^[a-f0-9]{40}$/.test(comment)) snapshot.commit = comment;
      continue;
    }
    // The name of the next entry, when it does not fit in a header (the two ways of writing it).
    if (type === "x") {
      longName = records(body).get("path") ?? longName;
      continue;
    }
    if (type === "L") {
      const end = body.indexOf(0);
      longName = body.subarray(0, end < 0 ? body.length : end).toString("utf8");
      continue;
    }

    const prefix = field(header, 345, 155);
    const name = longName ?? (prefix ? `${prefix}/${field(header, 0, 100)}` : field(header, 0, 100));
    longName = null;
    if (type === "5") continue;

    const path = insidePath(name);
    if (path === null) {
      snapshot.skipped.push(name.split("/").slice(1).join("/") || name);
      continue;
    }
    // Links and whatever else is not a plain file stay out: nothing in the copy may point elsewhere.
    if (type !== "0" && type !== "\0") {
      snapshot.skipped.push(path);
      continue;
    }
    if (!fits(path)) {
      snapshot.skipped.push(path);
      continue;
    }

    total += size;
    if (snapshot.files.length >= limits.files || total > limits.bytes)
      throw new SnapshotError("O repositório é grande demais para o Assistente escrever nele.");
    snapshot.files.push({ path, executable: (octal(header, 100, 8) & 0o111) !== 0, data: Buffer.from(body) });
  }
  return snapshot;
}

/** Writes the files under `root`, which must be new: an existing file is never replaced. */
export function writeSnapshot(files: SnapshotFile[], root: string): void {
  for (const file of files) {
    const target = join(root, ...file.path.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.data, { mode: file.executable ? 0o755 : 0o644, flag: "wx" });
  }
}
