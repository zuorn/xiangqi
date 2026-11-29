export type SoundName = "click" | "move" | "capture" | "check" | "win";

const NAMES: SoundName[] = ["click", "move", "capture", "check", "win"];

let ctx: AudioContext | null = null;
let buffers: Partial<Record<SoundName, AudioBuffer>> = {};
let loading: Promise<void> | null = null;
let enabled = localStorage.getItem("ui.sound") !== "off";
let primed = false;

const audioPool: Partial<Record<SoundName, HTMLAudioElement>> = {};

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
          const res = await fetch(`/assets/sound/${name}.wav`);
          if (!res.ok) return;
          buffers[name] = await audio.decodeAudioData(await res.arrayBuffer());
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

function playFallback(name: SoundName) {
  try {
    const el = (audioPool[name] ??= new Audio(`/assets/sound/${name}.wav`));
    el.currentTime = 0;
    void el.play().catch(() => undefined);
  } catch {
    // 无音频设备等场景静默
  }
}

export function playSound(name: SoundName) {
  if (!enabled) return;
  const audio = ensureContext();
  if (!audio) {
    playFallback(name);
    return;
  }
  void load(audio)
    .then(() => {
      const buffer = buffers[name];
      if (!buffer) {
        playFallback(name);
        return;
      }
      const start = () => {
        const src = audio.createBufferSource();
        src.buffer = buffer;
        src.connect(audio.destination);
        src.start();
      };
      if (audio.state === "suspended") {
        audio.resume().then(start).catch(() => playFallback(name));
      } else {
        start();
      }
    })
    .catch(() => playFallback(name));
}
