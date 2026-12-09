<script setup lang="ts">
import { computed } from "vue";
import { useNavStore } from "../stores/nav";
import { useReviewStore } from "../stores/review";
import type { MoveClass, ReviewedMove } from "../services/review";

const review = useReviewStore();
const nav = useNavStore();

const MODES = [
  { id: "quick", label: "快速", hint: "12 层，只看主要得失" },
  { id: "standard", label: "标准", hint: "16 层，日常复盘" },
  { id: "thorough", label: "彻底", hint: "20 层，补搜候选，能判妙手" }
] as const;

const ERROR_TEXT: Record<string, string> = {
  no_engine: "还没有选择引擎，先去设置里添加一个。",
  busy: "已经有一局在分析，等它跑完或点取消。",
  empty_game: "当前没有可分析的着法。",
  analysis_unavailable: "复盘分析需要在桌面端运行。",
  start_engine_failed: "引擎启动失败，检查路径与协议设置。",
  handshake_timeout: "引擎握手超时，可能路径不对或引擎不支持 UCI/UCCI。",
  no_info: "有局面连续拿不到评分，换个引擎或把档位调低再分析一次。",
  timeout: "有局面搜索超时，连续失败已中止分析。",
  cancelled: "已取消。"
};

const errorText = computed(() => {
  const code = review.error;
  if (!code) return "";
  // 有些错误带详情后缀（如 `start_engine_failed: ...`），按前缀归到同一条人话
  const key = Object.keys(ERROR_TEXT).find(
    (k) => code === k || code.startsWith(`${k}:`) || code.startsWith(`${k} `)
  );
  return key ? ERROR_TEXT[key] : code;
});

/** 与棋盘角标同一套符号，但列表里保留 emoji 版本的谱着 */
function symbol(item: ReviewedMove): string {
  if (item.badge === "brilliant") return "!!";
  if (item.badge === "great") return "!";
  if (item.badge === "book") return "📖";
  if (item.badge === "miss" || item.class === "missedWin") return "×";
  if (item.badge === "slow") return "慢";
  return CLASS_SYMBOL[item.class];
}

const CLASS_SYMBOL: Record<MoveClass, string> = {
  best: "★",
  excellent: "👍",
  good: "✓",
  inaccuracy: "?!",
  mistake: "?",
  blunder: "??",
  missedWin: "×"
};

const problems = computed(() =>
  review.items.filter(
    (m) =>
      m.class === "inaccuracy" ||
      m.class === "mistake" ||
      m.class === "blunder" ||
      m.class === "missedWin" ||
      m.badge === "miss"
  )
);

const highlights = computed(() =>
  review.items.filter((m) => m.badge === "brilliant" || m.badge === "great")
);

const redProblems = computed(() => problems.value.filter((m) => m.red).length);
const blackProblems = computed(() => problems.value.filter((m) => !m.red).length);

function go(ply: number) {
  void nav.jump(ply);
}
</script>

<template>
  <section class="review-panel">
    <header class="panel-head">
      <h2 class="panel-title">棋谱分析</h2>
      <span v-if="review.hasResult" class="summary-line">
        红 {{ review.red?.accuracy ?? 0 }}% · 黑 {{ review.black?.accuracy ?? 0 }}%
      </span>
      <button
        class="icon-close"
        type="button"
        title="关闭"
        aria-label="关闭"
        @click="review.closePanel()"
      >
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path
            d="M3.6 3.6l8.8 8.8M12.4 3.6l-8.8 8.8"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
          />
        </svg>
      </button>
    </header>

    <div class="mode-row">
      <div class="mode-track" role="group" aria-label="分析档位">
        <button
          v-for="mode in MODES"
          :key="mode.id"
          class="mode"
          :class="{ on: review.mode === mode.id }"
          type="button"
          :title="mode.hint"
          :disabled="review.running"
          @click="review.setMode(mode.id)"
        >
          {{ mode.label }}
        </button>
      </div>
      <button
        v-if="!review.running"
        class="start"
        type="button"
        @click="review.start()"
      >
        {{ review.hasResult ? "重新分析" : "开始分析" }}
      </button>
      <button v-else class="start cancel" type="button" @click="review.cancel()">
        取消
      </button>
    </div>

    <div v-if="review.running" class="progress">
      <div class="progress-bar">
        <span :style="{ width: `${review.progress}%` }"></span>
      </div>
      <span class="progress-text">{{ review.scanned }} / {{ review.total }}</span>
    </div>

    <p v-if="errorText" class="panel-error">{{ errorText }}</p>

    <template v-if="review.hasResult">
      <div class="stats">
        <div class="stat">
          <span class="stat-side red">红</span>
          <strong>{{ review.red?.accuracy ?? 0 }}%</strong>
          <span class="stat-sub">
            平均损失 {{ review.red?.avgLoss ?? 0 }}% · 问题 {{ redProblems }}
          </span>
        </div>
        <div class="stat">
          <span class="stat-side">黑</span>
          <strong>{{ review.black?.accuracy ?? 0 }}%</strong>
          <span class="stat-sub">
            平均损失 {{ review.black?.avgLoss ?? 0 }}% · 问题 {{ blackProblems }}
          </span>
        </div>
      </div>

      <div class="sections">
        <div class="section">
          <h3 class="section-title">亮点 {{ highlights.length }}</h3>
          <p v-if="highlights.length === 0" class="section-empty">
            没有妙手或绝佳。彻底档才会判定这两类。
          </p>
          <button
            v-for="item in highlights"
            :key="`h${item.ply}`"
            class="row"
            type="button"
            @click="go(item.ply)"
          >
            <span class="no">{{ Math.floor(item.ply / 2) + 1 }}.</span>
            <span class="side" :class="{ red: item.red }">{{ item.red ? "红" : "黑" }}</span>
            <span class="move">{{ item.cn || item.mv }}</span>
            <span class="glyph good">{{ symbol(item) }}</span>
          </button>
        </div>

        <div class="section">
          <h3 class="section-title">问题 {{ problems.length }}</h3>
          <p v-if="problems.length === 0" class="section-empty">没有明显失误。</p>
          <button
            v-for="item in problems"
            :key="`p${item.ply}`"
            class="row"
            type="button"
            @click="go(item.ply)"
          >
            <span class="no">{{ Math.floor(item.ply / 2) + 1 }}.</span>
            <span class="side" :class="{ red: item.red }">{{ item.red ? "红" : "黑" }}</span>
            <span class="move">{{ item.cn || item.mv }}</span>
            <span class="loss">-{{ item.loss.toFixed(1) }}%</span>
            <span class="glyph" :class="item.badge === 'miss' ? 'bad' : 'warn'">
              {{ symbol(item) }}
            </span>
          </button>
        </div>
      </div>
    </template>

    <p v-else-if="!review.running && !errorText" class="panel-hint">
      逐手把分数换算成胜率，按损失分档：≤0.5% 最佳、≤2% 优秀、&lt;5% 好着、&lt;10% 软着、&lt;20% 错着、其余漏着。
    </p>
  </section>
</template>

<style scoped>
.review-panel {
  flex: 1 1 auto;
  min-height: 120px;
  max-height: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  overflow: hidden;
}

.panel-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.panel-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 1px;
}

.summary-line {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--fg-dim);
  font-variant-numeric: tabular-nums;
}

.icon-close {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fg-dim);
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}

.icon-close:hover {
  background: var(--bg-elevated);
  color: var(--fg);
}

.icon-close:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}

.mode-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

/* 三个档位做成一体式分段控件：灰底轨道 + 亮色胶囊 + 蓝字，跟设置页同一套观感 */
.mode-track {
  display: inline-flex;
  align-items: stretch;
  flex: none;
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  background: var(--bg-sunken);
}

.mode {
  min-width: 56px;
  height: 24px;
  padding: 0 12px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fg-dim);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
}

.mode:hover:not(:disabled):not(.on) {
  color: var(--fg);
}

.mode.on {
  background: var(--bg-panel);
  color: #7fa8ff;
  font-weight: 600;
  box-shadow: 0 1px 2px var(--shadow-color), 0 2px 6px -3px var(--shadow-color);
}

.mode:disabled {
  opacity: 0.45;
  cursor: default;
}

:root[data-theme="light"] .mode.on {
  color: #2c6ef2;
}

.start {
  margin-left: auto;
  padding: 4px 12px;
  border: 1px solid var(--accent);
  border-radius: 6px;
  background: var(--bg-elevated);
  color: var(--accent);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.start.cancel {
  border-color: var(--danger-soft);
  color: var(--danger-soft);
}

.progress {
  display: flex;
  align-items: center;
  gap: 8px;
}

.progress-bar {
  flex: 1;
  height: 4px;
  border-radius: 2px;
  background: var(--border);
  overflow: hidden;
}

.progress-bar span {
  display: block;
  height: 100%;
  border-radius: 2px;
  background: var(--accent);
  transition: width 0.2s;
}

.progress-text {
  flex: none;
  font-size: 11px;
  color: var(--fg-dim);
  font-variant-numeric: tabular-nums;
}

.stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--bg-elevated);
}

.stat-side {
  font-size: 11px;
  color: var(--fg-dim);
}

.stat-side.red {
  color: var(--danger-soft);
}

.stat strong {
  font-size: 16px;
  font-variant-numeric: tabular-nums;
}

.stat-sub {
  font-size: 11px;
  color: var(--fg-dim);
  font-variant-numeric: tabular-nums;
}

.sections {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
}

.section-title {
  margin: 0 0 2px;
  font-size: 12px;
  font-weight: 600;
  color: var(--fg-dim);
}

.section-empty {
  margin: 0 0 2px;
  font-size: 12px;
  color: var(--fg-dim);
}

.row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 2px 4px;
  border: none;
  border-radius: 5px;
  background: none;
  color: var(--fg);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.row:hover {
  background: var(--bg-active);
}

.no {
  flex: none;
  width: 22px;
  color: var(--fg-dim);
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.side {
  flex: none;
  font-size: 11px;
  color: var(--fg-dim);
}

.side.red {
  color: var(--danger-soft);
}

.move {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.loss {
  flex: none;
  font-size: 11px;
  color: var(--warn);
  font-variant-numeric: tabular-nums;
}

.glyph {
  flex: none;
  min-width: 18px;
  padding: 0 3px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 700;
  text-align: center;
  color: #fff;
}

.glyph.good {
  background: rgba(46, 158, 95, 0.9);
}

.glyph.warn {
  background: rgba(214, 137, 16, 0.9);
}

.glyph.bad {
  background: rgba(192, 57, 43, 0.9);
}

.panel-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--fg-dim);
}

.panel-error {
  margin: 0;
  font-size: 12px;
  color: var(--warn);
}
</style>
