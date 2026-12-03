import { describe, expect, it } from "vitest";
import { BRIDGE_VERSION, CHANNELS, badgeSchema, badgeText, noticeSchema } from "../src/shared/bridge.js";

describe("noticeSchema", () => {
  it("accepts a reminder from the page", () => {
    const notice = { tag: "ani9-tarefa-1", title: "Revisar", body: "08:00", url: "/rotina", taskId: "t1" };
    expect(noticeSchema.parse(notice)).toEqual(notice);
    expect(noticeSchema.parse({ tag: "foco", title: "Pausa" })).toEqual({ tag: "foco", title: "Pausa" });
  });

  it("refuses screens outside the app and broken notices", () => {
    expect(noticeSchema.safeParse({ tag: "x", title: "y", url: "https://evil.com" }).success).toBe(false);
    expect(noticeSchema.safeParse({ tag: "x", title: "y", url: "//evil.com" }).success).toBe(false);
    expect(noticeSchema.safeParse({ tag: "x", title: "y", url: "/\\evil.com" }).success).toBe(false);
    expect(noticeSchema.safeParse({ tag: "", title: "y" }).success).toBe(false);
    expect(noticeSchema.safeParse({ tag: "x", title: "y".repeat(201) }).success).toBe(false);
    expect(noticeSchema.safeParse({ tag: "x", title: "y", link: "https://evil.com" }).data).not.toHaveProperty("link");
    expect(noticeSchema.safeParse("texto").success).toBe(false);
  });
});

describe("badge", () => {
  it("accepts whole counts and writes them for the Dock", () => {
    expect(badgeSchema.safeParse(12).success).toBe(true);
    expect(badgeSchema.safeParse(-1).success).toBe(false);
    expect(badgeSchema.safeParse(1.5).success).toBe(false);
    expect(badgeSchema.safeParse("3").success).toBe(false);
    expect(badgeText(0)).toBe("");
    expect(badgeText(42)).toBe("42");
    expect(badgeText(12000)).toBe("9999+");
  });
});

describe("contract", () => {
  it("keeps the version and channel names the web client relies on", () => {
    expect(BRIDGE_VERSION).toBe(1);
    expect(CHANNELS).toEqual({
      notify: "ani9:notify",
      setBadge: "ani9:set-badge",
      navigate: "ani9:navigate",
      taskDone: "ani9:task-done",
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
      voiceBusy: "ani9:voice-busy",
      islandReady: "ani9:island-ready",
      islandShape: "ani9:island-shape",
      islandInteractive: "ani9:island-interactive",
      islandTalking: "ani9:island-talking",
      islandOpenApp: "ani9:island-open-app",
      islandMicSettings: "ani9:island-mic-settings",
      islandNoticeAct: "ani9:island-notice-act",
      islandCommand: "ani9:island-command",
    });
  });
});

describe("island", () => {
  it("opens only screens of the app, and answers notices with what they offer", async () => {
    const { islandPathSchema, islandShapeSchema, islandNoticeActSchema } = await import("../src/shared/bridge.js");
    expect(islandPathSchema.safeParse("/chat?conversa=1").success).toBe(true);
    expect(islandPathSchema.safeParse("//example.com").success).toBe(false);
    expect(islandPathSchema.safeParse("https://example.com").success).toBe(false);
    expect(islandShapeSchema.safeParse("active").success).toBe(true);
    expect(islandShapeSchema.safeParse("huge").success).toBe(false);
    expect(islandNoticeActSchema.safeParse(["ani9-tarefa-1", "done"]).success).toBe(true);
    expect(islandNoticeActSchema.safeParse(["ani9-tarefa-1", "delete"]).success).toBe(false);
  });
});

describe("voice", () => {
  it("takes only short pieces of sound and short sentences from the page", async () => {
    const { voiceAudioSchema, voiceSaySchema } = await import("../src/shared/bridge.js");
    expect(voiceAudioSchema.safeParse(new Float32Array(2048)).success).toBe(true);
    expect(voiceAudioSchema.safeParse(new Float32Array(0)).success).toBe(false);
    expect(voiceAudioSchema.safeParse(new Float32Array(40_000)).success).toBe(false);
    expect(voiceAudioSchema.safeParse([0.1, 0.2]).success).toBe(false);
    expect(voiceSaySchema.safeParse([1, "Pronto."]).success).toBe(true);
    expect(voiceSaySchema.safeParse([0, "Pronto."]).success).toBe(false);
    expect(voiceSaySchema.safeParse([2, ""]).success).toBe(false);
  });
});

describe("attachments", () => {
  it("takes PDFs and images in base64, a few at a time", async () => {
    const { assistantAttachmentsSchema } = await import("../src/shared/bridge.js");
    const pdf = { name: "a.pdf", mediaType: "application/pdf", data: "JVBERi0=" };
    expect(assistantAttachmentsSchema.safeParse([pdf]).success).toBe(true);
    expect(assistantAttachmentsSchema.safeParse([{ ...pdf, mediaType: "application/x-msdownload" }]).success).toBe(
      false,
    );
    expect(assistantAttachmentsSchema.safeParse([{ ...pdf, data: "não é base64" }]).success).toBe(false);
    expect(assistantAttachmentsSchema.safeParse(Array(6).fill(pdf)).success).toBe(false);
  });
});

describe("generation", () => {
  it("takes instructions, a request and one of the fast models, nothing else", async () => {
    const { generationSchema } = await import("../src/shared/bridge.js");
    const ok = { system: "Faça uma simulação.", prompt: "Pêndulo simples", model: "haiku" };
    expect(generationSchema.safeParse(ok).success).toBe(true);
    expect(generationSchema.safeParse({ ...ok, model: "gpt" }).success).toBe(false);
    expect(generationSchema.safeParse({ ...ok, tools: ["Bash"] }).success).toBe(false);
  });
});
