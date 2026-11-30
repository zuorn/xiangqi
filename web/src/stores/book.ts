import { defineStore } from "pinia";
import { inTauri } from "../services/ipc";
import {
  bookIpc,
  friendlyBookError,
  masterLookup,
  parseCloudBook,
  percentTriple,
  type BookHit,
  type BookRule,
  type BookSettings,
  type MasterBar,
  type MasterGame,
  type MasterMoveStat
} from "../services/book";

export interface MasterHit extends MasterMoveStat {
  cn: string;
  bar: MasterBar;
}

export interface MasterGameRow {
  recordId: string;
  title: string;
  players: string;
  sub: string;
  result: MasterGame["result"];
}

function defaultSettings(): BookSettings {
  return {
    enabled: true,
    books: [],
    moveRule: "BEST_SCORE",
    offManualSteps: 9999,
    delayStart: 0,
    delayEnd: 0
  };
}

let querySeq = 0;
let masterSeq = 0;

export const useBookStore = defineStore("book", {
  state: () => ({
    settings: defaultSettings(),
    hits: [] as BookHit[],
    ready: false,
    loading: false,
    error: "",
    masterHits: [] as MasterHit[],
    masterGames: [] as MasterGameRow[],
    masterTotal: 0,
    masterGamesPage: 1,
    masterGamesPageSize: 20,
    masterLoading: false,
    masterGamesLoading: false,
    masterError: "",
    masterGamesError: ""
  }),
  getters: {
    configured(state): boolean {
      return state.settings.books.length > 0;
    }
  },
  actions: {
    async init() {
      if (!inTauri()) return;
      try {
        this.settings = await bookIpc.settings();
      } catch (e) {
        this.error = friendlyBookError(e);
      }
      this.ready = true;
    },
    async refresh(fen: string, _moves: string[]) {
      if (!this.ready || !fen || !this.settings.enabled) {
        this.hits = [];
        return;
      }
      const seq = ++querySeq;
      this.loading = true;
      try {
        const raw = await bookIpc.cloudQuery(fen);
        if (seq !== querySeq) return;
        const items = parseCloudBook(raw);
        // 云库着法是同一局面下的并列候选，用专用命令逐个翻译中文名
        let cnList: string[] = [];
        try {
          cnList = await bookIpc.cloudNames(
            fen,
            items.map((item) => item.mv)
          );
        } catch {
          cnList = [];
        }
        if (seq !== querySeq) return;
        this.hits = items.map((item, i) => ({
          mv: item.mv,
          cn: cnList[i] || item.mv,
          score: item.score,
          scoreUnknown: item.scoreUnknown,
          winRate: item.winRate,
          win: item.winRate,
          draw: item.drawRate,
          lost: item.lossRate,
          note: item.note,
          source: "象棋云库"
        }));
        this.error = "";
      } catch (e) {
        if (seq === querySeq) {
          this.hits = [];
          this.error = friendlyBookError(e);
        }
      } finally {
        if (seq === querySeq) this.loading = false;
      }
    },
    async refreshMaster(fen: string) {
      if (!fen) return;
      const seq = ++masterSeq;
      this.masterLoading = true;
      this.masterError = "";
      try {
        const result = await masterLookup(fen);
        if (seq !== masterSeq) return;
        const moves = (result.stats?.moves ?? [])
          .filter((m) => m.games > 0)
          .sort((a, b) => b.games - a.games);
        let cnList: string[] = [];
        if (moves.length) {
          try {
            cnList = await bookIpc.cloudNames(
              fen,
              moves.map((m) => m.mv)
            );
          } catch {
            cnList = [];
          }
        }
        if (seq !== masterSeq) return;
        this.masterHits = moves.map((m, i) => ({
          ...m,
          cn: cnList[i] || m.mv,
          bar: percentTriple(m.redWin, m.draw, m.blackWin)
        }));
        this.masterTotal = result.total;
        this.masterGames = result.games.map((g) => this.toMasterGameRow(g));
        this.masterGamesPage = 1;
        this.masterGamesError = "";
      } catch (e) {
        if (seq === masterSeq) {
          this.masterHits = [];
          this.masterGames = [];
          this.masterTotal = 0;
          this.masterError = friendlyBookError(e);
        }
      } finally {
        if (seq === masterSeq) this.masterLoading = false;
      }
    },
    toMasterGameRow(game: MasterGame): MasterGameRow {
      const hasPlayers = Boolean(game.red && game.black);
      const players = hasPlayers
        ? `${game.red} vs ${game.black}`
        : game.title ||
          (game.source.kind === "book" && game.source.no != null
            ? `《${game.source.book}》第 ${game.source.no} 局`
            : game.source.book || "大师对局");
      const parts = [game.event, game.round].filter(Boolean);
      if (game.year != null) parts.push(String(game.year));
      return {
        recordId: game.recordId,
        title: game.title,
        players,
        sub: parts.join(" · "),
        result: game.result
      };
    },
    async loadMasterGames(fen: string, move: string | null = null, page = 1) {
      if (!fen) return;
      const seq = ++masterSeq;
      this.masterGamesLoading = true;
      this.masterGamesError = "";
      try {
        const result = await masterLookup(fen, {
          move,
          page,
          withStats: false,
          sort: "new"
        });
        if (seq !== masterSeq) return;
        this.masterGames = result.games.map((g) => this.toMasterGameRow(g));
        this.masterGamesPage = result.page;
        this.masterGamesPageSize = result.limit || 20;
        this.masterTotal = result.total;
      } catch (e) {
        if (seq === masterSeq) {
          this.masterGames = [];
          this.masterGamesError = friendlyBookError(e);
        }
      } finally {
        if (seq === masterSeq) this.masterGamesLoading = false;
      }
    },
    async add(path: string): Promise<boolean> {
      try {
        this.settings = await bookIpc.add(path);
        this.error = "";
        return true;
      } catch (e) {
        this.error = friendlyBookError(e);
        return false;
      }
    },
    async remove(path: string) {
      try {
        this.settings = await bookIpc.remove(path);
        this.error = "";
      } catch (e) {
        this.error = friendlyBookError(e);
      }
    },
    async setEnabled(enabled: boolean) {
      try {
        this.settings = await bookIpc.setEnabled(enabled);
        this.error = "";
      } catch (e) {
        this.error = friendlyBookError(e);
      }
    },
    async setMoveRule(rule: BookRule) {
      try {
        this.settings = await bookIpc.setMoveRule(rule);
        this.error = "";
      } catch (e) {
        this.error = friendlyBookError(e);
      }
    },
    async setOffManual(value: number) {
      const v = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
      try {
        this.settings = await bookIpc.setOffManual(v);
        this.error = "";
      } catch (e) {
        this.error = friendlyBookError(e);
      }
    },
    async setDelay(start: number, end: number) {
      const s = Number.isFinite(start) ? Math.max(0, Math.floor(start)) : 0;
      const e2 = Number.isFinite(end) ? Math.max(0, Math.floor(end)) : 0;
      try {
        this.settings = await bookIpc.setDelay(s, e2);
        this.error = "";
      } catch (e) {
        this.error = friendlyBookError(e);
      }
    }
  }
});
