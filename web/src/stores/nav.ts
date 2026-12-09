import { defineStore } from "pinia";
import { computed, ref, watch } from "vue";
import { useGameStore, type SessionSnapshot } from "./game";
import { useLinkStore } from "./link";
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

  /** 当前对局的历史回看正在推演（可走子 / 引擎执子），和打开棋谱的只读回放区分开 */
  const trialing = computed(() => game.replayMode && game.trialMode);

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
      // 回到最新局面：推演中要按连线实战线重建，不能拿回看前的旧快照覆盖（实战可能已经又走了几步）
      await exitTrial();
      liveCursor.value = game.history.length - 1;
      return;
    }

    // 保存完整评分：回放后曲线仍显示全部着法，只移动当前步标记
    ensureSnapshot();
    const fullScores = liveSnapshot ? [...liveSnapshot.scores] : [...game.scores];
    const fen = liveSnapshot?.startFen ?? game.startFen;
    // 自动走子连线时不能让人改盘面（后端会照着本地局面去点窗口），其余情况回看即可推演
    const link = useLinkStore();
    const trial = !(link.running && link.mode === "auto");
    await game.loadReplay(fen, history.value.slice(0, next + 1), trial);
    if (!game.error) {
      // 推演里引擎可能已经抢着走了一步：评分数组按当前着法长度补齐，别让曲线错位
      const need = game.history.length + 1;
      game.scores =
        need > fullScores.length
          ? [...fullScores, ...new Array<number | null>(need - fullScores.length).fill(null)]
          : fullScores;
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

  /**
   * 回到最新实战局面：连接在跑就用连线维护的实战线重建，否则直接还原进入回看前的快照。
   * 两边共用这一个出口，侧栏「回实战」按钮和 Esc 都走它。
   */
  async function exitTrial() {
    stopPlay();
    const link = useLinkStore();
    if (link.deviated) {
      // 连线不断，棋盘落回扫描出来的实战局面
      await link.exitDeviation();
      reset();
      return;
    }
    if (manual.open || !liveSnapshot) return;
    const snap = liveSnapshot;
    liveSnapshot = null;
    game.restoreSession(snap);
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
    trialing,
    stopPlay,
    togglePlay,
    cycleSpeed,
    jump,
    step,
    first,
    last,
    prev,
    next,
    reset,
    exitTrial
  };
});
