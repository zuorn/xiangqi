import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { inTauri } from "../services/ipc";
import {
  reviewIpc,
  type MoveBadge,
  type MoveClass,
  type ReviewedMove,
  type ReviewDone,
  type ReviewMode,
  type SideStat
} from "../services/review";
import { useEngineStore } from "./engine";
import { useGameStore } from "./game";
import { useManualStore } from "./manual";
import { useNavStore } from "./nav";
import { useSettingsStore } from "./settings";

export type GlyphTone = "good" | "warn" | "bad" | "book";

export interface BoardGlyph {
  x: number;
  y: number;
  text: string;
  tone: GlyphTone;
}

const MODE_KEY = "ui.reviewMode";

function loadMode(): ReviewMode {
  const saved = localStorage.getItem(MODE_KEY);
  return saved === "quick" || saved === "thorough" ? saved : "standard";
}

/** 引擎着法 `a0a1` 的终点（棋盘逻辑坐标）。 */
export function endCell(mv: string): { x: number; y: number } | null {
  if (mv.length < 4) return null;
  const x = mv.charCodeAt(2) - 97;
  const y = 9 - Number(mv[3]);
  if (x < 0 || x > 8 || !Number.isFinite(y) || y < 0 || y > 9) return null;
  return { x, y };
}

export const CLASS_TEXT: Record<MoveClass, string> = {
  best: "★",
  excellent: "优",
  good: "✓",
  inaccuracy: "?!",
  mistake: "?",
  blunder: "??",
  missedWin: "×"
};

export const CLASS_TONE: Record<MoveClass, GlyphTone> = {
  best: "good",
  excellent: "good",
  good: "good",
  inaccuracy: "warn",
  mistake: "bad",
  blunder: "bad",
  missedWin: "bad"
};

const BADGE_TEXT: Record<MoveBadge, string> = {
  brilliant: "!!",
  great: "!",
  book: "谱",
  miss: "×",
  slow: "慢"
};

const BADGE_TONE: Record<MoveBadge, GlyphTone> = {
  brilliant: "good",
  great: "good",
  book: "book",
  miss: "bad",
  slow: "warn"
};

export const useReviewStore = defineStore("review", () => {
  const engine = useEngineStore();
  const game = useGameStore();
  const manual = useManualStore();
  const nav = useNavStore();

  const open = ref(false);
  const running = ref(false);
  const mode = ref<ReviewMode>(loadMode());
  const scanned = ref(0);
  const total = ref(0);
  const items = ref<ReviewedMove[]>([]);
  const red = ref<SideStat | null>(null);
  const black = ref<SideStat | null>(null);
  const error = ref("");
  const source = ref<{ fen: string; moves: string[] } | null>(null);

  let wiring: Promise<void> | null = null;

  /** 事件监听只注册一次；返回 Promise 是为了在 start 之前确保监听已就绪，避免漏掉首批 scan。 */
  function wire(): Promise<void> {
    if (wiring) return wiring;
    wiring = (async () => {
      if (!inTauri()) return;
      await Promise.all([
        reviewIpc.onScan((scan) => {
          scanned.value = scan.done;
          total.value = scan.total;
        }),
        reviewIpc.onProgress((progress) => {
          scanned.value = progress.completed;
          total.value = progress.total;
          items.value = [...items.value, progress.item];
        }),
        reviewIpc.onDone((done: ReviewDone) => {
          items.value = done.items;
          red.value = done.red;
          black.value = done.black;
          running.value = false;
          scanned.value = done.items.length;
        }),
        reviewIpc.onError((message) => {
          error.value = message;
          running.value = false;
        })
      ]);
    })();
    return wiring;
  }

  function setMode(next: ReviewMode) {
    mode.value = next;
    localStorage.setItem(MODE_KEY, next);
  }

  function openPanel() {
    open.value = true;
  }

  function closePanel() {
    open.value = false;
  }

  /** 新建棋盘 / 开引擎时收掉面板：正在跑的任务一并取消，别留在后台烧 CPU */
  function dismiss() {
    if (!open.value && !running.value) return;
    open.value = false;
    if (running.value) void cancel();
  }

  function clear() {
    items.value = [];
    red.value = null;
    black.value = null;
    scanned.value = 0;
    total.value = 0;
    error.value = "";
    source.value = null;
  }

  async function start() {
    if (running.value) return;
    if (!inTauri()) {
      error.value = "analysis_unavailable";
      open.value = true;
      return;
    }
    const cfg = engine.selectedConfig;
    if (!cfg) {
      error.value = "no_engine";
      open.value = true;
      return;
    }
    const src = manual.open
      ? { fen: manual.fen, moves: manual.nodes.map((n) => n.mv) }
      : { fen: game.startFen, moves: game.history.slice() };
    if (!src.fen || src.moves.length === 0) {
      error.value = "empty_game";
      open.value = true;
      return;
    }

    await wire();
    open.value = true;
    clear();
    running.value = true;
    source.value = src;
    // 复盘要独占引擎：先停掉实时分析，避免两个会话抢 CPU、界面来回跳
    try {
      await engine.stop(false);
    } catch {
      // 实时分析本来就没跑，停不掉也无所谓
    }
    try {
      await reviewIpc.start({
        fen: src.fen,
        moves: src.moves,
        enginePath: cfg.path,
        options: cfg.options ?? {},
        protocol: cfg.protocol,
        mode: mode.value,
        limits: useSettingsStore().review.limits
      });
    } catch (e) {
      running.value = false;
      error.value = String(e ?? "review_failed");
    }
  }

  async function cancel() {
    if (!running.value) return;
    try {
      await reviewIpc.cancel();
    } finally {
      running.value = false;
      scanned.value = items.value.length;
    }
  }

  /** 某一手的复盘结果（按 ply 查找，容忍中间个别局面分析失败） */
  function at(ply: number): ReviewedMove | null {
    return items.value.find((m) => m.ply === ply) ?? null;
  }

  /** 棋子右上角的角标；没有分析结果、或棋谱换了 / 已回到别的对局时不返回 */
  function glyphFor(ply: number): BoardGlyph | null {
    if (ply < 0 || !source.value) return null;
    const current = manual.open ? manual.nodes : game.history;
    if (source.value.moves.length !== current.length) return null;
    const item = at(ply);
    if (!item) return null;
    const cell = endCell(item.mv);
    if (!cell) return null;
    const text = item.badge ? BADGE_TEXT[item.badge] : CLASS_TEXT[item.class];
    const tone = item.badge ? BADGE_TONE[item.badge] : CLASS_TONE[item.class];
    return { ...cell, text, tone };
  }

  const glyph = computed(() => glyphFor(nav.cursor));

  const progress = computed(() =>
    total.value > 0 ? Math.round((scanned.value / total.value) * 100) : 0
  );

  const problemCount = computed(
    () => items.value.filter((m) => m.class === "blunder" || m.class === "mistake").length
  );

  const hasResult = computed(() => items.value.length > 0);

  return {
    open,
    running,
    mode,
    scanned,
    total,
    items,
    red,
    black,
    error,
    source,
    glyph,
    progress,
    problemCount,
    hasResult,
    setMode,
    openPanel,
    closePanel,
    dismiss,
    clear,
    start,
    cancel,
    at,
    glyphFor
  };
});
