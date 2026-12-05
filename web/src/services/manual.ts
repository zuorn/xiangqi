import { invoke } from "@tauri-apps/api/core";
import type { GameState } from "./ipc";

export interface ManualNode {
  id: number;
  score: number | null;
  mv: string;
  cn: string | null;
  remark: string | null;
}

export interface ManualView {
  path: string;
  name: string | null;
  date: string | null;
  city: string | null;
  red: string | null;
  black: string | null;
  fen: string;
  nodes: ManualNode[];
}

export interface ManualExport {
  text: string;
  fenMoves: string;
  dongping: string;
  currentFen: string;
  frames: string[][];
}

export interface ImportResult {
  fen: string;
  moves: string[];
  name: string | null;
}

export const manualIpc = {
  open: (path: string) => invoke<ManualView>("manual_open", { path }),
  position: (fen: string, moves: string[]) =>
    invoke<GameState>("manual_position", { fen, moves }),
  /** 走完这些着法后，最终局面（棋盘 + 行棋方）在本局出现过几次 */
  repetition: (fen: string, moves: string[]) =>
    invoke<number>("manual_repetition", { fen, moves }),
  save: (fen: string, moves: string[], path: string) =>
    invoke<number>("manual_save", { fen, moves, path }),
  saveAs: (fen: string, moves: string[], path: string) =>
    invoke<number>("manual_save_as", { fen, moves, path }),
  importFile: (path: string) =>
    invoke<ImportResult>("manual_import_file", { path }),
  importText: (text: string) =>
    invoke<ImportResult>("manual_import_text", { text }),
  annotate: (fen: string, moves: string[]) =>
    invoke<string[]>("manual_annotate", { fen, moves }),
  export: (fen: string, moves: string[]) =>
    invoke<ManualExport>("manual_export", { fen, moves }),
  exportPng: (rows: string[], path: string, scale?: number, pieceSkin?: string) =>
    invoke<string>("export_png", { rows, path, scale, pieceSkin }),
  exportGif: (frames: string[][], path: string, delayMs?: number, scale?: number, pieceSkin?: string) =>
    invoke<string>("export_gif", { frames, path, delayMs, scale, pieceSkin })
};
