#!/usr/bin/env bash
# 生成 macOS DMG 安装包（带重试）。
#
# 为什么不用 tauri 自带的 dmg 打包：
#   Tauri 的 bundle_dmg.sh 在 GitHub Actions 的 macOS runner 上偶发
#     hdiutil: create failed - Resource busy
#   这是 hdiutil 的已知瞬时故障（OpenJDK JDK-8269036、create-dmg#190 都有记录），
#   重试一般即可恢复；Tauri 那套流程不重试，一次抖动就让整个构建失败。
#
# 用法：
#   bash scripts/ci/make-dmg.sh <xxx.app 路径> <输出 dmg 路径> [卷名]
#
# 流程：.app + /Applications 快捷方式放进暂存目录 -> hdiutil create（失败退避重试 5 次）
#       -> 仍失败则退回“先建读写镜像、挂载写入、再转 UDZO”的方式。
set -euo pipefail

APP_PATH="${1:-}"
DMG_PATH="${2:-}"
VOL_NAME="${3:-}"

if [ -z "$APP_PATH" ] || [ -z "$DMG_PATH" ]; then
  echo "用法: $0 <app 路径> <dmg 输出路径> [卷名]" >&2
  exit 2
fi
if [ ! -d "$APP_PATH" ]; then
  echo "::error::找不到 app 包: $APP_PATH" >&2
  exit 1
fi

APP_NAME="$(basename "$APP_PATH")"
if [ -z "$VOL_NAME" ]; then
  VOL_NAME="${APP_NAME%.app}"
fi

# 挂载卷名有长度限制，太长 hdiutil 会直接拒绝
if [ "${#VOL_NAME}" -gt 27 ]; then
  VOL_NAME="$(printf '%s' "$VOL_NAME" | cut -c 1-27)"
fi

APP_KB="$(du -sk "$APP_PATH" | cut -f1)"
# 读写镜像按 .app 体积 + 60MB 余量（HFS+ 元数据、Finder 的 .DS_Store 等）
RW_MB=$(( APP_KB / 1024 + 60 ))

STAGE="$(mktemp -d)"
RW_IMG=""
MNT_DIR=""

cleanup() {
  set +e
  if [ -n "$MNT_DIR" ] && [ -d "$MNT_DIR" ]; then
    hdiutil detach "$MNT_DIR" -force -quiet 2>/dev/null
    rmdir "$MNT_DIR" 2>/dev/null
  fi
  if [ -n "$RW_IMG" ] && [ -f "$RW_IMG" ]; then
    hdiutil detach "$RW_IMG" -force -quiet 2>/dev/null
    rm -f "$RW_IMG"
  fi
  rm -rf "$STAGE" 2>/dev/null
}
trap cleanup EXIT

mkdir -p "$(dirname "$DMG_PATH")"

detach_stale_volume() {
  set +e
  for v in /Volumes/"$VOL_NAME"*; do
    [ -e "$v" ] || continue
    echo "清理残留挂载点: $v"
    hdiutil detach "$v" -force -quiet
  done
  set -e
}

echo "准备 DMG 内容（$APP_NAME + Applications 快捷方式）..."
ditto "$APP_PATH" "$STAGE/$APP_NAME"
ln -s /Applications "$STAGE/Applications"
# Finder 的 .DS_Store / 扩展属性会让 hdiutil 更容易报 Resource busy，先清干净
find "$STAGE" -name '.DS_Store' -delete 2>/dev/null || true
xattr -cr "$STAGE" 2>/dev/null || true

CREATED=""
for attempt in 1 2 3 4 5; do
  detach_stale_volume
  rm -f "$DMG_PATH"
  echo "hdiutil create 第 ${attempt}/5 次尝试..."
  if hdiutil create -volname "$VOL_NAME" -srcfolder "$STAGE" -format UDZO -ov "$DMG_PATH" >/dev/null; then
    CREATED=1
    break
  fi
  detach_stale_volume
  rm -f "$DMG_PATH"
  if [ "$attempt" -lt 5 ]; then
    echo "本次失败（常见原因 hdiutil: Resource busy），5 秒后重试"
    sleep 5
  fi
done

if [ -z "$CREATED" ]; then
  echo "::warning::-srcfolder 方式连续失败，改用读写镜像中转"
  RW_IMG="${TMPDIR:-/tmp}/$VOL_NAME-rw-$$.dmg"
  MNT_DIR="$(mktemp -d)"

  hdiutil create -size "${RW_MB}m" -fs HFS+ -volname "$VOL_NAME" \
    -format UDRW -ov "$RW_IMG" >/dev/null
  hdiutil attach -noverify -noautoopen -mountpoint "$MNT_DIR" "$RW_IMG" >/dev/null
  ditto "$STAGE"/ "$MNT_DIR"/
  sync
  hdiutil detach "$MNT_DIR" -quiet
  rm -rf "$MNT_DIR"
  MNT_DIR=""

  rm -f "$DMG_PATH"
  hdiutil convert "$RW_IMG" -format UDZO -o "${DMG_PATH%.dmg}" >/dev/null
  rm -f "$RW_IMG"
  RW_IMG=""

  if [ -s "$DMG_PATH" ]; then
    CREATED=1
  fi
fi

if [ -z "$CREATED" ] || [ ! -s "$DMG_PATH" ]; then
  echo "::error::DMG 生成失败（hdiutil 重试与读写镜像兜底均未成功）" >&2
  exit 1
fi

hdiutil verify "$DMG_PATH" >/dev/null 2>&1 || echo "::warning::hdiutil verify 未通过，请检查产物"
ls -lh "$DMG_PATH"
echo "DMG 就绪"
