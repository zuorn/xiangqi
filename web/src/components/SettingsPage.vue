<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { REVIEW_LEVELS, useSettingsStore } from "../stores/settings";
import { isSoundEnabled, setSoundEnabled } from "../services/sound";
import {
  speechSupported,
  listSystemVoices,
  speakMove,
  type SpeakOptions
} from "../services/speech";
import { useEngineStore } from "../stores/engine";
import { useGameStore } from "../stores/game";
import { useLinkStore, DEFAULT_LINK_SETTINGS } from "../stores/link";
import { useUpdateStore } from "../stores/update";
import { inTauri } from "../services/ipc";
import {
  SHORTCUT_DEFS,
  SHORTCUT_GROUPS,
  comboLabel,
  type ShortcutDef
} from "../services/shortcuts";
import { boardSkinById, boardStyleOf, boardThemeById } from "../services/boardTheme";
import { pieceSkinById, pieceStyleOf, pieceThemeById } from "../services/pieceTheme";
import type {
  AnimateSpeed,
  SketchColor,
  SketchWidth
} from "../stores/settings";
import BoardPreviewCanvas from "./BoardPreviewCanvas.vue";
import SkinPickerDialog from "./SkinPickerDialog.vue";

/** 棋子卡片缩略图：与换棋子弹窗的卡片取景、摆位完全一致（帅 3 列 / 将 5 列，第 1 行居中）。 */
const PIECE_PREVIEW_PIECES: Array<[string, number, number]> = [
  ["K", 3, 1],
  ["k", 5, 1]
];

const emit = defineEmits<{ close: [] }>();

const props = defineProps<{
  initialTab?: "board" | "engine" | "arrows" | "review" | "link" | "about" | "shortcuts" | "sound";
}>();

const prefs = useSettingsStore();
const engine = useEngineStore();
const game = useGameStore();
const link = useLinkStore();
const updates = useUpdateStore();

type TabId = "board" | "engine" | "arrows" | "review" | "link" | "about" | "shortcuts" | "sound";

const tabs: { id: TabId; label: string; hint: string; color: string; icon: string }[] = [
  { id: "board", label: "棋盘与棋子", hint: "棋盘、棋子主题", color: "#d9813f", icon: "board" },
  { id: "engine", label: "引擎设置", hint: "引擎、思考时间、深度", color: "#2f7de1", icon: "chip" },
  { id: "arrows", label: "箭头与标记", hint: "推演箭头、颜色与粗细", color: "#c2622e", icon: "arrow" },
  { id: "review", label: "走子评分", hint: "灵敏度、角标与辅助", color: "#3f8f6b", icon: "chart" },
  { id: "link", label: "连线设置", hint: "扫描与点击节奏", color: "#2c8a79", icon: "cursor" },
  { id: "sound", label: "声音", hint: "落子音效与着法朗读", color: "#8a6bbf", icon: "sound" },
  { id: "shortcuts", label: "键盘快捷键", hint: "翻谱、引擎、棋局与显示", color: "#5b6ee1", icon: "keyboard" },
  { id: "about", label: "关于", hint: "版本与更新", color: "#7c5cdb", icon: "info" }
];

/** 按分组聚合快捷键定义，供设置列表逐组渲染 */
const shortcutGroups = SHORTCUT_GROUPS.map((g) => ({
  ...g,
  items: SHORTCUT_DEFS.filter((d) => d.group === g.id)
}));

function shortcutCombo(def: ShortcutDef): string[] {
  const combo = prefs.shortcuts.bindings[def.id] ?? def.combo;
  return comboLabel(combo);
}

const active = ref<TabId>(props.initialTab ?? "board");
const busy = ref(false);
const linkDraft = reactive({ ...link.settings });
const soundOn = ref(isSoundEnabled());

function toggleSound(on: boolean) {
  soundOn.value = on;
  setSoundEnabled(on);
}

/* ---------------- 声音（音效 + 着法朗读） ---------------- */

const speechOk = ref(speechSupported());
const systemVoices = ref<SpeechSynthesisVoice[]>([]);
const previewing = ref(false);
const speechError = ref("");

function refreshVoices() {
  systemVoices.value = listSystemVoices();
}

onMounted(() => {
  refreshVoices();
  // 语音列表异步加载：voiceschanged 后再刷一次
  if (typeof window !== "undefined" && window.speechSynthesis) {
    window.speechSynthesis.onvoiceschanged = () => refreshVoices();
  }
});

/** 可选音色：跟随界面时列出中文音色，否则列全部；标注本机 / 需联网。 */
const speechVoiceOptions = computed(() => {
  const pref = prefs.speech;
  const zh = systemVoices.value.filter((v) => /^zh/i.test(v.lang));
  const pool = pref.lang === "auto" && zh.length ? zh : systemVoices.value;
  return pool.map((v) => ({
    uri: v.voiceURI,
    name: v.name,
    offline: v.localService,
    lang: v.lang
  }));
});

function setSpeechEnabled(on: boolean) {
  prefs.setSpeech({ enabled: on });
  if (!on) speechError.value = "";
}

function setSpeechPatch(patch: Partial<typeof prefs.speech>) {
  prefs.setSpeech(patch);
}

/** 试听当前朗读配置；失败给出可读原因。 */
async function previewSpeech() {
  const pref = prefs.speech;
  if (!speechOk.value) {
    speechError.value = "当前环境不支持系统语音朗读";
    return;
  }
  speechError.value = "";
  previewing.value = true;
  const opts: SpeakOptions = {
    lang: pref.lang === "auto" ? "zh-CN" : pref.lang,
    voiceUri: pref.voiceUri,
    rate: pref.rate,
    startTimeoutMs: 3000
  };
  try {
    const res = await speakMove("车八进七，马二进三，炮二平五", opts);
    if (!res.spoken) {
      speechError.value = previewFailureText(res.reason);
    }
  } catch {
    speechError.value = "暂时无法朗读，请重新读取音色后再试";
  } finally {
    previewing.value = false;
  }
}

function previewFailureText(reason?: string): string {
  switch (reason) {
    case "unsupported":
      return "当前环境不支持系统语音朗读";
    case "no-voice":
      return "找不到该语言的音色，可在系统语音设置中安装后重试";
    case "not-started":
    case "timeout":
      return "系统语音尚未回应，请重试";
    case "cancelled":
      return "朗读已被打断";
    default:
      return "暂时无法朗读，请重新读取音色后再试";
  }
}

function resetSpeech() {
  prefs.resetSpeech();
  speechError.value = "";
}

onMounted(() => {
  // 浏览器预览时没有 Tauri 后端，跳过引擎列表刷新
  if (inTauri()) void engine.refresh();
  window.addEventListener("keydown", onKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
  if (typeof window !== "undefined" && window.speechSynthesis) {
    window.speechSynthesis.onvoiceschanged = null;
  }
});

function onKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") close();
}

function close() {
  emit("close");
}

/* ---------------- 棋盘与棋子 ---------------- */

function setBoard(patch: {
  tips?: boolean;
  animateSpeed?: AnimateSpeed;
  showThreat?: boolean;
  moveHints?: boolean;
  coords?: boolean;
  haloStrength?: number;
  haloWidth?: number;
  sketchArrows?: boolean;
  sketchColor?: SketchColor;
  sketchWidth?: SketchWidth;
}) {
  prefs.setBoard(patch);
}

/** 光晕深浅滑块：0–100，写入即落盘。 */
function onHaloStrength(e: Event) {
  const raw = Number((e.target as HTMLInputElement).value);
  if (!Number.isFinite(raw)) return;
  setBoard({ haloStrength: Math.min(100, Math.max(0, Math.round(raw))) });
}

/** 光晕粗细滑块：0–100，写入即落盘。 */
function onHaloWidth(e: Event) {
  const raw = Number((e.target as HTMLInputElement).value);
  if (!Number.isFinite(raw)) return;
  setBoard({ haloWidth: Math.min(100, Math.max(0, Math.round(raw))) });
}

/** 光晕预览棋子：左红車配白光晕，右黑馬配红晕，中间隔一格。 */
const HALO_PREVIEW_PIECES: Array<[string, number, number]> = [
  ["R", 3, 2],
  ["n", 5, 2]
];

function resetBoard() {
  prefs.resetBoard();
}

/* ---------------- 走子评分 ---------------- */

type GlyphTone = "good" | "warn" | "bad" | "book";

/** 当前灵敏度的中文名，用在卡片右上角 */
const levelLabel = computed(
  () => REVIEW_LEVELS.find((l) => l.id === prefs.review.level)?.label ?? "标准"
);

/** 损失档位的说明文字随阈值变化，改了灵敏度这里就跟着变 */
const rateLegend = computed<
  { key: string; chip: string; name: string; desc: string; tone: GlyphTone }[]
>(() => {
  const l = prefs.review.limits;
  const pct = (n: number) => `${n.toFixed(1)}%`;
  return [
    {
      key: "best",
      chip: "★",
      name: "最佳",
      desc: "引擎首选就是这一步",
      tone: "good"
    },
    {
      key: "excellent",
      chip: "优",
      name: "👍 优秀",
      desc: `损失 < ${pct(l.excellent)}`,
      tone: "good"
    },
    {
      key: "good",
      chip: "✓",
      name: "好着",
      desc: `损失 ${pct(l.excellent)} ~ ${pct(l.good)}`,
      tone: "good"
    },
    {
      key: "inaccuracy",
      chip: "?!",
      name: "软着",
      desc: `损失 ${pct(l.good)} ~ ${pct(l.inaccuracy)}`,
      tone: "warn"
    },
    {
      key: "mistake",
      chip: "?",
      name: "错着",
      desc: `损失 ${pct(l.inaccuracy)} ~ ${pct(l.mistake)}`,
      tone: "bad"
    },
    {
      key: "blunder",
      chip: "??",
      name: "漏着",
      desc: `损失 ≥ ${pct(l.mistake)}`,
      tone: "bad"
    }
  ];
});

/** 这几类标记的条件是固定的（弃子证据、唯一应手、开局库命中、丢杀、杀法长短），不随灵敏度变 */
const GLYPH_BADGES: { chip: string; name: string; desc: string; tone: GlyphTone }[] = [
  {
    chip: "!!",
    name: "妙手",
    desc: "不易发现的好棋，常是弃子",
    tone: "good"
  },
  {
    chip: "!",
    name: "绝佳",
    desc: "唯一能守住局面的一步",
    tone: "good"
  },
  {
    chip: "谱",
    name: "📖 谱着",
    desc: "开局库认得出的标准开局着法",
    tone: "book"
  },
  {
    chip: "×",
    name: "错失良机",
    desc: "没抓住对方的失误，或把杀棋走丢了",
    tone: "bad"
  },
  {
    chip: "慢",
    name: "慢了",
    desc: "能杀，但有更快的杀法，不算错",
    tone: "warn"
  }
];

/** 「箭头与标记」面板的「恢复默认」只管箭头样式 */
function resetArrows() {
  prefs.resetBoard();
}

/** 「走子评分」面板的「恢复默认」：评分阈值与辅助走子的软着策略 */
function resetReview() {
  prefs.resetReview();
  prefs.resetAssist();
}

/** 辅助走子：软着是否放行（默认放行） */
function saveAssist(allowInaccuracy: boolean) {
  prefs.setAssist({ allowInaccuracy });
}

/* 动画速度分段选项 */
const ANIMATE_SPEEDS: { id: AnimateSpeed; label: string }[] = [
  { id: "off", label: "关" },
  { id: "fast", label: "快" },
  { id: "normal", label: "标准" },
  { id: "slow", label: "慢" }
];

/* 推演箭头的颜色与粗细：颜色同时给出色块，粗细只有三档 */
const SKETCH_COLORS: { id: SketchColor; label: string; dot: string }[] = [
  { id: "orange", label: "橙", dot: "#f08c1a" },
  { id: "blue", label: "蓝", dot: "#3483ff" },
  { id: "green", label: "绿", dot: "#2ea05a" },
  { id: "purple", label: "紫", dot: "#8756c4" }
];

const SKETCH_WIDTHS: { id: SketchWidth; label: string }[] = [
  { id: "thin", label: "细" },
  { id: "normal", label: "标准" },
  { id: "bold", label: "粗" }
];

/* 皮肤：棋子 / 棋盘。两者都是「resources/skins 皮肤 + 程序化内置主题 + 自定义图片」。 */
const picker = ref<"board" | "piece" | null>(null);

/** 当前棋盘名称：皮肤取 skin.json 里的名字，自定义图片单列。 */
const boardName = computed(() => {
  const style = boardStyleOf(prefs.skin.board);
  if (style.customSrc) return "自定义棋盘";
  const skin = boardSkinById(style.skinId);
  if (skin) return skin.title;
  return boardThemeById(style.themeId)?.name ?? "默认棋盘";
});

/** 当前棋子名称：皮肤取 skin.json 里的名字，自定义图片单列。 */
const pieceName = computed(() => {
  const style = pieceStyleOf(prefs.skin.piece);
  if (style.customSrc) return "自定义棋子";
  const skin = pieceSkinById(style.skinId);
  if (skin) return skin.title;
  return pieceThemeById(style.themeId)?.name ?? "默认棋子";
});

const currentSkinValue = computed(() =>
  picker.value === "board" ? prefs.skin.board : prefs.skin.piece
);

function openPicker(kind: "board" | "piece") {
  picker.value = kind;
}

function closePicker() {
  picker.value = null;
}

/** 弹窗里点「使用这套」：写入设置后立即生效。 */
function applyPick(value: string) {
  if (picker.value === "board") prefs.setSkin({ board: value });
  else prefs.setSkin({ piece: value });
  picker.value = null;
}

/* ---------------- 引擎 ---------------- */

async function addEngine() {
  try {
    const path = await open({
      multiple: false,
      directory: false,
      title: "选择引擎程序",
      filters: [{ name: "可执行文件", extensions: ["exe"] }]
    });
    if (typeof path === "string" && path) {
      busy.value = true;
      await engine.add(path);
      busy.value = false;
    }
  } catch (e) {
    engine.error = String(e);
    busy.value = false;
  }
}

async function selectEngine(name: string) {
  if (!name || name === engine.selected) return;
  const wasAnalyzing = engine.analyzing && !game.autoPlaying;
  await engine.select(name);
  if (wasAnalyzing) {
    await engine.start(game.fen, game.history, {
      ply: game.history.length,
      redToMove: game.redGo
    });
  }
  if (game.autoPlaying) game.maybeTriggerEngineMove();
}

async function removeEngine() {
  if (!engine.selected) return;
  await engine.removeSelected();
  if (!engine.selected) await game.stopAutoPlay();
}

function onThinkValue(e: Event) {
  const raw = Number((e.target as HTMLInputElement).value);
  if (!Number.isFinite(raw) || raw <= 0) return;
  engine.playValue =
    engine.playModel === "time"
      ? Math.min(600_000, Math.max(50, Math.round(raw * 1000)))
      : Math.max(1, Math.round(raw));
  engine.saveThink();
}

function onThinkModel(e: Event) {
  const next = (e.target as HTMLSelectElement).value as typeof engine.playModel;
  // 换模式时数值含义变了（毫秒 / 层 / 节点），做一个合理的换算
  if (next === "time" && engine.playModel !== "time" && engine.playValue < 100) {
    engine.playValue = 1000;
  }
  if (next === "depth" && engine.playModel === "time" && engine.playValue > 99) {
    engine.playValue = 20;
  }
  engine.playModel = next;
  if (next === "time") {
    engine.playValue = Math.min(600_000, Math.max(50, engine.playValue));
  }
  engine.saveThink();
}

function onMaxDepth(e: Event) {
  const raw = Number((e.target as HTMLInputElement).value);
  engine.maxDepth = Number.isFinite(raw) && raw > 0 ? Math.min(99, Math.round(raw)) : 0;
  engine.saveThink();
}

function setBackground(value: boolean) {
  engine.background = value;
  engine.saveThink();
  // 关掉后台思考时，把正在跑的后台计算一并停掉
  if (!value && engine.analyzing && !engine.awaitingMove && game.autoPlaying) {
    void engine.stop();
  }
}

/** 三次重复自动换着：引擎着法会让同一局面第三次出现时自动改走别的 */
function setAutoSwapRepeat(value: boolean) {
  engine.autoSwapRepeat = value;
  engine.saveThink();
}

/* 分析路数 / 思考时长：与引擎面板右上角的快捷设置保持同一套文案与控件 */

const MPV_OPTIONS = [1, 2, 3, 5];
const TIME_PRESETS = [1, 3, 10];

const multipvAvailable = computed(
  () => engine.selectedConfig?.options.MultiPV !== undefined
);

const mpvCustom = computed(
  () => multipvAvailable.value && !MPV_OPTIONS.includes(engine.multipv)
);

async function setMpv(n: number) {
  if (!engine.selected) return;
  const clamped = Math.min(10, Math.max(1, Math.round(n)));
  if (clamped === engine.multipv) return;
  const wasAnalyzing = engine.analyzing && !game.autoPlaying;
  await engine.setMultipv(clamped);
  if (wasAnalyzing) {
    await engine.start(game.fen, game.history, {
      ply: game.history.length,
      redToMove: game.redGo
    });
  }
}

function onMpvInput(e: Event) {
  const raw = Number((e.target as HTMLInputElement).value);
  if (!Number.isFinite(raw)) return;
  void setMpv(raw);
}

/** 时间模式按秒展示 */
const thinkSeconds = computed(() => Math.round(engine.playValue / 100) / 10);

const timeSelected = computed<number | "custom" | null>(() => {
  if (engine.playModel !== "time") return null;
  const hit = TIME_PRESETS.find((s) => Math.abs(thinkSeconds.value - s) < 0.05);
  return hit ?? "custom";
});

function applySeconds(secs: number) {
  engine.playModel = "time";
  engine.playValue = Math.max(100, Math.round(secs * 1000));
  engine.saveThink();
  if (game.autoPlaying) game.maybeTriggerEngineMove();
}

function onCustomSeconds() {
  const known = TIME_PRESETS.some((s) => Math.abs(thinkSeconds.value - s) < 0.05);
  applySeconds(known ? 5 : thinkSeconds.value);
}

const thinkModelLabel = computed(() => {
  switch (engine.playModel) {
    case "depth":
      return "当前按固定深度思考，改成上面的秒数会自动切回固定时间。";
    case "nodes":
      return "当前按固定节点思考，改成上面的秒数会自动切回固定时间。";
    case "infinite":
      return "当前是无限思考，改成上面的秒数会自动切回固定时间。";
    default:
      return "";
  }
});

/* 引擎选项（线程数 / 内存）：名字按不区分大小写的别名在探测结果里找 */

function findOption(names: string[]): string | null {
  const opts = engine.selectedConfig?.options;
  if (!opts) return null;
  const hit = Object.keys(opts).find((k) =>
    names.some((n) => k.toLowerCase() === n.toLowerCase())
  );
  return hit ?? null;
}

const threadsKey = computed(() => findOption(["threads"]));
const hashKey = computed(() => findOption(["hash", "hashsize"]));

// 引擎没有上报该项时（旧配置或精简过选项的引擎），仍按标准 UCI 名称写入。
const threadsWriteKey = computed(() => threadsKey.value ?? "Threads");
const hashWriteKey = computed(() => hashKey.value ?? "Hash");

function optionNumber(key: string | null, fallback: number): number {
  if (!key) return fallback;
  const v = Number(engine.selectedConfig?.options?.[key]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const threadsValue = computed(() => optionNumber(threadsKey.value, 1));
const hashValue = computed(() => optionNumber(hashKey.value, 16));

async function onEngineOption(
  key: string | null,
  raw: string,
  min: number,
  max: number
) {
  if (!key) return;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return;
  const value = String(Math.min(max, Math.max(min, Math.round(parsed))));
  const wasAnalyzing = engine.analyzing && !game.autoPlaying;
  await engine.setOption(key, value);
  if (wasAnalyzing) {
    await engine.start(game.fen, game.history, {
      ply: game.history.length,
      redToMove: game.redGo
    });
  }
  if (game.autoPlaying) game.maybeTriggerEngineMove();
}

/** 步进按钮：在界面上按 ±1 走一格，越界直接忽略 */
function stepEngineOption(
  key: string,
  current: number,
  delta: number,
  min: number,
  max: number
) {
  const next = Math.min(max, Math.max(min, current + delta));
  if (next === current) return;
  void onEngineOption(key, String(next), min, max);
}

/* ---------------- 连线 ---------------- */

function clampNum(value: number, min: number): number {
  return Number.isFinite(value) ? Math.max(min, Math.round(value)) : min;
}

function saveLink() {
  link.saveSettings({
    scanTime: clampNum(linkDraft.scanTime, 1),
    clickDelay: clampNum(linkDraft.clickDelay, 0),
    moveDelay: clampNum(linkDraft.moveDelay, 0),
    animation: linkDraft.animation,
    animationDelay: clampNum(linkDraft.animationDelay, 0),
    mixed: linkDraft.mixed
  });
  Object.assign(linkDraft, link.settings);
}

function resetLink() {
  Object.assign(linkDraft, DEFAULT_LINK_SETTINGS);
  saveLink();
}

/* ---------------- 快捷键 ---------------- */

function setShortcutEnabled(value: boolean) {
  prefs.setShortcutEnabled(value);
}

function resetShortcuts() {
  prefs.resetShortcuts();
}

/* ---------------- 关于 ---------------- */

const version = computed(() => updates.version || "—");

function checkUpdate() {
  void updates.checkUpdate(false);
}

const REPO_URL = "https://github.com/zuorn/xiangqi";
const ISSUES_URL = "https://github.com/zuorn/xiangqi/issues";

async function openExternal(url: string) {
  try {
    if (inTauri()) await invoke("open_external", { url });
    else window.open(url, "_blank", "noopener");
  } catch {
    /* 打不开浏览器不影响使用 */
  }
}

function openGithub() {
  void openExternal(REPO_URL);
}

function openIssues() {
  void openExternal(ISSUES_URL);
}
</script>

<template>
  <div class="settings-page">
    <header class="settings-head">
      <div
        class="head-back"
        role="button"
        tabindex="0"
        title="返回棋局（Esc）"
        @click="close"
        @keydown.enter="close"
        @keydown.space.prevent="close"
      >
        <span class="back">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M14.5 5 8 12l6.5 7" />
          </svg>
        </span>
        <h1 class="settings-title">设置</h1>
        <span class="settings-ver">v{{ version }}</span>
      </div>
      <span class="head-actions">
        <span class="esc-hint">Esc 返回棋盘</span>
        <button class="github" type="button" title="GitHub 仓库" @click="openGithub">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path
              d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.55 0-.27-.01-1.17-.02-2.12-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.68-1.28-1.68-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.19 1.76 1.19 1.03 1.76 2.69 1.25 3.35.96.1-.75.4-1.25.72-1.54-2.55-.29-5.23-1.28-5.23-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.69 5.38-5.25 5.67.41.35.77 1.05.77 2.12 0 1.53-.01 2.76-.01 3.14 0 .3.2.67.8.55A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"
            />
          </svg>
        </button>
      </span>
    </header>

    <div class="settings-body">
      <!-- 分类导航 + 设置项整体装进一个容器，在窗口里居中，两侧留白对称 -->
      <div class="settings-shell">
        <nav class="settings-nav">
          <button
            v-for="tab in tabs"
            :key="tab.id"
            class="nav-item"
            type="button"
            :class="{ active: active === tab.id }"
            :aria-current="active === tab.id ? 'page' : undefined"
            @click="active = tab.id"
          >
            <span class="nav-icon" :style="{ background: tab.color }">
              <svg v-if="tab.icon === 'board'" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3.5" y="3.5" width="17" height="17" rx="2" />
                <path d="M3.5 12h17M12 3.5v17M7.5 3.5v17M16.5 3.5v17" />
              </svg>
              <svg v-else-if="tab.icon === 'chip'" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="6.5" y="6.5" width="11" height="11" rx="2" />
                <rect x="10" y="10" width="4" height="4" rx="1" />
                <path d="M9.5 6.5v-3M14.5 6.5v-3M9.5 17.5v3M14.5 17.5v3" />
                <path d="M6.5 9.5h-3M6.5 14.5h-3M17.5 9.5h3M17.5 14.5h3" />
              </svg>
              <svg v-else-if="tab.icon === 'chart'" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 19V5M4 19h16" />
                <path d="m7.5 15 3.5-4 3 2.5L19 8" />
              </svg>
              <svg v-else-if="tab.icon === 'arrow'" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 20 18.5 5.5" />
                <path d="M11.5 5.5H18.5v7" />
              </svg>
              <svg v-else-if="tab.icon === 'sound'" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M4 9v6h4l5 4V5L8 9z" />
                <path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" />
              </svg>
              <svg v-else-if="tab.icon === 'cursor'" viewBox="0 0 24 24" aria-hidden="true">
                <path d="m6 3 12 9-6 1.5L8.5 19 6 3Z" />
              </svg>
              <svg v-else-if="tab.icon === 'keyboard'" viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="6" width="18" height="12" rx="2" />
                <path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M6.5 13.5h.01M10 13.5h.01M13.5 13.5h.01M17 13.5h.01M9 15.5h6" />
              </svg>
              <svg v-else viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 11v5" />
                <circle cx="12" cy="7.6" r="0.4" fill="currentColor" />
              </svg>
            </span>
            <span class="nav-text">
              <span class="nav-label">{{ tab.label }}</span>
              <span class="nav-hint">{{ tab.hint }}</span>
            </span>
          </button>
        </nav>

        <section class="settings-main">
          <!-- 棋盘与棋子 -->
          <div v-if="active === 'board'" class="panel">
            <header class="panel-head">
              <h2>棋盘与棋子</h2>
              <p class="panel-desc">只影响画面表现，不改变棋局与引擎计算。</p>
            </header>

            <div class="skin-layout">
              <div class="skin-layout__board">
                <BoardPreviewCanvas
                  :board-skin="prefs.skin.board"
                  :piece-skin="prefs.skin.piece"
                />
              </div>

              <div class="skin-cards">
                <div class="skin-card">
                  <div class="skin-card__preview piece-preview">
                    <BoardPreviewCanvas
                      :board-skin="prefs.skin.board"
                      :piece-skin="prefs.skin.piece"
                      :band="{ top: 0.1, bottom: 1.9 }"
                      :preview-pieces="PIECE_PREVIEW_PIECES"
                      fit="cover"
                    />
                  </div>
                  <div class="skin-card__info">
                    <span class="skin-card__label">棋子</span>
                    <span class="skin-card__name">{{ pieceName }}</span>
                  </div>
                  <div class="skin-card__actions">
                    <button class="btn primary-soft" type="button" @click="openPicker('piece')">
                      更换
                    </button>
                  </div>
                </div>

                <div class="skin-card">
                  <div class="skin-card__preview board-preview">
                    <BoardPreviewCanvas
                      :board-skin="prefs.skin.board"
                      :piece-skin="prefs.skin.piece"
                      :show-pieces="false"
                      fit="cover"
                    />
                  </div>
                  <div class="skin-card__info">
                    <span class="skin-card__label">棋盘</span>
                    <span class="skin-card__name">{{ boardName }}</span>
                  </div>
                  <div class="skin-card__actions">
                    <button class="btn primary-soft" type="button" @click="openPicker('board')">
                      更换
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div class="card">
              <div class="row last">
                <div class="row-text">
                  <span class="row-label">深色模式用夜间棋盘</span>
                  <span class="row-hint">
                    未选具体棋盘时生效：深色用黑檀木，浅色用胡桃木
                  </span>
                </div>
                <label class="switch">
                  <input
                    type="checkbox"
                    :checked="prefs.skin.darkBoard"
                    @change="prefs.setSkin({ darkBoard: ($event.target as HTMLInputElement).checked })"
                  />
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                </label>
              </div>
            </div>

            <div class="card block">
              <div class="block-head">
                <span class="block-title">动画速度</span>
              </div>
              <div class="preview-strip">
                <BoardPreviewCanvas
                  :board-skin="prefs.skin.board"
                  :piece-skin="prefs.skin.piece"
                  :band="{ top: 5.35, bottom: 6.65 }"
                  :preview-pieces="[['C', 4, 6]]"
                  :animate-speed="prefs.board.animateSpeed"
                  fit="cover"
                />
              </div>
              <div class="seg-track">
                <button
                  v-for="opt in ANIMATE_SPEEDS"
                  :key="opt.id"
                  class="seg"
                  :class="{ on: prefs.board.animateSpeed === opt.id }"
                  type="button"
                  @click="setBoard({ animateSpeed: opt.id })"
                >
                  {{ opt.label }}
                </button>
              </div>
              <p class="block-note">
                棋盘上的棋子按这个速度滑到目标格；选「关」则直接落下，不下位移动画。
                走子动画只由这里控制，系统的「减少动画」只影响光晕呼吸这类装饰效果。
              </p>
            </div>

            <div class="card">
              <div class="row">
                <div class="row-text">
                  <span class="row-label">威胁提示</span>
                  <span class="row-hint">受威胁且无保护的己方棋子标红晕</span>
                </div>
                <label class="switch">
                  <input
                    type="checkbox"
                    :checked="prefs.board.showThreat"
                    @change="setBoard({ showThreat: ($event.target as HTMLInputElement).checked })"
                  />
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                </label>
              </div>
              <div class="row last">
                <div class="row-text">
                  <span class="row-label">落点提示</span>
                  <span class="row-hint">选中棋子后标出可走位置，走进去会被吃的点标红</span>
                </div>
                <label class="switch">
                  <input
                    type="checkbox"
                    :checked="prefs.board.moveHints"
                    @change="setBoard({ moveHints: ($event.target as HTMLInputElement).checked })"
                  />
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                </label>
              </div>
            </div>

            <div class="card block halo-card">
              <div class="block-head">
                <span class="block-title">光晕深浅</span>
              </div>
              <div class="preview-strip">
                <BoardPreviewCanvas
                  :board-skin="prefs.skin.board"
                  :piece-skin="prefs.skin.piece"
                  :band="{ top: 0.8, bottom: 3.2 }"
                  :band-x="{ left: 1.8, right: 6.2 }"
                  :preview-pieces="HALO_PREVIEW_PIECES"
                  :halo-strength="prefs.board.haloStrength"
                  :halo-width="prefs.board.haloWidth"
                  fit="cover"
                />
              </div>
              <div class="slider-row">
                <span class="slider-label">深浅</span>
                <input
                  class="slider"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  :value="prefs.board.haloStrength"
                  @input="onHaloStrength"
                />
                <span class="slider-value">{{ prefs.board.haloStrength }}%</span>
              </div>
              <div class="slider-row">
                <span class="slider-label">粗细</span>
                <input
                  class="slider"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  :value="prefs.board.haloWidth"
                  @input="onHaloWidth"
                />
                <span class="slider-value">{{ prefs.board.haloWidth }}%</span>
              </div>
              <p class="block-note">
                「深浅」调节光晕浓淡，「粗细」调节光带内外宽度；左侧白光晕对应选中 / 落子，右侧红晕对应受威胁棋子。
              </p>
            </div>

            <div class="card">
              <div class="row last">
                <div class="row-text">
                  <span class="row-label">线路编号</span>
                  <span class="row-hint">上下两边标出九条纵线，红方一至九、黑方 1 至 9，各按自己视角从右到左</span>
                </div>
                <label class="switch">
                  <input
                    type="checkbox"
                    :checked="prefs.board.coords"
                    @change="setBoard({ coords: ($event.target as HTMLInputElement).checked })"
                  />
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                </label>
              </div>
            </div>

            <footer class="panel-foot">
              <button class="btn ghost" type="button" @click="resetBoard">恢复默认</button>
              <span class="panel-tip">默认：标准动画、威胁提示、线路编号与手绘推演箭头开启</span>
            </footer>
          </div>

          <!-- 引擎设置 -->
          <div v-else-if="active === 'engine'" class="panel">
            <header class="panel-head">
              <h2>引擎设置</h2>
              <p class="panel-desc">引擎是可执行文件（UCI/UCCI 协议），添加后由本程序调用。</p>
            </header>

            <p v-if="engine.error" class="panel-error">{{ engine.error }}</p>

            <div v-if="!engine.engines.length" class="empty">
              <div class="empty-icon">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="7" y="7" width="10" height="10" rx="2" />
                  <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
                </svg>
              </div>
              <p class="empty-title">尚未添加引擎</p>
              <p class="empty-hint">添加一个象棋引擎（.exe）后即可分析局面、让引擎执子或自动走子。</p>
              <button class="btn primary" type="button" :disabled="busy" @click="addEngine">
                {{ busy ? "正在探测…" : "添加引擎" }}
              </button>
            </div>

            <template v-else>
              <div class="card">
                <div class="engine-current">
                  <div class="engine-mark">
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <rect x="7" y="7" width="10" height="10" rx="2" />
                      <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
                    </svg>
                  </div>
                  <div class="engine-meta">
                    <span class="engine-name">{{ engine.selected || "未选择引擎" }}</span>
                    <span class="engine-path" :title="engine.selectedConfig?.path">
                      {{ engine.selectedConfig?.path || "请在下方列表中选择一个引擎" }}
                    </span>
                  </div>
                  <span class="chip">{{ engine.selectedConfig?.protocol?.toUpperCase() || "—" }}</span>
                </div>
                <div class="engine-actions">
                  <button class="btn" type="button" :disabled="busy" @click="addEngine">
                    {{ busy ? "正在探测…" : "添加引擎" }}
                  </button>
                  <button
                    class="btn ghost danger"
                    type="button"
                    :disabled="!engine.selected || busy"
                    @click="removeEngine"
                  >
                    删除当前
                  </button>
                </div>
              </div>

              <div v-if="engine.engines.length > 1" class="card list-card">
                <p class="list-title">已添加 {{ engine.engines.length }} 个引擎</p>
                <label
                  v-for="cfg in engine.engines"
                  :key="cfg.name"
                  class="engine-option"
                  :class="{ active: engine.selected === cfg.name }"
                >
                  <input
                    type="radio"
                    name="engine"
                    :value="cfg.name"
                    :checked="engine.selected === cfg.name"
                    @change="selectEngine(cfg.name)"
                  />
                  <span class="engine-option-name">{{ cfg.name }}</span>
                  <span class="engine-option-path" :title="cfg.path">{{ cfg.path }}</span>
                </label>
              </div>

              <div class="card">
                <div class="row">
                  <div class="row-text">
                    <span class="row-label">线程数</span>
                    <span class="row-hint">
                      {{
                        threadsKey
                          ? "多线程搜索，最多 12 线程，一般设成物理核心数"
                          : "引擎未上报该项，按标准 UCI 名称 Threads 写入"
                      }}
                    </span>
                  </div>
                  <div class="stepper">
                    <button
                      class="stepper-btn"
                      type="button"
                      aria-label="减少线程数"
                      :disabled="threadsValue <= 1"
                      @click="
                        stepEngineOption(threadsWriteKey, threadsValue, -1, 1, 12)
                      "
                    >
                      <svg viewBox="0 0 24 24"><path d="M5 12h14" /></svg>
                    </button>
                    <input
                      class="stepper-input"
                      type="text"
                      inputmode="numeric"
                      :value="threadsValue"
                      @change="
                        onEngineOption(
                          threadsWriteKey,
                          ($event.target as HTMLInputElement).value,
                          1,
                          12
                        )
                      "
                    />
                    <button
                      class="stepper-btn"
                      type="button"
                      aria-label="增加线程数"
                      :disabled="threadsValue >= 12"
                      @click="
                        stepEngineOption(threadsWriteKey, threadsValue, 1, 1, 12)
                      "
                    >
                      <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>
                    </button>
                  </div>
                </div>
                <div class="row last">
                  <div class="row-text">
                    <span class="row-label">内存</span>
                    <span class="row-hint">
                      {{
                        hashKey
                          ? "置换表（Hash）大小，单位 MB；越大残局算得越深"
                          : "引擎未上报该项，按标准 UCI 名称 Hash 写入"
                      }}
                    </span>
                  </div>
                  <div class="stepper">
                    <button
                      class="stepper-btn"
                      type="button"
                      aria-label="减少内存"
                      :disabled="hashValue <= 1"
                      @click="stepEngineOption(hashWriteKey, hashValue, -1, 1, 65536)"
                    >
                      <svg viewBox="0 0 24 24"><path d="M5 12h14" /></svg>
                    </button>
                    <input
                      class="stepper-input"
                      type="text"
                      inputmode="numeric"
                      :value="hashValue"
                      @change="
                        onEngineOption(
                          hashWriteKey,
                          ($event.target as HTMLInputElement).value,
                          1,
                          65536
                        )
                      "
                    />
                    <button
                      class="stepper-btn"
                      type="button"
                      aria-label="增加内存"
                      :disabled="hashValue >= 65536"
                      @click="stepEngineOption(hashWriteKey, hashValue, 1, 1, 65536)"
                    >
                      <svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14" /></svg>
                    </button>
                  </div>
                </div>
              </div>

              <p class="inline-note">
                线程数与内存在引擎启动时生效：改完会重启引擎进程，下一次分析用新配置。
              </p>

              <div class="card">
                <div class="row">
                  <div class="row-text">
                    <span class="row-label">思考方式</span>
                    <span class="row-hint">固定时间最稳，固定深度/节点便于复现同一手棋</span>
                  </div>
                  <select class="input select" :value="engine.playModel" @change="onThinkModel">
                    <option value="time">固定时间</option>
                    <option value="depth">固定深度</option>
                    <option value="nodes">固定节点</option>
                    <option value="infinite">无限思考</option>
                  </select>
                </div>
                <div class="row">
                  <div class="row-text">
                    <span class="row-label">后台思考</span>
                    <span class="row-hint">轮到你走时引擎继续在后台计算，评估条与提示实时刷新（占用 CPU）</span>
                  </div>
                  <label class="switch">
                    <input
                      type="checkbox"
                      :checked="engine.background"
                      @change="setBackground(($event.target as HTMLInputElement).checked)"
                    />
                    <span class="switch-track"><span class="switch-thumb"></span></span>
                  </label>
                </div>
                <div class="row">
                  <div class="row-text">
                    <span class="row-label">三次重复自动换着</span>
                    <span class="row-hint">引擎这一手会让同一局面第三次出现时，自动排掉它改走别的，避免来回重复、原地打转</span>
                  </div>
                  <label class="switch">
                    <input
                      type="checkbox"
                      :checked="engine.autoSwapRepeat"
                      @change="
                        setAutoSwapRepeat(
                          ($event.target as HTMLInputElement).checked
                        )
                      "
                    />
                    <span class="switch-track"><span class="switch-thumb"></span></span>
                  </label>
                </div>
                <div class="row last">
                  <div class="row-text">
                    <span class="row-label">最大深度</span>
                    <span class="row-hint">固定时间模式下的深度上限，0 表示不限（先到时间或深度即停）</span>
                  </div>
                  <div class="input-wrap">
                    <input
                      class="input number"
                      type="number"
                      min="0"
                      max="99"
                      step="1"
                      :value="engine.maxDepth"
                      @change="onMaxDepth"
                    />
                    <span class="input-unit">层</span>
                  </div>
                </div>
              </div>

              <div class="card block">
                <div class="block-head">
                  <span class="block-title">AI 每步想多久</span>
                  <span class="block-sum blue">{{ thinkSeconds }} 秒</span>
                </div>
                <div class="seg-track">
                  <button
                    v-for="s in TIME_PRESETS"
                    :key="s"
                    class="seg"
                    :class="{ on: timeSelected === s }"
                    type="button"
                    @click="applySeconds(s)"
                  >
                    {{ s }} 秒
                  </button>
                  <button
                    class="seg"
                    :class="{ on: timeSelected === 'custom' }"
                    type="button"
                    @click="onCustomSeconds"
                  >
                    自定义
                  </button>
                </div>
                <div v-if="timeSelected === 'custom'" class="seg-input-row">
                  <input
                    class="input number seg-num"
                    type="number"
                    min="0.1"
                    max="600"
                    step="0.5"
                    :value="thinkSeconds"
                    @change="onThinkValue"
                  />
                  <span class="seg-unit">秒</span>
                </div>
                <p v-if="thinkModelLabel" class="block-note">{{ thinkModelLabel }}</p>
              </div>

              <div v-if="multipvAvailable" class="card block">
                <div class="block-head">
                  <span class="block-title">同时看几条变化</span>
                  <span class="block-sum" :class="engine.multipv > 1 ? 'orange' : ''">
                    {{ engine.multipv }} 条
                  </span>
                </div>
                <div class="seg-track">
                  <button
                    v-for="n in MPV_OPTIONS"
                    :key="n"
                    class="seg"
                    :class="{ on: engine.multipv === n, orange: engine.multipv === n }"
                    type="button"
                    :disabled="!engine.selected"
                    @click="setMpv(n)"
                  >
                    {{ n }}<span v-if="n === 1" class="seg-rec">推荐</span>
                  </button>
                  <button
                    class="seg"
                    :class="{ on: mpvCustom, orange: mpvCustom }"
                    type="button"
                    :disabled="!engine.selected"
                    @click="setMpv(mpvCustom ? engine.multipv : 4)"
                  >
                    自定义
                  </button>
                </div>
                <div v-if="mpvCustom" class="seg-input-row">
                  <input
                    class="input number seg-num"
                    type="number"
                    min="1"
                    max="10"
                    :value="engine.multipv"
                    @change="onMpvInput"
                  />
                  <span class="seg-unit">条</span>
                </div>
                <div v-if="engine.multipv > 1" class="seg-hint">
                  <span class="seg-hint-text">棋力会明显下降，每条都算得更浅</span>
                  <button class="seg-link" type="button" @click="setMpv(1)">
                    改回 1 条
                  </button>
                </div>
              </div>
            </template>
          </div>

          <!-- 箭头与标记 -->
          <div v-else-if="active === 'arrows'" class="panel">
            <header class="panel-head">
              <h2>箭头与标记</h2>
              <p class="panel-desc">棋盘上箭头与标记类显示项的开关和样式。</p>
            </header>

            <div class="card block">
              <div class="block-head">
                <span class="block-title">推演箭头</span>
              </div>
              <div class="row">
                <div class="row-text">
                  <span class="row-label">手绘推演箭头</span>
                  <span class="row-hint">
                    按住棋盘拖出箭头来推演；拖出去又拖回起点留一个框，点箭头删一条，点空白全清，Esc 放弃当前这一笔
                  </span>
                </div>
                <label class="switch">
                  <input
                    type="checkbox"
                    :checked="prefs.board.sketchArrows"
                    @change="setBoard({ sketchArrows: ($event.target as HTMLInputElement).checked })"
                  />
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                </label>
              </div>
              <div v-if="prefs.board.sketchArrows" class="sketch-style">
                <div class="sketch-line">
                  <span class="sketch-label">颜色</span>
                  <div class="swatch-row">
                    <button
                      v-for="c in SKETCH_COLORS"
                      :key="c.id"
                      type="button"
                      class="swatch"
                      :class="{ on: prefs.board.sketchColor === c.id }"
                      :style="{ background: c.dot }"
                      :title="c.label"
                      :aria-label="`箭头颜色：${c.label}`"
                      @click="setBoard({ sketchColor: c.id })"
                    />
                  </div>
                </div>
                <div class="sketch-line">
                  <span class="sketch-label">粗细</span>
                  <div class="seg-track seg-track--inline">
                    <button
                      v-for="t in SKETCH_WIDTHS"
                      :key="t.id"
                      class="seg"
                      :class="{ on: prefs.board.sketchWidth === t.id }"
                      type="button"
                      @click="setBoard({ sketchWidth: t.id })"
                    >
                      {{ t.label }}
                    </button>
                  </div>
                </div>
              </div>
              <p class="block-note">
                箭头按画下的顺序自动编号，多条挤在一起时序号会沿箭杆自动避让；
                局面一变（走子、悔棋、切换棋谱）会自动清空。
              </p>
            </div>

            <footer class="panel-foot">
              <button class="btn ghost" type="button" @click="resetArrows">恢复默认</button>
              <span class="panel-tip">默认：手绘推演箭头开启、橙色、标准粗细</span>
            </footer>
          </div>

          <!-- 走子评分 -->
          <div v-else-if="active === 'review'" class="panel">
            <header class="panel-head">
              <h2>走子评分</h2>
              <p class="panel-desc">
                每步落子后标的角标，以及辅助走子时对软着的处理方式。
              </p>
            </header>

            <div class="card block">
              <div class="block-head">
                <span class="block-title">灵敏度</span>
                <span class="block-sum">{{ levelLabel }}档</span>
              </div>
              <div class="row">
                <div class="row-text">
                  <span class="row-label">评分尺度</span>
                  <span class="row-hint">
                    自己走完一步，就在落子的右上角标出这步的好坏；档位越严格，稍差一点就降档。实时角标与整盘复盘共用这套阈值
                  </span>
                </div>
                <div class="seg-track seg-track--inline">
                  <button
                    v-for="l in REVIEW_LEVELS"
                    :key="l.id"
                    class="seg"
                    :class="{ on: prefs.review.level === l.id }"
                    type="button"
                    :title="l.hint"
                    @click="prefs.setReviewLevel(l.id)"
                  >
                    {{ l.label }}
                  </button>
                </div>
              </div>
              <div class="glyph-legend">
                <span class="glyph-sec">损失档位（阈值随灵敏度变化，单位：胜率百分点）</span>
                <ul class="glyph-list">
                  <li v-for="g in rateLegend" :key="g.key" class="glyph-item">
                    <span class="glyph-chip" :class="`is-${g.tone}`">{{ g.chip }}</span>
                    <span class="glyph-name">{{ g.name }}</span>
                    <span class="glyph-desc">{{ g.desc }}</span>
                  </li>
                </ul>
                <span class="glyph-sec">特殊标记（条件固定，不受灵敏度影响）</span>
                <ul class="glyph-list">
                  <li v-for="g in GLYPH_BADGES" :key="g.chip" class="glyph-item">
                    <span class="glyph-chip" :class="`is-${g.tone}`">{{ g.chip }}</span>
                    <span class="glyph-name">{{ g.name }}</span>
                    <span class="glyph-desc">{{ g.desc }}</span>
                  </li>
                </ul>
              </div>
              <p class="block-note">
                角标一直挂在落点上，直到你再走下一步才换；对方走子期间不会消失。悔掉这手、或那颗子被吃掉时会隐藏。
                着法列表用同一套标记，只标妙手、绝佳、谱着、软着、错着、漏着、错失良机。
              </p>
            </div>

            <div class="card block">
              <div class="block-head">
                <span class="block-title">辅助走子</span>
              </div>
              <div class="row last">
                <div class="row-text">
                  <span class="row-label">软着也放行</span>
                  <span class="row-hint">
                    辅助走子模式下，评到软着（?!）也照常同步到实战；关掉之后软着和错着一样先弹窗，由你决定同步还是悔棋
                  </span>
                </div>
                <label class="switch">
                  <input
                    type="checkbox"
                    :checked="prefs.assist.allowInaccuracy"
                    @change="saveAssist(($event.target as HTMLInputElement).checked)"
                  />
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                </label>
              </div>
            </div>

            <footer class="panel-foot">
              <button class="btn ghost" type="button" @click="resetReview">恢复默认</button>
              <span class="panel-tip">默认：标准档；辅助走子软着放行</span>
            </footer>
          </div>

          <!-- 连线设置 -->
          <div v-else-if="active === 'link'" class="panel">
            <header class="panel-head">
              <h2>连线设置</h2>
              <p class="panel-desc">
                连线模式会截屏识别目标程序（如象棋软件、网页棋局），再把本程序的着法点过去。
              </p>
            </header>

            <div class="card">
              <div class="grid-2">
                <label class="field">
                  <span class="field-label">扫描间隔</span>
                  <span class="input-wrap">
                    <input
                      class="input number"
                      type="number"
                      min="1"
                      max="60000"
                      v-model.number="linkDraft.scanTime"
                      @change="saveLink"
                    />
                    <span class="input-unit">ms</span>
                  </span>
                  <span class="field-hint">多久重新截屏识别一次棋盘</span>
                </label>
                <label class="field">
                  <span class="field-label">点击延迟</span>
                  <span class="input-wrap">
                    <input
                      class="input number"
                      type="number"
                      min="0"
                      max="60000"
                      v-model.number="linkDraft.clickDelay"
                      @change="saveLink"
                    />
                    <span class="input-unit">ms</span>
                  </span>
                  <span class="field-hint">鼠标按下与抬起之间的停顿</span>
                </label>
                <label class="field">
                  <span class="field-label">走法间隔</span>
                  <span class="input-wrap">
                    <input
                      class="input number"
                      type="number"
                      min="0"
                      max="60000"
                      v-model.number="linkDraft.moveDelay"
                      @change="saveLink"
                    />
                    <span class="input-unit">ms</span>
                  </span>
                  <span class="field-hint">两次走子之间的最小间隔</span>
                </label>
                <label class="field">
                  <span class="field-label">确认间隔</span>
                  <span class="input-wrap">
                    <input
                      class="input number"
                      type="number"
                      min="0"
                      max="60000"
                      :disabled="!linkDraft.animation"
                      v-model.number="linkDraft.animationDelay"
                      @change="saveLink"
                    />
                    <span class="input-unit">ms</span>
                  </span>
                  <span class="field-hint">等落子动画播完后再次扫描的等待</span>
                </label>
              </div>
            </div>

            <div class="card">
              <div class="row">
                <div class="row-text">
                  <span class="row-label">动画确认</span>
                  <span class="row-hint">检测到落子动画时，等动画结束再确认局面已更新</span>
                </div>
                <label class="switch">
                  <input type="checkbox" v-model="linkDraft.animation" @change="saveLink" />
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                </label>
              </div>
              <div class="row last">
                <div class="row-text">
                  <span class="row-label">混合识别</span>
                  <span class="row-hint">当前版本只用 YOLO 识别，模板匹配待接入（此开关暂不生效）</span>
                </div>
                <label class="switch">
                  <input type="checkbox" v-model="linkDraft.mixed" @change="saveLink" />
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                </label>
              </div>
            </div>

            <footer class="panel-foot">
              <button class="btn ghost" type="button" @click="resetLink">恢复默认</button>
              <span class="panel-tip">默认：扫描 / 点击 / 走法 / 确认 均为 200ms</span>
            </footer>
          </div>

          <!-- 声音 -->
          <div v-else-if="active === 'sound'" class="panel">
            <header class="panel-head">
              <h2>声音</h2>
              <p class="panel-desc">落子、吃子、将军等提示音，以及把着法念出来的朗读。</p>
            </header>

            <div class="card">
              <div class="row">
                <div class="row-text">
                  <span class="row-label">落子音效</span>
                  <span class="row-hint">走子、吃子、将军与绝杀的提示音，与朗读相互独立</span>
                </div>
                <label class="switch">
                  <input
                    type="checkbox"
                    :checked="soundOn"
                    @change="toggleSound(($event.target as HTMLInputElement).checked)"
                  />
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                </label>
              </div>
              <div class="row last">
                <div class="row-text">
                  <span class="row-label">着法朗读</span>
                  <span class="row-hint">每走一步用系统语音把这手棋念出来，不依赖落子音效</span>
                </div>
                <label class="switch">
                  <input
                    type="checkbox"
                    :checked="prefs.speech.enabled"
                    @change="setSpeechEnabled(($event.target as HTMLInputElement).checked)"
                  />
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                </label>
              </div>
            </div>

            <div class="card">
              <div class="grid-2">
                <label class="field">
                  <span class="field-label">系统语音</span>
                  <span class="input-wrap">
                    <select
                      class="input select"
                      :disabled="!prefs.speech.enabled"
                      :value="prefs.speech.voiceUri"
                      @change="setSpeechPatch({ voiceUri: ($event.target as HTMLSelectElement).value })"
                    >
                      <option value="">系统默认</option>
                      <option v-for="v in speechVoiceOptions" :key="v.uri" :value="v.uri">
                        {{ v.name }}（{{ v.offline ? "本机" : "需联网" }}）
                      </option>
                    </select>
                  </span>
                  <span class="field-hint">本机音色优先；标记“需联网”的音色可能使用网络连接</span>
                </label>

                <label class="field">
                  <span class="field-label">语速（{{ prefs.speech.rate.toFixed(1) }}×）</span>
                  <span class="input-wrap">
                    <input
                      class="slider"
                      type="range"
                      min="0.5"
                      max="2"
                      step="0.1"
                      :disabled="!prefs.speech.enabled"
                      :value="prefs.speech.rate"
                      @input="setSpeechPatch({ rate: Number(($event.target as HTMLInputElement).value) })"
                    />
                  </span>
                  <span class="field-hint">0.5 最慢，2 最快，默认 1 倍速</span>
                </label>

                <div class="field">
                  <span class="field-label">试听</span>
                  <span class="input-wrap">
                    <button
                      class="btn primary-soft"
                      type="button"
                      :disabled="!prefs.speech.enabled || previewing"
                      @click="previewSpeech"
                    >
                      {{ previewing ? "朗读中…" : "试听一句" }}
                    </button>
                  </span>
                  <span class="field-hint">按当前音色与语速念一句示例着法</span>
                </div>
              </div>

              <p v-if="speechError" class="panel-error">{{ speechError }}</p>
              <p v-else-if="!speechOk" class="inline-note">
                当前环境未提供系统语音；可在系统「文字转语音」中安装音色后重试。
              </p>
            </div>

            <footer class="panel-foot">
              <button class="btn ghost" type="button" @click="resetSpeech">恢复默认朗读</button>
              <span class="panel-tip">默认：朗读关 · 系统默认音色 · 1 倍速</span>
            </footer>
          </div>

          <!-- 键盘快捷键 -->
          <div v-else-if="active === 'shortcuts'" class="panel">
            <header class="panel-head">
              <h2>键盘快捷键</h2>
              <p class="panel-desc">在对弈与分析页面直接用键盘操作；输入框聚焦时快捷键不会触发。</p>
            </header>

            <div class="card">
              <div class="row last">
                <div class="row-text">
                  <span class="row-label">使用键盘快捷键</span>
                  <span class="row-hint">关闭后下列组合键一律不响应</span>
                </div>
                <label class="switch">
                  <input
                    type="checkbox"
                    :checked="prefs.shortcuts.enabled"
                    @change="setShortcutEnabled(($event.target as HTMLInputElement).checked)"
                  />
                  <span class="switch-track"><span class="switch-thumb"></span></span>
                </label>
              </div>
            </div>

            <div v-for="group in shortcutGroups" :key="group.id" class="card block shortcut-group">
              <div class="block-head">
                <span class="block-title">{{ group.title }}</span>
              </div>
              <div
                v-for="def in group.items"
                :key="def.id"
                class="shortcut-row"
                :class="{ last: def === group.items[group.items.length - 1] }"
              >
                <span class="shortcut-label">{{ def.label }}</span>
                <span class="shortcut-keys">
                  <span v-for="key in shortcutCombo(def)" :key="key" class="key-chip">{{ key }}</span>
                </span>
              </div>
            </div>

            <footer class="panel-foot">
              <button class="btn ghost" type="button" @click="resetShortcuts">全部恢复默认</button>
              <span class="panel-tip">默认组合键与本页列出的一致</span>
            </footer>
          </div>

          <!-- 关于 -->
          <div v-else class="panel">
            <header class="panel-head">
              <h2>关于</h2>
              <p class="panel-desc">RCHESS · 中国象棋桌面端，本地引擎 + 连线对弈。</p>
            </header>

            <div class="card">
              <div class="row">
                <div class="row-text">
                  <span class="row-label">版本号</span>
                  <span class="row-hint">
                    {{ updates.flavorLabel }} · Tauri 2 + Vue 3
                  </span>
                </div>
                <span class="value-text">v{{ version }}</span>
              </div>
              <div class="row">
                <div class="row-text">
                  <span class="row-label">检查更新</span>
                  <span class="row-hint">
                    {{ updates.checking ? "正在查询 GitHub Releases…" : "从 GitHub Releases 拉取最新版本信息" }}
                  </span>
                </div>
                <button class="btn" type="button" :disabled="updates.checking" @click="checkUpdate">
                  {{ updates.checking ? "检查中…" : "检查更新" }}
                </button>
              </div>
              <div class="row">
                <div class="row-text">
                  <span class="row-label">问题反馈</span>
                  <span class="row-hint">遇到 Bug、建议新功能或提交棋谱问题，欢迎到 Issues 反馈</span>
                </div>
                <button class="btn btn--link primary-soft" type="button" @click="openIssues">
                  <svg class="btn-icon" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48l-.01-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.9 1.52 2.34 1.08 2.91.83.09-.65.35-1.08.63-1.33-2.22-.25-4.56-1.11-4.56-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02a9.56 9.56 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85l-.01 2.75c0 .27.18.58.69.48A10 10 0 0 0 12 2Z" />
                  </svg>
                  提交 Issues
                </button>
              </div>
              <div class="row last">
                <div class="row-text">
                  <span class="row-label">GitHub</span>
                  <span class="row-hint">源码、Issue 与 Releases 都在这个仓库</span>
                </div>
                <button class="btn btn--link" type="button" @click="openGithub">
                  <svg class="btn-icon" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48l-.01-1.7c-2.78.6-3.37-1.34-3.37-1.34-.45-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.61.07-.61 1 .07 1.53 1.03 1.53 1.03.9 1.52 2.34 1.08 2.91.83.09-.65.35-1.08.63-1.33-2.22-.25-4.56-1.11-4.56-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.65 0 0 .84-.27 2.75 1.02a9.56 9.56 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.38.2 2.4.1 2.65.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.68-4.57 4.93.36.31.68.92.68 1.85l-.01 2.75c0 .27.18.58.69.48A10 10 0 0 0 12 2Z" />
                  </svg>
                  github.com/zuorn/xiangqi
                </button>
              </div>
            </div>

            <p class="about-note">
              界面偏好存在本机，换机器不会同步；引擎与棋谱数据保存在应用配置目录。
            </p>
          </div>
        </section>
      </div>
    </div>

    <SkinPickerDialog
      v-if="picker"
      :kind="picker"
      :current="currentSkinValue"
      @close="closePicker"
      @apply="applyPick"
    />
  </div>
</template>

<style scoped>
.settings-page {
  /* 设置现在是内容区里的一个页面：左侧导航栏保持可见，
     所以不再铺满整个窗口，而是占满 .game-main 的剩余空间 */
  --settings-max: 1080px;
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  z-index: 1200;
  display: flex;
  flex-direction: column;
  background: var(--bg);
  color: var(--fg);
  /* 右侧借出 .game-shell 的 10px 留白：页面铺到窗口边缘，
     滚动条才会贴着窗口最右侧 */
  margin-right: -10px;
}

.settings-head {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
  /* 左右内边距跟着居中容器算：返回按钮与下方分类导航左缘对齐 */
  padding: 12px max(20px, calc((100% - var(--settings-max)) / 2));
  border-bottom: 1px solid var(--border);
  /* 半透明 + 毛玻璃：底色与页面一致，内容从下方掠过时呈现磨砂效果 */
  background: color-mix(in srgb, var(--bg) 72%, transparent);
  -webkit-backdrop-filter: blur(14px) saturate(1.15);
  backdrop-filter: blur(14px) saturate(1.15);
}

.head-back {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1 1 auto;
  min-width: 0;
  /* 比分类导航左缘再往左一点，和导航列形成同一根视觉竖线 */
  margin-left: -8px;
  padding: 6px 10px 6px 4px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.head-back:hover .settings-title {
  color: var(--fg);
}

.back {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 9px;
  background: var(--bg-elevated);
  color: var(--fg-dim);
  transition: background 0.15s ease, color 0.15s ease;
}

.back:hover {
  background: var(--bg-hover);
  color: var(--fg);
}

.back svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.settings-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

.settings-ver {
  font-size: 12px;
  color: var(--fg-dim);
  font-variant-numeric: tabular-nums;
}

.head-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 10px;
}

.esc-hint {
  font-size: 12px;
  color: var(--fg-dim);
}

.github {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 9px;
  background: var(--bg-elevated);
  color: var(--fg-dim);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}

.github:hover {
  background: var(--bg-hover);
  color: var(--fg);
}

.github svg {
  width: 18px;
  height: 18px;
  fill: currentColor;
}

.settings-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: flex-start;
  /* 分类导航与设置项作为一个整体在窗口里居中：容器定宽、左右自动留白 */
  justify-content: center;
  /* 整页只有这一根滚动条，贴在窗口最右侧 */
  overflow-y: auto;
  overflow-x: hidden;
  /* 两侧都预留滚动条槽位，居中的容器不会因为滚动条出现而左右偏移 */
  scrollbar-gutter: stable both-edges;
}

/* 设置内容的唯一容器：左侧分类导航 + 右侧设置项，整体居中 */
.settings-shell {
  display: flex;
  align-items: flex-start;
  width: 100%;
  max-width: var(--settings-max);
  min-width: 0;
  min-height: 0;
}

.settings-nav {
  flex: 0 0 232px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 20px 12px;
  /* 导航列与页面同底色，不再用一条竖线把它和正文切开 */
  background: var(--bg);
  /* 内容滚动时分类导航停在顶部 */
  position: sticky;
  top: 0;
  align-self: flex-start;
}

.nav-item {
  display: flex;
  align-items: center;
  gap: 12px;
  height: 42px;
  padding: 0 10px;
  border: 0;
  border-radius: 10px;
  background: none;
  color: var(--fg);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}

.nav-item:hover {
  background: var(--bg-hover);
}

.nav-item.active {
  /* 选中项用蓝色胶囊，和左侧导航、工具栏的选中态同一套配色 */
  background: rgba(var(--state-blue-rgb), 0.16);
  color: var(--state-blue-fg);
}

.nav-item.active:hover {
  background: rgba(var(--state-blue-rgb), 0.22);
}

.nav-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  color: #fff;
}

.nav-icon svg {
  width: 17px;
  height: 17px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.nav-text {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.nav-label {
  font-size: 13px;
  line-height: 1.3;
}

.nav-item.active .nav-label {
  font-weight: 600;
}

.nav-hint {
  font-size: 11px;
  color: var(--fg-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.settings-main {
  flex: 1 1 auto;
  min-width: 0;
  padding: 24px 28px 40px;
}

.panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  /* 不再居中：内容紧贴左侧菜单、从左往右铺开，窗口再宽两侧也不会留下对称空白 */
  max-width: 900px;
  margin: 0;
}

.panel-head h2 {
  margin: 0 0 4px;
  font-size: 18px;
  font-weight: 600;
  line-height: 1.4;
}

.panel-desc {
  margin: 0;
  font-size: 12px;
  color: var(--fg-dim);
  line-height: 1.6;
}

.card {
  display: flex;
  flex-direction: column;
  padding: 4px 18px;
  border-radius: 14px;
  border: 1px solid var(--border);
  background: var(--bg-panel);
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  padding: 14px 0;
  border-bottom: 1px solid var(--divider);
}

.row.last {
  border-bottom: none;
}

/* 左侧迷你棋盘预览 + 右侧两张皮肤卡片：两侧同高，右侧两张卡片等分等高 */
.skin-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
  gap: 14px;
  align-items: stretch;
}

.skin-layout__board {
  min-width: 0;
  display: flex;
  align-items: stretch;
  justify-content: center;
  overflow: hidden;
  border-radius: 12px;
}

.skin-layout__board :deep(.board-preview-canvas) {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.skin-cards {
  display: grid;
  grid-template-rows: 1fr 1fr;
  gap: 12px;
  min-height: 0;
}

.skin-card {
  min-height: 0;
  overflow: hidden;
}

@media (max-width: 720px) {
  .skin-layout {
    grid-template-columns: minmax(0, 1fr);
  }
  .skin-card {
    flex: 0 1 auto;
  }
}

.skin-card {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-panel);
  min-height: 0;
}

.skin-card__preview {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 96px;
  height: 64px;
  border-radius: 8px;
  background: var(--bg-sunken);
  overflow: hidden;
  min-height: 0;
}

/* 棋盘/棋子预览：与左侧大预览同一条带裁剪（棋盘去棋子、棋子取第 1 行条带），
   比例对齐大预览（约 5:2.7），保证取景一致 */
.board-preview,
.piece-preview {
  position: relative;
  padding: 0;
  width: 120px;
  height: 64px;
}

.board-preview :deep(.board-preview-canvas),
.piece-preview :deep(.board-preview-canvas) {
  width: 100%;
  height: 100%;
  border-radius: 8px;
  box-shadow: none;
}

.board-preview img {
  object-fit: cover;
  object-position: center center;
}

.skin-card__info {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
}

.skin-card__label {
  font-size: 12px;
  line-height: 1.3;
  color: var(--fg-dim);
}

.skin-card__name {
  font-size: 13px;
  line-height: 1.3;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.skin-card__actions {
  flex: none;
  min-height: 0;
  display: flex;
  align-items: center;
  gap: 8px;
}

.row-text {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.row-label {
  font-size: 13px;
}

.row-hint {
  font-size: 11px;
  color: var(--fg-dim);
  line-height: 1.5;
}

/* 与引擎面板右上角快捷设置同款的段落块：标题 + 右侧数值 + 分段 chip */
.card.block {
  gap: 10px;
  padding: 16px 18px;
}

/* 棋盘主题画廊 */
.board-gallery {
  gap: 12px;
}

.board-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(94px, 1fr));
  gap: 10px;
}

.board-tile {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 11px;
  background: var(--bg-sunken);
  color: var(--fg);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
}

.board-tile:hover {
  border-color: var(--border-strong);
  background: var(--bg-hover);
}

.board-tile.on {
  border-color: var(--link-fg);
  box-shadow: 0 0 0 2px var(--focus-ring);
}

.board-tile__art {
  display: block;
  width: 100%;
  aspect-ratio: 672 / 744;
  border-radius: 7px;
  overflow: hidden;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.18);
}

.board-tile__name {
  font-size: 11.5px;
  line-height: 1.3;
  text-align: center;
  color: var(--fg-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.board-tile.on .board-tile__name {
  color: var(--fg);
  font-weight: 600;
}

.board-tile__mark {
  position: absolute;
  top: 6px;
  right: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
}

/* 棋子材质画廊：每格并排显示红帥与黑將，一眼看出材质与字色 */
.piece-gallery {
  gap: 12px;
}

.piece-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(94px, 1fr));
  gap: 10px;
}

.piece-tile {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: 11px;
  background: var(--bg-sunken);
  color: var(--fg);
  font: inherit;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
}

.piece-tile:hover {
  border-color: var(--border-strong);
  background: var(--bg-hover);
}

.piece-tile.on {
  border-color: var(--link-fg);
  box-shadow: 0 0 0 2px var(--focus-ring);
}

.piece-tile__art {
  display: block;
  width: 100%;
  aspect-ratio: 2.1 / 1;
  border-radius: 7px;
  overflow: hidden;
}

.piece-tile__name {
  font-size: 11.5px;
  line-height: 1.3;
  text-align: center;
  color: var(--fg-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.piece-tile.on .piece-tile__name {
  color: var(--fg);
  font-weight: 600;
}

.board-tile__mark svg {
  width: 12px;
  height: 12px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.4;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.block-title {
  font-size: 13px;
  font-weight: 600;
}

.block-sum {
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  color: var(--fg-dim);
}

.block-sum.blue {
  color: #7fa8ff;
}

.block-sum.orange {
  color: #f0a35e;
}

.block-note {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--fg-dim);
}

/* 分段控件：在卡片里按容器宽度等分（最多 420px） */
.seg-track {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  width: 100%;
  max-width: 420px;
  gap: 3px;
  padding: 3px;
  border-radius: 10px;
  background: var(--bg-sunken);
  vertical-align: middle;
}

/* 行内紧凑版：跟在设置项文字右侧，固定等宽，不被文字挤扁 */
.seg-track--inline {
  display: inline-flex;
  align-items: stretch;
  width: auto;
  max-width: none;
  flex: 0 0 auto;
}

/* 推演箭头：颜色圆点 + 粗细分段 */
.sketch-style {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px 0 14px;
}

.sketch-line {
  display: flex;
  align-items: center;
  gap: 14px;
}

.sketch-label {
  flex: 0 0 32px;
  font-size: 12px;
  color: var(--fg-dim);
}

.swatch-row {
  display: flex;
  gap: 10px;
}

.swatch {
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 50%;
  cursor: pointer;
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.18);
  transition: box-shadow 0.15s ease;
}

.swatch.on {
  box-shadow:
    0 0 0 2px var(--bg),
    0 0 0 4px var(--fg-dim);
}

/* 走子评分图例：左边圆徽章就是棋盘上真实画出来的那个，右边跟含义 */
.glyph-legend {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.glyph-sec {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--fg-dim);
}

.glyph-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.glyph-item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 22px;
}

.glyph-chip {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 22px;
  padding: 0 6px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1;
  white-space: nowrap;
  color: #fff;
  background: var(--fg-dim);
}

.glyph-chip.is-good {
  background: rgba(46, 158, 95, 0.94);
}

.glyph-chip.is-warn {
  background: rgba(214, 137, 16, 0.94);
}

.glyph-chip.is-bad {
  background: rgba(192, 57, 43, 0.94);
}

.glyph-chip.is-book {
  background: rgba(74, 111, 165, 0.94);
}

.glyph-name {
  flex: 0 0 74px;
  font-size: 12px;
}

.glyph-desc {
  font-size: 11.5px;
  color: var(--fg-dim);
}


/* 预览条带：动画速度 / 光圈转速卡片顶部的横向棋盘小样 */
.preview-strip {
  height: 96px;
  border-radius: 10px;
  overflow: hidden;
}

.preview-strip :deep(.board-preview-canvas) {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

/* 二选一选项卡片：左文右图，对应截图里走棋标记 / 选子样式 */
.two-col {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
  gap: 16px;
  align-items: center;
}

.two-col__text {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.option-grid {
  display: grid;
  gap: 10px;
}

.option-grid--2 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.option-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 10px 8px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--bg-sunken);
  color: var(--fg);
  font: inherit;
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
}

.option-card:hover {
  border-color: var(--border-strong);
  background: var(--bg-hover);
}

.option-card.on {
  border-color: var(--link-fg);
  background: var(--bg-active);
  box-shadow: 0 0 0 2px var(--focus-ring);
}

.option-card__art {
  display: block;
  width: 100%;
  height: 44px;
}

.option-card__name {
  font-size: 12px;
  color: var(--fg-dim);
}

.option-card.on .option-card__name {
  color: var(--link-fg);
  font-weight: 600;
}

@media (max-width: 720px) {
  .two-col {
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
}

.seg {
  min-width: 0;
  height: 32px;
  padding: 0 12px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--fg-dim);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
}

/* 紧凑版每段固定等宽，三个档位看起来是三个一样大的格子 */
.seg-track--inline .seg {
  flex: 1 1 0;
  min-width: 64px;
  padding: 0 14px;
}

.seg:hover:not(:disabled):not(.on) {
  color: var(--fg);
  background: color-mix(in srgb, var(--bg-panel) 55%, transparent);
}

.seg:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.seg:disabled {
  opacity: 0.45;
  cursor: default;
}

.seg.on {
  background: var(--bg-panel);
  color: #7fa8ff;
  font-weight: 600;
  box-shadow: 0 1px 2px var(--shadow-color), 0 2px 6px -3px var(--shadow-color);
}

.seg.on.orange {
  color: #f0a35e;
}

.seg-rec {
  margin-left: 3px;
  font-size: 10px;
  font-weight: 500;
  color: #7fa8ff;
}

.seg-input-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.card.block .seg-num {
  width: 76px;
}

.seg-unit {
  font-size: 11px;
  color: var(--fg-dim);
}

.seg-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.seg-hint-text {
  font-size: 11.5px;
  color: #f0a35e;
}

.seg-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: #7fa8ff;
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}

.seg-link:hover {
  text-decoration: underline;
}

:root[data-theme="light"] .block-sum.blue,
:root[data-theme="light"] .seg.on,
:root[data-theme="light"] .seg-rec,
:root[data-theme="light"] .seg-link {
  color: #2c6ef2;
}

:root[data-theme="light"] .block-sum.orange,
:root[data-theme="light"] .seg.on.orange,
:root[data-theme="light"] .seg-hint-text {
  color: #e8822b;
}

.grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 14px 24px;
  padding: 14px 0;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.field-label {
  font-size: 13px;
}

.field-hint {
  font-size: 11px;
  color: var(--fg-dim);
}

.input-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.input {
  height: 30px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-sunken);
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  outline: none;
}

.input:focus {
  border-color: var(--border-strong);
  box-shadow: 0 0 0 2px var(--focus-ring);
}

.input:disabled {
  opacity: 0.45;
}

.input.number {
  width: 90px;
}

.input.select {
  min-width: 120px;
  cursor: pointer;
}

.input-unit {
  font-size: 12px;
  color: var(--fg-dim);
  min-width: 20px;
}

/* 线程数 / 内存 的 ± 步进控件 */
.stepper {
  display: inline-flex;
  align-items: center;
  height: 34px;
  padding: 0 5px;
  border: 1px solid transparent;
  border-radius: 11px;
  background: var(--bg-sunken);
  transition: border-color 0.15s ease;
}

.stepper:hover {
  border-color: var(--border);
}

.stepper:focus-within {
  border-color: var(--border-strong);
}

.stepper-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--fg-dim);
  cursor: pointer;
}

.stepper-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  color: var(--fg);
}

.stepper-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.stepper-btn svg {
  width: 15px;
  height: 15px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
}

.stepper-input {
  width: 56px;
  height: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: #2c6ef2;
  font: inherit;
  font-size: 15px;
  font-weight: 700;
  text-align: center;
  font-variant-numeric: tabular-nums;
  outline: none;
}

[data-theme="dark"] .stepper-input {
  color: #7fa8ff;
}

.switch {
  display: inline-flex;
  align-items: center;
  cursor: pointer;
}

.switch input {
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
}

.switch-track {
  position: relative;
  width: 44px;
  height: 26px;
  border-radius: 13px;
  background: var(--bg-sunken);
  border: 1px solid var(--border);
  transition: background 0.16s ease, border-color 0.16s ease;
}

.switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--fg-dim);
  transition: transform 0.16s ease, background 0.16s ease;
}

.switch input:checked + .switch-track {
  background: var(--accent);
  border-color: var(--accent);
}

.switch input:checked + .switch-track .switch-thumb {
  transform: translateX(18px);
  background: #fff;
}

.switch input:focus-visible + .switch-track {
  box-shadow: 0 0 0 2px var(--focus-ring);
}

.btn {
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg-elevated);
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}

.btn:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}

.btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.btn.primary {
  border-color: var(--accent);
  background: rgba(var(--state-red-rgb), 0.18);
  color: var(--state-red-fg);
}

/* 更换按钮：参考站浅蓝描边 + 蓝色文字 */
.btn.primary-soft {
  border-color: var(--border-strong);
  background: var(--bg-elevated);
  color: var(--link-fg);
}

.btn.primary-soft:hover:not(:disabled) {
  border-color: var(--link-fg);
  background: var(--bg-hover);
}

.btn.ghost {
  background: none;
}

.btn.danger {
  color: var(--danger);
}

.btn.danger:hover:not(:disabled) {
  border-color: var(--danger);
  background: rgba(227, 66, 52, 0.12);
}

.btn--link {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.btn-icon {
  width: 15px;
  height: 15px;
  flex: none;
  fill: currentColor;
}

.panel-foot {
  display: flex;
  align-items: center;
  gap: 10px;
}

.panel-tip {
  font-size: 11px;
  color: var(--fg-dim);
}

/* 快捷键列表：左文右按键胶囊，与参考设置页一致 */
.shortcut-group {
  gap: 0;
}

.shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  padding: 13px 0;
  border-bottom: 1px solid var(--divider);
}

.shortcut-row.last {
  border-bottom: none;
}

.shortcut-label {
  font-size: 13px;
}

.shortcut-keys {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.key-chip {
  min-width: 28px;
  height: 26px;
  padding: 0 8px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-sunken);
  color: var(--fg-dim);
  font: inherit;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

/* 光晕深浅：预览条 + 滑块 + 右侧百分比 */
.halo-card .preview-strip {
  height: 176px;
}

.slider-label {
  flex: none;
  width: 36px;
  font-size: 12px;
  color: var(--fg-dim);
}

.slider-row {
  display: flex;
  align-items: center;
  gap: 12px;
}

.slider {
  flex: 1 1 auto;
  height: 24px;
  margin: 0;
  appearance: none;
  -webkit-appearance: none;
  background: transparent;
  cursor: pointer;
}

.slider::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 2px;
  background: var(--bg-sunken);
}

.slider::-webkit-slider-thumb {
  appearance: none;
  -webkit-appearance: none;
  width: 18px;
  height: 18px;
  margin-top: -7px;
  border: 2px solid #fff;
  border-radius: 50%;
  background: var(--link-fg);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
}

.slider::-moz-range-track {
  height: 4px;
  border-radius: 2px;
  background: var(--bg-sunken);
}

.slider::-moz-range-thumb {
  width: 16px;
  height: 16px;
  border: 2px solid #fff;
  border-radius: 50%;
  background: var(--link-fg);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
}

.slider:focus-visible {
  outline: none;
}

.slider-value {
  flex: none;
  min-width: 44px;
  text-align: right;
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--fg-dim);
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 28px 16px;
  border-radius: 10px;
  border: 1px dashed var(--border-strong);
  background: var(--bg-panel);
  text-align: center;
}

.empty-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 12px;
  background: var(--bg-elevated);
  color: var(--accent);
}

.empty-icon svg {
  width: 22px;
  height: 22px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.empty-title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.empty-hint {
  margin: 0;
  max-width: 380px;
  font-size: 12px;
  color: var(--fg-dim);
  line-height: 1.6;
}

.empty .btn {
  margin-top: 6px;
}

.engine-current {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 14px 0 10px;
  border-bottom: 1px solid var(--divider);
}

.engine-mark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  flex: none;
  border-radius: 9px;
  background: var(--bg-elevated);
  color: var(--accent);
}

.engine-mark svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.engine-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.engine-name {
  font-size: 13px;
  font-weight: 600;
}

.engine-path,
.engine-option-path {
  font-size: 11px;
  color: var(--fg-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.chip {
  flex: none;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--chip-bg);
  color: var(--chip-fg);
  font-size: 11px;
  letter-spacing: 0.5px;
}

.engine-actions {
  display: flex;
  gap: 8px;
  padding: 10px 0;
}

.list-card {
  gap: 2px;
  padding: 12px 18px;
}

.list-title {
  margin: 0 0 6px;
  font-size: 12px;
  color: var(--fg-dim);
}

.engine-option {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 8px;
  border-radius: 7px;
  cursor: pointer;
  transition: background 0.15s ease;
}

.engine-option:hover {
  background: var(--bg-hover);
}

.engine-option.active {
  background: var(--bg-active);
}

.engine-option input {
  accent-color: var(--accent);
}

.engine-option-name {
  font-size: 13px;
  flex: none;
  max-width: 160px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.engine-option-path {
  flex: 1 1 auto;
}

.value-text {
  font-size: 13px;
  color: var(--fg-dim);
  font-variant-numeric: tabular-nums;
}

.inline-note {
  margin: -2px 0 0;
  font-size: 11px;
  color: var(--fg-dim);
  line-height: 1.6;
}

.panel-error {
  margin: 0;
  padding: 8px 10px;
  border-radius: 7px;
  background: rgba(227, 66, 52, 0.12);
  border: 1px solid rgba(227, 66, 52, 0.35);
  color: var(--danger);
  font-size: 12px;
}

.about-note {
  margin: 0;
  font-size: 11px;
  color: var(--fg-dim);
  line-height: 1.7;
}
</style>














