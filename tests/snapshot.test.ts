import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { SnapshotError, insidePath, readSnapshot, writeSnapshot } from "../src/main/snapshot.js";
import { longName, tarball } from "./tarball.js";

const COMMIT = "c".repeat(40);
const LIMITS = { files: 100, bytes: 1_000_000 };

describe("the copy of a commit, as GitHub hands it", () => {
  it("reads the plain files, without the archive's top folder, and says which commit it is", () => {
    const snapshot = readSnapshot(
      tarball(COMMIT, [
        { name: "README.md", data: "# App\n" },
        { name: "src/", type: "5" },
        { name: "src/index.ts", data: "export const x = 1;\n" },
        { name: "bin/rodar.sh", data: "#!/bin/sh\n", mode: 0o755 },
      ]),
      LIMITS,
    );
    expect(snapshot.commit).toBe(COMMIT);
    expect(snapshot.files.map((file) => [file.path, file.executable, file.data.toString()])).toEqual([
      ["README.md", false, "# App\n"],
      ["src/index.ts", false, "export const x = 1;\n"],
      ["bin/rodar.sh", true, "#!/bin/sh\n"],
    ]);
    expect(snapshot.skipped).toEqual([]);
  });

  it("reads a name too long for a header", () => {
    const name = `${"pasta-comprida/".repeat(9)}arquivo.ts`;
    const snapshot = readSnapshot(tarball(COMMIT, longName(`dona-app-abc1234/${name}`, "x")), LIMITS);
    expect(snapshot.files.map((file) => file.path)).toEqual([name]);
  });

  it("leaves out links and whatever could land outside the folder or inside git's own", () => {
    const snapshot = readSnapshot(
      tarball(COMMIT, [
        { name: "atalho", type: "2" },
        { name: "../fora.txt", data: "x" },
        { name: "a/../../fora.txt", data: "x" },
        { name: ".git/hooks/pre-push", data: "x" },
        { name: "sub/.GIT/config", data: "x" },
        { name: "/etc/passwd", data: "x" },
        { name: "certo.txt", data: "x" },
      ]),
      LIMITS,
    );
    // An absolute name loses its first part like any other and lands inside the folder.
    expect(snapshot.files.map((file) => file.path)).toEqual(["etc/passwd", "certo.txt"]);
    expect(snapshot.skipped).toEqual([
      "atalho",
      "../fora.txt",
      "a/../../fora.txt",
      ".git/hooks/pre-push",
      "sub/.GIT/config",
    ]);
  });

  it("keeps one of two names this Mac would put in the same place", () => {
    const snapshot = readSnapshot(
      tarball(COMMIT, [
        { name: "Leia.md", data: "um" },
        { name: "leia.md", data: "dois" },
        { name: "src/a.ts", data: "a" },
        { name: "Src/b.ts", data: "b" },
        { name: "src/c.ts", data: "c" },
        { name: "leia.md/dentro.txt", data: "x" },
      ]),
      LIMITS,
    );
    expect(snapshot.files.map((file) => file.path)).toEqual(["Leia.md", "src/a.ts", "src/c.ts"]);
    expect(snapshot.skipped).toEqual(["leia.md", "Src/b.ts", "leia.md/dentro.txt"]);
  });

  it("refuses a repository too large, in files or in size, and an archive that is not one", () => {
    const many = Array.from({ length: 5 }, (_, index) => ({ name: `f${index}.txt`, data: "x" }));
    expect(() => readSnapshot(tarball(COMMIT, many), { files: 4, bytes: 1000 })).toThrow(SnapshotError);
    expect(() =>
      readSnapshot(tarball(COMMIT, [{ name: "grande.bin", data: Buffer.alloc(3000, 1) }]), { files: 10, bytes: 2000 }),
    ).toThrow(/grande demais/);
    expect(() => readSnapshot(Buffer.from("isto não é um arquivo compactado"), LIMITS)).toThrow(/ilegível/);
    // Refused while being opened, before it takes the memory.
    expect(() => readSnapshot(gzipSync(Buffer.alloc(4_000_000)), { files: 10, bytes: 1000 })).toThrow(/grande demais/);
    const whole = gunzipSync(tarball(COMMIT, [{ name: "a.txt", data: "x".repeat(2000) }]));
    expect(() => readSnapshot(gzipSync(whole.subarray(0, 512 * 3 + 700)), LIMITS)).toThrow(/cortada/);
  });

  it("says where a name goes", () => {
    expect(insidePath("topo/a/b.ts")).toBe("a/b.ts");
    expect(insidePath("topo/")).toBeNull();
    expect(insidePath("topo/a/./b")).toBeNull();
    expect(insidePath("topo/a\\b")).toBeNull();
  });

  it("writes plain files only, and never over one that is there", () => {
    const root = mkdtempSync(join(tmpdir(), "ani9-copia-"));
    try {
      const { files } = readSnapshot(
        tarball(COMMIT, [
          { name: "a/b/c.txt", data: "fundo" },
          { name: "rodar.sh", data: "#!/bin/sh\n", mode: 0o755 },
        ]),
        LIMITS,
      );
      writeSnapshot(files, root);
      expect(readFileSync(join(root, "a/b/c.txt"), "utf8")).toBe("fundo");
      expect(lstatSync(join(root, "a/b/c.txt")).isFile()).toBe(true);
      expect(statSync(join(root, "rodar.sh")).mode & 0o111).not.toBe(0);
      expect(statSync(join(root, "a/b/c.txt")).mode & 0o111).toBe(0);
      writeFileSync(join(root, "novo.txt"), "meu");
      expect(() =>
        writeSnapshot([{ path: "novo.txt", executable: false, data: Buffer.from("outro") }], root),
      ).toThrow();
      expect(readFileSync(join(root, "novo.txt"), "utf8")).toBe("meu");
      expect(existsSync(join(root, "..", "fora.txt"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
