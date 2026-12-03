<#
  以仓库根 VERSION 为唯一版本源，同步到所有出现版本号的位置。

    pwsh -File scripts/sync-version.ps1          # 读取 VERSION 并同步
    pwsh -File scripts/sync-version.ps1 0.0.3    # 顺便把 VERSION 改成 0.0.3 再同步

  同步目标：
    - src-tauri/tauri.conf.json   （安装包版本 / 关于页显示的版本，来自这里）
    - package.json + package-lock.json
    - Cargo.toml [workspace.package] 版本（各 crate 用 version.workspace 继承）
    - website/index.html 下载区里的「版本 …」文案
  Cargo.lock 会在下次 cargo build/dev 时自动刷新。
#>
param([string]$Version)

$ErrorActionPreference = 'Stop'
Push-Location (Split-Path $PSScriptRoot -Parent)
try {
  if ($Version) {
    Set-Content 'VERSION' ($Version.Trim().TrimStart('v')) -Encoding utf8NoBOM -NoNewline
  }
  $v = (Get-Content 'VERSION' -Raw).Trim().TrimStart('v')
  if ($v -notmatch '^\d+\.\d+\.\d+(-\S+)?$') {
    throw "VERSION 里的版本号不合法：$v"
  }
  Write-Host "同步版本号：$v"

  # tauri.conf.json（保留原有缩进风格：PowerShell 5+ 的 ConvertTo-Json 会重排，
  # 这里直接做文本替换，只动 version 那一行）
  $confPath = 'src-tauri/tauri.conf.json'
  $conf = Get-Content $confPath -Raw
  $conf = [regex]::Replace($conf, '"version":\s*"[^"]*"', "`"version`": `"$v`"", 1)
  Set-Content $confPath $conf -Encoding utf8NoBOM

  # package.json / package-lock.json
  npm version $v --no-git-tag-version --allow-same-version | Out-Null
  Write-Host '  package.json / package-lock.json 已更新'

  # Cargo workspace 版本
  $cargoPath = 'Cargo.toml'
  $cargo = Get-Content $cargoPath -Raw
  $cargo = [regex]::Replace(
    $cargo,
    '(\[workspace\.package\][\s\S]*?version\s*=\s*")[^"]*(")',
    "`${1}$v`${2}",
    1
  )
  Set-Content $cargoPath $cargo -Encoding utf8NoBOM
  Write-Host '  Cargo.toml（workspace.package）已更新'

  # 官网文案
  $sitePath = 'website/index.html'
  $site = Get-Content $sitePath -Raw
  $site = [regex]::Replace(
    $site,
    '版本\s+[0-9]+\.[0-9]+\.[0-9]+(-[^·<\s]+)?\s*·',
    "版本 $v ·"
  )
  Set-Content $sitePath $site -Encoding utf8NoBOM
  Write-Host '  website/index.html 已更新'

  Write-Host '完成。Cargo.lock 会在下次 cargo build / tauri dev 时自动跟上。'
}
finally {
  Pop-Location
}
