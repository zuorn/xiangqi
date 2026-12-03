// CI 里同步版本号：把仓库根 VERSION（或显式传入的版本）写进 src-tauri/tauri.conf.json。
//
//   node scripts/ci/sync-version.mjs            # 读 VERSION
//   node scripts/ci/sync-version.mjs v0.0.3     # 指定版本（发版流程传入）
//
// 只改工作区文件、不提交；没配签名私钥时顺手关掉 createUpdaterArtifacts，
// 让普通构建照常出包（安装包 / 便携包不受影响）。

import fs from "node:fs";

const CONF_PATH = "src-tauri/tauri.conf.json";
const VERSION_PATH = "VERSION";

const input = (process.argv[2] ?? "").trim().replace(/^v/, "");
let version = input;
if (!version) {
  if (!fs.existsSync(VERSION_PATH)) {
    console.error("::error::缺少 VERSION 文件，且未传入版本号");
    process.exit(1);
  }
  version = fs.readFileSync(VERSION_PATH, "utf8").trim().replace(/^v/, "");
}

if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`::error::版本号不合法（只支持 X.Y.Z 形式）：${version}`);
  process.exit(1);
}

const conf = JSON.parse(fs.readFileSync(CONF_PATH, "utf8"));
conf.version = version;
conf.bundle ??= {};

if (!(process.env.TAURI_SIGNING_PRIVATE_KEY ?? "").trim()) {
  conf.bundle.createUpdaterArtifacts = false;
  console.log(
    "::warning::未配置 TAURI_SIGNING_PRIVATE_KEY，本次构建不生成自动更新产物（安装包 / 便携包照常产出）"
  );
}

fs.writeFileSync(CONF_PATH, `${JSON.stringify(conf, null, 2)}\n`, "utf8");
console.log(`构建版本: ${version}`);
