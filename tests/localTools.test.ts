import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { ToolError, createLocalTools, defineLocalTool, type LocalAction } from "../src/main/localTools.js";

const actions: { channel: string; action: LocalAction }[] = [];
const tools = createLocalTools({
  onAction: (channel, action) => actions.push({ channel, action }),
  tools: [
    defineLocalTool({
      name: "eco",
      description: "Devolve o que recebeu.",
      kind: "read",
      input: { texto: z.string() },
      run: async (input) => ({ ouvi: input.texto }),
    }),
    defineLocalTool({
      name: "contar",
      description: "Conta as chamadas da conversa.",
      kind: "read",
      input: {},
      async run(_input, context) {
        const count = Number(context.memory.get("vezes") ?? 0) + 1;
        context.memory.set("vezes", String(count));
        return `${context.channel}:${count}`;
      },
    }),
    defineLocalTool({
      name: "modelo",
      description: "Diz o modelo da conversa.",
      kind: "read",
      input: {},
      run: async (_input, context) => context.model ?? "o padrão",
    }),
    defineLocalTool({
      name: "esperar",
      description: "Diz se a conversa acabou enquanto esperava.",
      kind: "read",
      input: {},
      run: (_input, context) =>
        new Promise<string>((resolve) => {
          context.ended.addEventListener("abort", () => resolve("a conversa acabou"));
        }),
    }),
    defineLocalTool({
      name: "fazer",
      description: "Faz algo e conta à página.",
      kind: "write",
      input: {},
      async run(_input, context) {
        context.report({ label: "Feito aqui", outcome: "feito" });
        return "ok";
      },
    }),
    defineLocalTool({
      name: "recusar",
      description: "Recusa com um motivo.",
      kind: "read",
      input: {},
      run: async () => Promise.reject(new ToolError("Isso não pode.")),
    }),
    defineLocalTool({
      name: "quebrar",
      description: "Falha por dentro.",
      kind: "read",
      input: {},
      run: async () => Promise.reject(new Error("segredo em /Users/x/.config")),
    }),
  ],
});

let chat: { url: string; token: string };

function post(body: unknown, options: { token?: string; url?: string; headers?: Record<string, string> } = {}) {
  return fetch(options.url ?? chat.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(options.token === "" ? {} : { authorization: `Bearer ${options.token ?? chat.token}` }),
      ...options.headers,
    },
    body: JSON.stringify(body),
  });
}

async function call(name: string, args: unknown = {}, token?: string) {
  const response = await post(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    token ? { token } : {},
  );
  const answer = (await response.json()) as { result: { isError: boolean; content: { text: string }[] } };
  return { isError: answer.result.isError, text: answer.result.content[0]!.text };
}

describe("the tools of this Mac's own", () => {
  beforeAll(async () => {
    expect(tools.open("cedo")).toBeNull();
    await tools.listen();
    chat = tools.open("chat")!;
  });
  afterAll(() => tools.dispose());

  it("listens on this Mac only and gives each conversation a token of its own", () => {
    expect(chat.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(chat.token).toMatch(/^[a-f0-9]{48}$/);
    expect(tools.open("orb")!.token).not.toBe(chat.token);
  });

  it("answers only the engine: with the token, at its own address, never a page of a browser", async () => {
    const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
    expect((await post(ping)).status).toBe(200);
    expect((await post(ping, { token: "" })).status).toBe(401);
    expect((await post(ping, { token: "a".repeat(48) })).status).toBe(401);
    expect((await post(ping, { headers: { origin: "https://exemplo.com" } })).status).toBe(403);
    // A page that reached this port under another name (a name made to point here) is not the engine.
    expect((await post(ping, { url: chat.url.replace("127.0.0.1", "localhost") })).status).toBe(403);
    expect((await fetch(chat.url, { headers: { authorization: `Bearer ${chat.token}` } })).status).toBe(405);
    expect((await post(ping, { url: chat.url.replace("/mcp", "/outro") })).status).toBe(404);
  });

  it("speaks the little of MCP the engine needs", async () => {
    const started = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    expect(((await started.json()) as { result: unknown }).result).toEqual({
      protocolVersion: "2025-03-26",
      capabilities: { tools: {} },
      serverInfo: { name: "ani9-mac", version: "1" },
    });
    expect((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    const listed = (await (await post({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json()) as {
      result: {
        tools: { name: string; inputSchema: Record<string, unknown>; annotations: { readOnlyHint: boolean } }[];
      };
    };
    expect(listed.result.tools.map((tool) => tool.name)).toEqual([
      "eco",
      "contar",
      "modelo",
      "esperar",
      "fazer",
      "recusar",
      "quebrar",
    ]);
    const eco = listed.result.tools[0]!;
    expect(eco.inputSchema).toMatchObject({ type: "object", required: ["texto"], additionalProperties: false });
    expect(eco.annotations.readOnlyHint).toBe(true);
    expect(listed.result.tools.find((tool) => tool.name === "fazer")!.annotations.readOnlyHint).toBe(false);
    const unknown = (await (await post({ jsonrpc: "2.0", id: 3, method: "resources/list" })).json()) as {
      error: { code: number };
    };
    expect(unknown.error.code).toBe(-32601);
    expect(((await (await post("isto não é um pedido")).json()) as { error: { code: number } }).error.code).toBe(
      -32600,
    );
  });

  it("runs a tool, and gives the caller's mistakes back as text", async () => {
    expect(await call("eco", { texto: "oi" })).toEqual({ isError: false, text: '{"ouvi":"oi"}' });
    expect(await call("eco", { texto: 3 })).toMatchObject({ isError: true });
    expect(await call("eco", { texto: "oi", extra: 1 })).toMatchObject({ isError: true });
    expect(await call("nao_existe")).toEqual({ isError: true, text: "Ferramenta desconhecida: nao_existe." });
    expect(await call("recusar")).toEqual({ isError: true, text: "Isso não pode." });
  });

  it("never shows the model what broke inside the app", async () => {
    const broken = await call("quebrar");
    expect(broken.isError).toBe(true);
    expect(broken.text).not.toContain("segredo");
  });

  it("keeps what a tool remembers inside its own conversation, and tells the page which one acted", async () => {
    const orb = tools.open("orb")!;
    expect((await call("contar")).text).toBe("chat:1");
    expect((await call("contar")).text).toBe("chat:2");
    expect((await call("contar", {}, orb.token)).text).toBe("orb:1");
    await call("fazer", {}, orb.token);
    expect(actions.at(-1)).toEqual({ channel: "orb", action: { label: "Feito aqui", outcome: "feito" } });
  });

  it("tells a tool the model the person chose for the conversation", async () => {
    expect((await call("modelo")).text).toBe("o padrão");
    expect((await call("modelo", {}, tools.open("ilha", "opus")!.token)).text).toBe("opus");
  });

  it("refuses a conversation that ended, and tells whatever still waited in it", async () => {
    const gone = tools.open("ilha")!;
    expect((await call("contar", {}, gone.token)).text).toBe("ilha:1");
    const waiting = call("esperar", {}, gone.token);
    await new Promise((resolve) => setTimeout(resolve, 30));
    tools.close(gone.token);
    expect((await waiting).text).toBe("a conversa acabou");
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, { token: gone.token })).status).toBe(401);
  });

  it("refuses two tools of the same name, or a name the engine could not call", () => {
    const tool = defineLocalTool({ name: "eco", description: "x", kind: "read", input: {}, run: async () => "" });
    expect(() => createLocalTools({ tools: [tool, tool], onAction: () => {} })).toThrow(/repetida/);
    expect(() => createLocalTools({ tools: [{ ...tool, name: "Eco!" }], onAction: () => {} })).toThrow(/inválido/);
  });
});
