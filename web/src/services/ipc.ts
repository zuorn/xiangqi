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

/** 落点提示：danger 0 安全 / 1 会被吃但不亏 / 2 会亏子；capture 为落点上的棋子。 */
export interface MoveHint {
  x: number;
  y: number;
  capture: string | null;
  danger: number;
}

export interface MoveHintResult {
  hints: MoveHint[];
}

export function inTauri(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

export const ipc = {
  /** 首帧画好了：让 Rust 显示主窗口（启动时窗口是隐藏的，避免先闪默认尺寸再跳变） */
  uiReady: () => invoke<void>("ui_ready"),
  newGame: (fen?: string) => invoke<GameState>("new_game", { fen: fen ?? null }),
  playMove: (fen: string, mv: string) => invoke<MoveResult>("play_move", { fen, mv }),
  threats: (fen: string) => invoke<ThreatResult>("threats", { fen }),
  moveHints: (fen: string, fromX: number, fromY: number) =>
    invoke<MoveHintResult>("move_hints", { fen, fromX, fromY }),
  recognizeImage: (path: string) =>
    invoke<RecognizeResult>("recognize_image", { path })
};
