import { defineStore } from "pinia";
import { watch } from "vue";
import { inTauri } from "../services/ipc";
import {
  linkIpc,
  type LinkConfig,
  type LinkInit,
  type LinkMove,
  type LinkStatus
} from "../services/link";
import { useEngineStore } from "./engine";
import { useGameStore } from "./game";

export type LinkMode = "auto" | "watch";
export type LinkStatusName = "idle" | "picking" | "scanning" | "linked" | "error";

const SETTINGS_KEY = "ui.linkSettings";
const MODE_KEY = "ui.linkMode";

export const DEFAULT_LINK_SETTINGS: LinkConfig = {
  scanTime: 200,
  clickDelay: 200,
  moveDelay: 200,
  animation: true,
  animationDelay: 200,
  mixed: true
};

function positive(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}

function nonNegative(value: unknown, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function loadSettings(): LinkConfig {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_LINK_SETTINGS };
    const saved = JSON.parse(raw) as Partial<LinkConfig>;
    return {
      scanTime: positive(saved.scanTime, DEFAULT_LINK_SETTINGS.scanTime),
      clickDelay: nonNegative(saved.clickDelay, DEFAULT_LINK_SETTINGS.clickDelay),
      moveDelay: nonNegative(saved.moveDelay, DEFAULT_LINK_SETTINGS.moveDelay),
      animation: saved.animation !== false,
      animationDelay: nonNegative(
        saved.animationDelay,
        DEFAULT_LINK_SETTINGS.animationDelay
      ),
      mixed: saved.mixed !== false
    };
  } catch {
    return { ...DEFAULT_LINK_SETTINGS };
  }
}

export const useLinkStore = defineStore("link", {
  state: () => ({
    settings: loadSettings(),
    // 默认观战：连上目标窗口先只看不走，点「连线模式」才切到自动走子
    mode: (localStorage.getItem(MODE_KEY) === "auto"
      ? "auto"
      : "watch") as LinkMode,
    status: "idle" as LinkStatusName,
    message: "",
    reverse: false,
    bound: false,
    applying: false
  }),
  getters: {
    running(state): boolean {
      return (
        state.status === "picking" ||
        state.status === "scanning" ||
        state.status === "linked"
      );
    },
    watchLinked(state): boolean {
      return state.status !== "idle" && state.mode === "watch";
    }
  },
  actions: {
    async init() {
      if (!inTauri() || this.bound) return;
      this.bound = true;
      const game = useGameStore();
      const engine = useEngineStore();
      await linkIpc.onStatus((s) => this.handleStatus(s));
      await linkIpc.onInit((p) => void this.handleInit(p));
      await linkIpc.onMove((m) => void this.handleMove(m));
      watch(
        () =>
          [
            game.fen,
            game.redGo,
            engine.awaitingMove,
            this.mode,
            game.engineBlack
          ] as const,
        () => void this.pushState(),
        { flush: "post" }
      );
      watch(
        () =>
          [
            game.engineRed,
            game.engineBlack,
            engine.analyzing,
            game.gameOver
          ] as const,
        () => this.checkAutoStop(),
        { flush: "post" }
      );
    },
    async start() {
      if (!inTauri()) return;
      if (!useEngineStore().selected) {
        this.status = "error";
        this.message = "请先添加引擎";
        return;
      }
      this.status = "picking";
      this.message = "请点击目标窗口";
      try {
        await linkIpc.start(this.settings);
      } catch (e) {
        this.status = "error";
        this.message = String(e);
      }
    },
    async stop() {
      this.status = "idle";
      this.message = "";
      try {
        await linkIpc.stop();
      } catch {
        // 后端可能已停止
      }
      this.cleanup();
    },
    toggle() {
      if (this.running) {
        void this.stop();
      } else {
        void this.start();
      }
    },
    setMode(mode: LinkMode) {
      if (this.mode === mode) return;
      this.mode = mode;
      localStorage.setItem(MODE_KEY, mode);
      void this.applyMode();
    },
    saveSettings(config: LinkConfig) {
      this.settings = { ...config };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
      if (this.running) {
        void linkIpc.config(this.settings).catch(() => {});
      }
    },
    cleanup() {
      const game = useGameStore();
      const engine = useEngineStore();
      this.reverse = false;
      game.engineRed = false;
      game.engineBlack = false;
      void engine.stop();
      if (!game.gameOver) {
        game.message = game.redGo ? "红方走棋" : "黑方走棋";
      }
    },
    handleStatus(p: LinkStatus) {
      this.status = p.status as LinkStatusName;
      this.message = p.message;
      if (p.status === "error") {
        this.cleanup();
      } else if (p.status === "linked") {
        this.message = "";
      }
    },
    async handleInit(p: LinkInit) {
      const game = useGameStore();
      const engine = useEngineStore();
      this.applying = true;
      try {
        this.reverse = p.reverse;
        game.flipped = p.reverse;
        await engine.stop(false);
        if (this.mode === "watch") {
          game.engineRed = false;
          game.engineBlack = false;
          await game.load(p.fen);
          await engine.start(game.fen, game.history, {
            ply: game.history.length,
            redToMove: game.redGo
          });
        } else {
          game.engineRed = !p.reverse;
          game.engineBlack = p.reverse;
          await game.load(p.fen);
        }
      } finally {
        this.applying = false;
      }
      await this.pushState();
    },
    async handleMove(m: LinkMove) {
      const game = useGameStore();
      const engine = useEngineStore();
      await game.applyLinkedMove({ x: m.x1, y: m.y1 }, { x: m.x2, y: m.y2 });
      if (this.running && this.mode === "watch" && !engine.analyzing && !game.gameOver) {
        await engine.start(game.fen, game.history, {
          ply: game.history.length,
          redToMove: game.redGo
        });
      }
      await this.pushState();
    },
    async applyMode() {
      if (!this.running) return;
      const game = useGameStore();
      const engine = useEngineStore();
      this.applying = true;
      try {
        await engine.stop(false);
        if (this.mode === "watch") {
          game.engineRed = false;
          game.engineBlack = false;
          await engine.start(game.fen, game.history, {
            ply: game.history.length,
            redToMove: game.redGo
          });
        } else {
          game.engineRed = !this.reverse;
          game.engineBlack = this.reverse;
          game.maybeTriggerEngineMove();
        }
      } finally {
        this.applying = false;
      }
      await this.pushState();
    },
    checkAutoStop() {
      if (!this.running || this.applying) return;
      const game = useGameStore();
      const engine = useEngineStore();
      if (game.gameOver) return;
      if (this.mode === "auto") {
        if (this.reverse ? !game.engineBlack : !game.engineRed) {
          void this.stop();
        }
      } else if (!engine.analyzing) {
        void this.stop();
      }
    },
    async pushState() {
      if (!this.running) return;
      const game = useGameStore();
      const engine = useEngineStore();
      if (!game.fen) return;
      // 绝杀着一落子，game.play() 会把 engineRed/engineBlack 清空（停掉自动对弈），
      // 但连线仍要按本局的引擎方判读盘面对比：若这时把 robotBlack 传成 false，
      // 引擎这手绝杀会被后端当成“对方已走棋”（flag 1），永远点不到目标平台。
      // 对局结束后改用连线初始化时的 reverse 还原本局引擎方。
      const robotBlack = game.gameOver ? this.reverse : game.engineBlack;
      try {
        await linkIpc.update(
          game.fen,
          engine.awaitingMove,
          this.mode === "watch",
          robotBlack
        );
      } catch {
        // 局面暂不可解析时忽略，下一次变更会重试
      }
    }
  }
});
