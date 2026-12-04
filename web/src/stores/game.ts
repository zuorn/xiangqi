import { defineStore } from "pinia";
import { inTauri, ipc } from "../services/ipc";
import { manualIpc } from "../services/manual";
import { playSound } from "../services/sound";
import { waitBoardIdle } from "../services/boardAnimation";
import { MATE_SCORE } from "../utils/score";
import {
  parseEngineMove,
  setEngineMoveHandler,
  setEngineScoreHandler,
  useEngineStore
} from "./engine";

export interface CellPoint {
  x: number;
  y: number;
}

export interface StepPair {
  from: CellPoint;
  to: CellPoint;
}

export type Side = "red" | "black";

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
}

function moveString(from: CellPoint, to: CellPoint): string {
  const col = (x: number) => String.fromCharCode("a".charCodeAt(0) + x);
  return `${col(from.x)}${9 - from.y}${col(to.x)}${9 - to.y}`;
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
    oneShotSide: null as Side | null,
    flipped: false,
    replayMode: false,
    startFen: "",
    savedPath: null as string | null,
    savedMoves: 0,
    historyVersion: 0,
    error: ""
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
    }
  },
  actions: {
    async load(fen?: string) {
      if (!inTauri()) {
        this.error = "请在 Tauri 桌面环境中运行（npm run tauri dev）";
        return;
      }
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
        this.startFen = state.fen;
        this.oneShotSide = null;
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
    async loadReplay(fen: string, moves: string[]) {
      this.error = "";
      try {
        const state = await manualIpc.position(fen, moves);
        const engine = useEngineStore();
        const wasAnalyzing = engine.analyzing;
        await engine.stop(false);
        this.engineRed = false;
        this.engineBlack = false;
        this.oneShotSide = null;
        this.replayMode = true;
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
        if (wasAnalyzing) {
          void engine.start(this.fen, this.history, {
            ply: this.history.length,
            redToMove: this.redGo
          });
        } else {
          engine.clearLines();
        }
      } catch (e) {
        this.error = `回放失败：${String(e)}`;
      }
    },
    exitReplay() {
      if (!this.replayMode) return;
      this.replayMode = false;
      if (!this.gameOver) {
        this.message = this.redGo ? "红方走棋" : "黑方走棋";
      }
    },
    /** 导入棋谱：以给定起始 FEN 与着法序列载入对局（覆盖当前局面）。 */
    async importGame(fen: string, moves: string[]) {
      this.error = "";
      await this.stopAutoPlay();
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
        engineBlack: this.engineBlack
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
      this.startFen = snap.startFen;
      this.savedPath = snap.savedPath;
      this.savedMoves = snap.savedMoves;
        this.engineRed = snap.engineRed;
        this.engineBlack = snap.engineBlack;
        this.oneShotSide = null;
        this.error = "";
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
      if (!this.ready || this.gameOver || this.replayMode) return;
      if (this.enginePlays(this.turn)) return;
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
    async play(from: CellPoint, to: CellPoint): Promise<boolean> {
      if (this.replayMode) return false;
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
        } else {
          this.message = result.check ? "将军！" : this.redGo ? "红方走棋" : "黑方走棋";
          playSound(result.check ? "check" : capture ? "capture" : "move");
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
        return true;
      } catch (e) {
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
      return this.play(from, to);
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
    toggleFlip() {
      this.flipped = !this.flipped;
    },
    async toggleEngineSide(side: Side) {
      if (this.replayMode) {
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
      if (!this.ready || this.gameOver || this.replayMode) return;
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
      this.message = "引擎思考中…";
      void useEngineStore().move(this.fen, this.history, {
        ply: this.history.length,
        redToMove: this.redGo
      });
    },
    /**
     * 后台思考：轮到人走时引擎先在后台算这一手（不是替人走子），
     * 评估条与提示箭头会跟着实时更新；人一走子就被新的搜索顶掉。
     */
    backgroundThink() {
      if (!this.ready || this.gameOver || this.replayMode) return;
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
    async playEngineMove(mv: string): Promise<boolean> {
      if (!this.ready || this.gameOver) return false;
      const parsed = parseEngineMove(mv);
      if (!parsed) return false;
      return await this.play(parsed.from, parsed.to);
    },
    async onEngineBestMove(mv: string | null) {
      if (!mv || this.gameOver) return;
      const oneShot = this.oneShotSide === this.turn;
      // 一次性出着不依赖执红/执黑开关，单独放行
      if (!oneShot && (!this.autoPlaying || !this.enginePlays(this.turn))) return;
      const parsed = parseEngineMove(mv);
      if (!parsed) return;
      if (oneShot) this.oneShotSide = null;
      // 等棋盘上一步动画播完再落子：思考时间极短时引擎可能连着出着，
      // 不排队会让后一着截断前一着的动画，看起来像"没有动画"。
      await waitBoardIdle();
      // 等待期间局面可能已结束或重置，重新确认再落子。
      if (this.gameOver || !this.ready) return;
      await this.play(parsed.from, parsed.to);
    }
  }
});
