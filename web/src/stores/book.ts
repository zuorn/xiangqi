import { defineStore } from "pinia";
import { inTauri } from "../services/ipc";
import {
  bookIpc,
  friendlyBookError,
  type BookHit,
  type BookRule,
  type BookSettings
} from "../services/book";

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

export const useBookStore = defineStore("book", {
  state: () => ({
    settings: defaultSettings(),
    hits: [] as BookHit[],
    ready: false,
    loading: false,
    error: ""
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
    async refresh(fen: string, moves: string[]) {
      if (!this.ready || !fen || !this.settings.enabled) {
        this.hits = [];
        return;
      }
      const offManual =
        Math.floor(moves.length / 2) >= this.settings.offManualSteps;
      const seq = ++querySeq;
      this.loading = true;
      try {
        const hits = await bookIpc.query(fen, offManual);
        if (seq === querySeq) {
          this.hits = hits;
          this.error = "";
        }
      } catch (e) {
        if (seq === querySeq) {
          this.hits = [];
          this.error = friendlyBookError(e);
        }
      } finally {
        if (seq === querySeq) this.loading = false;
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
