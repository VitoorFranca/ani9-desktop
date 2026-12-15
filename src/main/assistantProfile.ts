// How the Assistente's engine is launched: the Claude Code the person
// installed, unmodified, signed in with their own account, and locked down
// so the only thing it can touch is the ANI-9's own tools. Everything here is
// decided by the app; the page chooses only the tutor's text, the
// conversation token and the model. Kept free of Electron to be tested alone.

import {
  ASSISTANT_MODELS,
  type AssistantAttachment,
  type AssistantEvent,
  type AssistantStart,
  type GenerationRequest,
} from "../shared/bridge-constants.js";

/** The name the ANI-9 tools get inside Claude Code: `mcp__ani9__<tool>`. */
export const TOOL_SERVER = "ani9";
export const TOOL_PREFIX = `mcp__${TOOL_SERVER}__`;
export const ASSISTANT_MCP_PATH = "/api/assistant/mcp";
/** The tools of this Mac's own (localTools.ts), when there are any: `mcp__ani9_mac__<tool>`. */
export const LOCAL_SERVER = "ani9_mac";
export const LOCAL_PREFIX = `mcp__${LOCAL_SERVER}__`;
const PREFIXES = [TOOL_PREFIX, LOCAL_PREFIX];
/** A tool's own name, without the server it comes from. */
const shortName = (tool: string) => {
  const prefix = PREFIXES.find((entry) => tool.startsWith(entry));
  return prefix ? tool.slice(prefix.length) : tool;
};

/** Where Claude Code's installers put it (an app opened from the Finder has no shell PATH). */
export function claudeCandidates(home: string): string[] {
  return [`${home}/.local/bin/claude`, "/opt/homebrew/bin/claude", "/usr/local/bin/claude"];
}

/**
 * The tools file given to Claude Code: the ANI-9 itself, with the
 * conversation's token, and, when this Mac offers tools of its own, the app's
 * server on the loopback address, with the token it made for this conversation.
 */
export function toolsConfig(appOrigin: string, token: string, local?: { url: string; token: string } | null): string {
  return JSON.stringify({
    mcpServers: {
      [TOOL_SERVER]: {
        type: "http",
        url: new URL(ASSISTANT_MCP_PATH, appOrigin).href,
        headers: { Authorization: `Bearer ${token}` },
      },
      ...(local
        ? { [LOCAL_SERVER]: { type: "http", url: local.url, headers: { Authorization: `Bearer ${local.token}` } } }
        : {}),
    },
  });
}

/**
 * Arguments of `claude` for one conversation. No tool of Claude Code's own
 * (no shell, files or web), none of the person's settings, skills, memory or
 * connectors, nothing kept on disk, and whatever is not allowed is refused
 * without asking. Allowed: the tools of the two servers of the tools file.
 */
export function engineArgs(config: AssistantStart, toolsFile: string): string[] {
  const model = ASSISTANT_MODELS.includes(config.model) && config.model !== "default" ? ["--model", config.model] : [];
  return [
    "-p",
    ...model,
    "--system-prompt",
    config.systemPrompt,
    "--tools",
    "",
    "--setting-sources",
    "",
    "--strict-mcp-config",
    "--mcp-config",
    toolsFile,
    "--allowedTools",
    ...PREFIXES.map((prefix) => `${prefix}*`),
    "--permission-mode",
    "dontAsk",
    "--no-session-persistence",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
  ];
}

/**
 * Arguments of `claude` to make one piece apart from the conversation: the
 * chosen model, the given instructions, no tool at all (not even the ANI-9's),
 * nothing of the person's settings, nothing kept.
 */
export function generationArgs(request: GenerationRequest): string[] {
  return [
    "-p",
    "--model",
    request.model,
    "--system-prompt",
    request.system,
    "--tools",
    "",
    "--setting-sources",
    "",
    "--strict-mcp-config",
    "--permission-mode",
    "dontAsk",
    "--no-session-persistence",
    "--output-format",
    "json",
    // Writing a simulation needs no long deliberation: thinking off, low effort (about 3× faster, same code).
    "--effort",
    "low",
    "--settings",
    JSON.stringify({ alwaysThinkingEnabled: false }),
  ];
}

/** The text of a generation, from Claude Code's JSON answer; an error when it failed. */
export function generationResult(stdout: string): { ok: boolean; text?: string; error?: string } {
  try {
    const answer = JSON.parse(stdout.trim().split("\n").at(-1) ?? "") as { result?: unknown; is_error?: unknown };
    if (answer.is_error || typeof answer.result !== "string") return { ok: false, error: "O modelo não terminou." };
    return { ok: true, text: answer.result };
  } catch {
    return { ok: false, error: "Resposta ilegível do Claude Code." };
  }
}

/** The engine's environment: no API key (so the person's plan is used) and nothing else of the app's own. */
export function engineEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {
    PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
  };
  for (const name of ["HOME", "USER", "LOGNAME", "TMPDIR", "LANG"]) {
    const value = source[name];
    if (value) env[name] = value;
  }
  return env;
}

/** A line the page sends becomes one user message on the engine's input. */
export function userLine(text: string, attachments: AssistantAttachment[] = []): string {
  if (attachments.length === 0)
    return `${JSON.stringify({ type: "user", message: { role: "user", content: text } })}\n`;
  // The files come first, each named, then what the person wrote about them.
  const content = [
    ...attachments.flatMap((file) => [
      { type: "text", text: `Arquivo enviado pela pessoa: ${file.name}` },
      file.mediaType === "application/pdf"
        ? {
            type: "document",
            source: { type: "base64", media_type: file.mediaType, data: file.data },
            title: file.name,
          }
        : { type: "image", source: { type: "base64", media_type: file.mediaType, data: file.data } },
    ]),
    { type: "text", text },
  ];
  return `${JSON.stringify({ type: "user", message: { role: "user", content } })}\n`;
}

/**
 * Tools the engine reports that are neither the ANI-9's nor this app's own:
 * with any of these, the conversation must not go on.
 */
export function foreignTools(tools: unknown): string[] {
  if (!Array.isArray(tools)) return ["?"];
  return tools
    .filter((tool): tool is string => typeof tool !== "string" || !PREFIXES.some((prefix) => tool.startsWith(prefix)))
    .map(String);
}

type Json = Record<string, unknown>;
const obj = (value: unknown): Json | null => (value && typeof value === "object" ? (value as Json) : null);

/** The tools the engine says it has, when the line is its opening report; null for any other line. */
export function reportedTools(line: string): unknown[] | null {
  try {
    const message = obj(JSON.parse(line));
    if (message?.type !== "system" || message.subtype !== "init") return null;
    return Array.isArray(message.tools) ? message.tools : ["?"];
  } catch {
    return null;
  }
}
const num = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);

/** One line of the engine's output turned into what the page needs to know (or nothing). */
export function readEngineLine(line: string): AssistantEvent[] {
  let message: Json | null;
  try {
    message = obj(JSON.parse(line));
  } catch {
    return [];
  }
  if (!message) return [];
  if (message.type === "system" && message.subtype === "init") {
    const tools = Array.isArray(message.tools) ? message.tools.map(String) : [];
    return [
      {
        type: "ready",
        tools: tools.map(shortName),
        subscription: message.apiKeySource === "none",
        model: String(message.model ?? ""),
      },
    ];
  }
  if (message.type === "stream_event") {
    const delta = obj(obj(message.event)?.delta);
    return delta?.type === "text_delta" && typeof delta.text === "string" && delta.text
      ? [{ type: "delta", text: delta.text }]
      : [];
  }
  if (message.type === "assistant") {
    const content = obj(message.message)?.content;
    if (!Array.isArray(content)) return [];
    const events: AssistantEvent[] = [];
    for (const block of content.map(obj)) {
      if (block?.type === "text" && typeof block.text === "string" && block.text.trim())
        events.push({ type: "message", text: block.text });
      else if (block?.type === "tool_use" && typeof block.name === "string")
        events.push({
          type: "tool",
          name: shortName(block.name),
          ...(typeof block.id === "string" ? { id: block.id } : {}),
        });
    }
    return events;
  }
  // A tool's answer goes back to the model as a message "of the user": the page only learns that it came.
  if (message.type === "user") {
    const content = obj(message.message)?.content;
    if (!Array.isArray(content)) return [];
    return content
      .map(obj)
      .filter((block) => block?.type === "tool_result")
      .map((block) => ({
        type: "toolDone" as const,
        ok: block!.is_error !== true,
        ...(typeof block!.tool_use_id === "string" ? { id: block!.tool_use_id } : {}),
      }));
  }
  if (message.type === "result") {
    const ok = message.subtype === "success" && message.is_error !== true;
    return [{ type: "done", ok, ...(ok ? {} : { error: String(message.result ?? message.subtype ?? "erro") }) }];
  }
  if (message.type === "rate_limit_event") {
    const info = obj(message.rate_limit_info);
    if (!info) return [];
    const windows = obj(info.unifiedWindows);
    return [
      {
        type: "usage",
        status: String(info.status ?? ""),
        fiveHour: num(obj(windows?.five_hour)?.utilization),
        sevenDay: num(obj(windows?.seven_day)?.utilization),
        resetsAt: num(info.resetsAt),
      },
    ];
  }
  return [];
}

/** What `claude auth status` says, read without trusting its shape. */
export function readAuthStatus(
  output: string,
  now: Date,
): { state: "ready" | "logged-out" | "expired"; plan?: string; loginExpiresAt?: string } {
  let parsed: Json | null = null;
  try {
    parsed = obj(JSON.parse(output));
  } catch {
    // An older Claude Code printing text: it answered, so it is there; the first message tells the rest.
    return { state: /not logged in/i.test(output) ? "logged-out" : "ready" };
  }
  if (!parsed || parsed.loggedIn !== true) return { state: "logged-out" };
  const expires = typeof parsed.loginExpiresAt === "string" ? parsed.loginExpiresAt : undefined;
  const plan = typeof parsed.subscriptionType === "string" ? parsed.subscriptionType : undefined;
  const expired = expires !== undefined && new Date(expires).getTime() <= now.getTime();
  return { state: expired ? "expired" : "ready", plan, loginExpiresAt: expires };
}
