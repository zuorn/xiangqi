# -*- coding: utf-8 -*-
"""生成外置棋子图片。

复刻 web/src/components/ChessBoardCanvas.vue 里 drawPiece() 的视觉配方
（金色外圈 + 木面径向高光 + 阴影 + 楷体字形），输出到仓库根 pieces/ 目录，
运行时按 pieces/<side>_<type>.png 从程序目录读取。

用法：python scripts/gen_pieces.py
"""
import os
import numpy as np
from PIL import Image, ImageDraw, ImageFont

PIECE = 72.0
BOX = PIECE * 1.25          # 图片覆盖的棋格逻辑边长（留出阴影余量）
SS = 16                     # 渲染超采样倍数
OUT = 4                     # 最终导出倍数
SIZE = int(BOX * SS)

RED = (0xa3, 0x26, 0x1c)
BLACK = (0x17, 0x34, 0x3a)
FONT_PATH = r"C:\Windows\Fonts\simkai.ttf"

# type -> 红方字 / 黑方字
TYPES = [
    ("king", "帥", "將"),
    ("advisor", "仕", "士"),
    ("elephant", "相", "象"),
    ("horse", "馬", "馬"),
    ("chariot", "車", "車"),
    ("cannon", "炮", "炮"),
    ("pawn", "兵", "卒"),
]


def over(dst, rgb, alpha):
    """straight-alpha 的 over 合成，dst 为 HxWx4 float(0-1)。"""
    a = alpha[..., None]
    out_a = a + dst[..., 3:4] * (1 - a)
    num = rgb * a + dst[..., :3] * dst[..., 3:4] * (1 - a)
    with np.errstate(invalid="ignore", divide="ignore"):
        out_rgb = np.where(out_a > 1e-6, num / np.maximum(out_a, 1e-6), 0)
    dst[..., :3] = out_rgb
    dst[..., 3:4] = out_a
    return dst


def xy():
    c = SIZE / 2.0
    y, x = np.mgrid[0:SIZE, 0:SIZE]
    return x - c, y - c


def radial(px, py, r_in, r_out, stops):
    """stops: [(t, value), ...]，t 在 r_in..r_out 之间线性映射。"""
    d = np.hypot(px, py)
    t = np.clip((d - r_in) / max(r_out - r_in, 1e-6), 0, 1)
    return np.interp(t, [s[0] for s in stops], [s[1] for s in stops])


def make_piece(word: str, color) -> Image.Image:
    r = PIECE * 0.455 * SS
    dst = np.zeros((SIZE, SIZE, 4), dtype=np.float64)
    x, y = xy()

    # 1) 右下柔和投影（y 方向压扁 0.92）
    sx, sy = x - PIECE * 0.04 * SS, (y - PIECE * 0.06 * SS) / 0.92
    a = radial(sx, sy, r * 0.5, r * 1.18, [(0, 0.42), (0.7, 0.26), (1, 0.0)])
    over(dst, np.array([60, 35, 15], dtype=np.float64) / 255.0,
         a * (np.hypot(sx, sy) <= r * 1.18))

    # 2) 金色外圈（左上到右下线性渐变）
    d = np.hypot(x, y)
    g = np.clip(((x + r) + (y + r)) / (4 * r), 0, 1)
    rim = np.zeros((SIZE, SIZE, 3), dtype=np.float64)
    for ch in range(3):
        rim[..., ch] = np.interp(
            g,
            [0, 0.35, 0.7, 1],
            [[0xff, 0xe9, 0xb8][ch], [0xe8, 0xbf, 0x7a][ch],
             [0xc6, 0x8f, 0x45][ch], [0x9a, 0x63, 0x28][ch]],
        ) / 255.0
    over(dst, rim, (d <= r).astype(np.float64))

    # 3) 木面 + 左上径向高光
    fx, fy = x - (-r * 0.28), y - (-r * 0.32)
    fd = np.hypot(fx, fy)
    face = np.zeros((SIZE, SIZE, 3), dtype=np.float64)
    t = np.clip(fd / (r * 1.2), 0, 1)
    for ch in range(3):
        face[..., ch] = np.interp(
            t, [0, 0.55, 1],
            [[0xff, 0xfa, 0xf0][ch], [0xf7, 0xe6, 0xc4][ch], [0xeb, 0xd0, 0x9b][ch]],
        ) / 255.0
    over(dst, face, (d <= r * 0.87).astype(np.float64))

    # 4) 木面描边 + 高光弧 + 字形
    layer = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    dr = ImageDraw.Draw(layer)
    c = SIZE / 2
    ring = (round(c - r * 0.87), round(c - r * 0.87), round(c + r * 0.87), round(c + r * 0.87))
    dr.ellipse(ring, outline=(146, 99, 44, 115), width=max(1, round(SS)))
    arc = (round(c - r * 0.94), round(c - r * 0.94), round(c + r * 0.94), round(c + r * 0.94))
    dr.arc(arc, start=194, end=310, fill=(255, 255, 255, 166), width=max(1, round(1.6 * SS)))
    fs = r * 1.18
    font = ImageFont.truetype(FONT_PATH, round(fs))
    dr.text((c, c + fs * 0.03), word, font=font, fill=color + (255,), anchor="mm")

    arr = np.asarray(layer, dtype=np.float64) / 255.0
    over(dst, arr[..., :3], arr[..., 3])

    out = Image.fromarray((np.clip(dst, 0, 1) * 255).round().astype(np.uint8), "RGBA")
    return out.resize((int(BOX * OUT), int(BOX * OUT)), Image.LANCZOS)


def main():
    root = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "pieces")
    os.makedirs(root, exist_ok=True)
    for name, red_word, black_word in TYPES:
        make_piece(red_word, RED).save(os.path.join(root, f"red_{name}.png"))
        make_piece(black_word, BLACK).save(os.path.join(root, f"black_{name}.png"))
        print(f"pieces/red_{name}.png, pieces/black_{name}.png")


if __name__ == "__main__":
    main()
