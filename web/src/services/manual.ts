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

/** 把导入相关的后端错误码转成用户可读文案（导入弹窗与棋盘右键菜单共用）。 */
export function importErrorMessage(e: unknown): string {
  switch (String(e)) {
    case "bad_fen":
      return "起始局面无效";
    case "bad_move":
    case "illegal":
      return "含无法解析或不合法的着法";
    case "self_check":
      return "着法导致送将，无法回放";
    case "unparsed_text":
      return "无法识别这段文本，请粘贴 PGN、FEN 或中文记谱";
    case "empty_text":
      return "请先粘贴要导入的棋谱内容";
    default:
      return String(e).replace(/^Error: /, "");
  }
}
