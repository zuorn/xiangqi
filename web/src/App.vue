<script setup lang="ts">
import { onMounted } from "vue";
import BookPanel from "./components/BookPanel.vue";
import ChessBoardCanvas from "./components/ChessBoardCanvas.vue";
import EnginePanel from "./components/EnginePanel.vue";
import ManualPanel from "./components/ManualPanel.vue";
import NavBar from "./components/NavBar.vue";
import ScoreChart from "./components/ScoreChart.vue";
import ToolBar from "./components/ToolBar.vue";
import { useGameStore } from "./stores/game";
import { useEngineStore } from "./stores/engine";
import { useManualStore } from "./stores/manual";

const game = useGameStore();
const engine = useEngineStore();
const manual = useManualStore();

onMounted(() => {
  void game.load();
});
</script>

<template>
  <main class="game-shell">
    <header class="game-header">
      <h1 class="title">TCHESS</h1>
      <span class="status" :class="{ alert: game.message === '将军！' || game.gameOver }">
        {{ game.error || game.message }}
      </span>
    </header>
    <ToolBar />
    <div class="game-body">
      <section class="board-col">
        <div class="board-area">
          <ChessBoardCanvas
            v-if="game.ready"
            :rows="game.rows"
            :selected="game.selected"
            :last-step="game.lastStep"
            :tips="engine.tips"
            @cell-click="game.clickCell"
          />
        </div>
        <NavBar />
      </section>
      <aside class="side-area">
        <EnginePanel />
        <ManualPanel />
        <BookPanel v-show="!manual.open" />
        <ScoreChart />
      </aside>
    </div>
  </main>
</template>
