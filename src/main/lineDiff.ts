// What changed in one file, line by line, written the way `git diff` writes
// it, so the Assistente reads what it is about to send the same way it reads
// a pull request. Made here because nothing of git runs on what a model
// wrote. Kept free of Electron to be tested alone.

export interface FileDiff {
  text: string;
  added: number;
  removed: number;
  binary: boolean;
}

type Op = { kind: " " | "-" | "+"; line: string };

/** Past this, the middle of a file is shown as taken out and put back whole (the table would be too large). */
const MAX_CELLS = 4_000_000;
const CONTEXT = 3;

const isBinary = (data: Buffer) => data.subarray(0, 8000).includes(0);

function linesOf(data: Buffer | null): string[] {
  if (data === null || data.length === 0) return [];
  const lines = data.toString("utf8").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** The longest run of lines the two share, kept; the rest, taken out or put in. */
function middle(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0 || n * m > MAX_CELLS)
    return [...a.map((line): Op => ({ kind: "-", line })), ...b.map((line): Op => ({ kind: "+", line }))];
  const width = m + 1;
  // n·m is bounded, so the shorter side (and the longest run) fits in 16 bits.
  const table = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i] === b[j]
          ? table[(i + 1) * width + j + 1]! + 1
          : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ kind: " ", line: a[i]! });
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) {
      ops.push({ kind: "-", line: a[i]! });
      i += 1;
    } else {
      ops.push({ kind: "+", line: b[j]! });
      j += 1;
    }
  }
  while (i < n) ops.push({ kind: "-", line: a[i++]! });
  while (j < m) ops.push({ kind: "+", line: b[j++]! });
  return ops;
}

function script(a: string[], b: string[]): Op[] {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const keep = (line: string): Op => ({ kind: " ", line });
  return [
    ...a.slice(0, start).map(keep),
    ...middle(a.slice(start, endA), b.slice(start, endB)),
    ...a.slice(endA).map(keep),
  ];
}

/** The changed stretches, each with a few lines around it. */
function hunks(ops: Op[]): string[] {
  const out: string[] = [];
  const changed = ops.map((op, index) => (op.kind === " " ? -1 : index)).filter((index) => index >= 0);
  let at = 0;
  while (at < changed.length) {
    const from = Math.max(0, changed[at]! - CONTEXT);
    let last = changed[at]!;
    // Changes close to each other share one stretch.
    while (at + 1 < changed.length && changed[at + 1]! - last <= CONTEXT * 2) last = changed[++at]!;
    at += 1;
    const to = Math.min(ops.length, last + CONTEXT + 1);
    let oldStart = 1;
    let newStart = 1;
    for (const op of ops.slice(0, from)) {
      if (op.kind !== "+") oldStart += 1;
      if (op.kind !== "-") newStart += 1;
    }
    const part = ops.slice(from, to);
    const oldCount = part.filter((op) => op.kind !== "+").length;
    const newCount = part.filter((op) => op.kind !== "-").length;
    out.push(
      `@@ -${oldCount === 0 ? oldStart - 1 : oldStart},${oldCount} +${newCount === 0 ? newStart - 1 : newStart},${newCount} @@`,
      ...part.map((op) => `${op.kind}${op.line}`),
    );
  }
  return out;
}

/** `before` null: the file is new. `after` null: the file is deleted. */
export function fileDiff(path: string, before: Buffer | null, after: Buffer | null): FileDiff {
  const head = [`diff --git a/${path} b/${path}`];
  if (before === null) head.push("new file mode 100644");
  if (after === null) head.push("deleted file mode 100644");
  if ((before !== null && isBinary(before)) || (after !== null && isBinary(after)))
    return { text: `${[...head, "Binary files differ"].join("\n")}\n`, added: 0, removed: 0, binary: true };
  const ops = script(linesOf(before), linesOf(after));
  head.push(`--- ${before === null ? "/dev/null" : `a/${path}`}`, `+++ ${after === null ? "/dev/null" : `b/${path}`}`);
  return {
    text: `${[...head, ...hunks(ops)].join("\n")}\n`,
    added: ops.filter((op) => op.kind === "+").length,
    removed: ops.filter((op) => op.kind === "-").length,
    binary: false,
  };
}
