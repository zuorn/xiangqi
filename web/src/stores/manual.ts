import { defineStore } from "pinia";
import { inTauri } from "../services/ipc";
import { manualIpc, type ManualNode } from "../services/manual";
import { useGameStore } from "./game";

function friendlyError(e: unknown): string {
  switch (String(e)) {
    case "unparsed_moves":
      return "主变含无法解析的记谱，暂不支持回放";
    case "bad_fen":
      return "棋谱初始局面无效";
    case "bad_move":
    case "illegal":
      return "着法不合法，无法回放";
    case "self_check":
      return "着法导致送将，无法回放";
    default:
      return String(e).replace(/^Error: /, "");
  }
}

export const useManualStore = defineStore("manual", {
  state: () => ({
    open: false,
    loading: false,
    path: "",
    name: "",
    red: "",
    black: "",
    date: "",
    city: "",
    fen: "",
    nodes: [] as ManualNode[],
    cursor: -1,
    error: ""
  }),
  getters: {
    fileName(state): string {
      return state.path.split(/[\\/]/).pop() || state.path;
    },
    metaLine(state): string {
      const players =
        state.red || state.black
          ? `${state.red ?? "红方"} 对 ${state.black ?? "黑方"}`
          : "";
      const extra = [state.date, state.city].filter(Boolean).join(" · ");
      return [players, extra].filter(Boolean).join("　");
    }
  },
  actions: {
    async openFile(path: string) {
      if (!inTauri()) {
        this.error = "请在 Tauri 桌面环境中运行";
        return;
      }
      this.loading = true;
      try {
        const view = await manualIpc.open(path);
        this.path = view.path;
        this.name = view.name ?? "";
        this.red = view.red ?? "";
        this.black = view.black ?? "";
        this.date = view.date ?? "";
        this.city = view.city ?? "";
        this.fen = view.fen;
        this.nodes = view.nodes;
        this.cursor = -1;
        this.error = "";
        this.open = true;
        await this.jump(-1);
      } catch (e) {
        this.error = friendlyError(e);
      } finally {
        this.loading = false;
      }
    },
    async jump(cursor: number) {
      if (!this.open) return;
      const target = Math.max(-1, Math.min(cursor, this.nodes.length - 1));
      const moves = this.nodes.slice(0, target + 1).map((n) => n.mv);
      const game = useGameStore();
      await game.loadReplay(this.fen, moves);
      if (!game.error) this.cursor = target;
    },
    first() {
      void this.jump(-1);
    },
    prev() {
      void this.jump(this.cursor - 1);
    },
    next() {
      void this.jump(this.cursor + 1);
    },
    last() {
      void this.jump(this.nodes.length - 1);
    },
    close() {
      this.open = false;
      this.loading = false;
      this.path = "";
      this.name = "";
      this.red = "";
      this.black = "";
      this.date = "";
      this.city = "";
      this.fen = "";
      this.nodes = [];
      this.cursor = -1;
      this.error = "";
      useGameStore().exitReplay();
    }
  }
});
