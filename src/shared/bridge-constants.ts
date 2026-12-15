// The contract between the ANI-9 web client and this app, without zod (the
// preload imports only this file). The page reads it as `window.ani9Desktop`.

/** Bumped only on an incompatible change; the web client checks it before using the bridge. */
export const BRIDGE_VERSION = 1;

export const CHANNELS = {
  notify: "ani9:notify",
  setBadge: "ani9:set-badge",
  navigate: "ani9:navigate",
  taskDone: "ani9:task-done",
  /** The page handles navigate/taskDone itself (sent once per subscription). */
  listening: "ani9:listening",
  assistantStatus: "ani9:assistant-status",
  assistantStart: "ani9:assistant-start",
  assistantSend: "ani9:assistant-send",
  assistantInterrupt: "ani9:assistant-interrupt",
  assistantStop: "ani9:assistant-stop",
  assistantEvent: "ani9:assistant-event",
  assistantGenerate: "ani9:assistant-generate",
  voiceStatus: "ani9:voice-status",
  voiceInstall: "ani9:voice-install",
  voiceListen: "ani9:voice-listen",
  voiceAudio: "ani9:voice-audio",
  voiceStop: "ani9:voice-stop",
  voiceCancel: "ani9:voice-cancel",
  voiceSay: "ani9:voice-say",
  voiceHush: "ani9:voice-hush",
  voiceWake: "ani9:voice-wake",
  voiceEvent: "ani9:voice-event",
  /** A conversation by voice took the microphone (true) or gave it back (false). */
  voiceBusy: "ani9:voice-busy",
  /** The island tells the app it is up, and whether this account has the Assistente. */
  islandReady: "ani9:island-ready",
  /** The island grows out of the notch ("active") or is only the notch again ("closed"). */
  islandShape: "ani9:island-shape",
  /** The pointer is over the island (it takes clicks) or not (clicks go to the app behind). */
  islandInteractive: "ani9:island-interactive",
  /** A conversation by voice is on in the island (Esc ends it). */
  islandTalking: "ani9:island-talking",
  /** Opens a screen of the app in the main window. */
  islandOpenApp: "ani9:island-open-app",
  /** Opens the microphone settings of macOS. */
  islandMicSettings: "ani9:island-mic-settings",
  /** "Abrir" or "Feita" on a notice shown by the island. */
  islandNoticeAct: "ani9:island-notice-act",
  /** What the app asks of the island (see IslandCommand). */
  islandCommand: "ani9:island-command",
} as const;

/** Models the page may ask for, as Claude Code names them ("default" = the plan's own default). */
export const ASSISTANT_MODELS = ["default", "opus", "sonnet", "haiku", "fable"] as const;

/** Whether the Assistente's engine (the Claude Code installed on this Mac) can run. */
export interface AssistantStatus {
  state: "ready" | "missing" | "logged-out" | "expired" | "error";
  /** Claude Code's version, when found. */
  version?: string;
  /** The person's plan ("max", "pro"…), when Claude Code says it. */
  plan?: string;
  loginExpiresAt?: string;
  detail?: string;
}

/** The conversation a page talks to when it names none (and the only one before 0.3.0). */
export const DEFAULT_CHANNEL = "principal";
/** Conversations kept alive at once (the orb's and the chat's, and one to spare). */
export const MAX_CHANNELS = 3;

/** What the page sends to open a conversation; the app decides everything else about the engine. */
export interface AssistantStart {
  /** The tutor's text, from the ANI-9 server. */
  systemPrompt: string;
  /** Opens the ANI-9 tools for this conversation only. */
  token: string;
  model: (typeof ASSISTANT_MODELS)[number];
  /**
   * Which of the page's conversations this is ("assistente", "chat"…). Each
   * has its own engine; starting one leaves the others running.
   */
  channel?: string | undefined;
}

/** How something the Assistente asked of this Mac itself ended (from 0.6.0). */
export type LocalOutcome = "feito" | "recusado" | "sem-resposta" | "falhou";

type AssistantEventBody =
  /** The engine is up: the tools it has, and whether it runs on the person's plan (not an API key). */
  | { type: "ready"; tools: string[]; subscription: boolean; model: string }
  | { type: "delta"; text: string }
  /** A whole message of the assistant (the deltas, joined). */
  | { type: "message"; text: string }
  /** It called a tool (`id` pairs it with the `toolDone` that follows). */
  | { type: "tool"; name: string; id?: string }
  /** A tool it called answered. */
  | { type: "toolDone"; id?: string; ok: boolean }
  /** The turn ended. */
  | { type: "done"; ok: boolean; error?: string }
  /** How much of the plan's limits is used (0 to 1), when Claude Code tells. */
  | { type: "usage"; status: string; fiveHour?: number; sevenDay?: number; resetsAt?: number }
  /**
   * A tool of this Mac's own (GitHub, through the `gh` signed in here) did
   * something or was refused: the page keeps it in the conversation's record.
   * With `note`, the tool had already answered "waiting for the person": the
   * page tells the assistant what happened, as it does after a confirmation.
   */
  | { type: "local"; label: string; outcome: LocalOutcome; note?: string }
  /** The engine stopped (asked to, by itself, or after a long silence). */
  | { type: "closed"; reason: "stopped" | "exited" | "unsafe" | "failed" | "idle"; detail?: string };

/** `channel`: the conversation the event belongs to (absent before 0.3.0). */
export type AssistantEvent = AssistantEventBody & { channel?: string };

/** Models the page may use to make a piece of the conversation (a simulation) on its own. */
export const GENERATION_MODELS = ["haiku", "sonnet", "opus", "fable"] as const;

/** A piece of work done apart from the conversation, by a model the person chose (from 0.4.0). */
export interface GenerationRequest {
  /** Instructions for the model. */
  system: string;
  /** What to make. */
  prompt: string;
  model: (typeof GENERATION_MODELS)[number];
}

/** Kinds of file the engine reads itself (PDF and images); text files go in the message as text. */
export const ATTACHMENT_TYPES = ["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp"] as const;

/** A file sent with a message: the engine reads it (from 0.4.0). */
export interface AssistantAttachment {
  name: string;
  mediaType: (typeof ATTACHMENT_TYPES)[number];
  /** The file, in base64. */
  data: string;
}

export interface Ani9Assistant {
  /** Present from 0.3.0: several conversations run at once, each on its channel. */
  channels?: true;
  /** Present from 0.4.0: `send` takes files (PDF, images). */
  attachments?: true;
  /** Present from 0.6.0: tools of this Mac's own may be offered, and their doings come as "local" events. */
  local?: true;
  /**
   * From 0.4.0: makes something apart from the conversation (a simulation's code) with the model
   * the person chose for it. No tools, no access to the account: text in, text out.
   */
  generate?(request: GenerationRequest): Promise<{ ok: boolean; text?: string; error?: string }>;
  status(): Promise<AssistantStatus>;
  /** Starts the engine for one conversation. It replaces only the engine of the same channel. */
  start(config: AssistantStart): Promise<{ ok: boolean; error?: string }>;
  send(text: string, channel?: string, attachments?: AssistantAttachment[]): void;
  /** Stops the answer being written. The engine may close; start again to go on. */
  interrupt(channel?: string): void;
  /** Stops one conversation's engine, or all of them when no channel is given. */
  stop(channel?: string): void;
  onEvent(listener: (event: AssistantEvent) => void): () => void;
}

/** Whether the voice can be used: its local models are on this Mac, being downloaded, or missing. */
export interface VoiceStatus {
  state: "ready" | "missing" | "installing" | "unavailable" | "error";
  /** While installing, 0 to 1. */
  progress?: number;
  /** Size of the download, in bytes, when missing. */
  size?: number;
  detail?: string;
  /**
   * False when "Ei, Ani" is heard by another surface of the app (the island),
   * so this page leaves the microphone alone (from 0.5.0).
   */
  wakeHere?: boolean;
}

/** Sample rate of the audio the page sends while the person speaks (mono, float). */
export const VOICE_INPUT_RATE = 16_000;

export type VoiceEvent =
  | { type: "status"; status: VoiceStatus }
  /** The person started speaking. */
  | { type: "speech" }
  /** What the person said, once they went quiet. */
  | { type: "heard"; text: string }
  /** The microphone heard no speech. */
  | { type: "nothing" }
  /** A piece of the answer, spoken: mono float samples. */
  | { type: "audio"; id: number; rate: number; samples: Float32Array }
  /** Everything of `say(id)` was sent. */
  | { type: "said"; id: number }
  /** "Ei, Ani" was heard, with what was said after the name. */
  | { type: "wake"; text: string }
  /** Another surface of the app took the microphone for a conversation (true) or gave it back (from 0.5.0). */
  | { type: "busy"; on: boolean }
  | { type: "error"; message: string };

/**
 * The Assistente's voice, made on this Mac with local models (never Apple's
 * speech): it understands what the person says and speaks the answers. The
 * page captures the microphone and plays the voice; the app does the rest.
 */
export interface Ani9Voice {
  status(): Promise<VoiceStatus>;
  /** Downloads the models once (progress comes as "status" events). */
  install(): Promise<{ ok: boolean; error?: string }>;
  /** A new utterance starts: send its audio with `audio`, then `stop` (or the app notices the silence itself). */
  listen(): Promise<{ ok: boolean; error?: string }>;
  audio(samples: Float32Array): void;
  stop(): void;
  cancel(): void;
  say(id: number, text: string): void;
  hush(): void;
  /** Listens for "Ei, Ani" in the audio sent between utterances. */
  wake(on: boolean): void;
  /** This page's conversation took the microphone or gave it back; the other surfaces hear of it. */
  busy(on: boolean): void;
  onEvent(listener: (event: VoiceEvent) => void): () => void;
}

/** The notch of the screen the island is on, in points; null on a screen without one. */
export interface IslandDisplay {
  notch: { width: number; height: number } | null;
  /** Height of the menu bar, in points. */
  menuBar: number;
}

/** What the app asks of the island page. */
export type IslandCommand =
  /** ⌘⇧Espaço or "Ei, Ani" (with what was said after the name): a conversation starts, or ends if one is on. */
  | { type: "summon"; text: string }
  /** A notice (a Rotina reminder, the end of a Foco block, a new version) comes down from the notch. */
  | { type: "notice"; notice: { tag: string; title: string; body?: string; done: boolean } }
  /** Esc, while a conversation is on. */
  | { type: "escape" }
  /** The ANI-9 session ended: the island asks the person to sign in again. */
  | { type: "expired" }
  /** The screen the island is on. */
  | { type: "display"; display: IslandDisplay };

/** What the island page sees as `window.ani9Desktop.island` (only in the island's window, from 0.5.0). */
export interface Ani9Island {
  /** The page is up; `enabled`: this account has the Assistente (otherwise the island goes away). */
  ready(enabled: boolean): void;
  shape(shape: "closed" | "active"): void;
  interactive(on: boolean): void;
  talking(on: boolean): void;
  /** Opens a screen of the app (a path inside it) in the main window. */
  openApp(path: string): void;
  openMicrophoneSettings(): void;
  noticeAct(tag: string, action: "open" | "done" | "dismiss"): void;
  onCommand(listener: (command: IslandCommand) => void): () => void;
}

export interface Notice {
  /** Showing a notice with the same tag replaces the previous one. */
  tag: string;
  title: string;
  body?: string;
  /** Screen opened when the notice is clicked, a path inside the app ("/rotina"). */
  url?: string;
  /** Present: the notice offers "Feita", which tells the page to finish this task. */
  taskId?: string;
}

/** What the page sees as `window.ani9Desktop`. */
export interface Ani9Desktop {
  bridge: typeof BRIDGE_VERSION;
  /** Version of the desktop app, e.g. "0.1.0". */
  version: string;
  notify(notice: Notice): void;
  /** Number on the Dock icon; 0 clears it. */
  setBadge(count: number): void;
  /** A notice or menu item asks the page to open a screen (a path inside the app). */
  onNavigate(listener: (url: string) => void): () => void;
  /** "Feita" in a notice: the page finishes this task. */
  onTaskDone(listener: (taskId: string) => void): () => void;
  /** The Assistente's engine. Absent in app versions before 0.2.0. */
  assistant?: Ani9Assistant;
  /** The Assistente's voice. Absent in app versions before 0.4.0. */
  voice?: Ani9Voice;
  /** Only in the island's window (from 0.5.0). */
  island?: Ani9Island;
}

/** The bridge of the island's window: the Assistente and its voice, and the island itself. */
export type Ani9IslandDesktop = Pick<Ani9Desktop, "bridge" | "version" | "assistant" | "voice"> & {
  island: Ani9Island;
};

/** Text for the Dock: empty clears it, very large counts are shortened. */
export function badgeText(count: number): string {
  if (count <= 0) return "";
  return count > 9999 ? "9999+" : String(count);
}
