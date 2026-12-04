import { convertFileSrc } from "@tauri-apps/api/core";
import { appDataDir, join } from "@tauri-apps/api/path";
import { mkdir, writeFile } from "@tauri-apps/plugin-fs";
import { inTauri } from "./ipc";

/**
 * 皮肤图片持久化：
 * - Tauri 下把用户选择的图片复制到应用数据目录的 skins/ 下，存相对文件名；
 *   下次启动用 convertFileSrc 从本地读取，避免直接引用临时目录或外部路径。
 * - 纯浏览器调试环境没有文件系统能力，退回 data URL 存 localStorage。
 */

const SKIN_DIR = "skins";
const MAX_BYTES = 4 * 1024 * 1024;

export type SkinKind = "piece" | "board";

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg"
};

function extFromMime(mime: string): string {
  return EXT_BY_MIME[mime] ?? "png";
}

/** 读取本地图片文件为 data URL（浏览器与 Tauri 通用）。 */
function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/**
 * 保存一张皮肤图片，返回可用于 <img>/drawImage 的引用：
 * Tauri 下返回本地资源 URL，浏览器下返回 data URL。
 */
export async function saveSkinImage(kind: SkinKind, file: File): Promise<string> {
  if (!file.type.startsWith("image/")) throw new Error("请选择图片文件");
  if (file.size > MAX_BYTES) throw new Error("图片不能超过 4MB");

  if (!inTauri()) {
    return readFileAsDataUrl(file);
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const dir = await appDataDir();
  const skinDir = await join(dir, SKIN_DIR);
  await mkdir(skinDir, { recursive: true });

  const ext = extFromMime(file.type);
  const name = `${kind}-${Date.now()}.${ext}`;
  const target = await join(skinDir, name);
  await writeFile(target, bytes);

  // 清理同类型的旧皮肤文件，避免目录堆积。
  await cleanOldSkins(kind, name);
  return convertFileSrc(target);
}

/** 删除应用皮肤目录下同类型、除保留文件外的旧图片。 */
async function cleanOldSkins(kind: SkinKind, keep: string) {
  try {
    const { readDir } = await import("@tauri-apps/plugin-fs");
    const dir = await join(await appDataDir(), SKIN_DIR);
    const entries = await readDir(dir);
    const prefix = `${kind}-`;
    for (const entry of entries) {
      if (entry.name.startsWith(prefix) && entry.name !== keep) {
        const { remove } = await import("@tauri-apps/plugin-fs");
        await remove(await join(dir, entry.name));
      }
    }
  } catch {
    // 清理失败不影响本次保存
  }
}

/**
 * 把已保存的皮肤引用解析成可加载的 URL。
 * 存储值有两种：Tauri 下的本地绝对路径 / convertFileSrc 结果，浏览器下的 data URL。
 */
export async function resolveSkinUrl(stored: string): Promise<string> {
  if (!stored) return "";
  // 内置棋盘主题不是图片，交给 services/boardTheme 处理。
  if (stored.startsWith("builtin:")) return "";
  if (stored.startsWith("data:") || stored.startsWith("http") || stored.startsWith("asset:")) {
    return stored;
  }
  if (!inTauri()) return "";
  const { exists: fileExists } = await import("@tauri-apps/plugin-fs");
  if (await fileExists(stored)) return convertFileSrc(stored);
  return "";
}

/** 重置某类皮肤：删除已保存的图片文件，返回空引用。 */
export async function clearSkinImage(kind: SkinKind): Promise<void> {
  if (!inTauri()) return;
  try {
    const { remove, readDir } = await import("@tauri-apps/plugin-fs");
    const dir = await join(await appDataDir(), SKIN_DIR);
    const entries = await readDir(dir);
    const prefix = `${kind}-`;
    for (const entry of entries) {
      if (entry.name.startsWith(prefix)) await remove(await join(dir, entry.name));
    }
  } catch {
    // 文件已不存在等情况忽略
  }
}

/** 探测一张图片是否可加载（用于预览回退判断）。 */
export function probeImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    if (!src) return resolve(null);
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}
