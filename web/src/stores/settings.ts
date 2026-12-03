import { defineStore } from "pinia";

const BOARD_KEY = "ui.boardPrefs";

export interface BoardPrefs {
  /** 走子动画（抬子—移动—落子），关闭后棋子直接跳到目标格 */
  animate: boolean;
  /** 引擎提示箭头（最佳着法与其它着法） */
  tips: boolean;
}

export const DEFAULT_BOARD_PREFS: BoardPrefs = {
  animate: true,
  tips: true
};

function loadBoard(): BoardPrefs {
  try {
    const raw = localStorage.getItem(BOARD_KEY);
    if (!raw) return { ...DEFAULT_BOARD_PREFS };
    const saved = JSON.parse(raw) as Partial<BoardPrefs>;
    return {
      animate: saved.animate !== false,
      tips: saved.tips !== false
    };
  } catch {
    return { ...DEFAULT_BOARD_PREFS };
  }
}

/** 界面偏好（棋盘显示类）：改动即落盘，无需点确定 */
export const useSettingsStore = defineStore("settings", {
  state: () => ({
    board: loadBoard()
  }),
  actions: {
    setBoard(patch: Partial<BoardPrefs>) {
      this.board = { ...this.board, ...patch };
      localStorage.setItem(BOARD_KEY, JSON.stringify(this.board));
    },
    resetBoard() {
      this.board = { ...DEFAULT_BOARD_PREFS };
      localStorage.setItem(BOARD_KEY, JSON.stringify(this.board));
    }
  }
});
