import { defineStore } from "pinia";
import { inTauri } from "../services/ipc";
import {
  engineIpc,
  type EngineConfig,
  type EngineInfo
} from "../services/engine";
import { MATE_SCORE } from "../utils/score";
import type { CellPoint } from "./game";

export interface EngineLine extends EngineInfo {
  rank: number;
}

export interface BoardTip {
  rank: number;
  from: CellPoint;
  to: CellPoint;
}

export type ThinkModel = "time" | "depth" | "nodes" | "infinite";

export interface SearchContext {
  ply: number;
  redToMove: boolean;
}

let moveHandler: ((mv: string | null) => void) | null = null;
let scoreHandler: ((ply: number, score: number) => void) | null = null;

export function setEngineMoveHandler(fn: ((mv: string | null) => void) | null) {
  moveHandler = fn;
}

export function setEngineScoreHandler(
  fn: ((ply: number, score: number) => void) | null
) {
  scoreHandler = fn;
}

export function parseEngineMove(
  mv: string | undefined | null
): { from: CellPoint; to: CellPoint } | null {
  if (!mv || mv.length !== 4) return null;
  const fromX = mv.charCodeAt(0) - 97;
  const toX = mv.charCodeAt(2) - 97;
  const fromY = 9 - Number(mv[1]);
  const toY = 9 - Number(mv[3]);
  if ([fromX, toX].some((x) => x < 0 || x > 8)) return null;
  if ([fromY, toY].some((y) => y < 0 || y > 9)) return null;
  return { from: { x: fromX, y: fromY }, to: { x: toX, y: toY } };
}

function friendlyError(e: unknown): string {
  switch (String(e)) {
    case "no_engine":
      return "请先添加引擎";
    case "probe_failed":
      return "不是有效的 UCI/UCCI 引擎";
    case "spawn_failed":
      return "引擎启动失败";
    case "bad_fen":
      return "局面无效";
    default:
      return String(e);
  }
}

export const useEngineStore = defineStore("engine", {
  state: () => ({
    engines: [] as EngineConfig[],
    selected: null as string | null,
    lines: [] as EngineLine[],
    tips: [] as BoardTip[],
    // 最后一次引擎评分，停止分析后仍保留，用于评估条不回到初始 50/50。
    lastScore: null as number | null,
    analyzing: false,
    awaitingMove: false,
    playModel: "time" as ThinkModel,
    playValue: 1000,
    searchPly: 0,
    searchRedToMove: true,
    error: "",
    bound: false
  }),
  getters: {
    selectedConfig(state): EngineConfig | null {
      return state.engines.find((e) => e.name === state.selected) ?? null;
    },
    multipv(state): number {
      const raw = state.engines.find((e) => e.name === state.selected)?.options.MultiPV;
      const v = Number(raw ?? 1);
      return Number.isFinite(v) && v >= 1 ? Math.floor(v) : 1;
    }
  },
  actions: {
    async init() {
      if (!inTauri()) return;
      await this.refresh();
      if (this.bound) return;
      this.bound = true;
      await engineIpc.onInfo((info) => this.applyInfo(info));
      await engineIpc.onBestMove((bm) => {
        const awaiting = this.awaitingMove;
        this.awaitingMove = false;
        this.analyzing = false;
        if (awaiting) moveHandler?.(bm.mv);
      });
    },
    async refresh() {
      try {
        const s = await engineIpc.settings();
        this.engines = s.engines;
        this.selected = s.selected;
      } catch (e) {
        this.error = friendlyError(e);
      }
    },
    applySettings(s: { engines: EngineConfig[]; selected: string | null }) {
      this.engines = s.engines;
      this.selected = s.selected;
    },
    async add(path: string): Promise<boolean> {
      try {
        await engineIpc.add(path);
        await this.refresh();
        this.error = "";
        return true;
      } catch (e) {
        this.error = friendlyError(e);
        return false;
      }
    },
    async removeSelected() {
      if (!this.selected) return;
      try {
        const s = await engineIpc.remove(this.selected);
        this.applySettings(s);
        this.stopLocal();
      } catch (e) {
        this.error = friendlyError(e);
      }
    },
    async select(name: string) {
      try {
        const s = await engineIpc.select(name);
        this.applySettings(s);
        this.stopLocal();
      } catch (e) {
        this.error = friendlyError(e);
      }
    },
    async setMultipv(n: number) {
      if (!this.selected) return;
      try {
        const s = await engineIpc.setMultipv(n);
        this.applySettings(s);
        this.stopLocal();
      } catch (e) {
        this.error = friendlyError(e);
      }
    },
    async start(fen: string, moves: string[], ctx?: SearchContext) {
      if (!inTauri()) return;
      if (!this.selected) {
        this.error = "请先添加引擎";
        return;
      }
      this.error = "";
      this.analyzing = true;
      this.awaitingMove = false;
      this.searchPly = ctx?.ply ?? 0;
      this.searchRedToMove = ctx?.redToMove ?? true;
      this.lines = [];
      this.tips = [];
      this.lastScore = null;
      try {
        await engineIpc.analyze(fen, moves);
      } catch (e) {
        this.analyzing = false;
        this.error = friendlyError(e);
      }
    },
    async move(fen: string, moves: string[], ctx?: SearchContext) {
      if (!inTauri()) return;
      if (!this.selected) {
        this.error = "请先添加引擎";
        return;
      }
      const value = Number.isFinite(this.playValue)
        ? Math.max(1, Math.floor(this.playValue))
        : 1000;
      this.error = "";
      this.analyzing = true;
      this.awaitingMove = true;
      this.searchPly = ctx?.ply ?? 0;
      this.searchRedToMove = ctx?.redToMove ?? true;
      this.lines = [];
      this.tips = [];
      this.lastScore = null;
      try {
        await engineIpc.analyze(fen, moves, this.playModel, value);
      } catch (e) {
        this.analyzing = false;
        this.awaitingMove = false;
        this.error = friendlyError(e);
      }
    },
    async moveNow() {
      if (!this.awaitingMove) return;
      try {
        await engineIpc.stop();
      } catch {
        // 引擎可能已退出
      }
    },
    // 用户主动停止引擎时默认保留最后一批分析输出与评分；
    // 载入新局面/回放等内部切换可传 false 清空。
    async stop(preserveOutput = true) {
      this.stopLocal(preserveOutput);
      try {
        await engineIpc.stop();
      } catch {
        // 引擎可能已退出
      }
    },
    stopLocal(preserveOutput = false) {
      this.analyzing = false;
      this.awaitingMove = false;
      if (!preserveOutput) {
        this.lines = [];
        this.tips = [];
        this.lastScore = null;
      }
    },
    clearLines() {
      this.lines = [];
      this.tips = [];
    },
    clearEvaluation() {
      this.lastScore = null;
    },
    onPositionChanged(fen: string, moves: string[], ctx?: SearchContext) {
      const wasAnalyzing = this.analyzing;
      this.lines = [];
      this.tips = [];
      this.lastScore = null;
      if (wasAnalyzing) {
        void this.start(fen, moves, ctx);
      }
    },
    applyInfo(info: EngineInfo) {
      if (!this.analyzing || !info.pv.length) return;
      const rank = info.multipv ?? 1;
      const lines = this.lines.filter((l) => l.rank !== rank);
      lines.push({ ...info, rank });
      lines.sort((a, b) => a.rank - b.rank);
      this.lines = lines;
      this.tips = lines
        .map((l) => {
          const parsed = parseEngineMove(l.pv[0]);
          return parsed ? { rank: l.rank, ...parsed } : null;
        })
        .filter((t): t is BoardTip => t !== null);
      if (rank !== 1) return;
      let score: number | null = null;
      if (info.scoreMate != null) {
        // mate 是行棋方视角的绝杀步数：正数为本方绝杀，负数为被绝杀（0 视为已被将死）。
        const mate = this.searchRedToMove ? info.scoreMate : -info.scoreMate;
        const dist = Math.min(Math.abs(mate), MATE_SCORE - 1);
        score = mate > 0 ? MATE_SCORE - dist : -(MATE_SCORE - dist);
      } else if (info.scoreCp != null) {
        score = this.searchRedToMove ? info.scoreCp : -info.scoreCp;
      }
      if (score != null) {
        this.lastScore = score;
        scoreHandler?.(this.searchPly, score);
      }
    }
  }
});
