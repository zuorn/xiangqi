import { defineStore } from "pinia";

/** 左侧导航里的页面：分析页是主体，对弈 / 棋盘库先占位，题库已可用 */
export type PageId = "analysis" | "play" | "library" | "puzzle";

export const PAGE_TITLES: Record<PageId, string> = {
  analysis: "分析",
  play: "对弈",
  library: "棋盘库",
  puzzle: "题库"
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
