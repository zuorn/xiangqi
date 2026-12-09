import { defineStore } from "pinia";
import { inTauri } from "../services/ipc";
import {
  engineIpc,
  type EngineConfig,
  type EngineInfo
} from "../services/engine";
import { MATE_SCORE } from "../utils/score";
import type { CellPoint } from "./game";
import { useReviewStore } from "./review";

export interface EngineLine extends EngineInfo {
  rank: number;
}

export interface BoardTip {
  rank: number;
  from: CellPoint;
  to: CellPoint;
}

export type ThinkModel = "time" | "depth" | "nodes" | "infinite";

export interface ThinkPrefs {
  model: ThinkModel;
  /** time 模式下的每步思考时长(ms)；depth/nodes 模式下是层数/节点数 */
  value: number;
  /** 最大深度上限，0 表示不限 */
  maxDepth: number;
  /** 后台思考：轮到对方时引擎继续在后台计算，评估条实时更新 */
  background: boolean;
  /** 三次重复自动换着：引擎着法会让同一局面第三次出现时，自动排掉它改走别的 */
  autoSwapRepeat: boolean;
}

const THINK_KEY = "ui.engineThink";

const DEFAULT_THINK: ThinkPrefs = {
  model: "time",
  value: 1000,
  maxDepth: 0,
  background: false,
  autoSwapRepeat: true
};

function loadThink(): ThinkPrefs {
  try {
    const raw = localStorage.getItem(THINK_KEY);
    if (!raw) return { ...DEFAULT_THINK };
    const saved = JSON.parse(raw) as Partial<ThinkPrefs>;
    const model = saved.model;
    return {
      model:
        model === "depth" || model === "nodes" || model === "infinite"
          ? model
          : "time",
      value:
        Number.isFinite(Number(saved.value)) && Number(saved.value) > 0
          ? Math.floor(Number(saved.value))
          : DEFAULT_THINK.value,
      maxDepth:
        Number.isFinite(Number(saved.maxDepth)) && Number(saved.maxDepth) > 0
          ? Math.min(99, Math.floor(Number(saved.maxDepth)))
          : 0,
      background: saved.background === true,
      // 老配置里没有这个字段：按默认开启处理
      autoSwapRepeat: saved.autoSwapRepeat !== false
    };
  } catch {
    return { ...DEFAULT_THINK };
  }
}

const thinkPrefs = loadThink();

export interface SearchContext {
  ply: number;
  redToMove: boolean;
}

let moveHandler: ((mv: string | null) => void) | null = null;
let scoreHandler: ((ply: number, score: number) => void) | null = null;

/** bestmove 看门狗：引擎超时未回 bestmove 时复位挂起状态，避免永久卡死。 */
let watchdogTimer: number | null = null;

/**
 * 引擎 info 的帧级合并：同一名次只保留最新一条，一帧最多提交一次。
 * 一次 info 会牵动面板重渲染、评估条、局势图和棋盘整盘重绘，
 * 之前一条一提交等于把几十份工作塞进同一秒。
 */
const pendingInfo = new Map<number, EngineInfo>();
let infoRaf = 0;

/** 清掉还没提交的 info（换局面 / 停引擎时不能让旧结果漏进新状态） */
function clearPendingInfo() {
  pendingInfo.clear();
  if (infoRaf) {
    cancelAnimationFrame(infoRaf);
    infoRaf = 0;
  }
}

function clearWatchdog() {
  if (watchdogTimer != null) {
    window.clearTimeout(watchdogTimer);
    watchdogTimer = null;
  }
}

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
    case "no_swap":
      return "这个局面没有其他可换的着法";
    case "engine_dead":
      return "引擎进程已退出，请重新选择引擎";
    default:
      return String(e).replace(/^Error: /, "");
  }
}

export const useEngineStore = defineStore("engine", {
  state: () => ({
    engines: [] as EngineConfig[],
    selected: null as string | null,
    lines: [] as EngineLine[],
    // 最后一次非空的分析输出：引擎停下后仍要留在面板与工具栏上，
    // 否则用户一停分析，刚算出来的分数/着法就整个消失。
    lastLines: [] as EngineLine[],
    tips: [] as BoardTip[],
    // 最后一次引擎评分，停止分析后仍保留，用于评估条不回到初始 50/50。
    lastScore: null as number | null,
    analyzing: false,
    awaitingMove: false,
    playModel: thinkPrefs.model,
    playValue: thinkPrefs.value,
    maxDepth: thinkPrefs.maxDepth,
    background: thinkPrefs.background,
    autoSwapRepeat: thinkPrefs.autoSwapRepeat,
    searchPly: 0,
    searchRedToMove: true,
    /** 本次搜索对应的局面 FEN；bestmove 回来后据此判断是否过期。 */
    searchFen: "",
    /** 换着排除的着法，按局面 FEN 记录：同一局面可连续排掉多步 */
    banned: [] as string[],
    banFen: "",
    error: "",
    bound: false
  }),
  getters: {
    /** 展示用的分析输出：搜索中就是实时结果，停下后保留最后一批 */
    displayLines(state): EngineLine[] {
      return state.lines.length ? state.lines : state.lastLines;
    },
    /** 当前搜索的首选着法（换着时作为要排除的候选） */
    currentCandidate(state): string | null {
      const line = state.lines.find((l) => l.rank === 1);
      return line?.pv?.[0] ?? null;
    },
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
        clearWatchdog();
        this.awaitingMove = false;
        this.analyzing = false;
        // 不在这里按 awaiting 硬门控：自动对弈中挂起状态若被提前复位，
        // 过期/错位着法交给 game 侧按局面与行棋方校验、必要时自愈重触发。
        void moveHandler?.(bm.mv);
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
    /** 思考相关偏好（时长/最大深度/后台思考）落盘，设置页每次改动后调用 */
    saveThink() {
      const prefs: ThinkPrefs = {
        model: this.playModel,
        value: Math.max(1, Math.floor(this.playValue || DEFAULT_THINK.value)),
        maxDepth: this.maxDepth > 0 ? Math.min(99, Math.floor(this.maxDepth)) : 0,
        background: this.background,
        autoSwapRepeat: this.autoSwapRepeat
      };
      localStorage.setItem(THINK_KEY, JSON.stringify(prefs));
    },
    resetThink() {
      this.playModel = DEFAULT_THINK.model;
      this.playValue = DEFAULT_THINK.value;
      this.maxDepth = DEFAULT_THINK.maxDepth;
      this.background = DEFAULT_THINK.background;
      this.autoSwapRepeat = DEFAULT_THINK.autoSwapRepeat;
      this.saveThink();
    },
    /** 换着：记下某个局面里要排除的着法（同一局面可累加，换个局面自动重来） */
    addBan(fen: string, mv: string | null | undefined) {
      if (this.banFen !== fen) {
        this.banFen = fen;
        this.banned = [];
      }
      if (!mv) return;
      if (!this.banned.includes(mv)) this.banned = [...this.banned, mv];
    },
    bansFor(fen: string): string[] {
      return this.banFen === fen ? [...this.banned] : [];
    },
    clearBans() {
      this.banFen = "";
      this.banned = [];
    },
    /** 改引擎选项（线程数 / 内存 等），后端会把引擎关掉，下次分析按新值启动 */
    async setOption(name: string, value: string) {
      if (!this.selected) return;
      try {
        const s = await engineIpc.setOption(name, value);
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
      // 只有「从没开过 → 现在开」才算开启引擎（点开始分析 / 开始对弈 / 连线），
      // 这时把棋谱分析面板让出来；每走一步的重启分析（analyzing 本来就是 true）不动面板
      const resuming = this.analyzing;
      if (!resuming) useReviewStore().dismiss();
      this.error = "";
      clearWatchdog();
      clearPendingInfo();
      this.analyzing = true;
      this.awaitingMove = false;
      this.searchPly = ctx?.ply ?? 0;
      this.searchRedToMove = ctx?.redToMove ?? true;
      this.searchFen = fen;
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
    async move(
      fen: string,
      moves: string[],
      ctx?: SearchContext,
      exclude: string[] = []
    ): Promise<boolean> {
      if (!inTauri()) return false;
      if (!this.selected) {
        this.error = "请先添加引擎";
        return false;
      }
      const value = Number.isFinite(this.playValue)
        ? Math.max(1, Math.floor(this.playValue))
        : 1000;
      const maxDepth = this.maxDepth > 0 ? Math.floor(this.maxDepth) : null;
      this.error = "";
      clearPendingInfo();
      this.analyzing = true;
      this.awaitingMove = true;
      this.searchPly = ctx?.ply ?? 0;
      this.searchRedToMove = ctx?.redToMove ?? true;
      this.searchFen = fen;
      this.lines = [];
      this.tips = [];
      this.lastScore = null;
      if (exclude.length) {
        this.banFen = fen;
        this.banned = [...exclude];
      }
      // 看门狗在下发请求前就挂上：即使 analyze 命令在后端卡住不返回，
      // 超时后也能复位挂起状态，避免棋盘被永久锁死。
      this.armWatchdog(value);
      try {
        await engineIpc.analyze(fen, moves, this.playModel, value, maxDepth, exclude);
        return true;
      } catch (e) {
        clearWatchdog();
        this.analyzing = false;
        this.awaitingMove = false;
        this.error = friendlyError(e);
        return false;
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
      clearWatchdog();
      clearPendingInfo();
      this.analyzing = false;
      this.awaitingMove = false;
      if (!preserveOutput) {
        this.lines = [];
        this.tips = [];
        this.lastScore = null;
      }
    },
    /** 启动 bestmove 看门狗：超时仍未收到着法就复位挂起状态，避免棋盘被锁死。 */
    armWatchdog(value: number) {
      clearWatchdog();
      const ms = Math.max(2 * Math.max(1, value), 5000);
      watchdogTimer = window.setTimeout(() => {
        clearPendingInfo();
        this.awaitingMove = false;
        this.analyzing = false;
        this.lines = [];
        this.lastLines = [];
        this.tips = [];
        this.lastScore = null;
        this.error = "引擎超时未响应，请检查引擎配置后重试";
      }, ms);
    },
    clearLines() {
      clearPendingInfo();
      this.lines = [];
      this.lastLines = [];
      this.tips = [];
    },
    clearEvaluation() {
      this.lastScore = null;
    },
    onPositionChanged(fen: string, moves: string[], ctx?: SearchContext) {
      const wasAnalyzing = this.analyzing;
      clearPendingInfo();
      this.lines = [];
      this.lastLines = [];
      this.tips = [];
      this.lastScore = null;
      if (wasAnalyzing) {
        void this.start(fen, moves, ctx);
      }
    },
    applyInfo(info: EngineInfo) {
      if (!this.analyzing || !info.pv.length) return;
      // 只入队，真正的状态写入合并到下一帧（见 flushInfo）。
      pendingInfo.set(info.multipv ?? 1, info);
      if (infoRaf) return;
      infoRaf = requestAnimationFrame(() => {
        infoRaf = 0;
        this.flushInfo();
      });
    },
    /** 把这一帧内攒下的分析结果一次性写进状态，一帧一次响应式更新 */
    flushInfo() {
      if (!pendingInfo.size) return;
      const batch = [...pendingInfo.entries()].map(([rank, info]) => ({ ...info, rank }));
      pendingInfo.clear();
      if (!this.analyzing) return;
      const fresh = new Set(batch.map((line) => line.rank));
      const lines = this.lines.filter((l) => !fresh.has(l.rank));
      for (const line of batch) lines.push(line);
      lines.sort((a, b) => a.rank - b.rank);
      this.lines = lines;
      // 顺手留一份：停下分析后这一批结果还要继续显示
      this.lastLines = lines;
      this.tips = lines
        .map((l) => {
          const parsed = parseEngineMove(l.pv[0]);
          return parsed ? { rank: l.rank, ...parsed } : null;
        })
        .filter((t): t is BoardTip => t !== null);
      const top = batch.find((line) => line.rank === 1);
      if (!top) return;
      const info = top;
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
