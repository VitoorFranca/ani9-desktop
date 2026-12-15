// The Assistente and its voice, as both windows of the ANI-9 page see them
// (the main window and the island). It only forwards messages; the main
// process checks where each one came from and what it carries.

import { ipcRenderer, type IpcRendererEvent } from "electron";
import {
  CHANNELS,
  type Ani9Assistant,
  type Ani9Voice,
  type AssistantAttachment,
  type AssistantEvent,
  type AssistantStart,
  type AssistantStatus,
  type GenerationRequest,
  type VoiceEvent,
  type VoiceStatus,
} from "../shared/bridge-constants.js";

export const version = process.argv.find((arg) => arg.startsWith("--ani9-version="))?.split("=")[1] ?? "0.0.0";

export const voice: Ani9Voice = {
  status: () => ipcRenderer.invoke(CHANNELS.voiceStatus) as Promise<VoiceStatus>,
  install: () => ipcRenderer.invoke(CHANNELS.voiceInstall) as Promise<{ ok: boolean; error?: string }>,
  listen: () => ipcRenderer.invoke(CHANNELS.voiceListen) as Promise<{ ok: boolean; error?: string }>,
  audio: (samples: Float32Array) => ipcRenderer.send(CHANNELS.voiceAudio, samples),
  stop: () => ipcRenderer.send(CHANNELS.voiceStop),
  cancel: () => ipcRenderer.send(CHANNELS.voiceCancel),
  say: (id: number, text: string) => ipcRenderer.send(CHANNELS.voiceSay, id, text),
  hush: () => ipcRenderer.send(CHANNELS.voiceHush),
  wake: (on: boolean) => ipcRenderer.send(CHANNELS.voiceWake, on === true),
  busy: (on: boolean) => ipcRenderer.send(CHANNELS.voiceBusy, on === true),
  onEvent(listener: (event: VoiceEvent) => void) {
    const handler = (_event: IpcRendererEvent, value: VoiceEvent) => listener(value);
    ipcRenderer.on(CHANNELS.voiceEvent, handler);
    return () => {
      ipcRenderer.removeListener(CHANNELS.voiceEvent, handler);
    };
  },
};

export const assistant: Ani9Assistant = {
  channels: true,
  status: () => ipcRenderer.invoke(CHANNELS.assistantStatus) as Promise<AssistantStatus>,
  start: (config: AssistantStart) =>
    ipcRenderer.invoke(CHANNELS.assistantStart, config) as Promise<{ ok: boolean; error?: string }>,
  attachments: true,
  local: true,
  generate: (request: GenerationRequest) =>
    ipcRenderer.invoke(CHANNELS.assistantGenerate, request) as Promise<{ ok: boolean; text?: string; error?: string }>,
  send: (text: string, channel?: string, attachments?: AssistantAttachment[]) =>
    ipcRenderer.send(CHANNELS.assistantSend, text, channel, attachments ?? []),
  interrupt: (channel?: string) => ipcRenderer.send(CHANNELS.assistantInterrupt, channel),
  stop: (channel?: string) => ipcRenderer.send(CHANNELS.assistantStop, channel),
  onEvent: (listener) => {
    const handler = (_event: IpcRendererEvent, value: unknown) => {
      if (value && typeof value === "object") listener(value as AssistantEvent);
    };
    ipcRenderer.on(CHANNELS.assistantEvent, handler);
    return () => {
      ipcRenderer.removeListener(CHANNELS.assistantEvent, handler);
    };
  },
};
