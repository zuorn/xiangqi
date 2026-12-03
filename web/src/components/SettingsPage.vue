<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { useSettingsStore } from "../stores/settings";import { useEngineStore } from "../stores/engine";
import { useGameStore } from "../stores/game";
import { useLinkStore, DEFAULT_LINK_SETTINGS } from "../stores/link";
import { useUpdateStore } from "../stores/update";
import { inTauri } from "../services/ipc";

const emit = defineEmits<{ close: [] }>();

const props = defineProps<{
  initialTab?: "board" | "engine" | "link" | "about";
}>();

const prefs = useSettingsStore();
const engine = useEngineStore();
const game = useGameStore();
const link = useLinkStore();
const updates = useUpdateStore();

type TabId = "board" | "engine" | "link" | "about";

const tabs: { id: TabId; label: string; hint: string }[] = [
  { id: "board", label: "棋盘与棋子", hint: "走子动画、提示箭头" },
  { id: "engine", label: "引擎设置", hint: "引擎、思考时间、深度" },
  { id: "link", label: "连线设置", hint: "扫描与点击节奏" },
  { id: "about", label: "关于", hint: "版本与更新" }
];

const active = ref<TabId>(props.initialTab ?? "board");
const busy = ref(false);
const linkDraft = reactive({ ...link.settings });

onMounted(() => {
  // 浏览器预览时没有 Tauri 后端，跳过引擎列表刷新
  if (inTauri()) void engine.refresh();
  window.addEventListener("keydown", onKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
});

function onKeydown(e: KeyboardEvent) {
  if (e.key === "Escape") close();
}

function close() {
  emit("close");
}

/* ---------------- 棋盘与棋子 ---------------- */

function setBoard(patch: { animate?: boolean; tips?: boolean }) {
  prefs.setBoard(patch);
}

function resetBoard() {
  prefs.resetBoard();
}

function flipBoard() {
  game.toggleFlip();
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

/* ---------------- 关于 ---------------- */

const version = computed(() => updates.version || "—");

function checkUpdate() {
  void updates.checkUpdate(false);
}

async function openGithub() {
  const url = "https://github.com/zuorn/xiangqi";
  try {
    if (inTauri()) await invoke("open_external", { url });
    else window.open(url, "_blank", "noopener");
  } catch {
    /* 打不开浏览器不影响使用 */
  }
}
</script>

<template>
  <div class="settings-page">
    <header class="settings-head">
      <button class="back" type="button" title="返回棋局" @click="close">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M14.5 5 8 12l6.5 7" />
        </svg>
        返回
      </button>
      <h1 class="settings-title">设置</h1>
      <span class="settings-ver">v{{ version }}</span>
    </header>

    <div class="settings-body">
      <nav class="settings-nav">
        <button
          v-for="tab in tabs"
          :key="tab.id"
          class="nav-item"
          type="button"
          :class="{ active: active === tab.id }"
          @click="active = tab.id"
        >
          <span class="nav-label">{{ tab.label }}</span>
          <span class="nav-hint">{{ tab.hint }}</span>
        </button>
      </nav>

      <section class="settings-main">
        <!-- 棋盘与棋子 -->
        <div v-if="active === 'board'" class="panel">
          <header class="panel-head">
            <h2>棋盘与棋子</h2>
            <p class="panel-desc">只影响画面表现，不改变棋局与引擎计算。</p>
          </header>

          <div class="card">
            <div class="row">
              <div class="row-text">
                <span class="row-label">走子动画</span>
                <span class="row-hint">棋子抬脚—移动—落子的过渡；关闭后直接跳到目标格</span>
              </div>
              <label class="switch">
                <input
                  type="checkbox"
                  :checked="prefs.board.animate"
                  @change="setBoard({ animate: ($event.target as HTMLInputElement).checked })"
                />
                <span class="switch-track"><span class="switch-thumb"></span></span>
              </label>
            </div>
            <div class="row">
              <div class="row-text">
                <span class="row-label">引擎提示箭头</span>
                <span class="row-hint">分析时在棋盘上画出最佳着法，第一名紫色、其余绿色</span>
              </div>
              <label class="switch">
                <input
                  type="checkbox"
                  :checked="prefs.board.tips"
                  @change="setBoard({ tips: ($event.target as HTMLInputElement).checked })"
                />
                <span class="switch-track"><span class="switch-thumb"></span></span>
              </label>
            </div>
            <div class="row last">
              <div class="row-text">
                <span class="row-label">棋盘方向</span>
                <span class="row-hint">等价于工具栏的「翻转」，红黑互换视角</span>
              </div>
              <button class="btn" type="button" @click="flipBoard">
                {{ game.flipped ? "黑方在下（点击翻转）" : "红方在下（点击翻转）" }}
              </button>
            </div>
          </div>

          <footer class="panel-foot">
            <button class="btn ghost" type="button" @click="resetBoard">恢复默认</button>
            <span class="panel-tip">默认：开启动画与引擎提示箭头</span>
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
                <span class="row-hint">模板匹配与像素比对同时参与，识别更稳但更占 CPU</span>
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
            <div class="row last">
              <div class="row-text">
                <span class="row-label">GitHub</span>
                <span class="row-hint">源码、Issue 与 Releases 都在这个仓库</span>
              </div>
              <button class="btn" type="button" @click="openGithub">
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
</template>

<style scoped>
.settings-page {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  flex-direction: column;
  background: var(--bg);
  color: var(--fg);
}

.settings-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-panel);
}

.back {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 30px;
  padding: 0 10px 0 6px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--bg-elevated);
  color: var(--fg);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.back:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
}

.back svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.settings-title {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 1px;
}

.settings-ver {
  margin-left: auto;
  font-size: 12px;
  color: var(--fg-dim);
}

.settings-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: stretch;
}

.settings-nav {
  flex: 0 0 190px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px 8px;
  border-right: 1px solid var(--border);
  background: var(--bg-panel);
  overflow-y: auto;
}

.nav-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: none;
  color: var(--fg);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}

.nav-item:hover {
  background: var(--bg-hover);
}

.nav-item.active {
  background: var(--bg-active);
  border-color: var(--border-strong);
}

.nav-label {
  font-size: 13px;
}

.nav-item.active .nav-label {
  color: var(--accent);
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
  overflow-y: auto;
  padding: 18px 22px 28px;
}

.panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-width: 760px;
  margin: 0 auto;
}

.panel-head h2 {
  margin: 0 0 4px;
  font-size: 16px;
  font-weight: 600;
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
  padding: 4px 16px;
  border-radius: 10px;
  border: 1px solid var(--border);
  background: var(--bg-panel);
}

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  padding: 13px 0;
  border-bottom: 1px solid var(--divider);
}

.row.last {
  border-bottom: none;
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
  padding: 14px 16px;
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

.seg-track {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  max-width: 360px;
  gap: 2px;
  padding: 3px;
  border-radius: 9px;
  background: var(--bg-sunken);
}

.seg {
  min-width: 0;
  height: 32px;
  padding: 0 2px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--fg-dim);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s ease, box-shadow 0.15s ease;
}

.seg:hover:not(:disabled):not(.on) {
  color: var(--fg);
}

.seg:disabled {
  opacity: 0.45;
  cursor: default;
}

.seg.on {
  background: var(--bg-panel);
  color: #7fa8ff;
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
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
  width: 38px;
  height: 20px;
  border-radius: 10px;
  background: var(--bg-sunken);
  border: 1px solid var(--border);
  transition: background 0.16s ease, border-color 0.16s ease;
}

.switch-thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: var(--fg-dim);
  transition: transform 0.16s ease, background 0.16s ease;
}

.switch input:checked + .switch-track {
  background: rgba(var(--state-red-rgb), 0.28);
  border-color: var(--accent);
}

.switch input:checked + .switch-track .switch-thumb {
  transform: translateX(18px);
  background: var(--accent);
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

.panel-foot {
  display: flex;
  align-items: center;
  gap: 10px;
}

.panel-tip {
  font-size: 11px;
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
  padding: 12px 16px;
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














