#!/usr/bin/env bash
# 取 ONNX Runtime 动态库：ort 用 load-dynamic 模式，运行时必须能找到对应平台的库文件。
#
#   bash scripts/ci/fetch-ort.sh linux            -> target/ort/libonnxruntime.so
#   bash scripts/ci/fetch-ort.sh macos-universal  -> target/ort/libonnxruntime.dylib（arm64 + x64 通用二进制）
#
# 版本与 crates/xq-recognition 里 ort 的 api-19 特性对齐（1.19.x）。
# 包来源是 NuGet 上的 Microsoft.ML.OnnxRuntime：一个包内含各平台原生库，
# Windows 侧仍走 Maven 的 onnxruntime jar（见 .github/workflows/desktop.yml）。
set -euo pipefail

ORT_VER="${ORT_VER:-1.19.2}"
NUGET_ID="microsoft.ml.onnxruntime"
NUPKG_URL="https://api.nuget.org/v3-flatcontainer/${NUGET_ID}/${ORT_VER}/${NUGET_ID}.${ORT_VER}.nupkg"

TARGET="${1:-}"
if [ -z "$TARGET" ]; then
  echo "用法: $0 linux|macos-universal" >&2
  exit 2
fi

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$repo_root"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "下载 ONNX Runtime ${ORT_VER}（${TARGET}）..."
curl -fsSL --retry 3 --retry-delay 2 -o "$tmp/ort.nupkg" "$NUPKG_URL"
echo "nupkg: $(du -h "$tmp/ort.nupkg" | cut -f1)"

mkdir -p target/ort

case "$TARGET" in
  linux)
    if ! command -v unzip >/dev/null 2>&1; then
      echo "::error::缺少 unzip，先安装 unzip" >&2
      exit 1
    fi
    unzip -o "$tmp/ort.nupkg" "runtimes/linux-x64/native/libonnxruntime.so" -d "$tmp/out" >/dev/null
    cp "$tmp/out/runtimes/linux-x64/native/libonnxruntime.so" target/ort/libonnxruntime.so
    ls -lh target/ort/libonnxruntime.so
    ;;

  macos-universal)
    if ! command -v lipo >/dev/null 2>&1; then
      echo "::error::缺少 lipo（Xcode 命令行工具），无法合成通用二进制" >&2
      exit 1
    fi
    unzip -o "$tmp/ort.nupkg" "runtimes/osx-arm64/native/libonnxruntime.dylib" -d "$tmp/arm64" >/dev/null
    unzip -o "$tmp/ort.nupkg" "runtimes/osx-x64/native/libonnxruntime.dylib" -d "$tmp/x64" >/dev/null

    lipo -create \
      "$tmp/arm64/runtimes/osx-arm64/native/libonnxruntime.dylib" \
      "$tmp/x64/runtimes/osx-x64/native/libonnxruntime.dylib" \
      -output target/ort/libonnxruntime.dylib

    # lipo 合成后原厂签名失效，Apple Silicon 上必须重新 ad-hoc 签名才能加载
    codesign --force --sign - target/ort/libonnxruntime.dylib >/dev/null
    lipo -info target/ort/libonnxruntime.dylib
    ls -lh target/ort/libonnxruntime.dylib
    ;;

  *)
    echo "::error::未知目标 ${TARGET}（只支持 linux / macos-universal）" >&2
    exit 2
    ;;
esac

echo "ONNX Runtime 运行库就绪"
