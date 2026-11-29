import { defineStore } from "pinia";
import { inTauri, ipc } from "../services/ipc";
import { manualIpc } from "../services/manual";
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
  engineSide: Side | null;
}

function moveString(from: CellPoint, to: CellPoint): string {
  const col = (x: number) => String.fromCharCode("a".charCodeAt(0) + x);
  return `${col(from.x)}${9 - from.y}${col(to.x)}${9 - to.y}`;
}

function isRedChar(ch: string): boolean {
  return ch >= "A" && ch <= "Z";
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
    engineSide: null as Side | null,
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
        this.savedPath = null;
        this.savedMoves = 0;
        this.historyVersion++;
        this.error = "";
        this.ready = true;
        this.message = state.redGo ? "红方走棋" : "黑方走棋";
        setEngineMoveHandler((mv) => void this.onEngineBestMove(mv));
        setEngineScoreHandler((ply, score) => this.setScore(ply, score));
        const engine = useEngineStore();
        if (this.engineSide) {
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
        await engine.stop();
        this.engineSide = null;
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
        engineSide: this.engineSide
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
      this.engineSide = snap.engineSide;
      this.error = "";
      this.historyVersion++;
      const engine = useEngineStore();
      engine.clearLines();
      if (this.engineSide) {
        if (this.engineSide === this.turn) {
          this.maybeTriggerEngineMove();
        } else {
          void engine.stop();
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
      if (this.engineSide === this.turn) return;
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
          return;
        }
        void this.play(sel, { x, y });
      } else if (ch !== " " && isRedChar(ch) === this.redGo) {
        this.selected = { x, y };
      }
    },
    async play(from: CellPoint, to: CellPoint) {
      if (this.replayMode) return;
      try {
        const mv = moveString(from, to);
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
          this.engineSide = null;
          this.message = this.redGo ? "黑方胜" : "红方胜";
          void engine.stop();
        } else {
          this.message = result.check ? "将军！" : this.redGo ? "红方走棋" : "黑方走棋";
          if (this.engineSide) {
            if (this.engineSide === this.turn) {
              this.maybeTriggerEngineMove();
            } else {
              engine.clearLines();
            }
          } else {
            engine.onPositionChanged(this.fen, this.history, {
              ply: this.history.length,
              redToMove: this.redGo
            });
          }
        }
      } catch (e) {
        if (String(e) === "self_check") {
          this.message = "不可送将";
        }
      }
    },
    async setEngineSide(side: Side) {
      if (this.replayMode) {
        this.message = "回放中，退出回放后可对弈";
        return;
      }
      if (this.engineSide === side) {
        await this.stopAutoPlay();
        return;
      }
      this.engineSide = side;
      await useEngineStore().stop();
      this.maybeTriggerEngineMove();
    },
    async stopAutoPlay() {
      if (!this.engineSide) return;
      this.engineSide = null;
      await useEngineStore().stop();
      if (!this.gameOver) {
        this.message = this.redGo ? "红方走棋" : "黑方走棋";
      }
    },
    maybeTriggerEngineMove() {
      if (!this.ready || this.gameOver || !this.engineSide) return;
      if (this.engineSide !== this.turn) return;
      this.message = "引擎思考中…";
      void useEngineStore().move(this.fen, this.history, {
        ply: this.history.length,
        redToMove: this.redGo
      });
    },
    setScore(ply: number, score: number) {
      if (ply >= 0 && ply < this.scores.length) {
        this.scores[ply] = score;
      }
    },
    async playEngineMove(mv: string) {
      if (!this.ready || this.gameOver) return;
      const parsed = parseEngineMove(mv);
      if (!parsed) return;
      await this.play(parsed.from, parsed.to);
    },
    async onEngineBestMove(mv: string | null) {
      if (!mv || this.gameOver || !this.engineSide) return;
      if (this.engineSide !== this.turn) return;
      const parsed = parseEngineMove(mv);
      if (!parsed) return;
      await this.play(parsed.from, parsed.to);
    }
  }
});
