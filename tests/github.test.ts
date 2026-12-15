import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  checksLine,
  checksOf,
  createGithubTools,
  cutDiff,
  fileRepoStore,
  ghEnv,
  type Answer,
  type RepoStore,
  type Run,
} from "../src/main/github.js";
import { ToolError, type LocalAction, type LocalTool } from "../src/main/localTools.js";

const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);

/** A `gh` that answers by the beginning of its arguments (the first entry that matches wins). */
function fakeGh(answers: [string, unknown][]) {
  const calls: string[][] = [];
  const run: Run = async (args) => {
    calls.push(args);
    const found = answers.find(([start]) => args.join(" ").startsWith(start));
    if (!found) return { code: 1, stdout: '{"message":"Not Found"}', stderr: "gh: Not Found (HTTP 404)" };
    const value = typeof found[1] === "function" ? (found[1] as (args: string[]) => unknown)(args) : found[1];
    return { code: 0, stdout: typeof value === "string" ? value : JSON.stringify(value), stderr: "" };
  };
  return { run, calls };
}

function memoryStore(initial: string[] = []): RepoStore {
  let repos = [...initial];
  return {
    list: () => [...repos],
    allow: (more) => {
      repos = [...repos, ...more];
    },
    remove: (repo) => {
      repos = repos.filter((entry) => entry !== repo);
    },
  };
}

function setup(options: {
  gh: [string, unknown][];
  repos?: string[];
  answer?: Answer | (() => Promise<Answer>);
  answerWithinMs?: number;
}) {
  const gh = fakeGh(options.gh);
  const repos = memoryStore(options.repos ?? ["dona/app"]);
  const confirm = vi.fn(async (_ask: { message: string; detail: string; yes: string }, _ended: AbortSignal) =>
    typeof options.answer === "function" ? options.answer() : (options.answer ?? "sim"),
  );
  const tools = createGithubTools({ run: gh.run, repos, confirm, answerWithinMs: options.answerWithinMs ?? 200 });
  const reports: LocalAction[] = [];
  const over = new AbortController();
  const context = {
    channel: "chat",
    memory: new Map<string, string>(),
    ended: over.signal,
    report: (a: LocalAction) => reports.push(a),
  };
  const use = (name: string, input: Record<string, unknown> = {}) =>
    (tools.find((tool) => tool.name === name) as LocalTool).run(input as never, context);
  return { ...gh, repos, confirm, tools, reports, context, use, over };
}

const pull = (over: Record<string, unknown> = {}) => ({
  number: 7,
  title: "Árvore: tudo o que a pessoa estuda",
  body: "O que muda…",
  author: { login: "dona" },
  headRefName: "arvore",
  baseRefName: "main",
  headRefOid: HEAD,
  state: "OPEN",
  isDraft: false,
  mergeable: "MERGEABLE",
  additions: 120,
  deletions: 8,
  changedFiles: 3,
  files: [{ path: "client/src/arvore/TreeRoute.tsx", additions: 100, deletions: 8 }],
  commits: [{ messageHeadline: "Árvore" }],
  statusCheckRollup: [
    { __typename: "CheckRun", name: "testes", status: "COMPLETED", conclusion: "SUCCESS" },
    { __typename: "StatusContext", context: "Vercel", state: "SUCCESS" },
  ],
  reviews: [],
  isCrossRepository: false,
  url: "https://github.com/dona/app/pull/7",
  updatedAt: "2026-12-14T10:00:00Z",
  ...over,
});

const DIFF = [
  "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-um\n+dois\n",
  "diff --git a/pasta/b.ts b/pasta/b.ts\n--- a/pasta/b.ts\n+++ b/pasta/b.ts\n@@ -1 +1 @@\n-x\n+y\n",
].join("");

const REPO_INFO: [string, unknown] = [
  "api repos/dona/app",
  { full_name: "dona/app", private: true, default_branch: "main" },
];

describe("GitHub for the Assistente", () => {
  it("touches only the repositories the person allowed", async () => {
    const { use, calls } = setup({ gh: [], repos: ["dona/app"] });
    await expect(use("github_prs", { repositorio: "dona/outro" })).rejects.toThrow(/não está entre os permitidos/);
    await expect(use("github_pr_ler", { repositorio: "dona/outro", numero: 1 })).rejects.toBeInstanceOf(ToolError);
    await expect(use("github_pr_mergear", { repositorio: "dona/outro", numero: 1 })).rejects.toBeInstanceOf(ToolError);
    await expect(
      use("github_pr_abrir", { repositorio: "dona/outro", branch: "x", titulo: "Um título", descricao: "" }),
    ).rejects.toBeInstanceOf(ToolError);
    expect(calls).toEqual([]);
  });

  it("asks on the screen before working on a repository, with the name GitHub gives and who can see it", async () => {
    const { use, repos, confirm, reports } = setup({
      repos: [],
      gh: [
        ["api repos/Dona/App", { full_name: "dona/app", private: true }],
        ["api repos/dona/app", { full_name: "dona/app", private: true }],
        ["api repos/dona/site", { full_name: "dona/site", private: false }],
      ],
    });
    const output = await use("github_repositorios_permitir", { repositorios: ["Dona/App", "dona/site"] });
    const ask = confirm.mock.calls[0]![0];
    expect(ask.message).toBe("Deixar o Assistente trabalhar nestes 2 repositórios?");
    expect(ask.detail).toContain("dona/app (privado)");
    expect(ask.detail).toContain("dona/site (público)");
    expect(ask.yes).toBe("Permitir");
    expect(repos.list()).toEqual(["dona/app", "dona/site"]);
    expect(output).toEqual({ feito: true, repositorios: ["dona/app", "dona/site"] });
    expect(reports).toEqual([
      { label: "Deixar o Assistente trabalhar em dona/app, dona/site (confirmado pela pessoa)", outcome: "feito" },
    ]);
    // Asking again for what is already allowed does not bother the person.
    confirm.mockClear();
    expect(await use("github_repositorios_permitir", { repositorios: ["dona/app"] })).toMatchObject({
      ja_permitidos: true,
    });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("changes nothing when the person says no, and says so in the record", async () => {
    const { use, repos, reports } = setup({
      repos: [],
      answer: "nao",
      gh: [["api repos/dona/app", { full_name: "dona/app", private: true }]],
    });
    const output = (await use("github_repositorios_permitir", { repositorios: ["dona/app"] })) as { feito: boolean };
    expect(output.feito).toBe(false);
    expect(repos.list()).toEqual([]);
    expect(reports).toEqual([{ label: "Deixar o Assistente trabalhar em dona/app", outcome: "recusado" }]);
  });

  it("does not ask for a repository GitHub does not know", async () => {
    const { use, confirm } = setup({ repos: [], gh: [] });
    await expect(use("github_repositorios_permitir", { repositorios: ["dona/nada"] })).rejects.toThrow(/404/);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("takes a repository out without a question, and records it", async () => {
    const { use, repos, reports, confirm } = setup({ gh: [], repos: ["dona/app", "dona/site"] });
    await use("github_repositorio_retirar", { repositorio: "dona/site" });
    expect(repos.list()).toEqual(["dona/app"]);
    expect(confirm).not.toHaveBeenCalled();
    expect(reports).toEqual([{ label: "Assistente retirado do repositório dona/site", outcome: "feito" }]);
  });

  it("lists pull requests with the automatic checks in words", async () => {
    const { use, calls } = setup({
      gh: [
        [
          "pr list -R dona/app --state open",
          [
            pull(),
            pull({ number: 8, statusCheckRollup: [{ name: "testes", status: "COMPLETED", conclusion: "FAILURE" }] }),
            pull({ number: 9, statusCheckRollup: [{ name: "build", status: "IN_PROGRESS" }] }),
            pull({ number: 10, statusCheckRollup: [] }),
          ],
        ],
      ],
    });
    const output = (await use("github_prs", { repositorio: "dona/app" })) as {
      pull_requests: { numero: number; testes_automaticos: string; linhas: string }[];
    };
    expect(output.pull_requests.map((entry) => entry.testes_automaticos)).toEqual([
      "passaram (2)",
      "1 falharam (testes)",
      "ainda rodando (build)",
      "não há",
    ]);
    expect(output.pull_requests[0]).toMatchObject({ numero: 7, linhas: "+120 −8" });
    expect(calls[0]!.slice(0, 6)).toEqual(["pr", "list", "-R", "dona/app", "--state", "open"]);
  });

  it("reads a pull request with its diff, whole files while they fit", async () => {
    const { use } = setup({
      gh: [
        ["pr view 7 -R dona/app", pull()],
        ["pr diff 7 -R dona/app", DIFF],
      ],
    });
    const whole = (await use("github_pr_ler", { repositorio: "dona/app", numero: 7 })) as Record<string, unknown>;
    expect(whole).toMatchObject({ numero: 7, commit: HEAD, tem_conflito: false, estado: "OPEN", diff: DIFF });
    expect(whole.diff_faltou).toBeUndefined();
    const one = (await use("github_pr_ler", {
      repositorio: "dona/app",
      numero: 7,
      arquivos: ["pasta/b.ts", "nao/existe.ts"],
    })) as { diff: string; arquivos_que_nao_estao_no_diff: string[] };
    expect(one.diff).toContain("pasta/b.ts");
    expect(one.diff).not.toContain("a/a.ts");
    expect(one.arquivos_que_nao_estao_no_diff).toEqual(["nao/existe.ts"]);
  });

  it("merges only a pull request it read in this conversation, at the commit it read", async () => {
    let head = HEAD;
    const { use, confirm, calls, reports } = setup({
      gh: [
        ["pr view 7 -R dona/app", () => pull({ headRefOid: head })],
        ["pr diff 7 -R dona/app", DIFF],
        ["api -X PUT repos/dona/app/pulls/7/merge", { merged: true, sha: "c".repeat(40) }],
        REPO_INFO,
      ],
    });
    await expect(use("github_pr_mergear", { repositorio: "dona/app", numero: 7 })).rejects.toThrow(/ainda não leu/);
    expect(confirm).not.toHaveBeenCalled();

    await use("github_pr_ler", { repositorio: "dona/app", numero: 7 });
    head = OTHER;
    await expect(use("github_pr_mergear", { repositorio: "dona/app", numero: 7 })).rejects.toThrow(/mudou desde/);
    expect(confirm).not.toHaveBeenCalled();

    await use("github_pr_ler", { repositorio: "dona/app", numero: 7 });
    const output = await use("github_pr_mergear", { repositorio: "dona/app", numero: 7 });
    expect(output).toEqual({ feito: true, commit: "c".repeat(40), branch_apagada: false });
    const ask = confirm.mock.calls[0]![0];
    expect(ask.message).toBe("Mergear o pull request #7 em dona/app?");
    expect(ask.detail).toContain("“Árvore: tudo o que a pessoa estuda”");
    expect(ask.detail).toContain("arvore → main · 3 arquivo(s), +120 −8");
    expect(ask.detail).toContain("Testes automáticos: passaram (2)");
    expect(ask.detail).toContain("Entra na branch principal");
    expect(ask.yes).toBe("Mergear");
    const merge = calls.find((args) => args[2] === "PUT")!;
    expect(merge).toEqual([
      "api",
      "-X",
      "PUT",
      "repos/dona/app/pulls/7/merge",
      "-f",
      "merge_method=merge",
      "-f",
      `sha=${OTHER}`,
    ]);
    expect(reports.at(-1)).toEqual({
      label: "Mergear o pull request #7 de dona/app (“Árvore: tudo o que a pessoa estuda”) (confirmado pela pessoa)",
      outcome: "feito",
    });
  });

  it("merges nothing without the yes", async () => {
    for (const answer of ["nao", "sem-resposta"] as const) {
      const { use, calls, reports } = setup({
        answer,
        gh: [["pr view 7 -R dona/app", pull()], ["pr diff 7 -R dona/app", DIFF], REPO_INFO],
      });
      await use("github_pr_ler", { repositorio: "dona/app", numero: 7 });
      const output = (await use("github_pr_mergear", { repositorio: "dona/app", numero: 7 })) as { feito: boolean };
      expect(output.feito).toBe(false);
      expect(calls.some((args) => args.includes("PUT"))).toBe(false);
      expect(reports.at(-1)!.outcome).toBe(answer === "nao" ? "recusado" : "sem-resposta");
    }
  });

  it("does not offer to merge a draft, a closed pull request or one in conflict", async () => {
    for (const [over, reason] of [
      [{ isDraft: true }, /rascunho/],
      [{ state: "MERGED" }, /não está aberto/],
      [{ mergeable: "CONFLICTING" }, /conflito/],
    ] as const) {
      const { use, confirm } = setup({
        gh: [["pr view 7 -R dona/app", pull(over)], ["pr diff 7 -R dona/app", DIFF], REPO_INFO],
      });
      await use("github_pr_ler", { repositorio: "dona/app", numero: 7 });
      await expect(use("github_pr_mergear", { repositorio: "dona/app", numero: 7 })).rejects.toThrow(reason);
      expect(confirm).not.toHaveBeenCalled();
    }
  });

  it("tells the person when the checks failed, and deletes the branch only when asked", async () => {
    const { use, confirm, calls } = setup({
      gh: [
        [
          "pr view 7 -R dona/app",
          pull({
            baseRefName: "proxima",
            statusCheckRollup: [{ name: "testes", status: "COMPLETED", conclusion: "FAILURE" }],
          }),
        ],
        ["pr diff 7 -R dona/app", DIFF],
        ["api -X PUT repos/dona/app/pulls/7/merge", { merged: true, sha: HEAD }],
        ["api -X DELETE repos/dona/app/git/refs/heads/arvore", ""],
        REPO_INFO,
      ],
    });
    await use("github_pr_ler", { repositorio: "dona/app", numero: 7 });
    const output = await use("github_pr_mergear", {
      repositorio: "dona/app",
      numero: 7,
      modo: "squash",
      apagar_branch: true,
    });
    expect(output).toMatchObject({ feito: true, branch_apagada: true });
    const detail = confirm.mock.calls[0]![0].detail;
    expect(detail).toContain("Testes automáticos: 1 falharam (testes)");
    expect(detail).not.toContain("Entra na branch principal");
    expect(calls.find((args) => args[2] === "PUT")).toContain("merge_method=squash");
  });

  it("reports a merge GitHub refused as not done", async () => {
    const { use, reports } = setup({
      gh: [["pr view 7 -R dona/app", pull()], ["pr diff 7 -R dona/app", DIFF], REPO_INFO],
    });
    await use("github_pr_ler", { repositorio: "dona/app", numero: 7 });
    const output = (await use("github_pr_mergear", { repositorio: "dona/app", numero: 7 })) as {
      feito: boolean;
      motivo: string;
    };
    expect(output.feito).toBe(false);
    expect(output.motivo).toMatch(/confirmou, mas não deu certo/);
    expect(reports.at(-1)!.outcome).toBe("falhou");
  });

  it("opens a pull request from a branch that has something new, with the texts as plain fields", async () => {
    const { use, confirm, calls } = setup({
      repos: ["dona/site"],
      gh: [
        ["api repos/dona/site/compare/main...nova", { ahead_by: 2, files: [{}, {}, {}] }],
        ["api repos/dona/site/compare/main...igual", { ahead_by: 0, files: [] }],
        ["api -X POST repos/dona/site/pulls", { number: 12, html_url: "https://github.com/dona/site/pull/12" }],
        ["api repos/dona/site", { full_name: "dona/site", private: false, default_branch: "main" }],
      ],
    });
    await expect(
      use("github_pr_abrir", { repositorio: "dona/site", branch: "igual", titulo: "Nada", descricao: "" }),
    ).rejects.toThrow(/não tem nada além de main/);
    const output = await use("github_pr_abrir", {
      repositorio: "dona/site",
      branch: "nova",
      titulo: "@arquivo -F draft=true",
      descricao: "--admin\n@/etc/passwd",
    });
    expect(output).toEqual({ feito: true, numero: 12, url: "https://github.com/dona/site/pull/12" });
    const ask = confirm.mock.calls[0]![0];
    expect(ask.message).toBe("Abrir um pull request em dona/site?");
    expect(ask.detail).toContain("nova → main · 2 commit(s), 3 arquivo(s)");
    expect(ask.detail).toContain("O repositório é público");
    // What will be published is on the notice, not only its title.
    expect(ask.detail).toContain("Descrição: --admin @/etc/passwd");
    const post = calls.find((args) => args[2] === "POST")!;
    // Every text of the model's goes as the value of a raw field: gh reads no file and no option from it.
    expect(post).toEqual([
      "api",
      "-X",
      "POST",
      "repos/dona/site/pulls",
      "-f",
      "title=@arquivo -F draft=true",
      "-f",
      "head=nova",
      "-f",
      "base=main",
      "-f",
      "body=--admin\n@/etc/passwd",
      "-F",
      "draft=false",
    ]);
  });

  it("answers that it is waiting when the person takes long, and tells what happened when they answer", async () => {
    let answer!: (value: Answer) => void;
    const { use, reports, calls } = setup({
      answerWithinMs: 5,
      answer: () => new Promise<Answer>((resolve) => (answer = resolve)),
      gh: [
        ["pr view 7 -R dona/app", pull()],
        ["pr diff 7 -R dona/app", DIFF],
        ["api -X PUT repos/dona/app/pulls/7/merge", { merged: true, sha: HEAD }],
        REPO_INFO,
      ],
    });
    await use("github_pr_ler", { repositorio: "dona/app", numero: 7 });
    const output = await use("github_pr_mergear", { repositorio: "dona/app", numero: 7 });
    expect(output).toMatchObject({ aguardando_confirmacao: true });
    expect(reports).toEqual([]);
    expect(calls.some((args) => args.includes("PUT"))).toBe(false);
    answer("sim");
    await vi.waitFor(() => expect(reports).toHaveLength(1));
    expect(reports[0]!.outcome).toBe("feito");
    expect(reports[0]!.note).toMatch(/^A pessoa confirmou e foi feito: Mergear o pull request #7 de dona\/app/);
    expect(calls.some((args) => args.includes("PUT"))).toBe(true);
  });

  it("ties the question to the conversation that asked, so it can be withdrawn when the conversation ends", async () => {
    const { use, confirm, over } = setup({
      gh: [["pr view 7 -R dona/app", pull()], ["pr diff 7 -R dona/app", DIFF], REPO_INFO],
    });
    await use("github_pr_ler", { repositorio: "dona/app", numero: 7 });
    await use("github_pr_mergear", { repositorio: "dona/app", numero: 7 });
    expect(confirm.mock.calls[0]![1]).toBe(over.signal);
  });

  it("asks one thing at a time", async () => {
    const { use } = setup({
      answer: "ocupado",
      gh: [["pr view 7 -R dona/app", pull()], ["pr diff 7 -R dona/app", DIFF], REPO_INFO],
    });
    await use("github_pr_ler", { repositorio: "dona/app", numero: 7 });
    await expect(use("github_pr_mergear", { repositorio: "dona/app", numero: 7 })).rejects.toThrow(/Já há um pedido/);
  });

  it("shows what a branch brings, and which branches already have a pull request", async () => {
    const { use } = setup({
      gh: [
        [
          "api repos/dona/app/compare/main...arvore",
          {
            ahead_by: 2,
            behind_by: 1,
            commits: [{ commit: { message: "Árvore\n\ncorpo" } }, { commit: { message: "Muda" } }],
            files: [{ filename: "a.ts", additions: 3, deletions: 1 }],
          },
        ],
        ["api repos/dona/app/branches", [{ name: "main" }, { name: "arvore" }]],
        ["pr list -R dona/app --state open", [{ number: 7, headRefName: "arvore" }]],
        REPO_INFO,
      ],
    });
    expect(await use("github_branches", { repositorio: "dona/app" })).toEqual({
      repositorio: "dona/app",
      principal: "main",
      branches: [
        { nome: "main", pull_request_aberto: null },
        { nome: "arvore", pull_request_aberto: 7 },
      ],
    });
    expect(await use("github_branches", { repositorio: "dona/app", branch: "arvore" })).toMatchObject({
      commits_a_frente: 2,
      commits_atras: 1,
      commits: ["Árvore", "Muda"],
      arquivos_alterados: [{ caminho: "a.ts", linhas: "+3 −1" }],
    });
  });

  it("says which account is signed in, or that nobody is", async () => {
    const signed = setup({ gh: [["api user", "dona\n"]] });
    expect(await signed.use("github_repositorios")).toMatchObject({ conta: "dona", repositorios: ["dona/app"] });
    const out = setup({ gh: [] });
    out.run = async () => ({
      code: 1,
      stdout: "",
      stderr: "To get started with GitHub CLI, please run:  gh auth login",
    });
    const tools = createGithubTools({ run: out.run, repos: out.repos, confirm: out.confirm });
    const answer = (await tools[0]!.run({} as never, out.context)) as { conta: null; problema: string };
    expect(answer.conta).toBeNull();
    expect(answer.problema).toMatch(/gh auth login/);
  });

  it("never asks gh for the credential, and only ever reads or writes pull requests and repositories", async () => {
    const { use, calls } = setup({
      gh: [
        ["pr view 7 -R dona/app", pull()],
        ["pr diff 7 -R dona/app", DIFF],
        ["pr list -R dona/app", [pull()]],
        ["api -X PUT repos/dona/app/pulls/7/merge", { merged: true, sha: HEAD }],
        ["api user", "dona"],
        REPO_INFO,
      ],
    });
    await use("github_repositorios");
    await use("github_prs", { repositorio: "dona/app" });
    await use("github_pr_ler", { repositorio: "dona/app", numero: 7 });
    await use("github_pr_mergear", { repositorio: "dona/app", numero: 7 });
    expect(calls.length).toBeGreaterThan(5);
    for (const args of calls) {
      expect(["api", "pr"]).toContain(args[0]);
      expect(args.join(" ")).not.toMatch(/\bauth\b|token|--admin|secret|\bkeys?\b/);
    }
  });

  it("takes only names that cannot be read as an option or another address", () => {
    const { tools } = setup({ gh: [] });
    const input = (name: string) => z.strictObject(tools.find((tool) => tool.name === name)!.input);
    const open = (over: Record<string, unknown>) =>
      input("github_pr_abrir").safeParse({
        repositorio: "dona/app",
        branch: "arvore",
        titulo: "Um título",
        descricao: "",
        ...over,
      }).success;
    expect(open({})).toBe(true);
    expect(open({ branch: "roadmaps/catalogo-3206ff8" })).toBe(true);
    for (const branch of ["-X", "a..b", "a b", "/a", "a/", "a//b", "a?x=1", "a#b", ".oculta", "main...outra"])
      expect(open({ branch }), branch).toBe(false);
    for (const repositorio of ["dona", "dona/app/extra", "../x/y", "dona/..", "-dona/app", "dona/a b", "dona/app?x"])
      expect(open({ repositorio }), repositorio).toBe(false);
    expect(input("github_pr_mergear").safeParse({ repositorio: "dona/app", numero: 0 }).success).toBe(false);
    expect(input("github_pr_mergear").safeParse({ repositorio: "dona/app", numero: 7, modo: "admin" }).success).toBe(
      false,
    );
  });
});

describe("pieces", () => {
  it("reads check runs and commit statuses alike", () => {
    expect(
      checksOf([
        { name: "a", status: "COMPLETED", conclusion: "SUCCESS" },
        { name: "b", status: "COMPLETED", conclusion: "SKIPPED" },
        { name: "c", status: "COMPLETED", conclusion: "TIMED_OUT" },
        { name: "d", status: "QUEUED" },
        { context: "e", state: "PENDING" },
        { context: "f", state: "ERROR" },
        { context: "g", state: "SUCCESS" },
      ]),
    ).toEqual({ passed: 3, failed: ["c", "f"], running: ["d", "e"] });
    expect(checksOf(undefined)).toEqual({ passed: 0, failed: [], running: [] });
    // A failure is said first, whatever else is still running.
    expect(checksLine({ passed: 1, failed: ["x"], running: ["y"] })).toBe("1 falharam (x)");
  });

  it("cuts a diff at whole files and says what was left out", () => {
    expect(cutDiff(DIFF, undefined, 10_000)).toEqual({ text: DIFF, left: [], missing: [] });
    const first = cutDiff(DIFF, undefined, 70);
    expect(first.text).toContain("a/a.ts");
    expect(first.text).not.toContain("pasta/b.ts");
    expect(first.left).toEqual(["pasta/b.ts"]);
    const tiny = cutDiff(DIFF, undefined, 20);
    expect(tiny.left).toEqual(["a.ts (em parte)", "pasta/b.ts"]);
    expect(tiny.text).toContain("cortado");
  });

  it("keeps the allowed repositories in a file only this user reads", () => {
    const dir = mkdtempSync(join(tmpdir(), "ani9-repos-"));
    try {
      const file = join(dir, "assistente", "repositorios.json");
      const changed = vi.fn();
      const store = fileRepoStore(file, changed);
      expect(store.list()).toEqual([]);
      store.allow(["dona/site", "dona/app", "Dona/App", "isto não é um repositório"]);
      expect(store.list()).toEqual(["dona/app", "dona/site"]);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      store.remove("DONA/SITE");
      expect(store.list()).toEqual(["dona/app"]);
      expect(changed).toHaveBeenCalledTimes(2);
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ repositorios: ["dona/app"] });
      // A file someone wrote by hand is read with the same care.
      writeFileSync(file, JSON.stringify({ repositorios: ["dona/app", "../../etc", 3, "-x/y"] }));
      expect(store.list()).toEqual(["dona/app"]);
      writeFileSync(file, "quebrado");
      expect(store.list()).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs gh with the person's own login, never a token of the app's environment, and no questions", () => {
    const env = ghEnv({ HOME: "/Users/x", GH_TOKEN: "t", GITHUB_TOKEN: "t", GH_HOST: "outro", PATH: "/x" });
    expect(env).toEqual({
      HOME: "/Users/x",
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      GH_PROMPT_DISABLED: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
      NO_COLOR: "1",
    });
  });
});
