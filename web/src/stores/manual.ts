import { defineStore } from "pinia";
import { inTauri } from "../services/ipc";
import { manualIpc, type ManualNode } from "../services/manual";
import { useGameStore, type SessionSnapshot } from "./game";

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

// Java 把 null 元数据写成字面 "null"，展示时按空处理
function cleanMeta(value: string | null): string {
  return value === "null" ? "" : value ?? "";
}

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
    record: [] as string[],
    recordSeq: 0,
    live: null as SessionSnapshot | null,
    saving: false,
    notice: "",
    error: ""
  }),
  getters: {
    fileName(state): string {
      return fileName(state.path);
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
    async refreshRecord() {
      const game = useGameStore();
      if (game.replayMode) return;
      const seq = ++this.recordSeq;
      if (!game.history.length) {
        this.record = [];
        return;
      }
      try {
        const cn = await manualIpc.annotate(game.startFen, game.history);
        if (seq === this.recordSeq) this.record = cn;
      } catch {
        if (seq === this.recordSeq) this.record = [];
      }
    },
    async openFile(path: string) {
      if (!inTauri()) {
        this.error = "请在 Tauri 桌面环境中运行";
        return;
      }
      this.loading = true;
      try {
        const view = await manualIpc.open(path);
        this.path = view.path;
        this.name = cleanMeta(view.name);
        this.red = cleanMeta(view.red);
        this.black = cleanMeta(view.black);
        this.date = cleanMeta(view.date);
        this.city = cleanMeta(view.city);
        this.fen = view.fen;
        this.nodes = view.nodes;
        this.cursor = -1;
        this.error = "";
        this.notice = "";
        this.open = true;
        if (!this.live) {
          this.live = useGameStore().snapshotSession();
        }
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
    async saveTo(path: string) {
      const game = useGameStore();
      if (this.open || game.replayMode) return;
      this.saving = true;
      try {
        await manualIpc.save(game.startFen, game.history, path);
        game.markSaved(path);
        this.error = "";
        this.notice = `已保存：${fileName(path)}`;
      } catch (e) {
        this.notice = "";
        this.error = friendlyError(e);
      } finally {
        this.saving = false;
      }
    },
    /** 由保存/分享弹窗直接落盘：路径为空时先弹系统保存框。 */
    async saveToDialog(defaultName: string): Promise<boolean> {
      const game = useGameStore();
      if (this.open || game.replayMode) return false;
      const { save } = await import("@tauri-apps/plugin-dialog");
      const path =
        game.savedPath ||
        (await save({
          title: "保存棋谱",
          defaultPath: defaultName,
          filters: [{ name: "PGN 棋谱", extensions: ["pgn"] }]
        }));
      if (typeof path !== "string" || !path) return false;
      const target = /\.pgn$/i.test(path) ? path : `${path}.pgn`;
      await this.saveTo(target);
      return !this.error;
    },
    close() {
      const live = this.live;
      this.live = null;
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
      this.saving = false;
      this.notice = "";
      this.error = "";
      const game = useGameStore();
      if (live) {
        game.restoreSession(live);
      } else {
        game.exitReplay();
      }
    }
  }
});
