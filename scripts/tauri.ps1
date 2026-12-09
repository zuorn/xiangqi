<#
  Tauri CLI 包装：先注入自动更新签名私钥，再把参数原样转发给 tauri CLI

    npm run tauri build          # 带签名的安装包（等价 npx tauri build，会产出 .sig）
    npm run tauri dev            # 开发
    npm run pack                 # 发版用的完整打包（额外带上 onnxruntime.dll 等资源）

  私钥默认取 .secrets/rchess-updater.key + .secrets/rchess-updater.password（已 gitignore）。
  找不到私钥时不做任何注入；此时裸跑 build 会被 Tauri 拒绝，只想出包可以用 npm run pack。
#>

$ErrorActionPreference = 'Stop'
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
  if (-not $env:TAURI_SIGNING_PRIVATE_KEY) {
    $keyFile = Join-Path $PWD '.secrets/rchess-updater.key'
    if (Test-Path $keyFile) {
      $env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content $keyFile -Raw)
      $pwFile = Join-Path $PWD '.secrets/rchess-updater.password'
      if ((Test-Path $pwFile) -and -not $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) {
        $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = (Get-Content $pwFile -Raw).Trim()
      }
      Write-Host '已注入自动更新签名私钥（.secrets/rchess-updater.key）'
    } else {
      Write-Host '提示：未找到 .secrets/rchess-updater.key，本次不签名；若只是想出安装包请用 npm run pack'
    }
  }

  # 直接跑 CLI 的 node 入口：经 npx/.bin shim 转发时参数会被吞掉（子命令丢失只剩根帮助）
  $cli = Join-Path $PWD 'node_modules/@tauri-apps/cli/tauri.js'
  if (-not (Test-Path $cli)) { throw '找不到 node_modules/@tauri-apps/cli/tauri.js，请先 npm install' }

  # onnxruntime.dll 是 ort(load-dynamic) 的运行时依赖，体积大所以不进仓库，
  # 主配置 tauri.conf.json 也不映射它；发版用的 tauri.ci.*.conf.json 会把它打进 bundle.
  # tauri dev 不复制资源，所以这里每次进 CLI 前补齐，否则 dev 版一连线/识图就报「未找到 ONNX Runtime 运行库」。
  $ortDll = Join-Path $PWD 'target/ort/onnxruntime.dll'
  if (-not (Test-Path $ortDll)) {
    Write-Host '缺少 onnxruntime.dll，正在准备 target/ort/onnxruntime.dll ...'
    node (Join-Path $PWD 'scripts/ensure-ort.mjs')
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $ortDll)) {
      Write-Warning 'onnxruntime.dll 准备失败：连线与图片识局会不可用；联网后重试，或手动执行 npm run ort'
    }
  }

  if ($args.Count -gt 0) {
    node $cli @args
  } else {
    # 裸跑 build 也要带上发版资源：不挂 tauri.ci.conf.json 就打不出含 onnxruntime.dll 的安装包
    node $cli build --bundles nsis --config src-tauri/tauri.ci.conf.json
  }
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
finally {
  Pop-Location
}
