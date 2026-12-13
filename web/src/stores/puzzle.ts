import { defineStore } from "pinia";
import puzzleFile from "../data/puzzles.json";
import { inTauri, ipc } from "../services/ipc";
import { bookIpc } from "../services/book";
import { manualIpc } from "../services/manual";
import { playSound } from "../services/sound";
import { speakMove, stopSpeech } from "../services/speech";
import { useSettingsStore } from "./settings";
import type { CellPoint, StepPair } from "./game";

export type PuzzleSide = "red" | "black";

export interface Puzzle {
  id: string;
  fen: string;
  side: PuzzleSide;
  /** 进攻方需要走几步将死 */
  mate: number;
  /** UCCI 着法：进攻方、防守方交替 */
  moves: string[];
  tags: string[];
  pieces: number;
}

/** 题库原始数据由 crates/xq-puzzles 生成并校验，这里只做补类型 */
const PUZZLES: Puzzle[] = (puzzleFile.puzzles as unknown as Puzzle[]).map((p) => ({
  ...p,
  side: p.side === "black" ? "black" : "red"
}));

const STATS_KEY = "puzzle.stats.v1";

interface PuzzleStats {
  solved: string[];
  streak: number;
  best: number;
  score: number;
}

function loadStats(): PuzzleStats {
  try {
    const raw = JSON.parse(localStorage.getItem(STATS_KEY) ?? "null") as Partial<PuzzleStats> | null;
    if (raw && Array.isArray(raw.solved)) {
      return {
        solved: raw.solved.filter((id) => PUZZLES.some((p) => p.id === id)),
        streak: Number(raw.streak) || 0,
        best: Number(raw.best) || 0,
        score: Number(raw.score) || 0
      };
    }
  } catch {
    /* 数据损坏就当新用户 */
  }
  return { solved: [], streak: 0, best: 0, score: 0 };
}

function isRedPiece(ch: string): boolean {
  return ch >= "A" && ch <= "Z";
}

function fenToRows(fen: string): string[] {
  const placement = fen.trim().split(/\s+/)[0] ?? "";
  const rows: string[] = [];
  for (const line of placement.split("/")) {
    let row = "";
    for (const ch of line) {
      if (ch >= "1" && ch <= "9") row += " ".repeat(Number(ch));
      else row += ch;
    }
    rows.push(row.padEnd(9, " ").slice(0, 9));
  }
  return rows;
}

/** UCCI 着法（a0i9 之类的坐标记法）→ 棋盘坐标 */
function ucciToStep(mv: string): StepPair | null {
  if (!/^[a-i][0-9][a-i][0-9]$/.test(mv)) return null;
  const x1 = mv.charCodeAt(0) - 97;
  const y1 = 9 - Number(mv[1]);
  const x2 = mv.charCodeAt(2) - 97;
  const y2 = 9 - Number(mv[3]);
  return { from: { x: x1, y: y1 }, to: { x: x2, y: y2 } };
}

function stepToUcci(from: CellPoint, to: CellPoint): string {
  const col = (x: number) => String.fromCharCode(97 + x);
  return `${col(from.x)}${9 - from.y}${col(to.x)}${9 - to.y}`;
}

/** 浏览器预览没有 Tauri 后端时的兜底：只做“挪子”，够把题面走完 */
function applyLocal(rows: string[], mv: string): string[] | null {
  const step = ucciToStep(mv);
  if (!step) return null;
  const cells = rows.map((row) => row.split(""));
  const piece = cells[step.from.y]?.[step.from.x];
  if (!piece || piece === " ") return null;
  cells[step.from.y][step.from.x] = " ";
  cells[step.to.y][step.to.x] = piece;
  return cells.map((row) => row.join(""));
}

const PIECE_NAMES: Record<string, string> = {
  R: "车", N: "马", B: "相", A: "仕", K: "帅", C: "炮", P: "兵",
  r: "车", n: "马", b: "象", a: "士", k: "将", c: "炮", p: "卒"
};

function mateLabel(mate: number): string {
  if (mate <= 1) return "一步杀";
  if (mate === 2) return "两步杀";
  return "三步杀";
}

function todayNumber(): number {
  const now = new Date();
  const utc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.floor(utc / 86_400_000);
}

let replyTimer: number | null = null;

export const usePuzzleStore = defineStore("puzzle", {
  state: () => ({
    puzzles: PUZZLES,
    tagFilter: null as string | null,
    mateFilter: null as number | null,
    current: null as Puzzle | null,
    fen: "",
    rows: [] as string[],
    redGo: true,
    history: [] as string[],
    /** 已经走完的着法数（含对方应着），指向 current.moves 的下一手 */
    stepIndex: 0,
    selected: null as CellPoint | null,
    lastStep: null as StepPair | null,
    status: "idle" as "idle" | "ready" | "reply" | "solved",
    busy: false,
    message: "",
    /** 本题走错的次数 */
    mistakes: 0,
    /** 提示层级：0 无 / 1 提示棋子 / 2 提示着法 / 3 显示答案 */
    hintLevel: 0,
    hintFrom: null as CellPoint | null,
    solutionLines: [] as string[],
    /** 错误走子时自增，页面用它触发棋盘抖动 */
    shake: 0,
    stats: loadStats(),
    daily: todayNumber()
  }),
  getters: {
    filtered(state): Puzzle[] {
      return state.puzzles.filter(
        (p) =>
          (state.tagFilter == null || p.tags.includes(state.tagFilter)) &&
          (state.mateFilter == null || p.mate === state.mateFilter)
      );
    },
    tagCounts(state): { tag: string; count: number }[] {
      const map = new Map<string, number>();
      for (const p of state.puzzles) {
        for (const tag of p.tags) map.set(tag, (map.get(tag) ?? 0) + 1);
      }
      return [...map.entries()]
        .map(([tag, count]) => ({ tag, count }))
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh"));
    },
    mateCounts(state): { mate: number; count: number }[] {
      return [1, 2, 3].map((mate) => ({
        mate,
        count: state.puzzles.filter((p) => p.mate === mate).length
      }));
    },
    solvedCount(state): number {
      return state.stats.solved.length;
    },
    totalCount(state): number {
      return state.puzzles.length;
    },
    /** 每日一题：从两步杀/三步杀里按日期轮换，保证每天都不同 */
    dailyPuzzle(state): Puzzle | null {
      const pool = state.puzzles.filter((p) => p.mate >= 2);
      if (!pool.length) return null;
      return pool[state.daily % pool.length];
    },
    /** 还差几步走完当前题 */
    remainSteps(state): number {
      if (!state.current) return 0;
      return Math.max(0, state.current.moves.length - state.stepIndex);
    },
    isSolvedCurrent(state): boolean {
      return !!state.current && state.status === "solved";
    }
  },
  actions: {
    clearTimer() {
      if (replyTimer != null) {
        window.clearTimeout(replyTimer);
        replyTimer = null;
      }
      stopSpeech();
    },
    saveStats() {
      try {
        localStorage.setItem(STATS_KEY, JSON.stringify(this.stats));
      } catch {
        /* 存不进去不影响下棋 */
      }
    },
    loadFirst() {
      if (this.current) return;
      const list = this.filtered;
      const first = list.find((p) => !this.stats.solved.includes(p.id)) ?? list[0];
      if (first) void this.load(first.id);
    },
    load(id: string) {
      const puzzle = this.puzzles.find((p) => p.id === id);
      if (!puzzle) return;
      this.clearTimer();
      this.current = puzzle;
      this.fen = puzzle.fen;
      this.rows = fenToRows(puzzle.fen);
      this.redGo = puzzle.side === "red";
      this.history = [];
      this.stepIndex = 0;
      this.selected = null;
      this.lastStep = null;
      this.status = "ready";
      this.busy = false;
      this.mistakes = 0;
      this.hintLevel = 0;
      this.hintFrom = null;
      this.solutionLines = [];
      this.message =
        (puzzle.side === "red" ? "红方先行" : "黑方先行") +
        ` · ${mateLabel(puzzle.mate)}，请走出唯一的杀着`;
      // 题面与数据保持一致：Tauri 下再让内核复核一遍，防止 JSON 被手改坏
      if (inTauri()) {
        void ipc
          .newGame(puzzle.fen)
          .then((state) => {
            if (this.current?.id !== puzzle.id) return;
            this.rows = state.rows;
            this.redGo = state.redGo;
            this.fen = state.fen;
          })
          .catch(() => {
            this.message = "题面加载失败：FEN 无法识别";
          });
      }
    },
    setTag(tag: string | null) {
      this.tagFilter = tag;
      this.ensureVisible();
    },
    setMate(mate: number | null) {
      this.mateFilter = mate;
      this.ensureVisible();
    },
    /** 筛选条件变了：当前题不在列表里就自动换到列表第一题 */
    ensureVisible() {
      const list = this.filtered;
      if (!list.length) return;
      if (!this.current || !list.some((p) => p.id === this.current!.id)) {
        void this.load(list[0].id);
      }
    },
    next() {
      const list = this.filtered.length ? this.filtered : this.puzzles;
      if (!this.current) {
        void this.load(list[0].id);
        return;
      }
      const idx = list.findIndex((p) => p.id === this.current!.id);
      const start = idx >= 0 ? idx : -1;
      // 优先跳到下一道没解过的题
      for (let k = 1; k <= list.length; k += 1) {
        const target = list[(start + k + list.length) % list.length];
        if (!this.stats.solved.includes(target.id)) {
          void this.load(target.id);
          return;
        }
      }
      const target = list[(start + 1 + list.length) % list.length];
      void this.load(target.id);
    },
    random() {
      const list = this.filtered.length ? this.filtered : this.puzzles;
      let idx = Math.floor(Math.random() * list.length);
      if (list.length > 1 && list[idx].id === this.current?.id) {
        idx = (idx + 1) % list.length;
      }
      void this.load(list[idx].id);
    },
    loadDaily() {
      const puzzle = this.dailyPuzzle;
      if (puzzle) void this.load(puzzle.id);
    },
    retry() {
      if (this.current) void this.load(this.current.id);
    },
    /** 统一出口：Tauri 走规则内核，浏览器预览走本地兜底 */
    /**
     * 朗读题库里刚走的一手。记谱文案由后端 annotate 给出，不播报走子方。
     */
    async narratePuzzleMove(mv: string, isMate: boolean) {
      const settings = useSettingsStore();
      if (!settings.speech.enabled) return;

      let cn = "";
      try {
        const names = await manualIpc.annotate(this.current?.fen ?? this.fen, this.history);
        cn = names[names.length - 1] ?? "";
      } catch {
        cn = "";
      }
      if (!cn) return;

      const pref = settings.speech;
      const pieces = [cn, isMate ? "绝杀" : ""].filter(Boolean);
      void speakMove(pieces.join("，"), {
        lang: pref.lang === "auto" ? "zh-CN" : pref.lang,
        voiceUri: pref.voiceUri,
        rate: pref.rate
      }).catch(() => undefined);
    },
    async apply(mv: string): Promise<{ fen: string; rows: string[]; mate: boolean; check: boolean } | null> {
      if (inTauri()) {
        try {
          const result = await ipc.playMove(this.fen, mv);
          return { fen: result.fen, rows: result.rows, mate: result.mate, check: result.check };
        } catch {
          return null;
        }
      }
      const rows = applyLocal(this.rows, mv);
      if (!rows) return null;
      return { fen: this.fen, rows, mate: false, check: false };
    },
    async click(x: number, y: number) {
      if (!this.current || this.status !== "ready" || this.busy) return;
      const attackerRed = this.current.side === "red";
      const ch = this.rows[y]?.[x] ?? " ";
      const sel = this.selected;
      if (sel) {
        if (sel.x === x && sel.y === y) {
          this.selected = null;
          return;
        }
        const selPiece = this.rows[sel.y]?.[sel.x] ?? " ";
        if (ch !== " " && isRedPiece(ch) === isRedPiece(selPiece)) {
          this.selected = { x, y };
          playSound("click");
          return;
        }
        await this.tryMove(sel, { x, y });
        return;
      }
      if (ch === " ") {
        this.message = "先点一枚自己的棋子";
        return;
      }
      if (isRedPiece(ch) === attackerRed) {
        this.selected = { x, y };
        playSound("click");
      } else {
        this.message = `只走${attackerRed ? "红方" : "黑方"}的棋子`;
      }
    },
    async tryMove(from: CellPoint, to: CellPoint) {
      const puzzle = this.current;
      if (!puzzle || this.status !== "ready" || this.busy) return;
      const puzzleId = puzzle.id;
      const mv = stepToUcci(from, to);
      const expected = puzzle.moves[this.stepIndex];
      const capture = (this.rows[to.y]?.[to.x] ?? " ") !== " ";

      // 错误着法也要先摆上去，让用户看清自己走了什么，再退回来
      const snap = {
        fen: this.fen,
        rows: [...this.rows],
        redGo: this.redGo,
        stepIndex: this.stepIndex,
        history: [...this.history],
        lastStep: this.lastStep
      };

      const result = await this.apply(mv);
      // 等待内核返回时可能已经换了题：这一次走子直接丢弃
      if (this.current?.id !== puzzleId) return;
      if (!result) {
        this.selected = null;
        this.message = "这一步在棋盘上走不通";
        playSound("check");
        return;
      }

      this.fen = result.fen;
      this.rows = result.rows;
      this.redGo = !this.redGo;
      this.history.push(mv);
      this.stepIndex += 1;
      this.selected = null;
      this.lastStep = { from, to };

      if (mv === expected) {
        playSound(result.check ? "check" : capture ? "capture" : "move");
        void this.narratePuzzleMove(mv, false);
        // 这一手已经走对，提示归零：下一步重新点“提示”逐级展开
        this.hintFrom = null;
        this.hintLevel = 0;
        if (this.stepIndex >= puzzle.moves.length || result.mate) {
          this.solve();
        } else {
          this.scheduleReply();
        }
        return;
      }

      // 不是答案，但恰好也能将死：算解出（题面本来允许别的杀法时也不冤枉人）
      if (result.mate) {
        playSound("win");
        void this.narratePuzzleMove(mv, true);
        this.solvedWithAlternative();
        return;
      }

      this.mistakes += 1;
      this.stats.streak = 0;
      this.saveStats();
      this.message = "不是这一步，再想想";
      playSound("check");
      stopSpeech();
      this.busy = true;
      this.shake += 1;
      await new Promise((resolve) => window.setTimeout(resolve, 620));
      // 退回走子前的局面（中途换题则不再回退）
      if (this.current?.id !== puzzleId) return;
      this.fen = snap.fen;
      this.rows = snap.rows;
      this.redGo = snap.redGo;
      this.history = snap.history;
      this.stepIndex = snap.stepIndex;
      this.lastStep = snap.lastStep;
      this.selected = null;
      this.busy = false;
      this.message = "再看看，找出唯一的杀着";
    },
    scheduleReply() {
      const puzzle = this.current;
      if (!puzzle) return;
      this.status = "reply";
      this.message = "对方应着…";
      this.clearTimer();
      replyTimer = window.setTimeout(() => {
        replyTimer = null;
        void this.playReply();
      }, 420);
    },
    async playReply() {
      const puzzle = this.current;
      if (!puzzle || this.stepIndex >= puzzle.moves.length) return;
      const puzzleId = puzzle.id;
      const mv = puzzle.moves[this.stepIndex];
      const step = ucciToStep(mv);
      const result = await this.apply(mv);
      if (this.current?.id !== puzzleId) return;
      if (!result) {
        this.status = "ready";
        this.message = "应着走不通，请重来这道题";
        return;
      }
      this.fen = result.fen;
      this.rows = result.rows;
      this.redGo = !this.redGo;
      this.history.push(mv);
      this.stepIndex += 1;
      this.lastStep = step;
      this.selected = null;
      this.status = "ready";
      this.message =
        this.stepIndex >= puzzle.moves.length - 1 ? "最后一手：走出绝杀" : "该你了，继续将军";
      playSound("move");
      void this.narratePuzzleMove(mv, false);
    },
    solve() {
      const puzzle = this.current;
      if (!puzzle) return;
      this.status = "solved";
      this.busy = false;
      this.clearTimer();
      const firstTime = !this.stats.solved.includes(puzzle.id);
      if (firstTime) {
        this.stats.solved.push(puzzle.id);
        this.stats.score += 10 * (puzzle.mate + 1);
      }
      this.stats.streak += 1;
      this.stats.best = Math.max(this.stats.best, this.stats.streak);
      this.saveStats();
      playSound("win");
      this.message =
        this.mistakes === 0
          ? "绝杀！一次通过"
          : `绝杀！错了 ${this.mistakes} 次，再看一遍解法会更牢`;
      this.hintFrom = null;
    },
    solvedWithAlternative() {
      this.status = "solved";
      this.clearTimer();
      const puzzle = this.current;
      if (puzzle && !this.stats.solved.includes(puzzle.id)) {
        this.stats.solved.push(puzzle.id);
        this.stats.score += 10 * (puzzle.mate + 1);
      }
      this.stats.streak += 1;
      this.stats.best = Math.max(this.stats.best, this.stats.streak);
      this.saveStats();
      this.message = "绝杀！这也是一步好棋";
    },
    /** 提示：棋子 → 着法 → 答案，逐级展开 */
    async hint() {
      const puzzle = this.current;
      if (!puzzle || this.status === "solved") return;
      const mv = puzzle.moves[this.stepIndex];
      const step = mv ? ucciToStep(mv) : null;
      if (!mv || !step) return;

      if (this.hintLevel === 0) {
        this.hintLevel = 1;
        this.hintFrom = step.from;
        const piece = this.rows[step.from.y]?.[step.from.x] ?? " ";
        this.message = `提示：动一动这枚${PIECE_NAMES[piece] ?? "棋子"}`;
        return;
      }
      if (this.hintLevel === 1) {
        this.hintLevel = 2;
        this.hintFrom = step.from;
        let name = mv;
        if (inTauri()) {
          try {
            name = (await bookIpc.cloudNames(this.fen, [mv]))[0] || mv;
          } catch {
            /* 翻译失败就显示坐标 */
          }
        }
        this.message = `提示：${name}`;
        return;
      }
      this.hintLevel = 3;
      this.hintFrom = step.from;
      this.message = "已显示参考解法";
      void this.buildSolution();
    },
    /** 从当前局面起把剩余着法逐个翻译成中文记谱（Tauri 下才有翻译） */
    async buildSolution() {
      const puzzle = this.current;
      if (!puzzle) return;
      const moves = puzzle.moves.slice(this.stepIndex);
      if (!inTauri()) {
        // 浏览器预览没有记谱翻译，用坐标着法兜底，至少能对着摆一遍
        this.solutionLines = moves.map((mv) => mv);
        return;
      }
      let fen = this.fen;
      const lines: string[] = [];
      const attackerRed = puzzle.side === "red";
      let red = this.redGo;
      for (let i = 0; i < moves.length; i += 1) {
        const mv = moves[i];
        let name = mv;
        try {
          name = (await bookIpc.cloudNames(fen, [mv]))[0] || mv;
        } catch {
          name = mv;
        }
        const no = Math.floor(i / 2);
        if (red === attackerRed) lines.push(`${no + 1}. ${name}`);
        else if (lines.length) lines[lines.length - 1] += `　${name}`;
        else lines.push(`　　${name}`);
        try {
          const next = await ipc.playMove(fen, mv);
          fen = next.fen;
        } catch {
          break;
        }
        red = !red;
      }
      this.solutionLines = lines;
    }
  }
});

/** 供页面展示的主题描述（只用于文案，不参与筛选） */
export const TAG_HINTS: Record<string, string> = {
  双将: "两枚棋子同时将军，对手顾此失彼",
  白脸将: "借帅（将）照面封死中路",
  重炮: "双炮叠在一条线上，前炮作架",
  马后炮: "马控退路，炮在后面将死",
  双车: "两车交错，轮番将军",
  单车: "单车配合帅（将）封锁九宫",
  挂角马: "马踏仕角，封住将门",
  马杀: "马踏要点，闷住将（帅）",
  炮杀: "炮借炮架，隔子取将",
  兵杀: "小兵立功，贴身将死",
  帅杀: "帅（将）亲自出手助攻"
};

export { mateLabel };
