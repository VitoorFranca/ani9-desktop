import { describe, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ Menu: { buildFromTemplate: (t: unknown) => t } }));
import { SCREENS, menuTemplate } from "../src/main/menu.js";

const actions = {
  appName: "ANI-9",
  devTools: false,
  openAtLogin: false,
  update: null,
  assistantRepos: [] as string[],
  removeAssistantRepo: vi.fn(),
  go: vi.fn(),
  back: vi.fn(),
  forward: vi.fn(),
  checkForUpdates: vi.fn(),
  downloadUpdate: vi.fn(),
  restartToUpdate: vi.fn(),
  setOpenAtLogin: vi.fn(),
  openWebsite: vi.fn(),
  openReleases: vi.fn(),
  openSource: vi.fn(),
};

type Item = {
  label?: string;
  role?: string;
  accelerator?: string;
  enabled?: boolean;
  submenu?: Item[];
  click?: () => void;
};

describe("menu", () => {
  it("has the edit roles copy and paste need, in Portuguese", () => {
    const edit = (menuTemplate(actions) as Item[]).find((m) => m.label === "Editar")!;
    expect(edit.submenu!.map((i) => i.role)).toEqual(
      expect.arrayContaining(["undo", "redo", "cut", "copy", "paste", "selectAll"]),
    );
  });

  it("gives every screen its own shortcut and opens it", () => {
    const go = (menuTemplate(actions) as Item[]).find((m) => m.label === "Ir")!;
    const keys = go.submenu!.map((i) => i.accelerator).filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
    go.submenu!.find((i) => i.label === "Rotina")!.click!();
    expect(actions.go).toHaveBeenCalledWith("/rotina");
    expect(SCREENS.every((s) => s.path.startsWith("/"))).toBe(true);
  });

  it("offers the download only when a newer version exists, and dev tools only in development", () => {
    const labels = (template: Item[]) => template.flatMap((m) => (m.submenu ?? []).map((i) => i.label ?? i.role));
    expect(labels(menuTemplate(actions) as Item[])).not.toContain("Baixar a versão 0.2.0…");
    expect(labels(menuTemplate({ ...actions, update: { version: "0.2.0", step: "manual" } }) as Item[])).toContain(
      "Baixar a versão 0.2.0…",
    );
    expect(labels(menuTemplate(actions) as Item[])).not.toContain("Ferramentas de desenvolvimento");
  });

  it("says where the update stands: being downloaded (nothing to click), then ready to restart into", () => {
    const item = (step: "downloading" | "ready") =>
      (menuTemplate({ ...actions, update: { version: "0.2.0", step } }) as Item[])[0]!.submenu!.find((i) =>
        i.label?.includes("0.2.0"),
      )!;
    expect(item("downloading")).toMatchObject({ label: "Baixando a versão 0.2.0…", enabled: false });
    expect(item("downloading").click).toBeUndefined();
    const ready = item("ready");
    expect(ready.label).toBe("Reiniciar para atualizar para a 0.2.0");
    ready.click!();
    expect(actions.restartToUpdate).toHaveBeenCalledTimes(1);
    expect(actions.downloadUpdate).not.toHaveBeenCalled();
  });

  it("lists the repositories the Assistente was let into, each with its way out, and nothing when there are none", () => {
    const app = (template: Item[]) => template[0]!.submenu!;
    expect(app(menuTemplate(actions) as Item[]).map((i) => i.label)).not.toContain("Repositórios do Assistente");
    const withRepos = app(menuTemplate({ ...actions, assistantRepos: ["dona/app", "dona/site"] }) as Item[]);
    const repos = withRepos.find((i) => i.label === "Repositórios do Assistente")!;
    expect(repos.submenu!.map((i) => i.label)).toEqual(["Retirar dona/app", "Retirar dona/site"]);
    repos.submenu![1]!.click!();
    expect(actions.removeAssistantRepo).toHaveBeenCalledWith("dona/site");
  });
});
