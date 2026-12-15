import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DELETE_MARK, WRITER_RULES, createWriter, readWriterLine, writerArgs } from "../src/main/writerEngine.js";

const line = (value: unknown) => JSON.stringify(value);
const opening = (over: Record<string, unknown> = {}) => ({
  type: "system",
  subtype: "init",
  tools: ["Edit", "Glob", "Grep", "Read", "Write"],
  mcp_servers: [],
  permissionMode: "dontAsk",
  ...over,
});

describe("the session that writes", () => {
  it("opens with tools for files only, in its folder only, and nothing of anybody's settings", () => {
    const args = writerArgs("sonnet");
    const after = (flag: string) => args[args.indexOf(flag) + 1];
    expect(after("--tools")).toBe("Read,Edit,Write,Glob,Grep");
    expect(after("--setting-sources")).toBe("");
    expect(after("--permission-mode")).toBe("dontAsk");
    expect(args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--allowedTools") + 3)).toEqual([
      "Read(./**)",
      "Edit(./**)",
    ]);
    expect(args).toContain("--strict-mcp-config");
    expect(args).not.toContain("--mcp-config");
    expect(args).toContain("--no-session-persistence");
    expect(args).toContain("--disable-slash-commands");
    expect(args.join(" ")).not.toMatch(/Bash|WebFetch|WebSearch|dangerously|bypass/);
    expect(after("--model")).toBe("sonnet");
    expect(after("--append-system-prompt")).toBe(WRITER_RULES);
    expect(WRITER_RULES).toContain(DELETE_MARK);
  });

  it("takes the model only when it looks like one", () => {
    expect(writerArgs()).not.toContain("--model");
    expect(writerArgs("--dangerously-skip-permissions")).not.toContain("--model");
    expect(writerArgs("opus; rm -rf")).not.toContain("--model");
  });

  it("checks what the session says it has when it opens", () => {
    expect(readWriterLine(line(opening()))).toEqual({ kind: "opened", problem: null });
    expect(readWriterLine(line(opening({ tools: ["Read", "Bash"] })))).toMatchObject({
      problem: expect.stringContaining("ferramentas"),
    });
    expect(readWriterLine(line(opening({ tools: ["Read", "mcp__x__y"] })))).toMatchObject({
      problem: expect.stringContaining("ferramentas"),
    });
    expect(readWriterLine(line(opening({ tools: undefined })))).toMatchObject({ problem: expect.any(String) });
    expect(readWriterLine(line(opening({ mcp_servers: [{ name: "intruso" }] })))).toMatchObject({
      problem: expect.stringContaining("conectores"),
    });
    expect(readWriterLine(line(opening({ mcp_servers: undefined })))).toMatchObject({ problem: expect.any(String) });
    expect(readWriterLine(line(opening({ permissionMode: "bypassPermissions" })))).toMatchObject({
      problem: expect.stringContaining("permissões"),
    });
  });

  it("reads the steps and the end, and ignores the rest", () => {
    expect(
      readWriterLine(line({ type: "assistant", message: { content: [{ type: "tool_use", name: "Edit" }] } })),
    ).toEqual({ kind: "step" });
    expect(
      readWriterLine(line({ type: "assistant", message: { content: [{ type: "text", text: "oi" }] } })),
    ).toBeNull();
    expect(readWriterLine(line({ type: "result", subtype: "success", result: "Mudei o texto." }))).toEqual({
      kind: "ended",
      ok: true,
      text: "Mudei o texto.",
    });
    expect(readWriterLine(line({ type: "result", subtype: "error_max_turns", is_error: true }))).toEqual({
      kind: "ended",
      ok: false,
      text: "",
    });
    expect(readWriterLine("isto não é JSON")).toBeNull();
    expect(readWriterLine(line({ type: "user" }))).toBeNull();
  });
});

describe("running the session", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  /** A program in the place of Claude Code: reads the task and prints these lines. */
  function program(lines: unknown[], tail = "") {
    const folder = mkdtempSync(join(tmpdir(), "ani9-escritor-"));
    folders.push(folder);
    const path = join(folder, "claude");
    const printed = lines.map((entry) => `printf '%s\\n' '${JSON.stringify(entry).replaceAll("'", "")}'`).join("\n");
    writeFileSync(path, `#!/bin/sh\ncat > "${folder}/tarefa.txt"\n${printed}\n${tail}\n`);
    chmodSync(path, 0o755);
    return { path, folder };
  }
  const run = (path: string | null, signal = new AbortController().signal) => {
    let steps = 0;
    return createWriter({ find: () => path, env: () => ({ PATH: "/usr/bin:/bin" }) })({
      cwd: tmpdir(),
      prompt: "Troque o texto.",
      signal,
      onStep: () => {
        steps += 1;
      },
    }).then((result) => ({ result, steps }));
  };
  const step = { type: "assistant", message: { content: [{ type: "tool_use", name: "Edit" }] } };
  const end = { type: "result", subtype: "success", result: "Feito." };

  it("gives the task, counts the steps and returns what the session said", async () => {
    const { path } = program([opening(), step, step, end]);
    expect(await run(path)).toEqual({ result: { ok: true, summary: "Feito." }, steps: 2 });
  });

  it("ends a session that opens with anything but file tools, before it does a thing", async () => {
    const { path } = program([opening({ tools: ["Read", "Bash"] }), step, end], "sleep 5");
    const { result, steps } = await run(path);
    expect(result).toEqual({ ok: false, error: expect.stringContaining("ferramentas que não são de arquivo") });
    expect(steps).toBe(0);
  });

  it("ends a session that works without having said what it has", async () => {
    const { path } = program([step, end], "sleep 5");
    expect((await run(path)).result).toEqual({ ok: false, error: expect.stringContaining("não disse") });
  });

  it("says so when Claude Code is missing, closes early, fails or is interrupted", async () => {
    expect((await run(null)).result).toEqual({ ok: false, error: expect.stringContaining("não encontrado") });
    expect((await run(program([opening()]).path)).result).toEqual({
      ok: false,
      error: expect.stringContaining("fechou antes de terminar"),
    });
    expect(
      (await run(program([opening(), { type: "result", subtype: "error", is_error: true, result: "limite" }]).path))
        .result,
    ).toEqual({ ok: false, error: "limite" });
    const stop = new AbortController();
    const waiting = run(program([opening()], "sleep 20").path, stop.signal);
    setTimeout(() => stop.abort(), 150);
    expect((await waiting).result).toEqual({ ok: false, error: "interrompida" });
  });
});
