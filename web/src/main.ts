import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./App.vue";
import "./styles/base.css";
import { applyStoredTheme } from "./stores/theme";

applyStoredTheme();

createApp(App).use(createPinia()).mount("#app");
