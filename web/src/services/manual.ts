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

export const manualIpc = {
  open: (path: string) => invoke<ManualView>("manual_open", { path }),
  position: (fen: string, moves: string[]) =>
    invoke<GameState>("manual_position", { fen, moves }),
  save: (fen: string, moves: string[], path: string) =>
    invoke<number>("manual_save", { fen, moves, path }),
  annotate: (fen: string, moves: string[]) =>
    invoke<string[]>("manual_annotate", { fen, moves })
};
