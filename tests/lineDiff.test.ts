import { describe, expect, it } from "vitest";
import { cutDiff } from "../src/main/github.js";
import { fileDiff } from "../src/main/lineDiff.js";

const text = (lines: string[]) => Buffer.from(`${lines.join("\n")}\n`);
const numbered = (count: number) => Array.from({ length: count }, (_, index) => `linha ${index + 1}`);

describe("what changed in a file, written as git writes it", () => {
  it("shows a change in the middle with a few lines around it", () => {
    const before = numbered(20);
    const after = [...before];
    after[9] = "linha dez, mudada";
    const diff = fileDiff("src/a.ts", text(before), text(after));
    expect(diff).toMatchObject({ added: 1, removed: 1, binary: false });
    expect(diff.text).toBe(
      [
        "diff --git a/src/a.ts b/src/a.ts",
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -7,7 +7,7 @@",
        " linha 7",
        " linha 8",
        " linha 9",
        "-linha 10",
        "+linha dez, mudada",
        " linha 11",
        " linha 12",
        " linha 13",
        "",
      ].join("\n"),
    );
  });

  it("joins changes that are close and separates the ones that are far", () => {
    const before = numbered(40);
    const after = [...before];
    after[4] = "A";
    after[7] = "B";
    after[30] = "C";
    const diff = fileDiff("a.txt", text(before), text(after));
    expect(diff.text.match(/^@@/gm)).toHaveLength(2);
    expect(diff.text).toContain("@@ -2,10 +2,10 @@");
    expect(diff.text).toContain("@@ -28,7 +28,7 @@");
    expect(diff).toMatchObject({ added: 3, removed: 3 });
  });

  it("shows lines put in and taken out", () => {
    const before = numbered(6);
    const after = ["linha 1", "linha 2", "nova", "linha 3", "linha 6"];
    const diff = fileDiff("a.txt", text(before), text(after));
    expect(diff).toMatchObject({ added: 1, removed: 2 });
    expect(diff.text).toContain("+nova\n");
    expect(diff.text).toContain("-linha 4\n-linha 5\n");
  });

  it("shows a new file and a deleted one whole", () => {
    const made = fileDiff("novo.md", null, text(["um", "dois"]));
    expect(made.text).toBe(
      "diff --git a/novo.md b/novo.md\nnew file mode 100644\n--- /dev/null\n+++ b/novo.md\n@@ -0,0 +1,2 @@\n+um\n+dois\n",
    );
    expect(made).toMatchObject({ added: 2, removed: 0 });
    const gone = fileDiff("velho.md", text(["um"]), null);
    expect(gone.text).toContain("deleted file mode 100644\n--- a/velho.md\n+++ /dev/null\n@@ -1,1 +0,0 @@\n-um\n");
    expect(gone).toMatchObject({ added: 0, removed: 1 });
  });

  it("does not print what is not text", () => {
    const diff = fileDiff("logo.png", Buffer.from([1, 0, 2]), Buffer.from([1, 0, 3]));
    expect(diff).toMatchObject({ binary: true, added: 0, removed: 0 });
    expect(diff.text).toBe("diff --git a/logo.png b/logo.png\nBinary files differ\n");
  });

  it("still answers for a file whose middle is too large to compare line by line", () => {
    const before = Array.from({ length: 3000 }, (_, index) => `a${index}`);
    const after = Array.from({ length: 3000 }, (_, index) => `b${index}`);
    const diff = fileDiff("grande.txt", text(["igual", ...before, "fim"]), text(["igual", ...after, "fim"]));
    expect(diff).toMatchObject({ added: 3000, removed: 3000 });
  });

  it("is cut by file the same way a pull request's diff is", () => {
    const all = fileDiff("a.ts", null, text(["a"])).text + fileDiff("b/c.ts", text(["x"]), text(["y"])).text;
    expect(cutDiff(all, ["b/c.ts"], 10_000).text).toBe(fileDiff("b/c.ts", text(["x"]), text(["y"])).text);
    expect(cutDiff(all, ["nada.ts"], 10_000).missing).toEqual(["nada.ts"]);
  });
});
