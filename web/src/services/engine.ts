import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export interface EngineConfig {
  name: string;
  path: string;
  protocol: string;
  options: Record<string, string>;
}

export interface EngineSettings {
  engines: EngineConfig[];
  selected: string | null;
}

export interface EngineInfo {
  depth: number | null;
  seldepth: number | null;
  multipv: number | null;
  scoreCp: number | null;
  scoreMate: number | null;
  nodes: number | null;
  nps: number | null;
  hashfull: number | null;
  timeMs: number | null;
  pv: string[];
  cn: string;
}

export interface EngineBestMove {
  mv: string | null;
  ponder: string | null;
}

export const engineIpc = {
  settings: () => invoke<EngineSettings>("engine_settings"),
  add: (path: string) => invoke<EngineConfig>("engine_add", { path }),
  remove: (name: string) => invoke<EngineSettings>("engine_remove", { name }),
  select: (name: string) => invoke<EngineSettings>("engine_select", { name }),
  setMultipv: (value: number) => invoke<EngineSettings>("engine_set_multipv", { value }),
  /** 写引擎的某个 UCI/UCCI 选项（Threads / Hash 等），下次分析时按新值启动 */
  setOption: (name: string, value: string) =>
    invoke<EngineSettings>("engine_set_option", { name, value }),
  analyze: (
    fen: string,
    moves: string[],
    model: string | null = null,
    value: number | null = null,
    maxDepth: number | null = null,
    exclude: string[] = []
  ) => invoke<void>("engine_analyze", { fen, moves, model, value, maxDepth, exclude }),
  stop: () => invoke<void>("engine_stop"),
  shutdown: () => invoke<void>("engine_shutdown"),
  onInfo: (cb: (info: EngineInfo) => void) =>
    listen<EngineInfo>("engine://info", (e) => cb(e.payload)),
  onBestMove: (cb: (bm: EngineBestMove) => void) =>
    listen<EngineBestMove>("engine://bestmove", (e) => cb(e.payload))
};
