/**
 * 生成皮肤清单 resources/skins/manifest.json。
 *
 * 扫描 resources/skins/board/<hash>/ 与 resources/skins/piece/<hash>/，
 * 读取每套皮肤自带的 skin.json（名称取 meta.title / meta.text），并：
 *  - 棋盘：解析 board.webp 的像素尺寸，测量图内网格的实际位置与格距
 *    （params 给的是「逻辑坐标」，图片通常是 1.4 倍左右的分辨率，所以必须换算），
 *    无法可靠测量时退回 params 推算值；
 *  - 棋子：测量 alpha 包围盒，算出「贴图盒相对一格的倍数」，让不同套装的
 *    圆盘直径在棋盘上大小一致。
 *
 * 前端只读这个 manifest，不再逐个读 skin.json（打包后目录结构依然可用）。
 *
 * 用法：node scripts/gen-skins.mjs
 *   需要本机有 ffmpeg（仅用于把 webp 解码成原始像素来测量，不影响产物）。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import url from "node:url";

const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const skinsRoot = path.join(root, "resources", "skins");

/** 读取 webp 头部拿宽高（VP8X / VP8 / VP8L 三种情况）。 */
function webpSize(file) {
  const b = fs.readFileSync(file);
  if (b.toString("ascii", 0, 4) !== "RIFF") return null;
  const type = b.toString("ascii", 12, 16);
  if (type === "VP8X") {
    return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
  }
  if (type === "VP8 ") {
    return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  }
  if (type === "VP8L") {
    const bits = b.readUInt32LE(21);
    return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
}

function hasFfmpeg() {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** webp → rgb24 原始像素。 */
function decodeRgb(file, w, h) {
  const buf = execFileSync(
    "ffmpeg",
    ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    { maxBuffer: 1 << 28 }
  );
  if (buf.length < w * h * 3) throw new Error(`decode failed: ${file}`);
  return buf;
}

/** webp → rgba 原始像素。 */
function decodeRgba(file, w, h) {
  const buf = execFileSync(
    "ffmpeg",
    ["-v", "error", "-i", file, "-f", "rawvideo", "-pix_fmt", "rgba", "-"],
    { maxBuffer: 1 << 28 }
  );
  if (buf.length < w * h * 4) throw new Error(`decode failed: ${file}`);
  return buf;
}

/** 沿一列/一行统计「深色像素」比例，得到线条的投影量。 */
function projections(buf, w, h) {
  const dark = (x, y) => {
    const i = (y * w + x) * 3;
    return 0.2126 * buf[i] + 0.7152 * buf[i + 1] + 0.0722 * buf[i + 2] < 110;
  };
  const y0 = Math.max(1, Math.round(h * 0.18));
  const y1 = Math.min(h - 1, Math.round(h * 0.4));
  const x0 = Math.max(1, Math.round(w * 0.18));
  const x1 = Math.min(w - 1, Math.round(w * 0.4));
  const px = new Array(w).fill(0);
  const py = new Array(h).fill(0);
  for (let x = 0; x < w; x++) {
    let n = 0;
    for (let y = y0; y < y1; y++) if (dark(x, y)) n++;
    px[x] = n / (y1 - y0);
  }
  for (let y = 0; y < h; y++) {
    let n = 0;
    for (let x = x0; x < x1; x++) if (dark(x, y)) n++;
    py[y] = n / (x1 - x0);
  }
  return { px, py };
}

/** 投影量中的局部极大（合并相邻像素，取加权重心）。 */
function peaks(profile, threshold) {
  const out = [];
  for (let i = 0; i < profile.length; i++) {
    if (profile[i] < threshold) continue;
    let j = i;
    let sum = 0;
    let weight = 0;
    while (j < profile.length && profile[j] >= threshold) {
      sum += j * profile[j];
      weight += profile[j];
      j++;
    }
    out.push({ pos: sum / weight, strength: weight });
    i = j;
  }
  return out;
}

/**
 * 用「预测值 + 局部搜索」的方式量出一组等间距线：
 * 在预测位置附近找最强峰，命中数够多时做最小二乘拟合，再放宽搜索窗口复核一次。
 */
function fitLattice(peaksList, count, predictedOrigin, predictedCell) {
  if (!peaksList.length) return null;
  let origin = predictedOrigin;
  let cell = predictedCell;
  let hits = 0;
  for (let pass = 0; pass < 3; pass++) {
    const tol = Math.max(2.5, cell * (pass === 0 ? 0.12 : 0.06));
    const matched = [];
    for (let i = 0; i < count; i++) {
      const want = origin + cell * i;
      let best = null;
      for (const p of peaksList) {
        const d = Math.abs(p.pos - want);
        if (d <= tol && (!best || d < best.d)) best = { pos: p.pos, d };
      }
      if (best) matched.push({ index: i, pos: best.pos });
    }
    hits = matched.length;
    if (hits < Math.max(4, Math.ceil(count * 0.5))) return null;
    // 最小二乘：pos = origin + cell * index
    const n = matched.length;
    const sx = matched.reduce((s, m) => s + m.index, 0);
    const sy = matched.reduce((s, m) => s + m.pos, 0);
    const sxx = matched.reduce((s, m) => s + m.index * m.index, 0);
    const sxy = matched.reduce((s, m) => s + m.index * m.pos, 0);
    const denom = n * sxx - sx * sx;
    if (!denom) return null;
    cell = (n * sxy - sx * sy) / denom;
    origin = (sy - cell * sx) / n;
  }
  if (!Number.isFinite(origin) || !Number.isFinite(cell) || cell <= 4) return null;
  return { origin, cell, hits };
}

/** 量出棋盘图里的网格：返回图内像素坐标下的原点与格距。 */
function measureBoard(file, w, h, params, ffmpeg) {
  const gw = params.gridWidth;
  const gh = params.gridHeight;
  const ox = params.offsetX;
  const oy = params.offsetY;
  // params 是逻辑坐标，图片分辨率是它的 s 倍（图片宽 = 2*ox + 8*gw 的 s 倍）。
  const sx = w / (2 * ox + 8 * gw);
  const sy = h / (2 * oy + 9 * gh);
  const guess = {
    x: ox * sx,
    y: oy * sy,
    cellX: gw * sx,
    cellY: gh * sy
  };
  if (!ffmpeg) return { ...guess, measured: false };

  let buf;
  try {
    buf = decodeRgb(file, w, h);
  } catch {
    return { ...guess, measured: false };
  }
  const { px, py } = projections(buf, w, h);
  const vx = peaks(px, 0.32);
  const vy = peaks(py, 0.32);
  const fx = fitLattice(vx, 9, guess.x, guess.cellX);
  const fy = fitLattice(vy, 10, guess.y, guess.cellY);

  const okX = fx && Math.abs(fx.cell - guess.cellX) / guess.cellX < 0.06 && Math.abs(fx.origin - guess.x) < guess.cellX * 0.3;
  const okY = fy && Math.abs(fy.cell - guess.cellY) / guess.cellY < 0.06 && Math.abs(fy.origin - guess.y) < guess.cellY * 0.3;
  if (!okX || !okY) return { ...guess, measured: false };
  return {
    x: fx.origin,
    y: fy.origin,
    cellX: fx.cell,
    cellY: fy.cell,
    measured: true
  };
}

/** 量出棋子贴图的不透明圆盘直径占比（用于统一各套棋子的视觉大小）。 */
function measurePieceBox(file, w, h, ffmpeg) {
  const FALLBACK = 0.94;
  if (!ffmpeg) return { box: FALLBACK, measured: false };
  let buf;
  try {
    buf = decodeRgba(file, w, h);
  } catch {
    return { box: FALLBACK, measured: false };
  }
  let minX = w;
  let maxX = -1;
  let minY = h;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (buf[(y * w + x) * 4 + 3] > 170) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { box: FALLBACK, measured: false };
  const disc = Math.max(maxX - minX + 1, maxY - minY + 1) / w;
  // 目标：圆盘直径 ≈ 0.9 格（与内置程序化材质 0.89 视觉一致）。
  const box = Math.min(1.4, Math.max(0.7, 0.9 / disc));
  return { box, measured: true };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function listFolders(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((name) => fs.existsSync(path.join(dir, name, "skin.json")));
}

const ffmpeg = hasFfmpeg();
const warnings = [];

const boards = [];
for (const id of listFolders(path.join(skinsRoot, "board"))) {
  const dir = path.join(skinsRoot, "board", id);
  const skin = readJson(path.join(dir, "skin.json"));
  const meta = skin.meta ?? {};
  const file = (skin.files ?? []).find((f) => /board\.(webp|png|jpg|jpeg)$/i.test(f)) ?? "board.webp";
  const abs = path.join(dir, file);
  if (!fs.existsSync(abs)) {
    warnings.push(`棋盘 ${id} 缺少 ${file}`);
    continue;
  }
  const ext = path.extname(file).slice(1).toLowerCase();
  const size = ext === "webp" ? webpSize(abs) : null;
  if (!size) {
    warnings.push(`棋盘 ${id} 无法读取尺寸（${file}）`);
    continue;
  }
  const params = meta.params ?? {};
  if (!params.gridWidth || !params.gridHeight) {
    warnings.push(`棋盘 ${id} 缺少 gridWidth/gridHeight`);
    continue;
  }
  const grid = measureBoard(abs, size.w, size.h, params, ffmpeg);
  boards.push({
    id,
    title: meta.title || meta.text || id.slice(0, 8),
    author: meta.author || "",
    like: Number(meta.like_count ?? 0),
    path: `skins/board/${id}/${file}`,
    width: size.w,
    height: size.h,
    grid: {
      x: Math.round(grid.x * 10) / 10,
      y: Math.round(grid.y * 10) / 10,
      cellX: Math.round(grid.cellX * 10) / 10,
      cellY: Math.round(grid.cellY * 10) / 10,
      measured: !!grid.measured
    }
  });
}

const pieces = [];
for (const id of listFolders(path.join(skinsRoot, "piece"))) {
  const dir = path.join(skinsRoot, "piece", id);
  const skin = readJson(path.join(dir, "skin.json"));
  const meta = skin.meta ?? {};
  const ext = (meta.ext ?? "webp").toLowerCase();
  const files = skin.files ?? [];
  const need = ["wr", "wn", "wb", "wa", "wk", "wc", "wp", "br", "bn", "bb", "ba", "bk", "bc", "bp"];
  const missing = need.filter((k) => !files.includes(`${k}.${ext}`) || !fs.existsSync(path.join(dir, `${k}.${ext}`)));
  if (missing.length) {
    warnings.push(`棋子 ${id} 缺少 ${missing.join("/")}`);
    continue;
  }
  const wk = `${dir}/wk.${ext}`;
  const size = ext === "webp" ? webpSize(wk) : null;
  const box = size ? measurePieceBox(wk, size.w, size.h, ffmpeg) : { box: 0.94, measured: false };
  pieces.push({
    id,
    title: meta.title || meta.text || id.slice(0, 8),
    author: meta.author || "",
    like: Number(meta.like_count ?? 0),
    dir: `skins/piece/${id}`,
    ext,
    box: Math.round(box.box * 1000) / 1000
  });
}

// 按点赞数排序（同点赞按名称），让弹窗里更像一个「皮肤商店」列表。
boards.sort((a, b) => b.like - a.like || a.title.localeCompare(b.title, "zh"));
pieces.sort((a, b) => b.like - a.like || a.title.localeCompare(b.title, "zh"));

const manifest = {
  version: 1,
  generated: new Date().toISOString().slice(0, 10),
  boards,
  pieces
};

fs.writeFileSync(path.join(skinsRoot, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

console.log(`棋盘 ${boards.length} 套，棋子 ${pieces.length} 套 → resources/skins/manifest.json`);
const unmeasured = boards.filter((b) => !b.grid.measured).map((b) => b.title);
if (unmeasured.length) console.log(`棋盘网格未测量（用 params 推算）：${unmeasured.join("、")}`);
for (const w of warnings) console.log(`⚠ ${w}`);
