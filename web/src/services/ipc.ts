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

export function inTauri(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

export const ipc = {
  newGame: (fen?: string) => invoke<GameState>("new_game", { fen: fen ?? null }),
  playMove: (fen: string, mv: string) => invoke<MoveResult>("play_move", { fen, mv })
};
