import { defineStore } from "pinia";

const PURE_KEY = "ui.pureMode";
const MIRROR_KEY = "ui.boardMirror";

/**
 * 视图模式（与棋局状态无关）：
 * - pure 纯净模式：收起右侧面板、分隔条、局势图和棋盘下的导航条，
 *   左侧导航栏与工具栏保留，棋盘按整个窗口的剩余空间自适应放大。
 *   开关状态随界面偏好落盘。
 * - mirrored 左右镜像：仅画面左右翻转（与翻转棋盘的上下+左右同时镜像区分），
 *   逻辑局面不变。
 */
export const useViewStore = defineStore("view", {
  state: () => ({
    pure: localStorage.getItem(PURE_KEY) === "1",
    mirrored: localStorage.getItem(MIRROR_KEY) === "1"
  }),
  actions: {
    setPure(value: boolean) {
      this.pure = value;
      localStorage.setItem(PURE_KEY, value ? "1" : "0");
    },
    togglePure() {
      this.setPure(!this.pure);
    },
    setMirror(value: boolean) {
      this.mirrored = value;
      localStorage.setItem(MIRROR_KEY, value ? "1" : "0");
    },
    toggleMirror() {
      this.setMirror(!this.mirrored);
    }
  }
});
