import { defineStore } from "pinia";
import { inTauri, ipc } from "../services/ipc";
import type { MoveHint } from "../services/ipc";
import { manualIpc } from "../services/manual";
import { playSound } from "../services/sound";
import { speakMove, stopSpeech } from "../services/speech";
import { waitBoardIdle } from "../services/boardAnimation";
import { MATE_SCORE } from "../utils/score";
import { useSettingsStore } from "./settings";
import {
  parseEngineMove,
  setEngineMoveHandler,
  setEngineScoreHandler,
  useEngineStore
} from "./engine";
import { useLiveReviewStore } from "./liveReview";
import { useReviewStore } from "./review";

export interface CellPoint {
  x: number;
  y: number;
}

export interface StepPair {
  from: CellPoint;
  to: CellPoint;
}

export interface ThreatMap {
  [key: string]: boolean;
}

export type Side = "red" | "black";

/** 落子来源：手动 / 引擎自动 / 连线同步。观战模式据此判断是否进入推演。 */
export type MoveSource = "user" | "engine" | "link";

export interface SessionSnapshot {
  fen: string;
  rows: string[];
  redGo: boolean;
  history: string[];
  scores: (number | null)[];
  selected: CellPoint | null;
  lastStep: StepPair | null;
  message: string;
  gameOver: boolean;
  startFen: string;
  savedPath: string | null;
  savedMoves: number;
  engineRed: boolean;
  engineBlack: boolean;
  /** 最后一步由引擎走出（换着要收回的就是它）；空表示最后一步不是引擎走的 */
  lastEngineMove: string | null;
}

function moveString(from: CellPoint, to: CellPoint): string {
  const col = (x: number) => String.fromCharCode("a".charCodeAt(0) + x);
  return `${col(from.x)}${9 - from.y}${col(to.x)}${9 - to.y}`;
}

/** 一手落子成功后的同步通知。辅助走子靠它「落子即挂闸门」——
 *  必须早于 pushState 的 watcher，否则走后局面已经先发给后端了。 */
export interface LocalMoveInfo {
  ply: number;
  mv: string;
  red: boolean;
  fen: string;
  source: MoveSource;
}

let localMoveHook: ((info: LocalMoveInfo) => void) | null = null;

export function setLocalMoveHook(fn: ((info: LocalMoveInfo) => void) | null) {
  localMoveHook = fn;
}

function isRedChar(ch: string): boolean {
  return ch >= "A" && ch <= "Z";
}

// 连线失步时以对侧行棋方重演一步，等价于 Java 版 switchPlayer 的重载棋盘。
function toggleFenSide(fen: string): string | null {
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 2) return null;
  const side = parts[1] === "w" ? "b" : "w";
  return `${parts[0]} ${side} - - 0 1`;
}

export interface SwapSnapshot {
  fen: string;
  rows: string[];
  redGo: boolean;
  history: string[];
  scores: (number | null)[];
  lastStep: StepPair | null;
  message: string;
  gameOver: boolean;
  lastEngineMove: string | null;
}

export const useGameStore = defineStore("game", {
  state: () => ({
    fen: "",
    rows: [] as string[],
    history: [] as string[],
    scores: [] as (number | null)[],
    redGo: true,
    selected: null as CellPoint | null,
    lastStep: null as StepPair | null,
    message: "",
    gameOver: false,
    ready: false,
    engineRed: false,
    engineBlack: false,
    lastEngineMove: null as string | null,
    /** 三次重复自动换着时，引擎最初给出的那一手：换不到别的着法就退回走它 */
    repeatFallback: null as string | null,
    oneShotSide: null as Side | null,
    flipped: false,
    replayMode: false,
    /** 推演态：回看历史着法但仍可走子/引擎执子（replayMode 同时为 true，表示不在实战线） */
    trialMode: false,
    startFen: "",
    savedPath: null as string | null,
    savedMoves: 0,
    historyVersion: 0,
    /** 成功落子的次数（仅 play 成功时自增，用于观战模式判定本地推演） */
    playSeq: 0,
    /** 最近一次成功落子的来源 */
    lastMoveSource: "user" as MoveSource,
    /** 辅助走子判定中 / 弹窗未决：锁盘，不接受新的落子 */
    assistLocked: false,
    error: "",
    /** 受威胁棋子坐标表（"x,y" → true），由威胁提示开关触发后台刷新 */
    threatMap: {} as ThreatMap,
    /** 选中棋子的落点提示（合法落点 + 危险等级），由落点提示开关触发 */
    hints: [] as MoveHint[],
    /** 这些提示对应的缓存键：`fen|起点`，避免重复点同一颗子时反复请求 */
    hintKey: ""
  }),
  getters: {
    turn(state): Side {
      return state.redGo ? "red" : "black";
    },
    autoPlaying(state): boolean {
      return state.engineRed || state.engineBlack;
    },
    enginePlays(state) {
      return (side: Side) => (side === "red" ? state.engineRed : state.engineBlack);
    },
    dirty(state): boolean {
      return state.history.length !== state.savedMoves;
    },
    /** 只读回放：打开棋谱、自动走子连线下的回看。推演态不算只读 */
    readOnly(state): boolean {
      return state.replayMode && !state.trialMode;
    }
  },
  actions: {
    async load(fen?: string) {
      if (!inTauri()) {
        this.error = "请在 Tauri 桌面环境中运行（npm run tauri dev）";
        return;
      }
      // 换棋盘了，旧的复盘结果跟新局面对不上，面板直接收掉
      useReviewStore().dismiss();
      try {
        const state = await ipc.newGame(fen);
        this.fen = state.fen;
        this.rows = state.rows;
        this.history = [];
        this.scores = [null];
        this.redGo = state.redGo;
        this.selected = null;
        this.lastStep = null;
        this.gameOver = false;
        this.replayMode = false;
        this.trialMode = false;
        // 换了一盘棋，辅助走子那一手的判定就不作数了，别把盘锁着
        this.assistLocked = false;
        this.startFen = state.fen;
        this.oneShotSide = null;
        this.lastEngineMove = null;
        this.repeatFallback = null;
        this.savedPath = null;
        this.savedMoves = 0;
        this.historyVersion++;
        this.error = "";
        this.ready = true;
        this.message = state.redGo ? "红方走棋" : "黑方走棋";
        setEngineMoveHandler((mv) => void this.onEngineBestMove(mv));
        setEngineScoreHandler((ply, score) => this.setScore(ply, score));
        const engine = useEngineStore();
        engine.clearLines();
        engine.clearEvaluation();
        engine.clearBans();
        engine.searchFen = "";
        this.stopNarration();
        if (this.autoPlaying) {
          this.maybeTriggerEngineMove();
        } else if (engine.analyzing) {
          void engine.start(this.fen, this.history, {
            ply: 0,
            redToMove: this.redGo
          });
        }
      } catch (e) {
        this.error = `加载局面失败：${String(e)}`;
      }
    },
    async restart() {
      await this.load();
    },
    /**
     * 载入一段着法序列并停在末尾局面。
     * @param trial 推演态：仍可走子、可开引擎执子（回看当前对局的历史着法用）；
     *              默认 false 为只读回放（打开棋谱 / 自动走子连线时的浏览）。
     */
    async loadReplay(fen: string, moves: string[], trial = false) {
      this.error = "";
      try {
        const state = await manualIpc.position(fen, moves);
        const engine = useEngineStore();
        const wasAnalyzing = engine.analyzing;
        await engine.stop(false);
        // 只读回放没有对弈能力，执子开关留着也没用；推演要保留，才能在历史局面上继续出着
        if (!trial) {
          this.engineRed = false;
          this.engineBlack = false;
        }
        this.oneShotSide = null;
        this.lastEngineMove = null;
        this.repeatFallback = null;
        this.replayMode = true;
        this.trialMode = trial;
        this.stopNarration();
        this.fen = state.fen;
        this.rows = state.rows;
        this.redGo = state.redGo;
        this.history = [...moves];
        this.scores = new Array(moves.length + 1).fill(null);
        this.historyVersion++;
        this.selected = null;
        const parsed = moves.length
          ? parseEngineMove(moves[moves.length - 1])
          : null;
        this.lastStep = parsed;
        this.gameOver = false;
        this.error = "";
        this.message = state.redGo ? "红方走棋" : "黑方走棋";
        if (trial) {
          // 推演：轮到引擎执的那一方就直接出着，否则按进入前的分析状态继续算
          if (this.autoPlaying) {
            if (this.enginePlays(this.turn)) this.maybeTriggerEngineMove();
            else this.backgroundThink();
          } else if (wasAnalyzing) {
            void engine.start(this.fen, this.history, {
              ply: this.history.length,
              redToMove: this.redGo
            });
          } else {
            engine.clearLines();
          }
        } else if (wasAnalyzing) {
          void engine.start(this.fen, this.history, {
            ply: this.history.length,
            redToMove: this.redGo
          });
        } else {
          engine.clearLines();
        }
        engine.clearBans();
      } catch (e) {
        this.error = `回放失败：${String(e)}`;
      }
    },
    exitReplay() {
      if (!this.replayMode) return;
      this.replayMode = false;
      this.trialMode = false;
      if (!this.gameOver) {
        this.message = this.redGo ? "红方走棋" : "黑方走棋";
      }
    },
    /** 导入棋谱：以给定起始 FEN 与着法序列载入对局（覆盖当前局面）。 */
    async importGame(fen: string, moves: string[]) {
      this.error = "";
      await this.stopAutoPlay();
      this.stopNarration();
      const engine = useEngineStore();
      await engine.stop(false);
      this.engineRed = false;
      this.engineBlack = false;
      this.oneShotSide = null;
      this.replayMode = false;
      this.savedPath = null;
      this.savedMoves = 0;
      await this.load(fen);
      if (this.error) return;
      if (moves.length > 0) {
        await this.loadReplay(fen, moves);
      }
    },
    snapshotSession(): SessionSnapshot {
      return {
        fen: this.fen,
        rows: [...this.rows],
        redGo: this.redGo,
        history: [...this.history],
        scores: [...this.scores],
        selected: this.selected ? { ...this.selected } : null,
        lastStep: this.lastStep
          ? { from: { ...this.lastStep.from }, to: { ...this.lastStep.to } }
          : null,
        message: this.message,
        gameOver: this.gameOver,
        startFen: this.startFen,
        savedPath: this.savedPath,
        savedMoves: this.savedMoves,
        engineRed: this.engineRed,
        engineBlack: this.engineBlack,
        lastEngineMove: this.lastEngineMove
      };
    },
    restoreSession(snap: SessionSnapshot) {
      this.fen = snap.fen;
      this.rows = snap.rows;
      this.redGo = snap.redGo;
      this.history = snap.history;
      this.scores = snap.scores;
      this.selected = snap.selected;
      this.lastStep = snap.lastStep;
      this.message = snap.message;
      this.gameOver = snap.gameOver;
      this.replayMode = false;
      this.trialMode = false;
      this.startFen = snap.startFen;
      this.savedPath = snap.savedPath;
      this.savedMoves = snap.savedMoves;
        this.engineRed = snap.engineRed;
        this.engineBlack = snap.engineBlack;
        this.lastEngineMove = snap.lastEngineMove ?? null;
        this.repeatFallback = null;
        this.oneShotSide = null;
        this.error = "";
        this.stopNarration();
      this.historyVersion++;
      const engine = useEngineStore();
      engine.clearLines();
      if (this.autoPlaying) {
        if (this.enginePlays(this.turn)) {
          this.maybeTriggerEngineMove();
        } else {
          void engine.stop(false);
        }
      } else if (engine.analyzing) {
        void engine.start(this.fen, this.history, {
          ply: this.history.length,
          redToMove: this.redGo
        });
      }
    },
    markSaved(path: string) {
      this.savedPath = path;
      this.savedMoves = this.history.length;
    },
    pieceAt(x: number, y: number): string {
      return this.rows[y]?.charAt(x) ?? " ";
    },
    clickCell(x: number, y: number) {
      // assistLocked：辅助走子正在等评分 / 等确认，先别接受下一步
      // （只看人点的落子，连线同步回来的着法不受影响）
      if (!this.ready || this.gameOver || this.readOnly || this.assistLocked) return;
      // 引擎方行棋、且引擎正在思考时锁定棋盘；引擎空闲（含卡死未响应）时允许人接管。
      const engine = useEngineStore();
      if (this.enginePlays(this.turn) && (engine.awaitingMove || engine.analyzing)) return;
      const ch = this.pieceAt(x, y);
      const sel = this.selected;
      if (sel) {
        if (sel.x === x && sel.y === y) {
          this.selected = null;
          return;
        }
        const selPiece = this.pieceAt(sel.x, sel.y);
        if (ch !== " " && isRedChar(ch) === isRedChar(selPiece)) {
          this.selected = { x, y };
          playSound("click");
          return;
        }
        void this.play(sel, { x, y });
      } else if (ch !== " " && isRedChar(ch) === this.redGo) {
        this.selected = { x, y };
        playSound("click");
      }
    },
    /**
     * 朗读刚走的这一手（着法朗读）。记谱文案由后端 annotate 给出；
     * 不播报走子方，只念记谱；绝杀追加「绝杀」。失败不打断对局。
     */
    async narrateMove(mv: string, isMate: boolean) {
      const settings = useSettingsStore();
      if (!settings.speech.enabled) return;
      if (this.readOnly) return;

      let cn = "";
      try {
        const names = await manualIpc.annotate(this.startFen, this.history);
        cn = names[names.length - 1] ?? "";
      } catch {
        cn = "";
      }
      // 后端没给出记谱（纯浏览器调试等场景）：退回坐标串，不强行拼口语。
      if (!cn) return;

      const pref = settings.speech;
      const pieces = [cn, isMate ? "绝杀" : ""].filter(Boolean);
      void speakMove(pieces.join("，"), {
        lang: pref.lang === "auto" ? "zh-CN" : pref.lang,
        voiceUri: pref.voiceUri,
        rate: pref.rate
      }).catch(() => undefined);
    },
    /** 停止当前朗读（切换局面 / 退出回放 / 关闭对局时调用）。 */
    stopNarration() {
      stopSpeech();
    },
    async play(
      from: CellPoint,
      to: CellPoint,
      source: MoveSource = "user"
    ): Promise<boolean> {
      if (this.readOnly) return false;
      // 辅助走子判定期间不接受新的落子（人点的、引擎出的都挡；连线同步回来的着法照旧放行）
      if (this.assistLocked && source !== "link") return false;
      // 任何一步落子都会让「上一步由引擎走出」的状态失效，引擎自己走棋后再单独标记。
      this.lastEngineMove = null;
      // 三次重复换着的退回着法也跟着一步落子作废，避免留到后面的局面里误用。
      this.repeatFallback = null;
      // 自己这一侧走子才评级：趁引擎还没换局面，先把「走前」的分数留住。
      // 连线/观战下 engine 来源可能也是我方（本程序执子或你点的出着），交给 isMine 判定。
      const live = useLiveReviewStore();
      // 走子方在 playMove 之前就是当前轮到的一方，别等到走完再从 redGo 反推
      const moverRed = this.redGo;
      const mine = live.isMine(source, moverRed);
      if (mine) live.capture(this.fen);
      try {
        const mv = moveString(from, to);
        const capture = this.pieceAt(to.x, to.y) !== " ";
        const result = await ipc.playMove(this.fen, mv);
        this.fen = result.fen;
        this.rows = result.rows;
        this.history.push(mv);
        this.scores.push(null);
        this.historyVersion++;
        this.redGo = result.redGo;
        this.lastStep = { from, to };
        this.selected = null;
        const engine = useEngineStore();
        if (result.mate) {
          this.gameOver = true;
          this.engineRed = false;
          this.engineBlack = false;
          this.message = this.redGo ? "黑方胜" : "红方胜";
          // 被将死的一方不再有引擎评分，这里给终局补上绝杀分，
          // 评估条才能画满、局势图才有终点。
          this.scores[this.scores.length - 1] = this.redGo ? -MATE_SCORE : MATE_SCORE;
          playSound("win");
          void engine.stop();
          void this.narrateMove(mv, true);
        } else {
          this.message = result.check ? "将军！" : this.redGo ? "红方走棋" : "黑方走棋";
          playSound(result.check ? "check" : capture ? "capture" : "move");
          void this.narrateMove(mv, false);
          if (this.autoPlaying) {
            if (this.enginePlays(this.turn)) {
              this.maybeTriggerEngineMove();
            } else {
              engine.clearLines();
              this.backgroundThink();
            }
          } else {
            engine.onPositionChanged(this.fen, this.history, {
              ply: this.history.length,
              redToMove: this.redGo
            });
          }
        }
        if (mine) {
          const ply = this.history.length - 1;
          if (result.mate) live.markBest(ply, mv, moverRed);
          else live.begin(ply, mv, this.fen, moverRed);
        }
        // 落子成功就同步通知：要在任何 watcher 之前把辅助走子的闸门挂上
        localMoveHook?.({
          ply: this.history.length - 1,
          mv,
          red: moverRed,
          fen: this.fen,
          source
        });
        // 只有真正落子成功才标记来源：观战模式靠它区分「实战同步」与「本地推演」
        this.lastMoveSource = source;
        this.playSeq++;
        return true;
      } catch (e) {
        if (mine) live.drop();
        if (String(e) === "self_check") {
          this.message = "不可送将";
          playSound("check");
        }
        return false;
      }
    },
    async applyLinkedMove(from: CellPoint, to: CellPoint): Promise<boolean> {
      if (!this.ready || this.gameOver) return false;
      const ch = this.pieceAt(from.x, from.y);
      if (ch === " " || isRedChar(ch) !== this.redGo) {
        return this.applyDesyncedMove(from, to);
      }
      return this.play(from, to, "link");
    },
    async applyDesyncedMove(from: CellPoint, to: CellPoint): Promise<boolean> {
      const toggled = toggleFenSide(this.fen);
      if (!toggled) return false;
      try {
        const result = await ipc.playMove(toggled, moveString(from, to));
        await useEngineStore().stop(false);
        this.engineRed = false;
        this.engineBlack = false;
        await this.load(result.fen);
        return true;
      } catch {
        return false;
      }
    },
    /**
     * 回到实战局面：按「起始局面 + 实战着法」重建棋局（观战推演退出时用）。
     * 重建失败（实战着法在本地走不通，例如平台悔棋/识别抖动）时退回 load(fen)。
     */
    async restoreLive(
      fen: string,
      moves: string[],
      scores?: (number | null)[]
    ): Promise<boolean> {
      try {
        const state = await manualIpc.position(fen, moves);
        this.fen = state.fen;
        this.rows = state.rows;
        this.redGo = state.redGo;
        this.history = [...moves];
        const base = scores ? scores.slice(0, moves.length + 1) : [];
        this.scores = [
          ...base,
          ...new Array<number | null>(
            Math.max(0, moves.length + 1 - base.length)
          ).fill(null)
        ];
        this.historyVersion++;
        this.selected = null;
        this.lastStep = moves.length
          ? parseEngineMove(moves[moves.length - 1])
          : null;
        this.gameOver = false;
        this.replayMode = false;
        this.trialMode = false;
        this.startFen = fen;
        this.oneShotSide = null;
        this.lastEngineMove = null;
        this.repeatFallback = null;
        this.error = "";
        this.message = state.redGo ? "红方走棋" : "黑方走棋";
        useEngineStore().clearLines();
        return true;
      } catch {
        // 交给调用方决定退回哪一局面（通常是实战线最新 FEN）
        return false;
      }
    },
    toggleFlip() {
      this.flipped = !this.flipped;
    },
    async toggleEngineSide(side: Side) {
      if (this.readOnly) {
        this.message = "回放中，退出回放后可对弈";
        return;
      }
      if (side === "red") {
        this.engineRed = !this.engineRed;
      } else {
        this.engineBlack = !this.engineBlack;
      }
      if (this.gameOver) return;
      const engine = useEngineStore();
      if (this.enginePlays(this.turn)) {
        if (!engine.awaitingMove) this.maybeTriggerEngineMove();
      } else {
        await engine.stop();
        this.message = this.redGo ? "红方走棋" : "黑方走棋";
      }
    },
    // 「出着」专用：直接启动引擎走一步，不改动执红/执黑的持久配置。
    async playOneMove() {
      if (!this.ready || this.gameOver || this.readOnly) return;
      const engine = useEngineStore();
      // 引擎正在思考时点击：立即取当前最佳着法（仍然只走一步）
      if (engine.awaitingMove) {
        await engine.moveNow();
        return;
      }
      const side = this.turn;
      this.oneShotSide = side;
      this.message = "引擎思考中…";
      void engine.move(this.fen, this.history, {
        ply: this.history.length,
        redToMove: this.redGo
      }).then(() => {
        // 启动失败时清理一次性标记，避免影响后续引擎着法
        if (!engine.awaitingMove && this.oneShotSide === side) {
          this.oneShotSide = null;
        }
      });
    },
    /**
     * 换着：「出着」让引擎先走一步，之后想改这一手就用换着。
     * - 引擎还在思考时：把眼下的首选着法排掉，重新算一步；
     * - 引擎刚走完一步时：收回这一步，换个着法重走。
     * 同一局面连续换着会把排掉的着法累加，直到没有别的选择为止。
     */
    async swapMove(): Promise<void> {
      if (!this.ready || this.readOnly || this.gameOver) return;
      const engine = useEngineStore();
      if (!engine.selected) {
        this.message = "请先添加引擎";
        return;
      }

      const last = this.lastEngineMove;
      const lastMatches =
        !!last &&
        this.history.length > 0 &&
        this.history[this.history.length - 1] === last;
      // 出着正在思考时（一次性走子），换着只换这一步的候选；
      // 其余情况只要引擎刚走完一步，就先把这步收回来再换。
      const pendingOneShot = this.oneShotSide === this.turn;

      if (lastMatches && !pendingOneShot) {
        const snap = this.captureState();
        await engine.stop(false);
        if (!(await this.undoLastPly())) {
          this.restoreState(snap);
          this.message = "换着失败：无法回退这一步";
          return;
        }
        engine.addBan(this.fen, last);
        this.oneShotSide = this.turn;
        this.message = "换着：另选一步…";
        const started = await engine.move(
          this.fen,
          this.history,
          { ply: this.history.length, redToMove: this.redGo },
          engine.bansFor(this.fen)
        );
        if (!started) {
          // 没有可换的着法：整步棋退回去，棋盘保持原样
          this.restoreState(snap);
          this.oneShotSide = null;
          engine.clearBans();
          this.message = engine.error || "这个局面没有其他可换的着法";
        }
        return;
      }

      if (engine.awaitingMove) {
        const cand = engine.currentCandidate;
        if (!cand) {
          this.message = "引擎还没算出候选着法，稍后再点换着";
          return;
        }
        engine.addBan(this.fen, cand);
        this.message = "换着：另选一步…";
        const started = await engine.move(
          this.fen,
          this.history,
          { ply: this.history.length, redToMove: this.redGo },
          engine.bansFor(this.fen)
        );
        if (!started) {
          engine.clearBans();
          this.message = engine.error || "这个局面没有其他可换的着法";
        }
        return;
      }

      this.message = "当前没有可更换的引擎着法";
    },
    /** 回退最后一着（只改局面，不启动引擎），换着收回引擎刚走的一步时用 */
    async undoLastPly(): Promise<boolean> {
      if (!this.history.length) return false;
      const moves = this.history.slice(0, -1);
      try {
        const state = await manualIpc.position(this.startFen, moves);
        this.history = moves;
        this.scores = this.scores.slice(0, moves.length + 1);
        this.fen = state.fen;
        this.rows = state.rows;
        this.redGo = state.redGo;
        this.selected = null;
        this.lastStep = moves.length
          ? parseEngineMove(moves[moves.length - 1])
          : null;
        this.gameOver = false;
        this.lastEngineMove = null;
        this.repeatFallback = null;
        this.stopNarration();
        this.historyVersion++;
        this.message = state.redGo ? "红方走棋" : "黑方走棋";
        return true;
      } catch {
        return false;
      }
    },
    /**
     * 辅助走子的悔棋：撤掉刚走的那一手，回到走前局面并重新开算。
     * 这一手判定没通过时从来没有写到实战侧，所以只是本地回退，不涉及外部补偿。
     */
    async undoAssistMove(): Promise<boolean> {
      if (!this.history.length) return false;
      const ok = await this.undoLastPly();
      if (!ok) return false;
      const engine = useEngineStore();
      engine.clearLines();
      engine.onPositionChanged(this.fen, this.history, {
        ply: this.history.length,
        redToMove: this.redGo
      });
      this.message = this.redGo ? "悔棋：红方走棋" : "悔棋：黑方走棋";
      return true;
    },
    /** 换着失败要退回原样时，先留一份棋盘快照 */
    captureState(): SwapSnapshot {
      return {
        fen: this.fen,
        rows: [...this.rows],
        redGo: this.redGo,
        history: [...this.history],
        scores: [...this.scores],
        lastStep: this.lastStep
          ? { from: { ...this.lastStep.from }, to: { ...this.lastStep.to } }
          : null,
        message: this.message,
        gameOver: this.gameOver,
        lastEngineMove: this.lastEngineMove
      };
    },
    restoreState(snap: SwapSnapshot) {
      this.fen = snap.fen;
      this.rows = snap.rows;
      this.redGo = snap.redGo;
      this.history = snap.history;
      this.scores = snap.scores;
      this.lastStep = snap.lastStep;
      this.message = snap.message;
      this.gameOver = snap.gameOver;
      this.selected = null;
      this.lastEngineMove = snap.lastEngineMove;
      this.stopNarration();
      this.historyVersion++;
      useEngineStore().clearLines();
    },
    /**
     * 三次重复判定：走完 mv 之后，「棋盘布局 + 行棋方」这一局面是否会在本局第三次出现。
     * 只按当前起始局面与本局着法统计，不吃回放/导入里可能缺漏的历史。
     */
    async repeatsThird(mv: string): Promise<boolean> {
      if (!mv || !this.startFen) return false;
      try {
        const count = await manualIpc.repetition(this.startFen, [
          ...this.history,
          mv
        ]);
        return count >= 3;
      } catch {
        // 局面统计失败（着法非法等）时不拦截引擎正常出着
        return false;
      }
    },
    async stopAutoPlay() {
      if (!this.autoPlaying) return;
      this.oneShotSide = null;
      this.engineRed = false;
      this.engineBlack = false;
      await useEngineStore().stop();
      if (!this.gameOver) {
        this.message = this.redGo ? "红方走棋" : "黑方走棋";
      }
    },
    maybeTriggerEngineMove() {
      if (!this.ready || this.gameOver || !this.autoPlaying) return;
      if (!this.enginePlays(this.turn)) return;
      const engine = useEngineStore();
      // 已经在为「要走的这一步」等待着法，不重复下发搜索。
      // 这里只挡「当前局面」的 pending 搜索：
      // 1) 轮到出着时引擎可能正跑着后台分析（backgroundThink 开的是无限搜索，
      //    永远不会回 bestmove），连 analyzing 一起挡的话，连线自动走子会在
      //    引擎走完第一步后卡死；
      // 2) 手上那条 awaitingMove 若属于更早的局面（着法被 suppress 或超时丢掉后
      //    状态残留），也不该继续挡着。
      // 这两种情况都直接下发 move()，由后端顶掉旧搜索并 suppress 它的 bestmove。
      if (engine.awaitingMove && engine.searchFen === this.fen) return;
      this.message = "引擎思考中…";
      void engine.move(this.fen, this.history, {
        ply: this.history.length,
        redToMove: this.redGo
      });
    },
    /**
     * 后台思考：轮到人走时引擎先在后台算这一手（不是替人走子），
     * 评估条与提示箭头会跟着实时更新；人一走子就被新的搜索顶掉。
     */
    backgroundThink() {
      if (!this.ready || this.gameOver || this.readOnly) return;
      const engine = useEngineStore();
      if (!engine.background || !engine.selected) return;
      void engine.start(this.fen, this.history, {
        ply: this.history.length,
        redToMove: this.redGo
      });
    },
    setScore(ply: number, score: number) {
      if (ply >= 0 && ply < this.scores.length) {
        this.scores[ply] = score;
      }
    },
    /** 后台刷新受威胁棋子表：拉取当前局面下被敌方攻击到的己方棋子。 */
    async refreshThreats() {
      if (!inTauri() || !this.ready || this.gameOver) {
        this.threatMap = {};
        return;
      }
      try {
        const result = await ipc.threats(this.fen);
        const map: ThreatMap = {};
        for (const p of result.threatened ?? []) map[`${p.x},${p.y}`] = true;
        this.threatMap = map;
      } catch {
        this.threatMap = {};
      }
    },
    /**
     * 拉取当前选中棋子的落点提示。
     * 请求返回时如果局面或选中已经变化，就丢弃这次结果，避免旧提示在新局面上闪一下。
     */
    async refreshHints() {
      const sel = this.selected;
      if (!sel || !inTauri() || !this.ready || this.gameOver || this.readOnly) {
        this.hints = [];
        this.hintKey = "";
        return;
      }
      const key = `${this.fen}|${sel.x},${sel.y}`;
      if (this.hintKey === key) return;
      try {
        const result = await ipc.moveHints(this.fen, sel.x, sel.y);
        const current = this.selected
          ? `${this.fen}|${this.selected.x},${this.selected.y}`
          : "";
        if (current !== key) return;
        this.hints = result.hints ?? [];
        this.hintKey = key;
      } catch {
        this.hints = [];
        this.hintKey = "";
      }
    },
    async playEngineMove(mv: string): Promise<boolean> {
      if (!this.ready || this.gameOver) return false;
      const parsed = parseEngineMove(mv);
      if (!parsed) return false;
      return await this.play(parsed.from, parsed.to, "engine");
    },
    async onEngineBestMove(mv: string | null) {
      const engine = useEngineStore();
      const wasOneShot = this.oneShotSide === this.turn;
      const releaseOneShot = () => {
        if (wasOneShot) this.oneShotSide = null;
      };
      // 自动对弈断链自愈：当前引擎方空闲时重新触发一次搜索，避免停在半路。
      const selfHeal = () => {
        if (
          this.autoPlaying &&
          this.enginePlays(this.turn) &&
          !engine.awaitingMove &&
          !engine.analyzing
        ) {
          this.maybeTriggerEngineMove();
        }
      };
      if (!mv || this.gameOver) {
        releaseOneShot();
        return;
      }
      const oneShot = this.oneShotSide === this.turn;
      // 一次性出着不依赖执红/执黑开关，单独放行
      if (!oneShot && (!this.autoPlaying || !this.enginePlays(this.turn))) {
        releaseOneShot();
        return;
      }
      // 局面代际校验：这条着法属于更早的搜索局面，已经过期，丢弃。
      if (engine.searchFen && engine.searchFen !== this.fen) {
        releaseOneShot();
        selfHeal();
        return;
      }
      // 等棋盘上一步动画播完再落子：思考时间极短时引擎可能连着出着，
      // 不排队会让后一着截断前一着的动画，看起来像"没有动画"。
      await waitBoardIdle();
      // 等待期间局面可能已结束或重置，重新确认再落子。
      if (this.gameOver || !this.ready) {
        releaseOneShot();
        selfHeal();
        return;
      }
      // 新一轮搜索已经开始（例如用户在此期间点了出着/换着），这条着法作废
      if (engine.awaitingMove) {
        releaseOneShot();
        return;
      }
      const banned = engine.bansFor(this.fen);
      let chosen = mv;
      if (banned.includes(chosen)) {
        // 少数引擎不认 searchmoves，返回的仍是被排掉的着法；
        // 这时退而用多路分析里的下一条着法顶上。
        const alt =
          engine.lines
            .map((l) => l.pv[0])
            .find((m) => m && !banned.includes(m)) ?? null;
        if (!alt) {
          // 三次重复换着时没有别的候选可顶：退回引擎最初的着法，别让对局卡住
          const fallback = this.repeatFallback;
          if (fallback) {
            this.repeatFallback = null;
            engine.clearBans();
            const fbParsed = parseEngineMove(fallback);
            if (fbParsed) {
              if (oneShot) this.oneShotSide = null;
              const fbOk = await this.play(fbParsed.from, fbParsed.to, "engine");
              if (fbOk) {
                this.lastEngineMove = fallback;
                engine.error = "";
              } else {
                selfHeal();
              }
              return;
            }
          }
          this.message = "这个局面没有其他可换的着法";
          engine.clearBans();
          releaseOneShot();
          selfHeal();
          return;
        }
        chosen = alt;
      }
      // 三次重复自动换着：这一手会让同一局面第三次出现时，先把它排掉重新算，
      // 换成不会制造重复的着法；实在没有别的着法可选，再退回引擎最初给出的那一手。
      const expectFen = this.fen;
      const repeats = engine.autoSwapRepeat && (await this.repeatsThird(chosen));
      // 统计期间局面被用户接管走掉了：这条着法已经不属于当前局面，作废
      if (this.fen !== expectFen) {
        releaseOneShot();
        return;
      }
      if (repeats) {
        if (this.repeatFallback == null) this.repeatFallback = chosen;
        engine.addBan(this.fen, chosen);
        this.message = "三次重复，自动换着…";
        const started = await engine.move(
          this.fen,
          this.history,
          { ply: this.history.length, redToMove: this.redGo },
          engine.bansFor(this.fen)
        );
        if (started) {
          // 等新的 bestmove 回来后再判一次；保留 oneShot 标记，别让这一步作废
          return;
        }
        // no_swap 等失败：没有别的着法可换，按引擎原本的着法走完这一步
        const fallback = this.repeatFallback;
        this.repeatFallback = null;
        engine.clearBans();
        engine.error = "";
        const fbParsed = fallback ? parseEngineMove(fallback) : null;
        if (!fbParsed) {
          releaseOneShot();
          selfHeal();
          return;
        }
        if (oneShot) this.oneShotSide = null;
        const fbOk = await this.play(fbParsed.from, fbParsed.to, "engine");
        if (fbOk) this.lastEngineMove = fallback;
        else selfHeal();
        return;
      }
      const parsed = parseEngineMove(chosen);
      if (!parsed) {
        releaseOneShot();
        selfHeal();
        return;
      }
      // 着法归属预检：起点棋子必须属于当前行棋方，否则是过期/错位着法。
      const origin = this.pieceAt(parsed.from.x, parsed.from.y);
      if (origin === " " || isRedChar(origin) !== this.redGo) {
        releaseOneShot();
        selfHeal();
        return;
      }

      if (oneShot) this.oneShotSide = null;
      const ok = await this.play(parsed.from, parsed.to, "engine");
      if (ok) {
        this.lastEngineMove = chosen;
        this.repeatFallback = null;
        engine.clearBans();
      } else {
        selfHeal();
      }
    },
  }
});
