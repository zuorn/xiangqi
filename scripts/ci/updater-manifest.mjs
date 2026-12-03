// 自动更新清单（latest.json）的多平台拼装。
//
// 每个打包任务只写自己那一段，最后统一合并：三平台产物在不同机器上生成，
// 但客户端只认一个 latest.json（releases/latest/download/latest.json）。
//
//   写片段：node scripts/ci/updater-manifest.mjs fragment windows artifacts/RCHESS_0.0.2_x64-setup.exe
//   合并：  node scripts/ci/updater-manifest.mjs merge artifacts
//
// 片段里只有存在 .sig 签名时才写条目；没有私钥时整段跳过，不影响安装包 / 便携包发布。

import fs from "node:fs";
import path from "node:path";

const CONF_PATH = "src-tauri/tauri.conf.json";

/** 各平台在 updater 清单里对应的 key（与 tauri-plugin-updater 的运行期目标名一致） */
const PLATFORM_KEYS = {
  windows: ["windows-x86_64", "windows-x86_64-nsis"],
  macos: ["darwin-aarch64", "darwin-x86_64"],
  linux: ["linux-x86_64"],
};

function readVersion() {
  const conf = JSON.parse(fs.readFileSync(CONF_PATH, "utf8"));
  return conf.version;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function fragment(platform, artifactPath) {
  const keys = PLATFORM_KEYS[platform];
  if (!keys) {
    console.error(`::error::未知平台 ${platform}（只支持 windows / macos / linux）`);
    process.exit(2);
  }

  const sigPath = `${artifactPath}.sig`;
  if (!fs.existsSync(sigPath)) {
    console.log(`::warning::缺少 ${path.basename(sigPath)}，跳过 ${platform} 的自动更新条目`);
    return;
  }
  if (!fs.existsSync(artifactPath)) {
    console.error(`::error::找不到产物 ${artifactPath}`);
    process.exit(1);
  }

  const version = readVersion();
  const server =
    process.env.GITHUB_SERVER_URL || "https://github.com";
  const repo = process.env.GITHUB_REPOSITORY || "zuorn/xiangqi";
  const asset = path.basename(artifactPath);
  const url = `${server}/${repo}/releases/download/v${version}/${asset}`;
  const signature = fs.readFileSync(sigPath, "utf8").trim();

  const platforms = {};
  for (const key of keys) platforms[key] = { signature, url };

  const out = `artifacts/updater-${platform}.json`;
  writeJson(out, { version, notes: `RCHESS ${version}`, platforms });
  console.log(`${out} -> ${url}`);
}

function merge(dir) {
  const files = fs.readdirSync(dir).filter((f) => /^updater-.*\.json$/.test(f));
  const platforms = {};
  const versions = new Set();
  for (const file of files) {
    const data = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    Object.assign(platforms, data.platforms ?? {});
    if (data.version) versions.add(data.version);
  }

  if (Object.keys(platforms).length === 0) {
    console.log("::warning::没有任何平台签名，跳过 latest.json（自动更新需要在仓库里配置签名私钥）");
    return;
  }
  if (versions.size > 1) {
    console.error(`::error::各平台分片版本不一致：${[...versions].join(", ")}`);
    process.exit(1);
  }

  // 版本以分片里的构建版本为准：合并任务是新 checkout，tauri.conf.json 并没有被同步过
  const version = [...versions][0] ?? readVersion();
  writeJson(path.join(dir, "latest.json"), {
    version,
    notes: `RCHESS ${version}`,
    pub_date: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    platforms,
  });
  console.log(
    `latest.json（${version}）：${Object.keys(platforms).sort().join(", ")}`,
  );
}

const [mode, arg1, arg2] = process.argv.slice(2);
if (mode === "fragment") {
  if (!arg1 || !arg2) {
    console.error("::error::用法：fragment <windows|macos|linux> <产物路径>");
    process.exit(2);
  }
  fragment(arg1, arg2);
} else if (mode === "merge") {
  merge(arg1 ?? "artifacts");
} else {
  console.error("::error::用法：fragment <平台> <产物路径> | merge <目录>");
  process.exit(2);
}
