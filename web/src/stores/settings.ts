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
 * - 棋盘：空字符串或 "builtin:<id>" 表示内置主题（见 services/boardTheme），
 *   其余为用户在本机选择的图片路径（Tauri）或 data URL（浏览器调试）。
 * - 棋子：空字符串或 "builtin:assets" 表示默认木质贴图，
 *   "builtin:<id>" 表示内置材质（见 services/pieceTheme），
 *   其余为用户上传的一张材质图（会圆形裁切到棋子圆面并自动配字色）。
 */
export interface SkinPrefs {
  /** 棋子皮肤：默认贴图 / 内置材质 / 自定义材质图 */
  piece: string;
  /** 棋盘皮肤：内置主题（builtin:<id>）或一张自定义棋盘底图 */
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
