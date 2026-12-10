import { defineStore } from "pinia";
import { watch } from "vue";
import { inTauri, ipc } from "../services/ipc";
import {
  linkIpc,
  type LinkConfig,
  type LinkInit,
  type LinkMove,
  type LinkStatus
} from "../services/link";
import { useEngineStore } from "./engine";
import { useGameStore } from "./game";

/**
 * 连线模式：
 * - watch  观战分析：只跟进目标窗口的棋，本地不动手
 * - auto   自动走子：引擎执一方，自动点到目标窗口
 * - assist 辅助走子：只做提示、由人来点（功能待接，行为暂同观战）
 */
export type LinkMode = "auto" | "watch" | "assist";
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

/** 格子坐标转 UCI 着法（与 game store 的 moveString 同一套编码） */
function coordMove(from: { x: number; y: number }, to: { x: number; y: number }): string {
  const col = (x: number) => String.fromCharCode("a".charCodeAt(0) + x);
  return `${col(from.x)}${9 - from.y}${col(to.x)}${9 - to.y}`;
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
    // 默认观战：连上目标窗口先只看不走，再按需切到自动走子 / 辅助走子
    mode: (
      localStorage.getItem(MODE_KEY) === "auto"
        ? "auto"
        : localStorage.getItem(MODE_KEY) === "assist"
          ? "assist"
          : "watch"
    ) as LinkMode,
    status: "idle" as LinkStatusName,
    message: "",
    reverse: false,
    bound: false,
    applying: false,
    /** 观战推演中：本地棋盘已偏离目标窗口的实战局面 */
    deviated: false,
    /** 推演期间目标窗口又走了几步（只累积，不动本地棋盘） */
    pendingRealMoves: 0,
    /** 实战线起始局面（每次连线初始化时的 FEN） */
    liveStartFen: "",
    /** 实战线最新局面 */
    liveFen: "",
    /** 实战线着法（从 liveStartFen 起，实战实际走过的每一步） */
    liveMoves: [] as string[],
    /** 实战线在本地走不通（平台悔棋/识别抖动），退出推演时以最新识别为准 */
    liveDesync: false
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
      return state.status !== "idle" && state.mode !== "auto";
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
      // 观战模式下，任何「非连线来源」的成功落子都视为本地推演：
      // 手动走子、引擎执子、出着/换着都算，进入推演态后不再把本地 FEN 当成实战盘面。
      watch(
        () => game.playSeq,
        () => this.observeLocalMove(),
        { flush: "post" }
      );
      // 回看历史着法（推演）一开始就算离开实战线：之后平台上的真实着法只累积到实战线，
      // 不落到正在回看的盘面上。推演若从别处退出（导航直接还原快照），这里同步收掉推演态。
      watch(
        () => game.trialMode,
        (trial) => {
          if (trial) {
            if (this.running && this.mode !== "auto") this.enterDeviation();
            return;
          }
          if (this.deviated && !game.replayMode) this.resetDeviation();
        },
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
      this.resetDeviation();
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
        // 重新识别即新的实战基准：推演作废，实战线从这盘重新计数
        this.resetDeviation();
        this.liveStartFen = p.fen;
        this.liveFen = p.fen;
        this.liveMoves = [];
        this.reverse = p.reverse;
        game.flipped = p.reverse;
        await engine.stop(false);
        if (this.mode !== "auto") {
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
      const mv = coordMove({ x: m.x1, y: m.y1 }, { x: m.x2, y: m.y2 });
      // 观战推演中：实战着法只累积到实战线，不动棋盘、不打断推演与正在跑的分析
      if (this.running && this.mode !== "auto" && this.deviated) {
        await this.recordRealMove(mv);
        return;
      }
      const applied = await game.applyLinkedMove(
        { x: m.x1, y: m.y1 },
        { x: m.x2, y: m.y2 }
      );
      if (applied && this.mode !== "auto") {
        this.liveMoves = [...this.liveMoves, mv];
        this.liveFen = game.fen;
      }
      if (this.running && this.mode !== "auto" && !engine.analyzing && !game.gameOver) {
        await engine.start(game.fen, game.history, {
          ply: game.history.length,
          redToMove: game.redGo
        });
      }
      await this.pushState();
    },
    /** 本地成功落子后的判定：观战模式下非连线来源即视为推演 */
    observeLocalMove() {
      if (!this.running || this.mode === "auto" || this.applying) return;
      if (useGameStore().lastMoveSource === "link") return;
      this.enterDeviation();
    },
    /** 进入推演：实战基准与实战线保持不动，此后不再把本地局面写给后端 */
    enterDeviation() {
      if (this.deviated) return;
      const game = useGameStore();
      this.deviated = true;
      this.pendingRealMoves = 0;
      if (!game.gameOver) {
        game.message = "推演中（实战局面在后台跟进）";
      }
    },
    /** 推演期间实战走了一步：只记进实战线，失败则标记失步 */
    async recordRealMove(mv: string) {
      this.pendingRealMoves++;
      try {
        const result = await ipc.playMove(this.liveFen, mv);
        this.liveFen = result.fen;
        this.liveMoves = [...this.liveMoves, mv];
      } catch {
        // 平台悔棋/识别抖动导致这手在实战线里走不通：退出推演时以最新识别为准
        this.liveDesync = true;
      }
    },
    /** 退出推演：棋盘落回最新实战局面，恢复观战常态并重开分析，连线不断 */
    async exitDeviation() {
      if (!this.deviated) return;
      const game = useGameStore();
      const engine = useEngineStore();
      this.deviated = false;
      this.pendingRealMoves = 0;
      const moves = [...this.liveMoves];
      // 实战线的评分：推演着法只往后追加 null，前缀仍是实战各步的分，按长度裁掉推演部分
      const scores = [...game.scores].slice(0, moves.length + 1);
      const base = this.liveStartFen || game.startFen;
      const lastFen = this.liveFen;
      // 切换期间压住 pushState / 自动停止判定，避免半途状态被当成实战局面
      this.applying = true;
      try {
        // 回实战即退出引擎执子，恢复「只看不走」的观战常态
        game.engineRed = false;
        game.engineBlack = false;
        game.oneShotSide = null;
        await engine.stop(false);
        if (this.liveDesync) {
          this.liveDesync = false;
          await game.load(lastFen || base);
        } else {
          const ok = await game.restoreLive(base, moves, scores);
          if (!ok) await game.load(lastFen || base);
        }
        this.liveFen = game.fen;
        // 以实际落地的局面为新的实战基准：残缺的着法序列不会带到下一次推演
        this.liveStartFen = game.startFen;
        this.liveMoves = [...game.history];
        if (this.running && this.mode !== "auto" && !game.gameOver) {
          await engine.start(game.fen, game.history, {
            ply: game.history.length,
            redToMove: game.redGo
          });
        }
      } finally {
        this.applying = false;
      }
      await this.pushState();
    },
    /** 清空推演态（停止连线、重新识别、新局时用，不动棋盘） */
    resetDeviation() {
      this.deviated = false;
      this.pendingRealMoves = 0;
      this.liveDesync = false;
    },
    async applyMode() {
      if (!this.running) return;
      // 推演中切到「自动走子」前先回到实战局面：否则会拿推演盘面去点目标窗口
      if (this.deviated && this.mode === "auto") await this.exitDeviation();
      if (!this.running) return;
      const game = useGameStore();
      const engine = useEngineStore();
      this.applying = true;
      try {
        await engine.stop(false);
        if (this.mode !== "auto") {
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
      if (game.gameOver) return;
      // 观战分析不再因为「引擎空闲 / 分析被内部停掉」自动断线：
      // 推演时会反复停起引擎，断线只由手动停止、窗口丢失、识别失败或新局/编辑触发。
      if (this.mode !== "auto") return;
      // 自动走子：引擎方被关掉就停连线，避免没人点目标窗口。
      if (this.reverse ? !game.engineBlack : !game.engineRed) {
        void this.stop();
      }
    },
    async pushState() {
      if (!this.running) return;
      // 推演中本地 FEN 属于本地分支，不能当成实战盘面写回后端
      if (this.deviated) return;
      const game = useGameStore();
      const engine = useEngineStore();
      if (!game.fen) return;
      // 观战模式没有人点目标窗口：robotBlack 恒为 false，盘面对比只按「对方走棋」判读。
      // 自动走子模式用引擎方；绝杀着一落子 game.play() 会把引擎方清空（停掉自动对弈），
      // 这时若把 robotBlack 传成 false，引擎这手绝杀会被后端当成“对方已走棋”（flag 1），
      // 永远点不到目标平台，所以对局结束后改用连线初始化时的 reverse 还原本局引擎方。
      const robotBlack =
        this.mode !== "auto"
          ? false
          : game.gameOver
            ? this.reverse
            : game.engineBlack;
      try {
        await linkIpc.update(
          game.fen,
          engine.awaitingMove,
          this.mode !== "auto",
          robotBlack
        );
      } catch {
        // 局面暂不可解析时忽略，下一次变更会重试
      }
    }
  }
});
