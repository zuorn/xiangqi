import { defineStore } from "pinia";
import { watch } from "vue";
import { inTauri, ipc } from "../services/ipc";
import type { MoveClass } from "../services/review";
import { manualIpc } from "../services/manual";
import {
  linkIpc,
  type LinkConfig,
  type LinkInit,
  type LinkMove,
  type LinkStatus
} from "../services/link";
import { useEngineStore } from "./engine";
import {
  setLocalMoveHook,
  useGameStore,
  type LocalMoveInfo
} from "./game";
import { useLiveReviewStore } from "./liveReview";
import { useSettingsStore } from "./settings";
import type { GlyphTone } from "./review";

/**
 * 连线模式：
 * - watch  观战分析：只跟进目标窗口的棋，本地不动手
 * - auto   自动走子：引擎执一方，自动点到目标窗口
 * - assist 辅助走子：人走棋，先看评分，好着照自动走子那样点出去，坏着拦下来问一句
 */
export type LinkMode = "auto" | "watch" | "assist";
export type LinkStatusName = "idle" | "picking" | "scanning" | "linked" | "error";

/** 辅助走子的阶段：只有 idle 时棋盘才接受落子 */
export type AssistPhase = "idle" | "rating" | "prompting" | "syncing";

/** 一手等着判定（是否同步到实战）的着法 */
export interface AssistPending {
  ply: number;
  mv: string;
  /** 走这手的是否红方：决定点出去时后端该把谁当「我方」 */
  red: boolean;
  /** 这一手走完的局面：批准时对一下，盘面换了就不发了 */
  fenAfter: string;
  cls: MoveClass | null;
  text: string;
  tone: GlyphTone;
  /** 相对走前的胜率损失（百分点） */
  loss: number | null;
  /** 走前局面的引擎首选，弹窗里提示本来该走哪一手 */
  bestMv: string | null;
  /** 这一手的中文记谱 */
  cn: string;
  /** 引擎首选的中文记谱 */
  suggestCn: string;
}

/** 等评分最多等多久：等不到就按「没有评分」处理，宁可问一句也不默认放行。
 *  分析开着时走实时定档，0.3–0.6 秒就出分；分析关着（辅助走子的默认状态）
 *  要另起会话补搜，1–2 秒正常，撞上并发闸门再退让 400ms，所以留到 4 秒 */
const ASSIST_RATE_TIMEOUT_MS = 4000;
/** 放行之后等实战画面确认落地的最长时间 */
const ASSIST_SYNC_TIMEOUT_MS = 4000;

const SETTINGS_KEY = "ui.linkSettings";
const MODE_KEY = "ui.linkMode";

export const DEFAULT_LINK_SETTINGS: LinkConfig = {
  scanTime: 200,
  clickDelay: 100,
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
    liveDesync: false,
    /* ---------------- 辅助走子 ---------------- */
    /** 判定阶段；idle 以外都锁着盘，不接受新的落子 */
    assistPhase: "idle" as AssistPhase,
    /** 等着判定的那一手；同步完成后清空 */
    assistPending: null as AssistPending | null,
    /** 已经批准：允许把这一手的局面写进后端、点出去 */
    assistApproved: false,
    /** 拦住 pushState 的局面：判定没通过之前，走后局面不能发给后端 */
    assistHoldFen: "",
    /** 判定序号：悔棋、重连、切模式时自增，用来作废飞行中的异步结果 */
    assistToken: 0,
    /** 同步确认的兜底计时器 */
    assistTimer: 0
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
    },
    /** 辅助走子是否正在等判定或等确认（棋盘锁着） */
    assistBusy(state): boolean {
      return state.assistPhase !== "idle";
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
      await linkIpc.onSynced((m) => this.handleSynced(m));
      // 落子即挂闸门：pushState 的 watcher 建得比落子通知早，
      // 晚一步去挂就变成「先发出去、再弹窗」了
      setLocalMoveHook((info) => this.armAssistMove(info));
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
            if (this.running && this.mode === "watch") this.enterDeviation();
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
      // 换模式时把没判定完的那一手收掉，避免锁着盘换到别的模式
      this.cancelAssist();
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
      this.cancelAssist();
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
        this.cancelAssist();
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
          // 辅助走子默认不开分析：人自己走棋，评分走补搜；想看引擎意见再手动点「分析」
          if (this.mode === "watch") {
            await engine.start(game.fen, game.history, {
              ply: game.history.length,
              redToMove: game.redGo
            });
          }
        } else {
          game.engineRed = !p.reverse;
          game.engineBlack = p.reverse;
          await game.load(p.fen);
        }
      } finally {
        this.applying = false;
      }
      await this.pushState();
      this.queuePrewarm();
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
      // 只有观战需要「分析一直跟着盘面」。辅助走子默认不开分析，也不替用户重开；
      // 用户手动点开了分析的话，落子那边的 onPositionChanged 会自己接着算。
      if (this.running && this.mode === "watch" && !engine.analyzing && !game.gameOver) {
        await engine.start(game.fen, game.history, {
          ply: game.history.length,
          redToMove: game.redGo
        });
      }
      await this.pushState();
      // 对方着法落地 = 轮到用户走：趁思考时间预搜走前基准
      this.queuePrewarm();
    },
    /** 本地成功落子后的判定：观战模式进推演（辅助走子在 setLocalMoveHook 里同步处理） */
    observeLocalMove() {
      if (!this.running || this.mode !== "watch" || this.applying) return;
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
        if (this.running && this.mode === "watch" && !game.gameOver) {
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
      // 推演中切到「自动走子」前先回到实战局面：否则会拿推演盘面去点目标窗口；
      // 辅助走子也不认推演盘面，同样先回实战线。
      if (this.deviated && this.mode !== "watch") await this.exitDeviation();
      if (!this.running) return;
      const game = useGameStore();
      const engine = useEngineStore();
      this.applying = true;
      try {
        await engine.stop(false);
        if (this.mode !== "auto") {
          game.engineRed = false;
          game.engineBlack = false;
          if (this.mode === "watch") {
            await engine.start(game.fen, game.history, {
              ply: game.history.length,
              redToMove: game.redGo
            });
          } else if (!game.gameOver) {
            // 进辅助走子就把分析留给用户自己决定：默认停着，只做评分
            game.message = "辅助走子：分析已关，想看引擎意见点顶部「分析」";
          }
        } else {
          game.engineRed = !this.reverse;
          game.engineBlack = this.reverse;
          game.maybeTriggerEngineMove();
        }
      } finally {
        this.applying = false;
      }
      await this.pushState();
      this.queuePrewarm();
    },
    checkAutoStop() {
      if (!this.running || this.applying) return;
      const game = useGameStore();
      if (game.gameOver) return;
      // 观战分析不再因为「引擎空闲 / 分析被内部停掉」自动断线：
      // 推演时会反复停起引擎，断线只由手动停止、窗口丢失、识别失败或新局/编辑触发。
      if (this.mode === "assist") {
        // 辅助走子由人决定走哪一手，引擎只负责评分：执子开着会绕过评分闸门
        if (game.engineRed || game.engineBlack) {
          game.engineRed = false;
          game.engineBlack = false;
          if (!game.gameOver) game.message = "辅助走子：引擎只评分，不执子";
        }
        return;
      }
      if (this.mode !== "auto") return;
      // 自动走子：引擎方被关掉就停连线，避免没人点目标窗口。
      if (this.reverse ? !game.engineBlack : !game.engineRed) {
        void this.stop();
      }
    },
    async pushState(force = false) {
      if (!this.running) return;
      // 推演中本地 FEN 属于本地分支，不能当成实战盘面写回后端
      if (this.deviated) return;
      const game = useGameStore();
      const engine = useEngineStore();
      if (!game.fen) return;
      // 回看 / 推演时的局面不是实战盘面，别写回去
      if (this.mode === "assist" && (game.replayMode || game.trialMode)) return;
      // 辅助走子的闸门：这一手的评分还没点头，走后局面不能发给后端，
      // 否则后端立刻判 flag 2 把它点出去，就没有「先判后发」了。
      if (
        !force &&
        this.mode === "assist" &&
        this.assistHoldFen &&
        this.assistHoldFen === game.fen &&
        !this.assistApproved
      ) {
        return;
      }
      // 观战模式没有人点目标窗口：robotBlack 恒为 false，盘面对比只按「对方走棋」判读。
      // 自动走子模式用引擎方；绝杀着一落子 game.play() 会把引擎方清空（停掉自动对弈），
      // 这时若把 robotBlack 传成 false，引擎这手绝杀会被后端当成“对方已走棋”（flag 1），
      // 永远点不到目标平台，所以对局结束后改用连线初始化时的 reverse 还原本局引擎方。
      // 辅助走子按「这一手是谁走的」传：后端据此把这一手当成本方该点出去的着法。
      const robotBlack =
        this.mode === "auto"
          ? game.gameOver
            ? this.reverse
            : game.engineBlack
          : this.mode === "assist"
            ? this.assistPending
              ? !this.assistPending.red
              : this.reverse
            : false;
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
    },
    /* ---------------- 辅助走子 ---------------- */

    /**
     * 轮到用户走时预搜当前局面：落子后只需补搜走后一个局面，评分快一倍。
     * 延到宏任务再查状态：让 startFen 变化触发的 liveReview.reset 先跑完，
     * 预搜结果才不会被重置作废。
     */
    queuePrewarm() {
      if (this.mode !== "assist" || this.status !== "linked") return;
      window.setTimeout(() => {
        const game = useGameStore();
        if (this.mode !== "assist" || this.status !== "linked") return;
        if (this.assistBusy || game.gameOver || game.replayMode || game.trialMode) return;
        useLiveReviewStore().prewarm(game.fen);
      }, 0);
    },

    /**
     * 落子成功的第一时间挂闸门（由 game.play 同步调用）。
     * 必须早于 pushState 的 watcher：先进 hold 状态，走后局面才不会被提前写进后端。
     */
    armAssistMove(info: LocalMoveInfo) {
      const game = useGameStore();
      if (this.mode !== "assist" || !this.running || this.applying) return;
      // 平台同步回来的着法不归闸门管
      if (info.source === "link") return;
      if (this.assistPending || game.assistLocked) return;
      this.assistPending = {
        ply: info.ply,
        mv: info.mv,
        red: info.red,
        fenAfter: info.fen,
        cls: null,
        text: "",
        tone: "good",
        loss: null,
        bestMv: null,
        cn: "",
        suggestCn: ""
      };
      this.assistApproved = false;
      this.assistHoldFen = info.fen;
      this.assistPhase = "rating";
      game.assistLocked = true;
      if (!game.gameOver) game.message = "评分中…";
      const token = ++this.assistToken;
      void this.judgeAssist(token, info.ply);
    },
    /** 等这一手的评分，按档位决定放行还是问人 */
    async judgeAssist(token: number, ply: number) {
      const live = useLiveReviewStore();
      // 杀棋那一手 liveReview 会直接给 ★，通道一致，这里不用特判
      const rec = await live.waitRate(ply, ASSIST_RATE_TIMEOUT_MS);
      if (token !== this.assistToken) return;
      const pending = this.assistPending;
      const game = useGameStore();
      if (!pending) return;
      if (rec) {
        pending.cls = rec.cls;
        pending.text = rec.text;
        pending.tone = rec.tone;
        pending.loss = rec.loss;
        pending.bestMv = rec.bestMv;
      }
      if (this.assistDecision(pending.cls) === "sync") {
        void this.approveAssist();
        return;
      }
      // 只有要弹窗才去算中文记谱，好着放行这条路上不多花一次 IPC
      void this.fillAssistNotation(pending);
      this.assistPhase = "prompting";
      if (!game.gameOver) game.message = "这手评分不好，先别同步";
    },
    /** 好着放行、坏着弹窗的口径：软着由设置页的开关决定 */
    assistDecision(cls: MoveClass | null): "sync" | "prompt" {
      if (!cls) return "prompt";
      if (cls === "best" || cls === "excellent" || cls === "good") return "sync";
      if (cls === "inaccuracy") {
        return useSettingsStore().assist.allowInaccuracy ? "sync" : "prompt";
      }
      return "prompt";
    },
    /** 弹窗里的中文记谱：这一手 + 引擎首选，算不出来就只显示坐标 */
    async fillAssistNotation(pending: AssistPending) {
      const game = useGameStore();
      try {
        const moves = game.history.slice(0, pending.ply + 1);
        const cn = await manualIpc.annotate(game.startFen, moves);
        if (this.assistPending === pending) pending.cn = cn[cn.length - 1] ?? "";
        if (pending.bestMv) {
          const alt = await manualIpc.annotate(game.startFen, [
            ...moves.slice(0, -1),
            pending.bestMv
          ]);
          if (this.assistPending === pending) {
            pending.suggestCn = alt[alt.length - 1] ?? "";
          }
        }
      } catch {
        // 记谱只是弹窗里的提示，失败不影响判定
      }
    },
    /** 确认同步：把这一手写进后端，后端据盘面对比点出去 */
    async approveAssist() {
      const pending = this.assistPending;
      if (!pending) return;
      const game = useGameStore();
      // 判定期间用户跳去看历史了、或者换了局面：这一手不再发出去，收摊
      if (game.replayMode || game.trialMode || this.deviated) {
        this.cancelAssist();
        return;
      }
      if (pending.fenAfter !== game.fen) {
        this.cancelAssist();
        return;
      }
      this.assistApproved = true;
      this.assistPhase = "syncing";
      if (!game.gameOver) game.message = "已放行，正在同步实战…";
      this.clearAssistTimer();
      this.assistTimer = window.setTimeout(() => {
        this.assistTimer = 0;
        if (this.assistPhase !== "syncing") return;
        this.finishAssist("没等到实战落子，请看一眼目标窗口");
      }, ASSIST_SYNC_TIMEOUT_MS);
      await this.pushState(true);
    },
    /** 悔棋：这一手从没写出去过，本地撤掉重走 */
    async abortAssist() {
      const game = useGameStore();
      if (!this.assistPending) return;
      this.assistToken++;
      this.clearAssistTimer();
      this.assistPhase = "idle";
      this.assistPending = null;
      this.assistApproved = false;
      this.assistHoldFen = "";
      const ok = await game.undoAssistMove();
      game.assistLocked = false;
      if (!ok) game.message = "悔棋失败";
      // 撤回到走前局面：重新预搜，用户重走时照样快
      if (ok) this.queuePrewarm();
    },
    /** 后端回报：点出去的那一手已经在画面上落地 */
    handleSynced(m: LinkMove) {
      const pending = this.assistPending;
      if (!pending) return;
      const mv = coordMove({ x: m.x1, y: m.y1 }, { x: m.x2, y: m.y2 });
      if (mv !== pending.mv) return;
      this.finishAssist("已同步实战");
    },
    /** 收尾：解锁，清掉待判定的这一手 */
    finishAssist(message?: string) {
      const game = useGameStore();
      this.clearAssistTimer();
      this.assistToken++;
      this.assistPhase = "idle";
      this.assistPending = null;
      this.assistApproved = false;
      this.assistHoldFen = "";
      game.assistLocked = false;
      if (message && !game.gameOver) game.message = message;
    },
    /** 断线 / 换模式 / 重新识别：没判定完的这一手直接作废，但不撤棋 */
    cancelAssist() {
      const game = useGameStore();
      this.clearAssistTimer();
      this.assistToken++;
      this.assistPhase = "idle";
      this.assistPending = null;
      this.assistApproved = false;
      this.assistHoldFen = "";
      game.assistLocked = false;
    },
    clearAssistTimer() {
      if (this.assistTimer) window.clearTimeout(this.assistTimer);
      this.assistTimer = 0;
    }
  }
});
