# -*- coding: utf-8 -*-
"""
生成「将军」提示音候选 WAV。
格式与项目既有音效保持一致：11025 Hz / 单声道 / 16-bit PCM。

用法:
    python scripts/gen_check_sound.py            # 生成候选 A、B 到 web/public/assets/sound/
    python scripts/gen_check_sound.py --final A  # 把选定候选定稿为 check.wav
"""
import sys
import wave
import struct
import numpy as np

SR = 11025
OUT_DIR = r"D:\code\public-Xiangqi\web\public\assets\sound"


def bell(freq: float, dur: float, amp: float, decay: float) -> np.ndarray:
    """金属敲击声：非谐和泛音列 + 指数衰减 + 起振瞬态。"""
    n = int(SR * dur)
    t = np.arange(n) / SR
    # 非谐和泛音（模拟锣/铃），权重与各自衰减系数
    partials = [
        (1.00, 1.00, 1.00),
        (2.01, 0.55, 1.60),
        (2.74, 0.32, 2.40),
        (3.76, 0.16, 3.40),
    ]
    sig = np.zeros(n)
    for ratio, weight, dmul in partials:
        sig += weight * np.sin(2 * np.pi * freq * ratio * t)
    # 指数衰减包络
    env = np.exp(-decay * dmul * t)
    # 5ms 快速起振，避免爆音
    attack = int(0.005 * SR)
    env[:attack] *= np.linspace(0, 1, attack)
    sig *= env * amp

    # 敲击瞬间的短噪声瞬态
    noise = np.random.default_rng(0).standard_normal(n)
    noise_env = np.exp(-60 * t)
    sig += 0.12 * noise * noise_env
    return sig


def candidate_a() -> np.ndarray:
    """A：双音上扬锣声（先低后高，第二声强调）。"""
    total = int(SR * 0.85)
    mix = np.zeros(total)

    def add(start: float, freq: float, dur: float, amp: float, decay: float):
        clip = bell(freq, dur, amp, decay)
        i0 = int(start * SR)
        i1 = min(total, i0 + len(clip))
        mix[i0:i1] += clip[: i1 - i0]

    add(0.00, 523.25, 0.34, 0.75, 5.0)   # C5
    add(0.27, 659.25, 0.46, 0.90, 4.2)   # E5，更高更亮
    return mix


def candidate_b() -> np.ndarray:
    """B：单声警示钟（带轻微颤音，短促有力）。"""
    dur = 0.55
    n = int(SR * dur)
    t = np.arange(n) / SR
    vib = 1 + 0.015 * np.sin(2 * np.pi * 6 * t)  # 颤音
    f0 = 739.99  # F#5
    sig = np.sin(2 * np.pi * f0 * vib * t)
    sig += 0.4 * np.sin(2 * np.pi * f0 * 2.01 * t)
    env = np.exp(-5.5 * t)
    attack = int(0.004 * SR)
    env[:attack] *= np.linspace(0, 1, attack)
    return sig * env * 0.9


def normalize(sig: np.ndarray, peak: float = 0.92) -> np.ndarray:
    m = np.abs(sig).max()
    if m > 0:
        sig = sig * (peak / m)
    return sig


def save_wav(path: str, sig: np.ndarray) -> None:
    pcm = np.clip(sig, -1, 1)
    pcm16 = (pcm * 32767).astype(np.int16)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm16.tobytes())
    print(f"写入 {path}  时长={len(pcm16)/SR:.3f}s 峰值={np.abs(pcm16).max()}")


def main() -> None:
    args = sys.argv[1:]
    final = None
    if "--final" in args:
        final = args[args.index("--final") + 1].upper()

    a = normalize(candidate_a())
    b = normalize(candidate_b())

    if final == "A":
        save_wav(f"{OUT_DIR}\\check.wav", a)
    elif final == "B":
        save_wav(f"{OUT_DIR}\\check.wav", b)
    else:
        save_wav(f"{OUT_DIR}\\check-a.wav", a)
        save_wav(f"{OUT_DIR}\\check-b.wav", b)


if __name__ == "__main__":
    main()
