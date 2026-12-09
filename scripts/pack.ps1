<#
  本地打包 RCHESS（Windows）

    pwsh -File scripts/pack.ps1 installer    # 只出 NSIS 安装版
    pwsh -File scripts/pack.ps1 portable     # 只出便携版 zip
    pwsh -File scripts/pack.ps1 all          # 两者都出（默认）

  产物统一输出到 release-artifacts/。
  加 -SkipBuild 可跳过编译，直接用已有 release 产物重新组装。
#>
param(
  [ValidateSet('installer', 'portable', 'all')]
  [string]$Target = 'all',

  [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

Push-Location (Split-Path $PSScriptRoot -Parent)
try {
  # 版本号以仓库根 VERSION 为准：本地打包前先同步一次，免得打出旧版本号
  if (Test-Path 'VERSION') {
    $want = (Get-Content 'VERSION' -Raw).Trim().TrimStart('v')
    $now = (Get-Content 'src-tauri/tauri.conf.json' -Raw | ConvertFrom-Json).version
    if ($want -and $want -ne $now) {
      Write-Host "VERSION=$want 与 tauri.conf.json=$now 不一致，先同步版本号"
      & (Join-Path $PSScriptRoot 'sync-version.ps1')
    }
  }

  $conf = Get-Content 'src-tauri/tauri.conf.json' -Raw | ConvertFrom-Json
  $product = $conf.productName     # RCHESS
  $version = $conf.version         # 0.0.2

  # ---------- 0) 自动更新签名（可选） ----------
  # 有私钥就顺带产出 .sig；没有就关掉 createUpdaterArtifacts，避免 tauri build 因缺密钥失败。
  # 私钥默认放在 .secrets/rchess-updater.key（已在 .gitignore 里忽略）。
  $signing = [bool]$env:TAURI_SIGNING_PRIVATE_KEY
  if (-not $signing) {
    $keyFile = Join-Path $PWD '.secrets/rchess-updater.key'
    if (Test-Path $keyFile) {
      $env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content $keyFile -Raw)
      $pwFile = Join-Path $PWD '.secrets/rchess-updater.password'
      if (Test-Path $pwFile) {
        $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = (Get-Content $pwFile -Raw).Trim()
      }
      $signing = $true
      Write-Host '使用本地签名私钥，安装包会附带 .sig'
    }
  }

  $ciConf = 'src-tauri/tauri.ci.conf.json'
  $buildConf = $ciConf
  $tempConf = $null
  if (-not $signing) {
    $merged = Get-Content $ciConf -Raw | ConvertFrom-Json
    $merged.bundle | Add-Member -NotePropertyName createUpdaterArtifacts -NotePropertyValue $false -Force
    $tempConf = Join-Path $env:TEMP 'rchess-nosign.conf.json'
    $merged | ConvertTo-Json -Depth 10 | Set-Content $tempConf -Encoding utf8
    $buildConf = $tempConf
    Write-Host '未找到签名私钥，本次安装包不带 .sig（自动更新产物由 CI 发版时生成）'
  }

  # ---------- 1) onnxruntime.dll（ort 是 load-dynamic，运行时必须要有）----------
  $ortDll = 'target/ort/onnxruntime.dll'
  if (-not (Test-Path $ortDll)) {
    $ortVer = '1.19.2'
    Write-Host "下载 onnxruntime $ortVer ..."
    $jar = Join-Path $env:TEMP "onnxruntime-$ortVer.jar"
    Invoke-WebRequest -OutFile $jar `
      -Uri "https://repo1.maven.org/maven2/com/microsoft/onnxruntime/onnxruntime/$ortVer/onnxruntime-$ortVer.jar"
    $zip = [System.IO.Compression.ZipFile]::OpenRead((Resolve-Path $jar).Path)
    try {
      $entry = $zip.Entries |
        Where-Object { $_.FullName -eq 'ai/onnxruntime/native/win-x64/onnxruntime.dll' } |
        Select-Object -First 1
      if (-not $entry) { throw 'jar 中未找到 win-x64 onnxruntime.dll' }
      New-Item -ItemType Directory -Path (Split-Path $ortDll) -Force | Out-Null
      [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $PWD $ortDll), $true)
    } finally {
      $zip.Dispose()
    }
  }

  # 覆盖配置必须把运行时 DLL 映射进 bundle.resources：这行曾被误删，0.0.4 安装版因此不带 dll。
  $resKey = '../target/ort/onnxruntime.dll'
  $ciResources = (Get-Content $ciConf -Raw | ConvertFrom-Json).bundle.resources
  if (-not $ciResources.PSObject.Properties[$resKey]) {
    throw "$ciConf 的 bundle.resources 缺少 $resKey 映射，打出来的安装包不会带上 onnxruntime.dll"
  }
  if ((Get-Item $ortDll).Length -lt 5MB) {
    throw "$ortDll 体积异常：$((Get-Item $ortDll).Length) 字节"
  }

  # ---------- 2) 构建（release + NSIS 安装包，资源按 CI 覆盖配置打进程序目录）----------
  if (-not $SkipBuild) {
    Write-Host '构建中（首次约 10-20 分钟）...'
    # 额外配置把 onnxruntime.dll 加进 bundle.resources；没有签名私钥时同时关掉更新产物
    npx tauri build --bundles nsis --config $buildConf
    if ($LASTEXITCODE -ne 0) { throw 'tauri build 失败' }
  }

  # ---------- 3) 定位产物 ----------
  $releaseDir = $null
  foreach ($c in @('target/release', 'src-tauri/target/release')) {
    if (Test-Path (Join-Path $c '*.exe')) { $releaseDir = $c; break }
  }
  if (-not $releaseDir) { throw '找不到编译产物目录，请先构建' }

  $out = 'release-artifacts'
  New-Item -ItemType Directory -Path $out -Force | Out-Null

  # ---------- 4a) 安装版 ----------
  if ($Target -in @('installer', 'all')) {
    # NSIS 从 release 目录取 bundle.resources，dll 不在就说明打包配置没生效
    $staged = Join-Path $releaseDir 'onnxruntime.dll'
    if (-not (Test-Path $staged)) {
      throw "tauri 未把 onnxruntime.dll 复制到 $releaseDir，安装包会缺运行时 DLL"
    }

    $nsis = Get-ChildItem -Path @('target/release/bundle/nsis', 'src-tauri/target/release/bundle/nsis') `
      -Filter '*-setup.exe' -ErrorAction SilentlyContinue |
      Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if (-not $nsis) { throw '未找到 NSIS 安装包' }
    Copy-Item $nsis.FullName (Join-Path $out $nsis.Name) -Force
    Write-Host ("安装版: {0}" -f (Join-Path $out $nsis.Name))

    # 安装包内容校验：NSIS 本质是压缩包，7z 能直接列出内部文件
    $sevenZip = (Get-Command 7z -ErrorAction SilentlyContinue).Source
    if (-not $sevenZip) { $sevenZip = 'C:\Program Files\7-Zip\7z.exe' }
    if (Test-Path $sevenZip) {
      $list = (& $sevenZip l $nsis.FullName) -join "`n"
      if ($list -notmatch 'onnxruntime\.dll') {
        throw "安装包 $($nsis.Name) 内没有 onnxruntime.dll"
      }
      Write-Host '安装包内容校验通过：包含 onnxruntime.dll'
    } else {
      Write-Warning '未找到 7z，跳过安装包内容校验（release 目录内 dll 已确认存在）'
    }

    # 自动更新签名（有私钥时才有），发布时需要和安装包一起挂到 Release
    $sig = "$($nsis.FullName).sig"
    if (Test-Path $sig) {
      Copy-Item $sig (Join-Path $out "$($nsis.Name).sig") -Force
      Write-Host ("签名:   {0}" -f (Join-Path $out "$($nsis.Name).sig"))
    }
  }

  # ---------- 4b) 便携版 ----------
  if ($Target -in @('portable', 'all')) {
    $stage = Join-Path $env:TEMP ("rchess-portable-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
    $appDir = Join-Path $stage $product
    New-Item -ItemType Directory -Path $appDir -Force | Out-Null

    $exe = Get-ChildItem -Path "$releaseDir/rchess.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $exe) { $exe = Get-ChildItem -Path "$releaseDir/*.exe" | Where-Object Name -ne 'rchess*.exe' | Select-Object -First 1 }
    Copy-Item $exe.FullName (Join-Path $appDir "$product.exe")

    $dll = Join-Path $releaseDir 'onnxruntime.dll'
    if (-not (Test-Path $dll)) { $dll = $ortDll }
    if (-not (Test-Path $dll)) { throw '缺少 onnxruntime.dll' }
    Copy-Item $dll (Join-Path $appDir 'onnxruntime.dll')

    foreach ($res in @('model', 'font', 'sound', 'skins')) {
      $src = Join-Path $releaseDir $res
      if (-not (Test-Path $src)) { $src = Join-Path 'target/release' $res }
      if (Test-Path $src) { Copy-Item $src (Join-Path $appDir $res) -Recurse -Force }
    }
    if (-not (Test-Path (Join-Path $appDir 'model/yolov11.onnx'))) { throw '便携包缺少 model/yolov11.onnx' }
    if (-not (Test-Path (Join-Path $appDir 'sound/move.wav'))) { throw '便携包缺少 sound' }
    if (-not (Test-Path (Join-Path $appDir 'font/chessman.ttf'))) { throw '便携包缺少 font' }
    if (-not (Test-Path (Join-Path $appDir 'skins/manifest.json'))) { throw '便携包缺少 skins/manifest.json' }

    $zipPath = Join-Path $out "${product}_${version}_windows-x64_portable.zip"
    Compress-Archive -Path $appDir -DestinationPath $zipPath -Force
    Remove-Item $stage -Recurse -Force
    Write-Host ("便携版: {0}" -f $zipPath)
  }

  Write-Host ''
  Get-ChildItem $out -File | Format-Table Name, @{ n = 'MB'; e = { [math]::Round($_.Length / 1MB, 2) } } -AutoSize
}
finally {
  if ($tempConf -and (Test-Path $tempConf)) { Remove-Item $tempConf -Force -ErrorAction SilentlyContinue }
  Pop-Location
}
