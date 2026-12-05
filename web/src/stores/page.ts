import { defineStore } from "pinia";

/** 左侧导航里的页面：目前只有分析页真正做到，其余先占位 */
export type PageId = "analysis" | "play" | "library";

export const PAGE_TITLES: Record<PageId, string> = {
  analysis: "分析",
  play: "对弈",
  library: "棋盘库"
};

export const usePageStore = defineStore("page", {
  state: () => ({
    // 每次启动都落在分析页：对弈 / 棋盘库还是占位页，不该被记住
    current: "analysis" as PageId
  }),
  actions: {
    select(id: PageId) {
      this.current = id;
    }
  }
});
