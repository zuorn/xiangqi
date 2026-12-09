#!/usr/bin/env node
// 准备 ort 的运行时动态库：ort 用 load-dynamic，运行时必须能在磁盘上找到对应平台的库文件。
// 它体积大（~11MB）所以不进仓库，主配置 tauri.conf.json 也不映射它；
// 发版打包通过 tauri.ci.{,linux.,macos.}conf.json 把它映射进 bundle.resources，
// 所以本地 dev/build 前后必须保证 target/ort 下有这个文件，缺了连线和图片识局就会报「未找到 ONNX Runtime 运行库」。
//
// 产物：target/ort/{onnxruntime.dll | libonnxruntime.dylib | libonnxruntime.so}
// 来源顺序：已存在 → XQ_ORT_DLL → 本机已装 RCHESS 的副本（Windows） → 本地 Maven 缓存 → 下载。
// 用法：npm run ort（scripts/tauri.ps1 在进入 tauri CLI 之前也会自动调用一次）
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const VERSION = "1.19.2";
const ENTRY = "ai/onnxruntime/native/win-x64/onnxruntime.dll";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = join(ROOT, "target/ort");
const LIB_NAME =
  process.platform === "win32"
    ? "onnxruntime.dll"
    : process.platform === "darwin"
      ? "libonnxruntime.dylib"
      : "libonnxruntime.so";
const OUT = join(OUT_DIR, LIB_NAME);
const HOME = process.env.HOME || process.env.USERPROFILE || "";
const CACHE_JAR = join(
  HOME,
  ".m2/repository/com/microsoft/onnxruntime/onnxruntime",
  VERSION,
  `onnxruntime-${VERSION}.jar`
);

const ok = (msg) => {
  console.log(`[ort] ${msg}`);
  process.exit(0);
};

if (isFile(OUT)) ok(`已就绪 ${OUT}`);

if (process.platform !== "win32") {
  // macOS / Linux 的取库逻辑沿用 CI 里维护的脚本，避免两处实现漂移
  const r = spawnSync(
    "bash",
    [join(ROOT, "scripts/ci/fetch-ort.sh"), process.platform === "darwin" ? "macos-universal" : "linux"],
    { stdio: "inherit" }
  );
  if (r.status === 0 && isFile(OUT)) ok(`已就绪 ${OUT}`);
  fail("取 libonnxruntime 失败，可手动执行 bash scripts/ci/fetch-ort.sh");
}

mkdirSync(OUT_DIR, { recursive: true });

// 1) 本机已装 RCHESS 的副本：完全离线，最快
const installed = join(process.env.LOCALAPPDATA ?? "", "RCHESS", LIB_NAME);
if (isFile(installed)) {
  copyFileSync(installed, OUT);
  ok(`从已安装版本复制 ${installed}`);
}

// 2) 已有 jar（环境变量或 Maven 缓存），3) 都没有就下载
const jar = await ensureJar();
extract(jar);
if (!isFile(OUT)) fail("解压后仍找不到 " + OUT);
ok(`已就绪 ${OUT}`);

function isFile(path) {
  try {
    return statSync(path).size > 0;
  } catch {
    return false;
  }
}

function fail(msg) {
  console.error(`[ort] ${msg}`);
  process.exit(1);
}

async function ensureJar() {
  const fromEnv = process.env.ORT_JAR;
  if (fromEnv && isFile(fromEnv)) return fromEnv;
  if (isFile(CACHE_JAR)) return CACHE_JAR;
  const url = `https://repo1.maven.org/maven2/com/microsoft/onnxruntime/onnxruntime/${VERSION}/onnxruntime-${VERSION}.jar`;
  const dest = join(OUT_DIR, `onnxruntime-${VERSION}.jar`);
  console.log(`[ort] 下载 ${url}`);
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  mkdirSync(OUT_DIR, { recursive: true });
  const { writeFileSync } = await import("node:fs");
  writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  return dest;
}

function extract(jarPath) {
  const script = [
    "Add-Type -AssemblyName System.IO.Compression.FileSystem",
    `$zip=[System.IO.Compression.ZipFile]::OpenRead('${jarPath}')`,
    `$e=$zip.GetEntry('${ENTRY}')`,
    `if (-not $e) { $zip.Dispose(); throw 'jar 中缺少 ${ENTRY}' }`,
    `[System.IO.Compression.ZipFileExtensions]::ExtractToFile($e,'${OUT}',$true)`,
    "$zip.Dispose()",
  ].join("; ");
  const r = spawnSync("powershell.exe", ["-NoProfile", "-Command", script], { stdio: "inherit" });
  if (r.status !== 0) fail("解压 onnxruntime.dll 失败");
}
