// Preload of the island's window (the Assistente in the notch): the same
// Assistente and voice as the main window, and the island's own messages.

import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import {
  BRIDGE_VERSION,
  CHANNELS,
  type Ani9Island,
  type Ani9IslandDesktop,
  type IslandCommand,
} from "../shared/bridge-constants.js";
import { assistant, version, voice } from "./common.js";

const island: Ani9Island = {
  ready: (enabled: boolean) => ipcRenderer.send(CHANNELS.islandReady, enabled === true),
  shape: (shape: "closed" | "active") => ipcRenderer.send(CHANNELS.islandShape, shape),
  interactive: (on: boolean) => ipcRenderer.send(CHANNELS.islandInteractive, on === true),
  talking: (on: boolean) => ipcRenderer.send(CHANNELS.islandTalking, on === true),
  openApp: (path: string) => ipcRenderer.send(CHANNELS.islandOpenApp, path),
  openMicrophoneSettings: () => ipcRenderer.send(CHANNELS.islandMicSettings),
  noticeAct: (tag: string, action: "open" | "done" | "dismiss") =>
    ipcRenderer.send(CHANNELS.islandNoticeAct, tag, action),
  onCommand(listener: (command: IslandCommand) => void) {
    const handler = (_event: IpcRendererEvent, value: unknown) => {
      if (value && typeof value === "object") listener(value as IslandCommand);
    };
    ipcRenderer.on(CHANNELS.islandCommand, handler);
    return () => {
      ipcRenderer.removeListener(CHANNELS.islandCommand, handler);
    };
  },
};

const bridge: Ani9IslandDesktop = {
  bridge: BRIDGE_VERSION,
  version,
  assistant: Object.freeze(assistant),
  voice: Object.freeze(voice),
  island: Object.freeze(island),
};

contextBridge.exposeInMainWorld("ani9Desktop", Object.freeze(bridge));
