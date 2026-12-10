import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface LinkConfig {
  scanTime: number;
  clickDelay: number;
  moveDelay: number;
  animation: boolean;
  animationDelay: number;
  mixed: boolean;
}

export interface LinkStatus {
  status: string;
  message: string;
}

export interface LinkInit {
  fen: string;
  reverse: boolean;
}

export interface LinkMove {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export const linkIpc = {
  start: (config: LinkConfig) => invoke<void>("link_start", { config }),
  stop: () => invoke<void>("link_stop"),
  config: (config: LinkConfig) => invoke<void>("link_config", { config }),
  update: (fen: string, thinking: boolean, watch: boolean, robotBlack: boolean) =>
    invoke<void>("link_update", { fen, thinking, watch, robotBlack }),
  onStatus: (cb: (s: LinkStatus) => void) =>
    listen<LinkStatus>("link://status", (e) => cb(e.payload)),
  onInit: (cb: (p: LinkInit) => void) =>
    listen<LinkInit>("link://init", (e) => cb(e.payload)),
  onMove: (cb: (m: LinkMove) => void) =>
    listen<LinkMove>("link://move", (e) => cb(e.payload)),
  /** 点出去的那一手已经在实战画面上确认落地（辅助走子用） */
  onSynced: (cb: (m: LinkMove) => void) =>
    listen<LinkMove>("link://synced", (e) => cb(e.payload))
};
