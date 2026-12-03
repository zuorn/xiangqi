import { defineStore } from "pinia";

const BOARD_KEY = "ui.boardPrefs";
const SKIN_KEY = "ui.skinPrefs";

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

/**
 * 皮肤偏好：
 * - 空字符串表示使用内置默认皮肤（resources/images 下的棋子与棋盘）；
 * - 非空为用户在本机选择的图片绝对路径（Tauri）或 data URL（浏览器调试）。
 */
export interface SkinPrefs {
  /** 棋子皮肤：可选一整张棋子图集，或留空使用默认棋子图 */
  piece: string;
  /** 棋盘皮肤：可选一张棋盘底图，留空使用程序化绘制的木纹棋盘 */
  board: string;
}

export const DEFAULT_SKIN_PREFS: SkinPrefs = {
  piece: "",
  board: ""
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

function loadSkin(): SkinPrefs {
  try {
    const raw = localStorage.getItem(SKIN_KEY);
    if (!raw) return { ...DEFAULT_SKIN_PREFS };
    const saved = JSON.parse(raw) as Partial<SkinPrefs>;
    return {
      piece: typeof saved.piece === "string" ? saved.piece : "",
      board: typeof saved.board === "string" ? saved.board : ""
    };
  } catch {
    return { ...DEFAULT_SKIN_PREFS };
  }
}

/** 界面偏好（棋盘显示类）：改动即落盘，无需点确定 */
export const useSettingsStore = defineStore("settings", {
  state: () => ({
    board: loadBoard(),
    skin: loadSkin()
  }),
  actions: {
    setBoard(patch: Partial<BoardPrefs>) {
      this.board = { ...this.board, ...patch };
      localStorage.setItem(BOARD_KEY, JSON.stringify(this.board));
    },
    resetBoard() {
      this.board = { ...DEFAULT_BOARD_PREFS };
      localStorage.setItem(BOARD_KEY, JSON.stringify(this.board));
    },
    setSkin(patch: Partial<SkinPrefs>) {
      this.skin = { ...this.skin, ...patch };
      localStorage.setItem(SKIN_KEY, JSON.stringify(this.skin));
    },
    resetSkin() {
      this.skin = { ...DEFAULT_SKIN_PREFS };
      localStorage.setItem(SKIN_KEY, JSON.stringify(this.skin));
    }
  }
});
