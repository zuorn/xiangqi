import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { inTauri } from "../services/ipc";
import { reviewIpc, type MoveClass } from "../services/review";
import { CLASS_TEXT, CLASS_TONE, endCell, type BoardGlyph, type GlyphTone } from "./review";
import { useEngineStore } from "./engine";
import { useGameStore, type MoveSource, type Side } from "./game";
import { useLinkStore } from "./link";
import { useNavStore } from "./nav";
import { useSettingsStore } from "./settings";

/** 定档深度：8 层。实测皮卡鱼同一局面 8 层与 18 层只差 1–4cp（<1 个胜率点），
 *  跨不过任何一条档位边界，再往上加层数是纯花时间。前后两边必须同档 */
const MIN_AFTER_DEPTH = 8;
/** 走前基准同门槛，保持「基准与结果一个档」 */
const MIN_BEFORE_DEPTH = 8;
/** 2 秒兜底时能接受的最低深度：不到就宁可改走补搜，也不拿浅分定档。
 *  比正式门槛低一点，是因为现成的 6–7 层分只差不到 1 个点，比重新起进程补搜划算 */
const MIN_FORCE_DEPTH = 6;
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

/** 一手待补搜的活：排在队列里，同一时刻只跑一个 */
interface QueueStep {
  ply: number;
  mv: string;
  red: boolean;
  fenBefore: string;
  afterFen: string;
  /** 预搜好的走前基准：有它就只补搜走后一个局面 */
  before?: WarmBefore;
}

/** 预搜缓存：分析没开时，趁用户思考先把走前局面算好（按 FEN 索引） */
interface WarmBefore {
  fen: string;
  cp: number | null;
  mate: number | null;
  bestMv: string | null;
}

/** 一手已经算出来的评价：棋盘角标、棋谱列表与辅助走子的判定共用同一份数据 */
export interface Rated {
  ply: number;
  mv: string;
  red: boolean;
  text: string;
  tone: GlyphTone;
  /** 档位原始标识：辅助走子据此决定放行还是拦下来 */
  cls: MoveClass;
  /** 相对走前的胜率损失（百分点）；补搜失败或杀棋路径可能为空 */
  loss: number | null;
  /** 走前局面的引擎首选，弹窗里提示「本来该走哪一手」 */
  bestMv: string | null;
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
  /** 预搜缓存与在飞标记：结果只对同 FEN 的那一手有效 */
  let warmBefore: WarmBefore | null = null;
  let prewarming = false;
  let prewarmSeq = 0;
  /** 补搜队列：同一时刻只跑一个，还在排队的旧任务会被更新的一手顶掉 */
  let queued: QueueStep | null = null;
  let queueBusy = false;
  /** 只在换棋谱 / 新开局 / 悔棋时自增：异步结果回来时据它判断这手还算不算数 */
  let epoch = 0;
  /** 辅助走子在这里等「这一手评完了」；超时、悔棋、重开都会把它清空 */
  const waiters = new Map<number, (rec: Rated | null) => void>();

  function flushWaiters(rec: Rated | null) {
    if (!waiters.size) return;
    const list = [...waiters.values()];
    waiters.clear();
    for (const fn of list) fn(rec);
  }

  function clearTimer() {
    if (settleTimer != null) window.clearTimeout(settleTimer);
    settleTimer = null;
  }

  function reset() {
    clearTimer();
    staged = null;
    stagedFen = "";
    pending = null;
    queued = null;
    warmBefore = null;
    prewarmSeq++;
    records.value = {};
    lastRatedPly.value = -1;
    epoch++;
    flushWaiters(null);
  }

  /**
   * 预搜走前局面（辅助走子连线中，轮到用户走时调用）。
   * 分析开着时走实时定档，不需要预搜；闸门被占（busy）就直接放弃——
   * 预搜只是锦上添花，落子时没有基准就退回双局面补搜，不会更差。
   */
  async function prewarm(fen: string) {
    if (!inTauri() || !fen) return;
    const cfg = engine.selectedConfig;
    if (!cfg || engine.analyzing) return;
    if (warmBefore?.fen === fen || prewarming) return;
    prewarming = true;
    const seq = ++prewarmSeq;
    const mark = epoch;
    try {
      const r = await reviewIpc.probe({
        fen,
        enginePath: cfg.path,
        options: cfg.options ?? {},
        protocol: cfg.protocol,
        depth: 8
      });
      if (seq !== prewarmSeq || mark !== epoch) return;
      warmBefore = { fen, cp: r.cp, mate: r.mate, bestMv: r.bestMv };
      if (import.meta.env.DEV) {
        console.debug("[live-review] 预搜就绪", { fen, cp: r.cp, mate: r.mate });
      }
    } catch {
      // busy / 被打断 / 引擎起不来：都不影响主路径
    } finally {
      prewarming = false;
    }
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
    stepRate(stale.ply, stale.mv, stale.red, stale.fenBefore, stale.afterFen);
  }

  function write(
    ply: number,
    mv: string,
    red: boolean,
    text: string,
    tone: GlyphTone,
    cls: MoveClass,
    extra?: { loss?: number | null; bestMv?: string | null }
  ) {
    if (!Number.isFinite(ply) || ply < 0 || !text) return;
    // 结果回来时这手已经被悔掉了：不入表，免得和后面的同号着一手混在一起
    if (game.history.length < ply + 1) return;
    const rec: Rated = {
      ply,
      mv,
      red,
      text,
      tone,
      cls,
      loss: extra?.loss ?? null,
      bestMv: extra?.bestMv ?? null
    };
    records.value = { ...records.value, [ply]: rec };
    const waiter = waiters.get(ply);
    if (waiter) {
      waiters.delete(ply);
      waiter(rec);
    }
  }

  /**
   * 等某一手评完（辅助走子用）。
   * 超时返回 null，交给调用方按「拿不到评分」处理，不编一个档位出来。
   */
  /**
   * 评分出分后点亮评估条：辅助走子默认不开引擎分析，改由走子评分提供局面分。
   * rate 的胜率是本方视角，先翻成红方视角再换成 cp，和 EvalBar 的 sigmoid 同口径。
   */
  function publishEval(ply: number, red: boolean, winMover: number | null) {
    if (winMover == null) return;
    const winRed = red ? winMover : 100 - winMover;
    const p = Math.max(0.001, Math.min(0.999, winRed / 100));
    game.setScore(ply + 1, Math.round(400 * Math.log(p / (1 - p))));
  }

  function waitRate(ply: number, timeoutMs: number): Promise<Rated | null> {
    const done = records.value[ply];
    if (done) return Promise.resolve(done);
    return new Promise((resolve) => {
      const timer = window.setTimeout(() => {
        waiters.delete(ply);
        resolve(null);
      }, Math.max(0, timeoutMs));
      waiters.set(ply, (rec) => {
        window.clearTimeout(timer);
        resolve(rec);
      });
    });
  }

  /** 落子成功后调用：旧角标先撤，等引擎给出新局面的分再定档 */
  function begin(ply: number, mv: string, afterFen: string, red: boolean) {
    clearTimer();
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
    // 用户一落子，还在跑的预搜立刻打断，给正式评分腾出会话与闸门
    if (prewarming) void reviewIpc.probeCancel().catch(() => {});
    // 分析没开但预搜命中：带上走前基准，只补搜走后一个局面（约 0.3–0.6 秒）
    const warm = warmBefore && warmBefore.fen === fenBefore ? warmBefore : undefined;
    warmBefore = null;
    stepRate(ply, mv, red, fenBefore, afterFen, warm);
  }

  /** 走成杀棋：不用等引擎，直接算最佳 */
  function markBest(ply: number, mv: string, red: boolean) {
    clearTimer();
    lastRatedPly.value = ply;
    releaseStale();
    pending = null;
    staged = null;
    write(ply, mv, red, CLASS_TEXT.best, CLASS_TONE.best, "best", { loss: 0 });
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
        stepRate(job.ply, job.mv, job.red, job.fenBefore, job.afterFen);
      }
      return;
    }
    const depth = line.depth ?? 0;
    if (!force && depth < MIN_AFTER_DEPTH) return;
    // 兜底时刻引擎只搜到浅层：这个分和走前的基准不同档，宁可补搜也不用它
    if (force && depth < MIN_FORCE_DEPTH) {
      pending = null;
      clearTimer();
      stepRate(job.ply, job.mv, job.red, job.fenBefore, job.afterFen);
      return;
    }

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
      if (import.meta.env.DEV) {
        console.debug("[live-review] 实时定档", {
          ply: job.ply,
          mv: job.mv,
          beforeDepth: job.before.depth,
          afterDepth: depth,
          loss: rate.loss,
          class: rate.class
        });
      }
      write(job.ply, job.mv, job.red, CLASS_TEXT[rate.class], CLASS_TONE[rate.class], rate.class, {
        loss: rate.loss,
        bestMv: job.before.bestMv
      });
      publishEval(job.ply, job.red, rate.after);
    } catch {
      // 算不出来这一步就不标，不编一个出来
    }
  }

  /** 补搜入口：只入队，真正的会话启动交给 drainStepQueue 串行处理 */
  function stepRate(
    ply: number,
    mv: string,
    red: boolean,
    fenBefore: string,
    afterFen: string,
    before?: WarmBefore
  ) {
    queued = { ply, mv, red, fenBefore, afterFen, before };
    void drainStepQueue();
  }

  /** 排队的旧任务被新的一手顶掉就够了，没必要把过期着法挨个算一遍 */
  async function drainStepQueue() {
    if (queueBusy) return;
    queueBusy = true;
    try {
      while (queued) {
        const job = queued;
        queued = null;
        await runStepRate(job);
      }
    } finally {
      queueBusy = false;
    }
  }

  async function runStepRate(job: QueueStep) {
    const cfg = engine.selectedConfig;
    if (!inTauri() || !cfg) return;
    const mark = epoch;
    // 后端同一时刻只允许一个补搜会话，被撞上就退让一次再试，
    // 否则连走两手时第二手会直接空手（拆了闸门又会把引擎进程堆起来）
    for (let attempt = 0; attempt < 2; attempt++) {
      if (mark !== epoch) return;
      try {
        const rate = await reviewIpc.stepRate({
          fenBefore: job.fenBefore,
          fenAfter: job.afterFen,
          mv: job.mv,
          enginePath: cfg.path,
          options: cfg.options ?? {},
          protocol: cfg.protocol,
          depth: 8,
          limits: useSettingsStore().review.limits,
          before: job.before
            ? { cp: job.before.cp, mate: job.before.mate, bestMv: job.before.bestMv }
            : null
        });
        if (mark !== epoch) return;
        if (import.meta.env.DEV) {
          console.debug("[live-review] 补搜定档", {
            ply: job.ply,
            mv: job.mv,
            loss: rate.loss,
            class: rate.class,
            single: !!job.before
          });
        }
        write(job.ply, job.mv, job.red, CLASS_TEXT[rate.class], CLASS_TONE[rate.class], rate.class, {
          loss: rate.loss,
          bestMv: job.before?.bestMv ?? null
        });
        publishEval(job.ply, job.red, rate.after);
        return;
      } catch (e) {
        // 只对「闸门被占」重试一次；引擎起不来、局面非法之类的直接放弃
        if (String(e) === "busy" && attempt === 0) {
          await new Promise((resolve) => window.setTimeout(resolve, 400));
          continue;
        }
        return;
      }
    }
  }

  // 引擎每吐一批结果就试着定档（watch 只关心局面与首行深度）
  watch(
    () => [engine.searchFen, engine.lines.length, engine.lines[0]?.depth ?? 0],
    () => void settle(false)
  );

  // 换局面 / 新开一局 / 载入棋谱：整张表一起作废
  watch(() => game.startFen, () => reset());

  // 悔棋、重开、载入：被悔掉的半回合连同它的评价一起删掉
  let lastHistoryLen = 0;
  watch(
    () => game.historyVersion,
    () => {
      const len = game.history.length;
      // 新落子只会让长度变大；长度没变或变短 = 悔棋 / 重开 / 载入。
      // 只有这种「往回走」的情况才作废飞行中的异步结果，
      // 否则连走时（每落一子 historyVersion 也自增）会把上一手的分全部作废掉。
      const rewound = len <= lastHistoryLen;
      lastHistoryLen = len;
      if (rewound) {
        epoch++;
        staged = null;
        stagedFen = "";
        queued = null;
        warmBefore = null;
        prewarmSeq++;
        if (prewarming) void reviewIpc.probeCancel().catch(() => {});
        flushWaiters(null);
      }
      const cur = records.value;
      const stale = Object.keys(cur)
        .map((k) => Number(k))
        .filter((k) => k >= len);
      if (stale.length) {
        const next = { ...cur };
        for (const k of stale) delete next[k];
        records.value = next;
      }
      if (pending && (rewound || pending.ply >= len)) {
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
    reset,
    waitRate,
    prewarm
  };
});
