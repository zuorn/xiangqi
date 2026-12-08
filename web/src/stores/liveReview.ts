import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { inTauri } from "../services/ipc";
import { reviewIpc } from "../services/review";
import { CLASS_TEXT, CLASS_TONE, endCell, type BoardGlyph, type GlyphTone } from "./review";
import { useEngineStore } from "./engine";
import { useGameStore } from "./game";
import { useNavStore } from "./nav";
import { useSettingsStore } from "./settings";

/** 走后要等到这个深度才定档：浅分（深度 1–2）会把好棋算成漏着 */
const MIN_AFTER_DEPTH = 12;
/** 走前基准的最低深度：引擎刚启动时的 1–2 层同样不可信 */
const MIN_BEFORE_DEPTH = 6;
/** 等不到目标深度时的兜底时间，到点就用现有分定档 */
const SETTLE_MAX_MS = 4000;

interface Before {
  cp: number | null;
  mate: number | null;
  /** 引擎在走前局面给出的首选着法，用来判「这就是最佳」 */
  bestMv: string | null;
  depth: number;
}

interface Pending {
  ply: number;
  mv: string;
  /** 走这步的一方是否红方：角标要挂在同色的棋子上，被吃掉就不画了 */
  red: boolean;
  /** 走前局面：等不到 new 局面的分时，用它起补算 */
  fenBefore: string;
  afterFen: string;
  before: Before;
}

interface LiveInfo {
  ply: number;
  mv: string;
  red: boolean;
  x: number;
  y: number;
  text: string;
  tone: GlyphTone;
}

export const useLiveReviewStore = defineStore("liveReview", () => {
  const engine = useEngineStore();
  const game = useGameStore();
  const nav = useNavStore();

  const info = ref<LiveInfo | null>(null);

  let staged: Before | null = null;
  let stagedFen = "";
  let pending: Pending | null = null;
  let settleTimer: number | null = null;
  /** 每次落子 / 撤销都自增：异步结果回来时据此判断是否过期 */
  let version = 0;

  function clearTimer() {
    if (settleTimer != null) window.clearTimeout(settleTimer);
    settleTimer = null;
  }

  function reset() {
    clearTimer();
    staged = null;
    stagedFen = "";
    pending = null;
    info.value = null;
    version++;
  }

  /** 落子前调用：趁引擎还在算「你面临的那个局面」，把基准分留下来 */
  function capture(fen: string) {
    clearTimer();
    pending = null;
    staged = null;
    stagedFen = fen;
    version++;
    if (!inTauri() || !engine.analyzing) return;
    if (engine.searchFen !== fen) return;
    const line = engine.lines.find((l) => l.rank === 1);
    if (!line) return;
    if (line.scoreCp == null && line.scoreMate == null) return;
    const depth = line.depth ?? 0;
    if (depth < MIN_BEFORE_DEPTH) return;
    staged = {
      cp: line.scoreCp ?? null,
      mate: line.scoreMate ?? null,
      bestMv: line.pv?.[0] ?? null,
      depth
    };
  }

  /** 落子失败时收摊：不动已经显示的角标，只丢掉这次没算完的基准 */
  function drop() {
    clearTimer();
    pending = null;
    staged = null;
    version++;
  }

  /** 落子成功后调用：旧角标先撤，等引擎给出新局面的分再定档 */
  function begin(ply: number, mv: string, afterFen: string, red: boolean) {
    clearTimer();
    info.value = null;
    const before = staged;
    staged = null;
    const fenBefore = stagedFen;
    stagedFen = afterFen;
    version++;

    if (before) {
      pending = { ply, mv, red, fenBefore, afterFen, before };
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        void settle(true);
      }, SETTLE_MAX_MS);
      void settle(false);
      return;
    }
    // 没有实时基准（引擎没在分析）：临时起一次补搜，约 1 秒后出结果
    void stepRate(ply, mv, red, fenBefore, afterFen);
  }

  /** 走成杀棋：不用等引擎，直接算最佳 */
  function markBest(ply: number, mv: string, red: boolean) {
    clearTimer();
    pending = null;
    staged = null;
    version++;
    const cell = endCell(mv);
    if (!cell) return;
    info.value = {
      ply,
      mv,
      red,
      x: cell.x,
      y: cell.y,
      text: CLASS_TEXT.best,
      tone: CLASS_TONE.best
    };
  }

  /** 取引擎对指定局面的首行分；局面不对或还没出分返回 null */
  function lineOf(fen: string) {
    if (engine.searchFen !== fen) return null;
    const line = engine.lines.find((l) => l.rank === 1);
    if (!line) return null;
    if (line.scoreCp == null && line.scoreMate == null) return null;
    return line;
  }

  async function settle(force: boolean) {
    const job = pending;
    if (!job) return;
    const line = lineOf(job.afterFen);
    if (!line) {
      // 兜底到点还没等到新局面（引擎被停了 / 没接手分析）：改成补搜，保证这一步仍有话说
      if (force) {
        pending = null;
        clearTimer();
        void stepRate(job.ply, job.mv, job.red, job.fenBefore, job.afterFen);
      }
      return;
    }
    if (!force && (line.depth ?? 0) < MIN_AFTER_DEPTH) return;

    pending = null;
    clearTimer();
    const mark = version;
    let text = "";
    let tone: GlyphTone = "good";
    try {
      const rate = await reviewIpc.rate({
        beforeCp: job.before.cp,
        beforeMate: job.before.mate,
        afterCp: line.scoreCp ?? null,
        afterMate: line.scoreMate ?? null,
        best: job.before.bestMv === job.mv,
        limits: useSettingsStore().review.limits
      });
      if (mark !== version) return;
      text = CLASS_TEXT[rate.class];
      tone = CLASS_TONE[rate.class];
    } catch {
      return;
    }
    const cell = endCell(job.mv);
    if (!cell) return;
    info.value = { ply: job.ply, mv: job.mv, red: job.red, x: cell.x, y: cell.y, text, tone };
  }

  async function stepRate(
    ply: number,
    mv: string,
    red: boolean,
    fenBefore: string,
    afterFen: string
  ) {
    const cfg = engine.selectedConfig;
    if (!inTauri() || !cfg) return;
    const mark = version;
    try {
      const rate = await reviewIpc.stepRate({
        fenBefore,
        fenAfter: afterFen,
        mv,
        enginePath: cfg.path,
        options: cfg.options ?? {},
        protocol: cfg.protocol,
        depth: 12,
        limits: useSettingsStore().review.limits
      });
      if (mark !== version) return;
      const cell = endCell(mv);
      if (!cell) return;
      info.value = {
        ply,
        mv,
        red,
        x: cell.x,
        y: cell.y,
        text: CLASS_TEXT[rate.class],
        tone: CLASS_TONE[rate.class]
      };
    } catch {
      // busy / 引擎起不来：这一步就没有角标，不编一个出来
    }
  }

  // 引擎每吐一批结果就试着定档（watch 只关心局面与首行深度）
  watch(
    () => [engine.searchFen, engine.lines.length, engine.lines[0]?.depth ?? 0],
    () => void settle(false)
  );

  // 换局面 / 新开一局 / 载入棋谱：角标与基准一起作废
  watch(() => game.startFen, () => reset());

  // 悔棋、重开、换局面：把过期的一手清掉
  watch(
    () => game.historyVersion,
    () => {
      const g = info.value;
      if (g && game.history.length < g.ply + 1) info.value = null;
      if (pending && game.history.length < pending.ply + 1) {
        pending = null;
        clearTimer();
      }
    }
  );

  /** 落点格上是否还是「我」的那颗子：被对方吃掉后就不该再挂角标 */
  function occupantOk(g: LiveInfo): boolean {
    const ch = game.rows[g.y]?.charAt(g.x) ?? " ";
    if (ch === " ") return false;
    const red = ch >= "A" && ch <= "Z";
    return red === g.red;
  }

  /**
   * 棋盘角标：我走的那一手一直挂着，直到我走下一步才换。
   * 跳步回看（不在最新局面）或那颗子被吃掉时隐藏。
   */
  const glyph = computed<BoardGlyph | null>(() => {
    const g = info.value;
    if (!g) return null;
    if (game.history.length < g.ply + 1) return null;
    if (!nav.atEnd) return null;
    if (!occupantOk(g)) return null;
    return { x: g.x, y: g.y, text: g.text, tone: g.tone };
  });

  /** 棋谱列表里同一行显示的符号 */
  function listGlyph(ply: number): { text: string; tone: GlyphTone } | null {
    const g = info.value;
    if (!g || g.ply !== ply) return null;
    if (game.history.length < g.ply + 1) return null;
    return { text: g.text, tone: g.tone };
  }

  return { info, glyph, listGlyph, capture, begin, markBest, drop, reset };
});
