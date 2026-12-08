import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { inTauri } from "../services/ipc";
import { reviewIpc } from "../services/review";
import { CLASS_TEXT, CLASS_TONE, endCell, type BoardGlyph, type GlyphTone } from "./review";
import { useEngineStore } from "./engine";
import { useGameStore, type MoveSource, type Side } from "./game";
import { useLinkStore } from "./link";
import { useNavStore } from "./nav";
import { useSettingsStore } from "./settings";

/** 走后要等到这个深度才定档：浅分（深度 1–2）会把好棋算成漏着 */
const MIN_AFTER_DEPTH = 12;
/** 走前基准的最低深度：引擎刚启动时的 1–2 层同样不可信 */
const MIN_BEFORE_DEPTH = 6;
/** 等不到目标深度时的兜底时间，到点就用现有分定档。
 *  连线对战时对方走得快，4 秒太长（会转补搜再撞 STEP_BUSY），2 秒能落到更多手 */
const SETTLE_MAX_MS = 2000;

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

/** 一手已经算出来的评价：棋盘角标和棋谱列表共用同一份数据 */
interface Rated {
  ply: number;
  mv: string;
  red: boolean;
  text: string;
  tone: GlyphTone;
}

export const useLiveReviewStore = defineStore("liveReview", () => {
  const engine = useEngineStore();
  const game = useGameStore();
  const nav = useNavStore();

  /** 每一手评过级着法的评价，按半回合号索引；列表长期显示靠它 */
  const records = ref<Record<number, Rated>>({});
  /** 最近一次评级的半回合：一有新的落子就把旧角标撤掉，不必等新分算出来 */
  const lastRatedPly = ref(-1);

  let staged: Before | null = null;
  let stagedFen = "";
  let pending: Pending | null = null;
  let settleTimer: number | null = null;
  /** 只在换棋谱 / 新开局时自增：异步结果回来时据它判断这盘棋还在不在 */
  let epoch = 0;

  function clearTimer() {
    if (settleTimer != null) window.clearTimeout(settleTimer);
    settleTimer = null;
  }

  function reset() {
    clearTimer();
    staged = null;
    stagedFen = "";
    pending = null;
    records.value = {};
    lastRatedPly.value = -1;
    epoch++;
  }

  /**
   * 这一手要不要评级。
   * - 连线对战中（status === "linked"）：双方都是真人在走，一律评级，不看来源；
   * - user：手动点棋盘（含观战模式的本地推演），算我方；
   * - engine：你点的出着 / 换着（oneShotSide 对得上）算我方；没连线时引擎就是电脑对手，不评级；
   * - link：连线没连上时的同步着法，不评级。
   * 注：状态只看「真正连上并识别到盘面」的 linked，不把 picking（正在点目标窗口）算进去。
   */
  function isMine(source: MoveSource, red: boolean): boolean {
    const link = useLinkStore();
    if (link.status === "linked") return true;
    if (source === "user") return true;
    if (source === "link") return false;
    const side: Side = red ? "red" : "black";
    return game.oneShotSide === side;
  }

  /** 落子前调用：趁引擎还在算「你面临的那个局面」，把基准分留下来 */
  function capture(fen: string) {
    staged = null;
    stagedFen = fen;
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

  /** 落子失败时收摊：丢掉这次没算完的基准，已经记下的评价不动 */
  function drop() {
    staged = null;
  }

  /**
   * 上一手还在等分就先把 pending 让出来：交给补搜队列，等不到就算了，
   * 绝不因为「你走得快」把上一手的分直接扔掉。
   */
  function releaseStale() {
    const stale = pending;
    if (!stale) return;
    pending = null;
    clearTimer();
    void stepRate(stale.ply, stale.mv, stale.red, stale.fenBefore, stale.afterFen);
  }

  function write(ply: number, mv: string, red: boolean, text: string, tone: GlyphTone) {
    if (!Number.isFinite(ply) || ply < 0 || !text) return;
    // 结果回来时这手已经被悔掉了：不入表，免得和后面的同号着一手混在一起
    if (game.history.length < ply + 1) return;
    records.value = { ...records.value, [ply]: { ply, mv, red, text, tone } };
  }

  /** 落子成功后调用：旧角标先撤，等引擎给出新局面的分再定档 */
  function begin(ply: number, mv: string, afterFen: string, red: boolean) {    clearTimer();
    lastRatedPly.value = ply;
    releaseStale();
    const before = staged;
    staged = null;
    const fenBefore = stagedFen;
    stagedFen = afterFen;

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
    lastRatedPly.value = ply;
    releaseStale();
    pending = null;
    staged = null;
    write(ply, mv, red, CLASS_TEXT.best, CLASS_TONE.best);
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
    const mark = epoch;
    try {
      const rate = await reviewIpc.rate({
        beforeCp: job.before.cp,
        beforeMate: job.before.mate,
        afterCp: line.scoreCp ?? null,
        afterMate: line.scoreMate ?? null,
        best: job.before.bestMv === job.mv,
        limits: useSettingsStore().review.limits
      });
      if (mark !== epoch) return;
      write(job.ply, job.mv, job.red, CLASS_TEXT[rate.class], CLASS_TONE[rate.class]);
    } catch {
      // 算不出来这一步就不标，不编一个出来
    }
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
    const mark = epoch;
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
      if (mark !== epoch) return;
      write(ply, mv, red, CLASS_TEXT[rate.class], CLASS_TONE[rate.class]);
    } catch {
      // busy / 引擎起不来：这一步就没有角标，不编一个出来
    }
  }

  // 引擎每吐一批结果就试着定档（watch 只关心局面与首行深度）
  watch(
    () => [engine.searchFen, engine.lines.length, engine.lines[0]?.depth ?? 0],
    () => void settle(false)
  );

  // 换局面 / 新开一局 / 载入棋谱：整张表一起作废
  watch(() => game.startFen, () => reset());

  // 悔棋、重开：被悔掉的半回合连同它的评价一起删掉
  watch(
    () => game.historyVersion,
    () => {
      const len = game.history.length;
      const cur = records.value;
      const stale = Object.keys(cur)
        .map((k) => Number(k))
        .filter((k) => k >= len);
      if (stale.length) {
        const next = { ...cur };
        for (const k of stale) delete next[k];
        records.value = next;
      }
      if (pending && pending.ply >= len) {
        pending = null;
        clearTimer();
      }
      if (lastRatedPly.value >= len) lastRatedPly.value = -1;
    }
  );

  /** 落点格上是否还是走这手的那颗子：被吃掉后就不该再挂角标 */
  function occupantOk(g: Rated): boolean {
    const cell = endCell(g.mv);
    if (!cell) return false;
    const ch = game.rows[cell.y]?.charAt(cell.x) ?? " ";
    if (ch === " ") return false;
    const red = ch >= "A" && ch <= "Z";
    return red === g.red;
  }

  /** 表里半回合最大的那一手（只用于棋盘角标的候选） */
  const latest = computed<Rated | null>(() => {
    let best: Rated | null = null;
    for (const rec of Object.values(records.value)) {
      if (!best || rec.ply > best.ply) best = rec;
    }
    return best;
  });

  /**
   * 棋盘角标：只画「最近评过级的那一手」，一手一个。
   * 有新的一手被评级时旧角标就撤掉（还没算出新分时留空）。
   * 非连线对局里对方是电脑，不评级，所以角标一直挂到我下一手；
   * 连线对战时双方都是真人、都评级，角标就跟着最新一步走。
   * 跳步回看（不在最新局面）或那颗子被吃掉时隐藏。
   */
  const glyph = computed<BoardGlyph | null>(() => {
    const g = latest.value;
    if (!g) return null;
    if (g.ply !== lastRatedPly.value) return null;
    if (game.history.length < g.ply + 1) return null;
    if (!nav.atEnd) return null;
    if (!occupantOk(g)) return null;
    const cell = endCell(g.mv);
    if (!cell) return null;
    return { x: cell.x, y: cell.y, text: g.text, tone: g.tone };
  });

  /** 棋谱列表里同一行显示的符号：算过的每一手都留在这里，可以一直显示 */
  function listGlyph(ply: number): { text: string; tone: GlyphTone } | null {
    const rec = records.value[ply];
    if (!rec) return null;
    if (game.history.length < ply + 1) return null;
    return { text: rec.text, tone: rec.tone };
  }

  return {
    records,
    glyph,
    listGlyph,
    isMine,
    capture,
    begin,
    markBest,
    drop,
    reset
  };
});
