import { invoke } from "@tauri-apps/api/core";

export interface GameState {
  fen: string;
  redGo: boolean;
  rows: string[];
}

export interface MoveResult extends GameState {
  captured: string | null;
  check: boolean;
  mate: boolean;
}

export interface BoardInfo {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface RecognizeResult {
  fen: string;
  valid: boolean;
  rows: string[];
  board: BoardInfo;
}

/** 受敌方攻击且没有己方保护（吃回来不亏）的棋子坐标，威胁提示用。 */
export interface ThreatResult {
  threatened: { x: number; y: number }[];
}

export function inTauri(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

export const ipc = {
  newGame: (fen?: string) => invoke<GameState>("new_game", { fen: fen ?? null }),
  playMove: (fen: string, mv: string) => invoke<MoveResult>("play_move", { fen, mv }),
  threats: (fen: string) => invoke<ThreatResult>("threats", { fen }),
  recognizeImage: (path: string) =>
    invoke<RecognizeResult>("recognize_image", { path })
};
