import { convertFileSrc } from "@tauri-apps/api/core";
import { resolveResource } from "@tauri-apps/api/path";

export type SoundName = "click" | "move" | "capture" | "check" | "win";

const NAMES: SoundName[] = ["click", "move", "capture", "check", "win"];

let ctx: AudioContext | null = null;
let decoded: Partial<Record<SoundName, AudioBuffer>> = {};
let loading: Promise<void> | null = null;
let enabled = localStorage.getItem("ui.sound") !== "off";
let primed = false;

const urlCache: Partial<Record<SoundName, string[]>> = {};
const pool: Partial<
  Record<SoundName, { urls: string[]; idx: number; el: HTMLAudioElement }>
> = {};

/**
 * 音效源文件在仓库 resources/sound/，随程序发布到程序目录下的 sound/（Tauri resource），
 * 不再打进 exe。取不到资源时退回 /sound/（纯浏览器调试用，由 vite publicDir 提供）。
 */
async function candidates(name: SoundName): Promise<string[]> {
  const cached = urlCache[name];
  if (cached) return cached;
  const urls: string[] = [];
  try {
    const path = await resolveResource(`sound/${name}.wav`);
    urls.push(convertFileSrc(path));
  } catch {
    // 非 Tauri 环境（直接开浏览器调试）
  }
  urls.push(`/sound/${name}.wav`);
  urlCache[name] = urls;
  return urls;
}

async function fetchFirst(urls: string[]): Promise<ArrayBuffer | null> {
  for (const url of urls) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.arrayBuffer();
    } catch {
      // 换下一个来源
    }
  }
  return null;
}

export function isSoundEnabled(): boolean {
  return enabled;
}

export function setSoundEnabled(on: boolean) {
  enabled = on;
  localStorage.setItem("ui.sound", on ? "on" : "off");
  if (on) playSound("click");
}

function load(audio: AudioContext) {
  if (!loading) {
    loading = Promise.all(
      NAMES.map(async (name) => {
        try {
          if (decoded[name]) return;
          const raw = await fetchFirst(await candidates(name));
          if (!raw) return;
          decoded[name] = await audio.decodeAudioData(raw);
        } catch {
          // 音效缺失时静默，不影响对局
        }
      })
    ).then(() => undefined);
  }
  return loading;
}

function ensureContext(): AudioContext | null {
  if (typeof AudioContext === "undefined") return null;
  if (!ctx) {
    try {
      ctx = new AudioContext();
    } catch {
      return null;
    }
  }
  if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
  return ctx;
}

// WebView2/浏览器要求真实用户手势后才能出声：首个手势时创建并恢复上下文，顺带预载音效。
function prime() {
  if (primed) return;
  primed = true;
  const audio = ensureContext();
  if (audio) void load(audio);
}

if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", prime, { capture: true, once: true, passive: true });
  window.addEventListener("keydown", prime, { capture: true, once: true, passive: true });
}

async function playFallback(name: SoundName) {
  try {
    let st = pool[name];
    if (!st) {
      const urls = await candidates(name);
      if (!urls.length) return;
      const el = new Audio(urls[0]);
      st = pool[name] = { urls, idx: 0, el };
      el.addEventListener("error", () => {
        if (st!.idx + 1 < st!.urls.length) {
          st!.idx += 1;
          st!.el.src = st!.urls[st!.idx];
        }
      });
    }
    st.el.currentTime = 0;
    void st.el.play().catch(() => undefined);
  } catch {
    // 无音频设备等场景静默
  }
}

export function playSound(name: SoundName) {
  if (!enabled) return;
  const audio = ensureContext();
  if (!audio) {
    void playFallback(name);
    return;
  }
  void load(audio)
    .then(() => {
      const buffer = decoded[name];
      if (!buffer) {
        void playFallback(name);
        return;
      }
      const start = () => {
        const src = audio.createBufferSource();
        src.buffer = buffer;
        src.connect(audio.destination);
        src.start();
      };
      if (audio.state === "suspended") {
        audio.resume().then(start).catch(() => void playFallback(name));
      } else {
        start();
      }
    })
    .catch(() => void playFallback(name));
}
