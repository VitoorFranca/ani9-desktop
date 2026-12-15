// Makes, for the tests, the kind of archive GitHub hands for a commit.

import { gzipSync } from "node:zlib";

export interface Entry {
  name: string;
  data?: string | Buffer;
  /** "0" file (default), "5" folder, "2" link, "x" extended header, "g" the archive's own header. */
  type?: string;
  mode?: number;
}

function header(name: string, size: number, type: string, mode: number): Buffer {
  const block = Buffer.alloc(512);
  block.write(name.slice(0, 100), 0, "utf8");
  block.write(mode.toString(8).padStart(7, "0"), 100, "latin1");
  block.write(size.toString(8).padStart(11, "0"), 124, "latin1");
  block.write(type, 156, "latin1");
  block.write("ustar", 257, "latin1");
  return block;
}

function entry({ name, data = "", type = "0", mode = 0o644 }: Entry): Buffer {
  const body = typeof data === "string" ? Buffer.from(data, "utf8") : data;
  const padded = Buffer.alloc(Math.ceil(body.length / 512) * 512);
  body.copy(padded);
  return Buffer.concat([header(name, body.length, type, mode), padded]);
}

const record = (key: string, value: string) => {
  const text = ` ${key}=${value}\n`;
  let length = text.length + 1;
  while (`${length}${text}`.length !== length) length = `${length}${text}`.length;
  return `${length}${text}`;
};

/** A name too long for a header goes in an extended header before the entry. */
export const longName = (name: string, data: string): Entry[] => [
  { name: "pax", type: "x", data: record("path", name) },
  { name: name.slice(0, 90), data },
];

/** The archive of a commit: everything under one top folder, as GitHub names it. */
export function tarball(commit: string, entries: Entry[], top = "dona-app-abc1234"): Buffer {
  return gzipSync(
    Buffer.concat([
      entry({ name: "pax_global_header", type: "g", data: record("comment", commit) }),
      entry({ name: `${top}/`, type: "5" }),
      ...entries.map((item) =>
        item.type === "x"
          ? entry(item)
          : entry({ ...item, name: item.name.startsWith("/") ? item.name : `${top}/${item.name}` }),
      ),
      Buffer.alloc(1024),
    ]),
  );
}
