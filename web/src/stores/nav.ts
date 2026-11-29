import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { useGameStore, type SessionSnapshot } from "./game";
import { useManualStore } from "./manual";

const SPEEDS = [500, 1000, 1500, 2000];

export const useNavStore = defineStore("nav", () => {
  const game = useGameStore();
  const manual = useManualStore();

  // 当前对局回放游标：-1 为初始局面，length-1 为最新局面
  const liveCursor = ref(-1);
  let liveSnapshot: SessionSnapshot | null = null;

  const playing = ref(false);
  const speedIndex = ref(
    Math.max(0, Math.min(SPEEDS.length - 1, Number(localStorage.getItem("ui.navSpeed") ?? 1)))
  );
  let playTimer: number | null = null;

  const history = computed(() => liveSnapshot?.history ?? game.history);
  const total = computed(() =>
    manual.open ? manual.nodes.length : history.value.length
  );
  const cursor = computed(() => (manual.open ? manual.cursor : liveCursor.value));
  const atStart = computed(
    () => !game.ready || total.value === 0 || cursor.value <= -1
  );
  const atEnd = computed(
    () => !game.ready || total.value === 0 || cursor.value >= total.value - 1
  );
  const interval = computed(() => SPEEDS[speedIndex.value]);

  function stopPlay() {
    if (playTimer != null) window.clearInterval(playTimer);
    playTimer = null;
    playing.value = false;
  }

  function startPlay() {
    if (playing.value || total.value === 0 || atEnd.value) return;
    playing.value = true;
    playTimer = window.setInterval(() => void step(1), interval.value);
  }

  function togglePlay() {
    if (playing.value) stopPlay();
    else startPlay();
  }

  function cycleSpeed() {
    speedIndex.value = (speedIndex.value + 1) % SPEEDS.length;
    localStorage.setItem("ui.navSpeed", String(speedIndex.value));
    if (playing.value) {
      stopPlay();
      startPlay();
    }
  }

  function ensureSnapshot() {
    if (!manual.open && !liveSnapshot) liveSnapshot = game.snapshotSession();
  }

  async function jump(target: number) {
    if (!game.ready || total.value === 0) return;
    const next = Math.max(-1, Math.min(target, total.value - 1));

    if (manual.open) {
      // loadReplay 会清空评分；保留整条曲线，只移动当前步标记
      const nodeScores = [null, ...manual.nodes.map((n) => n.score)];
      await manual.jump(next);
      game.scores = nodeScores;
      return;
    }

    if (next >= total.value - 1) {
      if (game.replayMode && liveSnapshot) {
        game.restoreSession(liveSnapshot);
        liveSnapshot = null;
      }
      liveCursor.value = total.value - 1;
      return;
    }

    // 保存完整评分：回放后曲线仍显示全部着法，只移动当前步标记
    ensureSnapshot();
    const fullScores = liveSnapshot ? [...liveSnapshot.scores] : [...game.scores];
    const fen = liveSnapshot?.startFen ?? game.startFen;
    await game.loadReplay(fen, history.value.slice(0, next + 1));
    if (!game.error) {
      game.scores = fullScores;
      liveCursor.value = next;
    }
  }

  async function step(delta: number) {
    if (delta < 0 && atStart.value) {
      stopPlay();
      return;
    }
    if (delta > 0 && atEnd.value) {
      stopPlay();
      return;
    }
    await jump(cursor.value + delta);
  }

  function first() {
    stopPlay();
    void jump(-1);
  }
  function last() {
    stopPlay();
    void jump(total.value - 1);
  }
  function prev() {
    stopPlay();
    void step(-1);
  }
  function next() {
    stopPlay();
    void step(1);
  }

  function reset() {
    stopPlay();
    liveSnapshot = null;
    liveCursor.value = game.history.length - 1;
  }

  watch(
    () => game.historyVersion,
    () => {
      if (game.replayMode) return;
      reset();
    }
  );
  watch(
    () => manual.open,
    (open) => {
      stopPlay();
      if (!open) reset();
    }
  );

  return {
    playing,
    speedIndex,
    interval,
    total,
    cursor,
    atStart,
    atEnd,
    stopPlay,
    togglePlay,
    cycleSpeed,
    jump,
    step,
    first,
    last,
    prev,
    next,
    reset
  };
});
