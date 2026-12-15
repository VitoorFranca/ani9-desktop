// Tools of this Mac's own, offered to the Assistente beside the ANI-9's: a
// small MCP server inside the app, on the loopback address, answering plain
// JSON one request at a time. Each conversation gets its own token (kept in
// the tools file only this user reads); a request without one, from a page of
// a browser, or after the conversation ended is refused. Kept free of
// Electron to be tested alone.

import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";
import type { LocalOutcome } from "../shared/bridge-constants.js";

export const LOCAL_MCP_PATH = "/mcp";
const MCP_PROTOCOL = "2025-06-18";
const MAX_REQUEST = 1_000_000;

/** Something a tool did on this Mac, for the conversation's record. */
export interface LocalAction {
  /** In words the person reads. */
  label: string;
  outcome: LocalOutcome;
  /**
   * Present when the tool had already answered "waiting for the person": what
   * the model is told now that it ended.
   */
  note?: string;
}

export interface LocalToolContext {
  /** The conversation the call belongs to. */
  channel: string;
  /** The model the person chose for this conversation, when it is not the default one. */
  model?: string;
  /** What a tool keeps for the next calls of the same conversation. */
  memory: Map<string, string>;
  /** Aborted when the conversation ends: whatever still waits for the person is withdrawn. */
  ended: AbortSignal;
  /** Tells the page what was done; it may be called after the tool answered. */
  report(action: LocalAction): void;
}

/** A mistake of the caller or a refusal: its text goes back to the model. */
export class ToolError extends Error {}

export interface LocalTool<Shape extends z.ZodRawShape = z.ZodRawShape> {
  /** snake_case, unique. */
  name: string;
  /** What it does and when to call it, written for the model. */
  description: string;
  kind: "read" | "write";
  input: Shape;
  run(input: z.infer<z.ZodObject<Shape>>, context: LocalToolContext): Promise<unknown>;
}

export function defineLocalTool<Shape extends z.ZodRawShape>(tool: LocalTool<Shape>): LocalTool {
  return tool as unknown as LocalTool;
}

const rpcSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

function readBody(request: IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_REQUEST) {
        resolve(null);
        request.destroy();
      } else chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", () => resolve(null));
  });
}

export function createLocalTools(options: {
  tools: LocalTool[];
  /** What a conversation's tools did, to be told to the page that holds it. */
  onAction: (channel: string, action: LocalAction) => void;
}) {
  const byName = new Map<string, LocalTool>();
  for (const tool of options.tools) {
    if (!/^[a-z][a-z0-9_]{2,48}$/.test(tool.name)) throw new Error(`Nome de ferramenta inválido: ${tool.name}`);
    if (byName.has(tool.name)) throw new Error(`Ferramenta repetida: ${tool.name}`);
    byName.set(tool.name, tool);
  }
  const conversations = new Map<
    string,
    { channel: string; model?: string; memory: Map<string, string>; ended: AbortController }
  >();
  let port = 0;

  const list = () =>
    [...byName.values()].map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: z.toJSONSchema(z.strictObject(tool.input), { target: "draft-7" }),
      annotations: { readOnlyHint: tool.kind === "read" },
    }));

  async function call(token: string, name: string, rawInput: unknown): Promise<{ isError: boolean; text: string }> {
    const conversation = conversations.get(token);
    const tool = byName.get(name);
    if (!conversation) return { isError: true, text: "A conversa já terminou." };
    if (!tool) return { isError: true, text: `Ferramenta desconhecida: ${name}.` };
    const input = z.strictObject(tool.input).safeParse(rawInput ?? {});
    if (!input.success) return { isError: true, text: `Entrada inválida: ${z.prettifyError(input.error)}` };
    try {
      const output = await tool.run(input.data, {
        channel: conversation.channel,
        ...(conversation.model ? { model: conversation.model } : {}),
        memory: conversation.memory,
        ended: conversation.ended.signal,
        // What ends after the conversation closed is still told: the page keeps the record.
        report: (action) => options.onAction(conversation.channel, action),
      });
      return { isError: false, text: typeof output === "string" ? output : JSON.stringify(output) };
    } catch (error) {
      if (error instanceof ToolError) return { isError: true, text: error.message };
      return { isError: true, text: "Não deu certo neste Mac. Tente de novo; se continuar, diga à pessoa." };
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const send = (status: number, body?: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(body === undefined ? "" : JSON.stringify(body));
    };
    // Only the engine calls. A browser page says where it comes from, and names another host when tricked into coming here.
    if (request.headers.origin !== undefined || request.headers.host !== `127.0.0.1:${port}`)
      return send(403, { error: "Só o motor do Assistente." });
    if (request.url !== LOCAL_MCP_PATH) return send(404, { error: "Não encontrado." });
    if (request.method !== "POST") return send(405, { error: "Use POST." });
    const token = /^Bearer ([a-f0-9]{48})$/.exec(request.headers.authorization ?? "")?.[1];
    if (!token || !conversations.has(token)) return send(401, { error: "Não autenticado." });

    const raw = await readBody(request);
    let body: unknown = null;
    try {
      body = raw === null ? null : JSON.parse(raw);
    } catch {
      // Answered below as an invalid request.
    }
    const parsed = rpcSchema.safeParse(body);
    if (!parsed.success)
      return send(200, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Pedido inválido." } });
    const { id, method, params } = parsed.data;
    // Notifications carry no id and get no answer.
    if (id === undefined) return send(202);
    const answer = (result: unknown) => send(200, { jsonrpc: "2.0", id, result });

    if (method === "initialize") {
      return answer({
        protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : MCP_PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: "ani9-mac", version: "1" },
      });
    }
    if (method === "ping") return answer({});
    if (method === "tools/list") return answer({ tools: list() });
    if (method === "tools/call") {
      const asked = z.object({ name: z.string(), arguments: z.unknown().optional() }).safeParse(params);
      if (!asked.success)
        return send(200, { jsonrpc: "2.0", id, error: { code: -32602, message: "Parâmetros inválidos." } });
      const result = await call(token, asked.data.name, asked.data.arguments);
      return answer({ content: [{ type: "text", text: result.text }], isError: result.isError });
    }
    return send(200, { jsonrpc: "2.0", id, error: { code: -32601, message: `Método não suportado: ${method}` } });
  }

  const server = createServer((request, response) => {
    void handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });

  return {
    /** Starts listening, on a port of the system's choosing, to this Mac only. */
    listen(): Promise<void> {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          port = (server.address() as AddressInfo).port;
          resolve();
        });
      });
    },
    /** Opens the tools for one conversation: where they are and the token that reaches them. */
    open(channel: string, model?: string): { url: string; token: string } | null {
      if (!port) return null;
      const token = randomBytes(24).toString("hex");
      conversations.set(token, {
        channel,
        ...(model ? { model } : {}),
        memory: new Map(),
        ended: new AbortController(),
      });
      return { url: `http://127.0.0.1:${port}${LOCAL_MCP_PATH}`, token };
    },
    close(token: string) {
      conversations.get(token)?.ended.abort();
      conversations.delete(token);
    },
    dispose() {
      for (const conversation of conversations.values()) conversation.ended.abort();
      conversations.clear();
      server.close();
      server.closeAllConnections();
    },
  };
}

export type LocalTools = ReturnType<typeof createLocalTools>;
