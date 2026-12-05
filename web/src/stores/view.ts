import { defineStore } from "pinia";

const PURE_KEY = "ui.pureMode";

/**
 * 视图模式（与棋局状态无关）：
 * - pure 纯净模式：收起右侧面板、分隔条、局势图和棋盘下的导航条，
 *   左侧导航栏与工具栏保留，棋盘按整个窗口的剩余空间自适应放大。
 *   开关状态随界面偏好落盘。
 */
export const useViewStore = defineStore("view", {
  state: () => ({
    pure: localStorage.getItem(PURE_KEY) === "1"
  }),
  actions: {
    setPure(value: boolean) {
      this.pure = value;
      localStorage.setItem(PURE_KEY, value ? "1" : "0");
    },
    togglePure() {
      this.setPure(!this.pure);
    }
  }
});
