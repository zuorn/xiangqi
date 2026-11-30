import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

export default defineConfig({
  root: "web",
  plugins: [vue()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/crates/**", "**/target/**"] }
  },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    target: "chrome120",
    // 图片/音效不进前端产物：它们由 Tauri 作为 resource 放到程序目录，
    // 运行时从程序目录读取，exe 内只有程序本体。
    copyPublicDir: false
  }
});
