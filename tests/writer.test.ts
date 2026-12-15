import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Answer, RepoStore, Run } from "../src/main/github.js";
import { ToolError, type LocalAction, type LocalTool, type LocalToolContext } from "../src/main/localTools.js";
import { createWriterTools } from "../src/main/writer.js";
import { DELETE_MARK, type WriterJob, type WriterResult } from "../src/main/writerEngine.js";
import { tarball, type Entry } from "./tarball.js";

const COMMIT = "c".repeat(40);
const TREE = "d".repeat(40);
const sha = (text: string) => createHash("sha1").update(text).digest("hex");

const REPO_FILES: Entry[] = [
  { name: "README.md", data: "# App\n\nUm app.\n" },
  { name: "src/soma.ts", data: "export const soma = (a: number, b: number) => a - b;\n" },
  { name: "src/velho.ts", data: "export const velho = 1;\n" },
  { name: "bin/rodar.sh", data: "#!/bin/sh\necho oi\n", mode: 0o755 },
  { name: ".github/workflows/ci.yml", data: "on: push\n" },
];

type Call = { args: string[]; body: Record<string, unknown> | null };

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function setup(
  options: {
    repos?: string[];
    answer?: Answer | (() => Promise<Answer> | Answer);
    /** What the session does in the folder of the copy. */
    write?: (job: WriterJob) => Promise<WriterResult> | WriterResult;
    /** Branches GitHub already has, with the commit each points to. */
    branches?: Record<string, string>;
    writeMs?: number;
    files?: Entry[];
    isPrivate?: boolean;
    pullFails?: boolean;
  } = {},
) {
  const workDir = mkdtempSync(join(tmpdir(), "ani9-escritas-"));
  folders.push(workDir);
  const calls: Call[] = [];
  const branches: Record<string, string> = { main: COMMIT, ...options.branches };
  const run: Run = async (args, input) => {
    const body = input ? (JSON.parse(input) as Record<string, unknown>) : null;
    calls.push({ args, body });
    const path = args.find((arg) => arg.startsWith("repos/")) ?? "";
    const method = args.includes("-X") ? args[args.indexOf("-X") + 1] : "GET";
    const ok = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
    const missing = { code: 1, stdout: '{"message":"Not Found"}', stderr: "gh: Not Found (HTTP 404)" };
    if (path === "repos/dona/app") return ok({ default_branch: "main", private: options.isPrivate ?? true });
    if (path.startsWith("repos/dona/app/commits/heads/")) {
      const head = branches[path.slice("repos/dona/app/commits/heads/".length)];
      return head ? ok({ sha: head, commit: { tree: { sha: TREE } } }) : missing;
    }
    if (path.startsWith("repos/dona/app/git/ref/heads/")) {
      const head = branches[path.slice("repos/dona/app/git/ref/heads/".length)];
      return head ? ok({ object: { sha: head } }) : missing;
    }
    if (method === "POST" && path === "repos/dona/app/git/blobs") return ok({ sha: sha(String(body?.content)) });
    if (method === "POST" && path === "repos/dona/app/git/trees") return ok({ sha: sha(JSON.stringify(body)) });
    if (method === "POST" && path === "repos/dona/app/git/commits") return ok({ sha: sha(JSON.stringify(body)) });
    if (method === "POST" && path === "repos/dona/app/git/refs") return ok({ ref: body?.ref });
    if (method === "PATCH" && path.startsWith("repos/dona/app/git/refs/heads/")) return ok({ ref: path });
    if (method === "POST" && path === "repos/dona/app/pulls")
      return options.pullFails
        ? { code: 1, stdout: "", stderr: "gh: Validation Failed (HTTP 422)" }
        : ok({ number: 12, html_url: "https://github.com/dona/app/pull/12" });
    return missing;
  };
  const downloads: string[][] = [];
  const download = async (args: string[]) => {
    downloads.push(args);
    // The archive says which commit it is: the one that was asked for.
    return { code: 0, data: tarball(args[1]!.split("/").at(-1)!, options.files ?? REPO_FILES), stderr: "" };
  };
  let repos = options.repos ?? ["dona/app"];
  const store: RepoStore = {
    list: () => [...repos],
    allow: (more) => void (repos = [...repos, ...more]),
    remove: (repo) => void (repos = repos.filter((entry) => entry !== repo)),
  };
  const asked: { message: string; detail: string; yes: string }[] = [];
  const confirm = vi.fn(async (ask: { message: string; detail: string; yes: string }, _ended: AbortSignal) => {
    asked.push(ask);
    return typeof options.answer === "function" ? options.answer() : (options.answer ?? "sim");
  });
  const jobs: WriterJob[] = [];
  const awake: boolean[] = [];
  const writer = createWriterTools({
    run,
    repos: store,
    confirm,
    answerWithinMs: 500,
    download,
    write: async (job) => {
      jobs.push(job);
      return options.write
        ? options.write(job)
        : (writeFileSync(join(job.cwd, "src/soma.ts"), "export const soma = (a: number, b: number) => a + b;\n"),
          { ok: true, summary: "Troquei a subtração pela soma." });
    },
    workDir,
    writeMs: options.writeMs ?? 5000,
    onWriting: (writing) => awake.push(writing),
  });
  const reports: LocalAction[] = [];
  const contextOf = (channel: string): LocalToolContext => ({
    channel,
    model: "sonnet",
    memory: new Map<string, string>(),
    ended: new AbortController().signal,
    report: (action) => reports.push(action),
  });
  const chat = contextOf("chat");
  const use = (name: string, input: Record<string, unknown> = {}, context = chat) =>
    (writer.tools.find((tool) => tool.name === name) as LocalTool).run(input as never, context) as Promise<
      Record<string, unknown>
    >;
  /** Starts a piece of writing and waits for its end to be told. */
  const written = async (input: Record<string, unknown> = {}) => {
    const told = reports.length;
    const started = await use("github_escrever", {
      repositorio: "dona/app",
      tarefa: "Corrija a função soma, que está subtraindo.",
      ...input,
    });
    await vi.waitFor(() => expect(reports.length).toBe(told + 1));
    return String(started.escrita);
  };
  const posts = (path: string) => calls.filter((call) => call.args.includes(path) && call.body !== null);
  return {
    writer,
    workDir,
    calls,
    downloads,
    jobs,
    reports,
    asked,
    confirm,
    use,
    written,
    contextOf,
    posts,
    store,
    awake,
    branches,
  };
}

const send = (id: string, over: Record<string, unknown> = {}) => ({
  escrita: id,
  branch: "assistente/corrige-soma",
  mensagem: "Corrige a soma",
  ...over,
});

describe("writing for a pull request", () => {
  it("writes on a copy of the commit, in a folder of the app's, and tells the conversation when it ends", async () => {
    const t = setup();
    const started = await t.use("github_escrever", {
      repositorio: "dona/app",
      tarefa: "Corrija a função soma, que está subtraindo.",
    });
    expect(started).toMatchObject({ repositorio: "dona/app", a_partir_de: "main (ccccccc)" });
    expect(String(started.instrucao)).toContain("lembrete do sistema");
    await vi.waitFor(() => expect(t.reports).toHaveLength(1));

    expect(t.downloads).toEqual([["api", `repos/dona/app/tarball/${COMMIT}`]]);
    const job = t.jobs[0]!;
    expect(job.cwd).toBe(join(t.workDir, String(started.escrita), "repo"));
    expect(job.prompt).toContain("Corrija a função soma");
    expect(job.model).toBe("sonnet");
    expect(readFileSync(join(job.cwd, "README.md"), "utf8")).toBe("# App\n\nUm app.\n");
    expect(t.reports[0]).toMatchObject({ outcome: "feito" });
    expect(t.reports[0]!.label).toContain("1 arquivo(s), +1 −1");
    expect(t.reports[0]!.label).toContain("nada foi enviado");
    expect(t.reports[0]!.note).toContain(`escrita ${String(started.escrita)}`);
    expect(t.reports[0]!.note).toContain("Troquei a subtração pela soma.");
    // The Mac was kept awake while it wrote, and only then.
    expect(t.awake).toEqual([true, false]);
    // Nothing went to GitHub.
    expect(t.calls.filter((call) => call.body !== null)).toEqual([]);
  });

  it("starts from another branch when asked", async () => {
    const t = setup({ branches: { arvore: "e".repeat(40) } });
    const started = await t.use("github_escrever", {
      repositorio: "dona/app",
      tarefa: "Ajuste o texto da árvore.",
      base: "arvore",
    });
    expect(started.a_partir_de).toBe("arvore (eeeeeee)");
    await vi.waitFor(() => expect(t.downloads).toEqual([["api", `repos/dona/app/tarball/${"e".repeat(40)}`]]));
  });

  it("reads what changed, as a diff, and says it was not tested", async () => {
    const t = setup({
      write: (job) => {
        writeFileSync(join(job.cwd, "src/soma.ts"), "export const soma = (a: number, b: number) => a + b;\n");
        writeFileSync(join(job.cwd, "src/novo.ts"), "export const novo = 2;\n");
        writeFileSync(join(job.cwd, "src/velho.ts"), `${DELETE_MARK}\n`);
        // A new file given up, and one written back as it was: neither is a change.
        writeFileSync(join(job.cwd, "rascunho.txt"), DELETE_MARK);
        writeFileSync(join(job.cwd, "README.md"), "# App\n\nUm app.\n");
        return { ok: true, summary: "Pronto." };
      },
    });
    const id = await t.written();
    const read = await t.use("github_escrita_ler", { escrita: id });
    expect(read).toMatchObject({
      escrita: id,
      estado: "pronta",
      testado: false,
      o_que_quem_escreveu_disse: "Pronto.",
      arquivos_alterados: [
        { caminho: "src/novo.ts", o_que: "novo", linhas: "+1 −0" },
        { caminho: "src/soma.ts", o_que: "alterado", linhas: "+1 −1" },
        { caminho: "src/velho.ts", o_que: "apagado", linhas: "+0 −1" },
      ],
    });
    expect(read.diff).toContain("-export const soma = (a: number, b: number) => a - b;");
    expect(read.diff).toContain("+export const soma = (a: number, b: number) => a + b;");
    expect(read.diff).toContain("deleted file mode 100644\n--- a/src/velho.ts");
    expect(read).not.toHaveProperty("nao_pode_ser_enviada_assim");

    const one = await t.use("github_escrita_ler", { escrita: id, arquivos: ["src/novo.ts"] });
    expect(one.diff).toBe(
      "diff --git a/src/novo.ts b/src/novo.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/novo.ts\n@@ -0,0 +1,1 @@\n+export const novo = 2;\n",
    );
    expect(await t.use("github_escrita_ler")).toMatchObject({
      escritas: [{ escrita: id, repositorio: "dona/app", estado: "pronta" }],
    });
  });

  it("belongs to the conversation that asked: another one neither reads nor sends it", async () => {
    const t = setup();
    const id = await t.written();
    const orb = t.contextOf("orb");
    await expect(t.use("github_escrita_ler", { escrita: id }, orb)).rejects.toThrow(ToolError);
    await expect(t.use("github_escrita_enviar", send(id), orb)).rejects.toThrow(/Não há escrita/);
    await expect(t.use("github_escrita_descartar", { escrita: id }, orb)).rejects.toThrow(ToolError);
    expect(await t.use("github_escrita_ler", {}, orb)).toEqual({ escritas: [] });
    await expect(t.use("github_escrita_ler", { escrita: "000000" })).rejects.toThrow(/Não há escrita/);
  });

  it("sends, with the person's yes, one commit on a new branch made by the app itself", async () => {
    const t = setup({
      write: (job) => {
        writeFileSync(join(job.cwd, "src/soma.ts"), "export const soma = (a: number, b: number) => a + b;\n");
        writeFileSync(join(job.cwd, "bin/rodar.sh"), "#!/bin/sh\necho olá\n");
        writeFileSync(join(job.cwd, "src/velho.ts"), DELETE_MARK);
        return { ok: true, summary: "Pronto." };
      },
    });
    const id = await t.written();
    await t.use("github_escrita_ler", { escrita: id });
    const sent = await t.use("github_escrita_enviar", send(id, { mensagem: "Corrige a soma\n\nEstava subtraindo." }));

    expect(t.asked).toEqual([
      {
        message: "Enviar o que o Assistente escreveu para dona/app?",
        detail: [
          "Branch nova assistente/corrige-soma, a partir de main",
          "3 arquivo(s), +2 −3: bin/rodar.sh, src/soma.ts, src/velho.ts",
          "“Corrige a soma”",
          "Nada foi testado. Não entra na branch principal: o merge pede outro sim.",
        ].join("\n"),
        yes: "Enviar",
      },
    ]);

    const blobs = t.posts("repos/dona/app/git/blobs").map((call) => call.body!);
    expect(blobs.map((blob) => Buffer.from(String(blob.content), "base64").toString()).sort()).toEqual([
      "#!/bin/sh\necho olá\n",
      "export const soma = (a: number, b: number) => a + b;\n",
    ]);
    expect(blobs.every((blob) => blob.encoding === "base64")).toBe(true);
    // The file's text travels as the request's body, never on the command line.
    expect(t.calls.every((call) => !call.args.join(" ").includes("soma = ("))).toBe(true);

    const [tree] = t.posts("repos/dona/app/git/trees");
    expect(tree!.body).toEqual({
      base_tree: TREE,
      tree: [
        {
          path: "bin/rodar.sh",
          mode: "100755",
          type: "blob",
          sha: sha(Buffer.from("#!/bin/sh\necho olá\n").toString("base64")),
        },
        {
          path: "src/soma.ts",
          mode: "100644",
          type: "blob",
          sha: sha(Buffer.from("export const soma = (a: number, b: number) => a + b;\n").toString("base64")),
        },
        { path: "src/velho.ts", mode: "100644", type: "blob", sha: null },
      ],
    });
    const [commit] = t.posts("repos/dona/app/git/commits");
    expect(commit!.body).toEqual({
      message: "Corrige a soma\n\nEstava subtraindo.\n\nEscrito pelo Assistente do ANI-9 (Claude).",
      tree: sha(JSON.stringify(tree!.body)),
      parents: [COMMIT],
    });
    const made = sha(JSON.stringify(commit!.body));
    expect(t.posts("repos/dona/app/git/refs").map((call) => call.body)).toEqual([
      { ref: "refs/heads/assistente/corrige-soma", sha: made },
    ]);
    expect(t.posts("repos/dona/app/pulls")).toEqual([]);
    expect(sent).toEqual({
      feito: true,
      repositorio: "dona/app",
      branch: "assistente/corrige-soma",
      commit: made,
      url: "https://github.com/dona/app/tree/assistente/corrige-soma",
    });
    expect(t.reports.at(-1)).toEqual({
      label: "Enviar 3 arquivo(s) para a branch assistente/corrige-soma de dona/app (confirmado pela pessoa)",
      outcome: "feito",
    });
  });

  it("opens the pull request in the same yes when asked, and says so on a public repository", async () => {
    const t = setup({ isPrivate: false });
    const id = await t.written();
    await t.use("github_escrita_ler", { escrita: id });
    const sent = await t.use(
      "github_escrita_enviar",
      send(id, { pull_request: { titulo: "Corrige a soma", descricao: "A função subtraía.", rascunho: true } }),
    );
    expect(t.asked[0]!.detail).toContain("Também abre o pull request “Corrige a soma” para main.");
    expect(t.asked[0]!.detail).toContain("O repositório é público: qualquer pessoa vê.");
    expect(t.posts("repos/dona/app/pulls").map((call) => call.body)).toEqual([
      {
        title: "Corrige a soma",
        head: "assistente/corrige-soma",
        base: "main",
        body: "A função subtraía.",
        draft: true,
      },
    ]);
    expect(sent).toMatchObject({
      feito: true,
      pull_request: { numero: 12, url: "https://github.com/dona/app/pull/12" },
    });
    expect(t.reports.at(-1)!.label).toContain("e abrir o pull request “Corrige a soma”");
  });

  it("keeps what was sent when only the pull request fails", async () => {
    const t = setup({ pullFails: true });
    const id = await t.written();
    await t.use("github_escrita_ler", { escrita: id });
    const sent = await t.use(
      "github_escrita_enviar",
      send(id, { pull_request: { titulo: "Corrige a soma", descricao: "" } }),
    );
    expect(sent).toMatchObject({ feito: true, branch: "assistente/corrige-soma", pull_request: { aberto: false } });
    expect(t.reports.at(-1)).toMatchObject({ outcome: "feito" });
  });

  it("never writes on the main branch, nor on a branch it did not start from", async () => {
    const t = setup({ branches: { outra: "f".repeat(40) } });
    const id = await t.written();
    await t.use("github_escrita_ler", { escrita: id });
    await expect(t.use("github_escrita_enviar", send(id, { branch: "main" }))).rejects.toThrow(
      /nunca escreve direto na branch principal/,
    );
    await expect(t.use("github_escrita_enviar", send(id, { branch: "outra" }))).rejects.toThrow(/já existe no GitHub/);
    expect(t.confirm).not.toHaveBeenCalled();
    expect(t.calls.filter((call) => call.body !== null)).toEqual([]);
  });

  it("sends only what the Assistente read, as it was read", async () => {
    const t = setup();
    const id = await t.written();
    await expect(t.use("github_escrita_enviar", send(id))).rejects.toThrow(/ainda não leu esta escrita/);
    await t.use("github_escrita_ler", { escrita: id });
    writeFileSync(join(t.jobs[0]!.cwd, "README.md"), "# Outro\n");
    await expect(t.use("github_escrita_enviar", send(id))).rejects.toThrow(/ainda não leu esta escrita/);
    expect(t.confirm).not.toHaveBeenCalled();
  });

  it("checks again at the moment of the yes: what changed while the notice was open is not sent", async () => {
    let folder = "";
    const t = setup({
      answer: () => {
        writeFileSync(join(folder, "README.md"), "# Trocado com o aviso aberto\n");
        return "sim";
      },
    });
    const id = await t.written();
    folder = t.jobs[0]!.cwd;
    await t.use("github_escrita_ler", { escrita: id });
    const sent = await t.use("github_escrita_enviar", send(id));
    expect(sent).toMatchObject({ feito: false });
    expect(String(sent.motivo)).toContain("mudou depois da leitura");
    expect(t.calls.filter((call) => call.body !== null)).toEqual([]);
    expect(t.reports.at(-1)).toMatchObject({ outcome: "falhou" });
  });

  it("sends nothing when the person says no or does not answer", async () => {
    for (const answer of ["nao", "sem-resposta"] as const) {
      const t = setup({ answer });
      const id = await t.written();
      await t.use("github_escrita_ler", { escrita: id });
      expect(await t.use("github_escrita_enviar", send(id))).toMatchObject({ feito: false });
      expect(t.calls.filter((call) => call.body !== null)).toEqual([]);
      expect(t.reports.at(-1)).toMatchObject({ outcome: answer === "nao" ? "recusado" : "sem-resposta" });
      // The piece is still there, to be sent later.
      expect(await t.use("github_escrita_ler", { escrita: id })).toMatchObject({ estado: "pronta" });
    }
  });

  it("does not send a change to what makes other programs run commands", async () => {
    const t = setup({
      write: (job) => {
        writeFileSync(join(job.cwd, ".github/workflows/ci.yml"), "on: pull_request\n");
        mkdirSync(join(job.cwd, ".claude"), { recursive: true });
        writeFileSync(join(job.cwd, ".claude/settings.json"), "{}");
        writeFileSync(join(job.cwd, ".mcp.json"), "{}");
        // Inside a folder too: it may be opened as a project of its own.
        mkdirSync(join(job.cwd, "pacotes/um/.vscode"), { recursive: true });
        writeFileSync(join(job.cwd, "pacotes/um/.vscode/tasks.json"), "{}");
        writeFileSync(join(job.cwd, "README.md"), "# App novo\n");
        return { ok: true, summary: "Pronto." };
      },
    });
    const id = await t.written();
    const read = await t.use("github_escrita_ler", { escrita: id });
    expect(String((read.nao_pode_ser_enviada_assim as string[])[0])).toContain(".github/workflows/ci.yml");
    expect(String((read.nao_pode_ser_enviada_assim as string[])[0])).toContain("pacotes/um/.vscode/tasks.json");
    await expect(t.use("github_escrita_enviar", send(id))).rejects.toThrow(/outros programas rodarem comandos/);
    expect(t.confirm).not.toHaveBeenCalled();

    // Those files go back to what they were; the rest can be sent.
    const undone = await t.use("github_escrita_descartar", {
      escrita: id,
      arquivos: [
        ".github/workflows/ci.yml",
        ".claude/settings.json",
        ".mcp.json",
        "pacotes/um/.vscode/tasks.json",
        "../../fora.txt",
      ],
    });
    expect(undone).toMatchObject({
      desfeitos: [".github/workflows/ci.yml", ".claude/settings.json", ".mcp.json", "pacotes/um/.vscode/tasks.json"],
      nao_estavam_mudados: ["../../fora.txt"],
    });
    expect(readFileSync(join(t.jobs[0]!.cwd, ".github/workflows/ci.yml"), "utf8")).toBe("on: push\n");
    expect(existsSync(join(t.jobs[0]!.cwd, ".mcp.json"))).toBe(false);
    await expect(t.use("github_escrita_enviar", send(id))).rejects.toThrow(/ainda não leu/);
    expect(await t.use("github_escrita_ler", { escrita: id })).toMatchObject({
      arquivos_alterados: [{ caminho: "README.md", o_que: "alterado" }],
    });
    expect(await t.use("github_escrita_enviar", send(id))).toMatchObject({ feito: true });
  });

  it("goes on from what was sent: an adjustment is one more commit on the same branch, never by force", async () => {
    let round = 0;
    const t = setup({
      write: (job) => {
        round += 1;
        writeFileSync(join(job.cwd, "src/soma.ts"), `export const soma = ${round};\n`);
        return { ok: true, summary: `Rodada ${round}.` };
      },
    });
    const id = await t.written();
    await t.use("github_escrita_ler", { escrita: id });
    const first = await t.use("github_escrita_enviar", send(id));
    expect(await t.use("github_escrita_ler", { escrita: id })).toMatchObject({
      estado: "enviada",
      arquivos_alterados: [],
    });
    await expect(t.use("github_escrita_enviar", send(id))).rejects.toThrow(/nada a enviar/);

    // GitHub now has the branch, at the commit that was sent.
    const again = setup({
      branches: { "assistente/corrige-soma": String(first.commit) },
      write: (job) => {
        writeFileSync(join(job.cwd, "src/soma.ts"), "export const soma = 3;\n");
        return { ok: true, summary: "Ajuste." };
      },
    });
    const next = await again.written({ base: "assistente/corrige-soma" });
    expect(again.jobs[0]!.prompt).toContain("branch assistente/corrige-soma");
    await again.use("github_escrita_ler", { escrita: next });
    await again.use("github_escrita_enviar", send(next));
    expect(again.asked[0]!.detail).toContain("Mais um commit na branch assistente/corrige-soma");
    expect(again.posts("repos/dona/app/git/refs")).toEqual([]);
    const moved = again.calls.find((call) => call.args.includes("PATCH"))!;
    expect(moved.args).toContain("repos/dona/app/git/refs/heads/assistente/corrige-soma");
    expect(moved.body).toMatchObject({ force: false });
    expect(again.posts("repos/dona/app/git/commits")[0]!.body).toMatchObject({ parents: [String(first.commit)] });

    // In the same conversation: the second round tells the session what came before, and starts from the first.
    const told = t.reports.length;
    await t.use("github_escrever", { repositorio: "dona/app", tarefa: "Agora troque o nome da função.", escrita: id });
    await vi.waitFor(() => expect(t.reports.length).toBe(told + 1));
    expect(t.jobs[1]!.prompt).toContain("1. Corrija a função soma");
    expect(t.jobs[1]!.prompt).toContain("Agora:\nAgora troque o nome da função.");
    expect(t.downloads).toHaveLength(1);
    expect(await t.use("github_escrita_ler", { escrita: id })).toMatchObject({
      a_partir_de: `assistente/corrige-soma (${String(first.commit).slice(0, 7)})`,
      arquivos_alterados: [{ caminho: "src/soma.ts", linhas: "+1 −1" }],
    });
  });

  it("refuses to send to a branch that moved on GitHub since the writing started", async () => {
    const t = setup({ branches: { arvore: "e".repeat(40) } });
    const id = await t.written({ base: "arvore" });
    await t.use("github_escrita_ler", { escrita: id });
    t.branches.arvore = "f".repeat(40);
    await expect(t.use("github_escrita_enviar", send(id, { branch: "arvore" }))).rejects.toThrow(/mudou no GitHub/);
    expect(t.confirm).not.toHaveBeenCalled();
  });

  it("writes one piece at a time, and a few per conversation", async () => {
    let release = () => {};
    const t = setup({
      write: () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true, summary: "" });
        }),
    });
    const first = await t.use("github_escrever", { repositorio: "dona/app", tarefa: "Uma tarefa qualquer." });
    await vi.waitFor(() => expect(t.jobs).toHaveLength(1));
    await expect(
      t.use("github_escrever", { repositorio: "dona/app", tarefa: "Outra tarefa qualquer." }),
    ).rejects.toThrow(/ainda está em andamento/);
    await expect(
      t.use("github_escrever", { repositorio: "dona/app", tarefa: "Outra tarefa qualquer." }, t.contextOf("orb")),
    ).rejects.toThrow(/Outra conversa/);
    expect(await t.use("github_escrita_ler", { escrita: String(first.escrita) })).toMatchObject({
      estado: "escrevendo",
    });
    await expect(t.use("github_escrita_enviar", send(String(first.escrita)))).rejects.toThrow(/em andamento/);
    release();
    await vi.waitFor(() => expect(t.reports).toHaveLength(1));
    // It ended without changing a file: told as something that did not work.
    expect(t.reports[0]).toMatchObject({ outcome: "falhou", label: expect.stringContaining("nenhum arquivo mudou") });
  });

  it("keeps at most three pieces per conversation", async () => {
    const t = setup();
    await t.written();
    await t.written();
    await t.written();
    await expect(t.use("github_escrever", { repositorio: "dona/app", tarefa: "Mais uma tarefa." })).rejects.toThrow(
      /Já há 3 escritas/,
    );
  });

  it("tells the conversation when the writing fails or takes too long", async () => {
    const failed = setup({ write: () => ({ ok: false, error: "o limite da assinatura acabou" }) });
    await failed.written();
    expect(failed.reports[0]).toMatchObject({ label: "Escrever em dona/app", outcome: "falhou" });
    expect(failed.reports[0]!.note).toContain("o limite da assinatura acabou");
    expect(failed.reports[0]!.note).toContain("Nenhum arquivo mudou");

    const slow = setup({
      writeMs: 60,
      write: (job) =>
        new Promise((resolve) => {
          writeFileSync(join(job.cwd, "README.md"), "# Pela metade\n");
          job.signal.addEventListener("abort", () => resolve({ ok: false, error: "interrompida" }));
        }),
    });
    const id = await slow.written();
    expect(slow.reports[0]!.note).toContain("minutos e foi interrompida");
    expect(slow.reports[0]!.note).toContain("Ficaram mudanças pela metade (1 arquivo(s)");
    // What it left can be read, but not sent as it is.
    await slow.use("github_escrita_ler", { escrita: id });
    await expect(slow.use("github_escrita_enviar", send(id))).rejects.toThrow(/não terminou/);
  });

  it("gives up a piece whose copy could not be fetched", async () => {
    const t = setup({ files: [{ name: "grande.bin", data: Buffer.alloc(1024) }] });
    const big = createWriterTools({
      run: async () => ({
        code: 0,
        stdout: JSON.stringify({ default_branch: "main", sha: COMMIT, commit: { tree: { sha: TREE } } }),
        stderr: "",
      }),
      repos: t.store,
      confirm: t.confirm,
      download: async () => ({ code: 1, data: Buffer.alloc(0), stderr: "gh: Not Found (HTTP 404)" }),
      write: async () => ({ ok: true, summary: "" }),
      workDir: t.workDir,
    });
    const reports: LocalAction[] = [];
    const context = { ...t.contextOf("chat"), report: (action: LocalAction) => reports.push(action) };
    const tool = (name: string) => big.tools.find((entry) => entry.name === name) as LocalTool;
    const started = (await tool("github_escrever").run(
      { repositorio: "dona/app", tarefa: "Uma tarefa qualquer." } as never,
      context,
    )) as { escrita: string };
    await vi.waitFor(() => expect(reports).toHaveLength(1));
    expect(reports[0]).toMatchObject({ outcome: "falhou" });
    expect(reports[0]!.note).toContain("404");
    await expect(tool("github_escrita_ler").run({ escrita: started.escrita } as never, context)).rejects.toThrow(
      /Não há escrita/,
    );
    expect(existsSync(join(t.workDir, started.escrita))).toBe(false);
  });

  it("refuses a copy that is not of the commit it asked for", async () => {
    const t = setup();
    const other = createWriterTools({
      run: async () => ({
        code: 0,
        stdout: JSON.stringify({ default_branch: "main", sha: COMMIT, commit: { tree: { sha: TREE } } }),
        stderr: "",
      }),
      repos: t.store,
      confirm: t.confirm,
      download: async () => ({ code: 0, data: tarball("9".repeat(40), REPO_FILES), stderr: "" }),
      write: async () => ({ ok: true, summary: "" }),
      workDir: t.workDir,
    });
    const reports: LocalAction[] = [];
    const context = { ...t.contextOf("chat"), report: (action: LocalAction) => reports.push(action) };
    await (other.tools.find((entry) => entry.name === "github_escrever") as LocalTool).run(
      { repositorio: "dona/app", tarefa: "Uma tarefa qualquer." } as never,
      context,
    );
    await vi.waitFor(() => expect(reports).toHaveLength(1));
    expect(reports[0]!.note).toContain("versão diferente da pedida");
  });

  it("throws a piece away, or interrupts the one being written, without telling GitHub", async () => {
    const t = setup();
    const id = await t.written();
    expect(await t.use("github_escrita_descartar", { escrita: id })).toEqual({ feito: true, descartada: id });
    expect(existsSync(join(t.workDir, id))).toBe(false);
    await expect(t.use("github_escrita_ler", { escrita: id })).rejects.toThrow(/Não há escrita/);

    const running = setup({
      write: (job) =>
        new Promise((resolve) => {
          job.signal.addEventListener("abort", () => resolve({ ok: false, error: "interrompida" }));
        }),
    });
    const started = await running.use("github_escrever", { repositorio: "dona/app", tarefa: "Uma tarefa qualquer." });
    await vi.waitFor(() => expect(running.jobs).toHaveLength(1));
    await running.use("github_escrita_descartar", { escrita: String(started.escrita) });
    expect(running.jobs[0]!.signal.aborted).toBe(true);
    await vi.waitFor(() => expect(running.awake).toEqual([true, false]));
    // An interruption asked for is not told as a failure.
    expect(running.reports).toEqual([]);
    expect(running.calls.filter((call) => call.body !== null)).toEqual([]);
  });

  it("does nothing in a repository the person did not allow, or took back", async () => {
    const t = setup({ repos: [] });
    await expect(t.use("github_escrever", { repositorio: "dona/app", tarefa: "Uma tarefa qualquer." })).rejects.toThrow(
      /não está entre os permitidos/,
    );
    expect(t.calls).toEqual([]);
    expect(t.downloads).toEqual([]);

    const taken = setup();
    const id = await taken.written();
    await taken.use("github_escrita_ler", { escrita: id });
    taken.store.remove("dona/app");
    await expect(taken.use("github_escrita_enviar", send(id))).rejects.toThrow(/não está entre os permitidos/);
  });

  it("leaves nothing behind: what a previous run left is removed, and quitting removes the rest", async () => {
    const t = setup();
    const id = await t.written();
    expect(readdirSync(t.workDir)).toEqual([id]);
    t.writer.dispose();
    expect(readdirSync(t.workDir)).toEqual([]);

    mkdirSync(join(t.workDir, "abc123", "repo"), { recursive: true });
    mkdirSync(join(t.workDir, "outra-coisa"));
    createWriterTools({
      run: async () => ({ code: 1, stdout: "", stderr: "" }),
      repos: t.store,
      confirm: t.confirm,
      download: async () => ({ code: 1, data: Buffer.alloc(0), stderr: "" }),
      write: async () => ({ ok: true, summary: "" }),
      workDir: t.workDir,
    });
    // Only folders this module makes are removed.
    expect(readdirSync(t.workDir)).toEqual(["outra-coisa"]);
  });
});
